import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ClaudeKeyStore } from './claude-key.ts'

test('Claude API keys persist privately and can be replaced or removed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rocket-claude-key-'))
  try {
    const keys = new ClaudeKeyStore(dir)
    assert.equal(keys.get(), null)
    keys.set(' sk-ant-test-secret ')
    assert.equal(keys.get(), 'sk-ant-test-secret')
    assert.equal(readFileSync(join(dir, 'claude-api-key'), 'utf8'), 'sk-ant-test-secret\n')
    assert.equal(statSync(join(dir, 'claude-api-key')).mode & 0o777, 0o600)
    keys.set('sk-ant-replacement')
    assert.equal(keys.get(), 'sk-ant-replacement')
    keys.remove()
    assert.equal(keys.get(), null)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('Claude API keys reject empty or whitespace-containing values', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rocket-claude-key-'))
  try {
    const keys = new ClaudeKeyStore(dir)
    assert.throws(() => keys.set('  '), /Paste your Anthropic API key/)
    assert.throws(() => keys.set('key with spaces'), /does not look valid/)
    assert.equal(keys.get(), null)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
