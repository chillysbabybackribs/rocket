import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bindingWindow } from './usage.ts'

const w = (label: string, percent: number, scope?: string) => ({ label, percent, resetsAt: null, ...(scope ? { scope } : {}) })

test('the fullest account-wide limit decides when there are no model groups', () => {
  assert.equal(bindingWindow([w('5h', 12), w('Weekly', 88)])?.label, 'Weekly')
  assert.equal(bindingWindow([]), null)
})

test('a full model group does not block a provider another group can serve', () => {
  // Cursor: API pool full, Auto at 54%, included at 56%.
  assert.equal(bindingWindow([w('Monthly included', 56), w('Monthly Auto', 54, 'Auto'), w('Monthly API', 100, 'API')])?.label, 'Monthly included')
  // Antigravity: Claude & GPT full, Gemini's fuller window is 30%.
  assert.equal(bindingWindow([w('5h (Gemini)', 10, 'Gemini'), w('Weekly (Gemini)', 30, 'Gemini'), w('Weekly (Claude & GPT)', 100, 'Claude & GPT')])?.label, 'Weekly (Gemini)')
  // Every group full: the provider is at its limit.
  assert.equal(bindingWindow([w('A', 100, 'Gemini'), w('B', 100, 'Claude & GPT')])?.percent, 100)
  // An account-wide limit still binds over a roomy group.
  assert.equal(bindingWindow([w('Weekly', 100), w('Weekly (Opus)', 20, 'Opus')])?.label, 'Weekly')
})
