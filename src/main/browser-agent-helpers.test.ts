import assert from 'node:assert/strict'
import test from 'node:test'
import { clip, modifierBits, sizeOf } from './browser-agent-helpers.ts'

test('browser-agent display helpers retain compact labels and limits', () => {
  assert.equal(sizeOf(null), '')
  assert.equal(sizeOf(950), '950B')
  assert.equal(sizeOf(1_500), '2kB')
  assert.equal(sizeOf(1_500_000), '1.5MB')
  assert.equal(clip('abcdef', 4), 'abc…')
  assert.equal(clip('abc', 4), 'abc')
})

test('modifier names map to protocol bits and reject unknown names', () => {
  assert.equal(modifierBits(null), 0)
  assert.equal(modifierBits('Shift+Control'), 10)
  assert.equal(modifierBits('Ctrl+Alt'), 3)
  assert.throws(() => modifierBits('Command'))
})
