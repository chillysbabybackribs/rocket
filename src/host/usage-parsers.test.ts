import assert from 'node:assert/strict'
import { test } from 'node:test'
import { claudeRateLimitWindow, claudeUsage } from './usage-parsers.ts'

const at = (percent: number) => ({ utilization: percent, resets_at: '2026-11-01T00:00:00Z' })
const RESET = Date.parse('2026-11-01T00:00:00Z')

test('Claude usage reads account windows first, then every weekly model group, including ones added later', () => {
  const parsed = claudeUsage({
    subscription_type: 'max',
    rate_limits_available: true,
    rate_limits: {
      seven_day_opus: at(40),
      seven_day: at(20),
      seven_day_oauth_apps: at(90),
      five_hour: at(10),
      seven_day_haiku: at(5),
      seven_day_sonnet: { utilization: null, resets_at: null }
    }
  })!
  assert.deepEqual(parsed.windows, [
    { label: '5-hour', percent: 10, resetsAt: RESET },
    { label: 'Weekly', percent: 20, resetsAt: RESET },
    { label: 'Weekly (Opus)', percent: 40, resetsAt: RESET, scope: 'Opus' },
    { label: 'Weekly (Haiku)', percent: 5, resetsAt: RESET, scope: 'Haiku' }
  ], 'oauth apps are not a model group and a window with no reading is left out')
})

test('the server\'s per-model list replaces a keyed bucket of the same name instead of repeating it', () => {
  const parsed = claudeUsage({
    rate_limits_available: true,
    rate_limits: { seven_day_opus: at(40), model_scoped: [{ display_name: 'Opus', ...at(45) }, { display_name: 'Fable', ...at(60) }] }
  })!
  assert.deepEqual(parsed.windows.map((window) => [window.label, window.percent, window.scope]), [
    ['Weekly (Opus)', 45, 'Opus'],
    ['Weekly (Fable)', 60, 'Fable']
  ])
})

test('a mid-turn rate limit event is read for known and new weekly model groups', () => {
  assert.deepEqual(claudeRateLimitWindow({ rateLimitType: 'five_hour', utilization: 80, resetsAt: 1_800_000_000 }), { label: '5-hour', percent: 80, resetsAt: 1_800_000_000_000 })
  assert.deepEqual(claudeRateLimitWindow({ rateLimitType: 'seven_day_overage_included', utilization: 50, resetsAt: 0 }), { label: 'Weekly', percent: 50, resetsAt: null })
  assert.deepEqual(claudeRateLimitWindow({ rateLimitType: 'seven_day_sonnet', utilization: 100, resetsAt: 1_800_000_000 }), { label: 'Weekly (Sonnet)', percent: 100, resetsAt: 1_800_000_000_000, scope: 'Sonnet' })
  assert.deepEqual(claudeRateLimitWindow({ rateLimitType: 'seven_day_haiku', utilization: 30, resetsAt: 1_800_000_000 }), { label: 'Weekly (Haiku)', percent: 30, resetsAt: 1_800_000_000_000, scope: 'Haiku' })
  assert.equal(claudeRateLimitWindow({ rateLimitType: 'overage', utilization: 30 }), null)
  assert.equal(claudeRateLimitWindow({ rateLimitType: 'seven_day', utilization: null }), null)
})
