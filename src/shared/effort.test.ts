import assert from 'node:assert/strict'
import { test } from 'node:test'
import { strongestEffort } from './effort.ts'

test('automatic effort uses the strongest level the live catalog reports', () => {
  assert.equal(strongestEffort({ efforts: [{ id: 'low', description: '' }, { id: 'max', description: '' }] }), 'max')
  assert.equal(strongestEffort({ efforts: [] }), null)
  assert.equal(strongestEffort(undefined), null)
})
