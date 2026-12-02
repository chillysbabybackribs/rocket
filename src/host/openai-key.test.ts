import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OpenAIKeyStore } from './openai-key.ts'

test('OpenAI API keys persist privately and can be replaced or removed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rocket-openai-key-'))
  try {
    const keys = new OpenAIKeyStore(dir)
    assert.equal(keys.get(), null)
    keys.set('  sk-proj-test-secret  ')
    const file = join(dir, 'openai-api-key')
    assert.equal(keys.get(), 'sk-proj-test-secret')
    assert.equal(readFileSync(file, 'utf8'), 'sk-proj-test-secret\n')
    assert.equal(statSync(file).mode & 0o777, 0o600)
    keys.set('sk-proj-replacement')
    assert.equal(keys.get(), 'sk-proj-replacement')
    assert.equal(statSync(file).mode & 0o777, 0o600)
    keys.remove()
    assert.equal(keys.get(), null)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('OpenAI API keys reject empty or whitespace-containing values', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rocket-openai-key-'))
  try {
    const keys = new OpenAIKeyStore(dir)
    assert.throws(() => keys.set('  '), /Paste your OpenAI API key/)
    assert.throws(() => keys.set('one two'), /does not look valid/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
