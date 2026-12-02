import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { UsageSnapshot } from '../../shared/types.ts'
import { readAgo, resetLong, resetShort, toneOf, usageSentence, usageState, STALE_MS } from './usage-line.ts'

const NOW = Date.UTC(2026, 9, 21, 12, 0) // a Wednesday
const clock = { locale: 'en-US', timeZone: 'UTC' }
const snapshot = (windows: UsageSnapshot['windows'], extra: Partial<UsageSnapshot> = {}): UsageSnapshot =>
  ({ provider: 'codex', account: null, plan: null, windows, note: null, unavailable: null, updatedAt: NOW, ...extra })

test('tones turn at 80% and at the limit', () => {
  assert.equal(toneOf(79), 'ok')
  assert.equal(toneOf(80), 'near')
  assert.equal(toneOf(99), 'near')
  assert.equal(toneOf(100), 'full')
})

test('a provider is reading, off, ok or out of date', () => {
  assert.deepEqual(usageState(undefined, NOW), { kind: 'reading' })
  assert.deepEqual(usageState(snapshot([], { unavailable: 'Sign in to Codex.' }), NOW), { kind: 'off', reason: 'Sign in to Codex.' })
  const fresh = usageState(snapshot([{ label: 'Weekly', percent: 88, resetsAt: null }]), NOW)
  assert.ok(fresh.kind === 'ok')
  assert.equal(fresh.tone, 'near')
  assert.equal(usageState(snapshot([{ label: 'Weekly', percent: 10, resetsAt: null }], { updatedAt: NOW - STALE_MS - 1 }), NOW).kind, 'stale')
})

test('resets read as a time within a day, a weekday within the week, else a date', () => {
  assert.equal(resetShort(null, NOW, clock), '')
  assert.equal(resetShort(NOW + 3 * 3600_000, NOW, clock), '3:00 PM')
  assert.equal(resetShort(NOW + 2 * 24 * 3600_000, NOW, clock), 'Fri')
  assert.equal(resetShort(NOW + 13 * 24 * 3600_000, NOW, clock), 'Nov 3')
  assert.equal(resetLong(NOW + 2 * 24 * 3600_000, NOW, clock), 'Fri 12:00 PM')
  assert.equal(resetLong(NOW + 3 * 3600_000, NOW, clock), '3:00 PM')
})

test('the card says how old a reading is, and the sentence carries the number', () => {
  assert.equal(readAgo(NOW - 20_000, NOW), 'Read just now')
  assert.equal(readAgo(NOW - 14 * 60_000, NOW), 'Read 14 min ago')
  assert.equal(readAgo(NOW - 3 * 3600_000, NOW), 'Read 3 h ago')
  const state = usageState(snapshot([{ label: 'Weekly', percent: 25, resetsAt: null }]), NOW)
  assert.equal(usageSentence('Codex', state, NOW), 'Codex usage: 25% used (Weekly)')
})
