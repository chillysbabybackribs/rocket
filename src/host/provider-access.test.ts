import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ProviderAccess, providerAccessFile } from './provider-access.ts'

function keys(initial: Partial<Record<'claude' | 'codex', string>> = {}) {
  const values: Record<'claude' | 'codex', string | null> = { claude: initial.claude ?? null, codex: initial.codex ?? null }
  return {
    values,
    sources: {
      claude: { get: () => values.claude },
      codex: { get: () => values.codex }
    }
  }
}

function withDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'provider-access-'))
  try { run(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('a provider starts on its subscription, even when a key is saved', () => withDir((dir) => {
  const { sources } = keys({ codex: 'sk-proj-saved' })
  const access = new ProviderAccess(providerAccessFile(dir), sources)
  assert.equal(access.mode('codex'), 'subscription')
  assert.equal(access.credential('codex'), null)
  assert.deepEqual(access.status().codex, { mode: 'subscription', keySaved: true })
}))

test('API billing needs a saved key and hands that key to the adapter only in API mode', () => withDir((dir) => {
  const { values, sources } = keys()
  const access = new ProviderAccess(providerAccessFile(dir), sources)
  assert.throws(() => access.set('claude', 'api'), /Add an Anthropic API key/)
  values.claude = 'sk-ant-saved'
  access.set('claude', 'api')
  assert.equal(access.mode('claude'), 'api')
  assert.equal(access.credential('claude'), 'sk-ant-saved')
  access.set('claude', 'subscription')
  assert.equal(access.credential('claude'), null)
  assert.equal(values.claude, 'sk-ant-saved', 'switching to subscription keeps the saved key')
}))

test('the chosen mode survives a restart and a damaged file falls back to subscription', () => withDir((dir) => {
  const { sources } = keys({ codex: 'sk-proj-saved' })
  new ProviderAccess(providerAccessFile(dir), sources).set('codex', 'api')
  assert.equal(new ProviderAccess(providerAccessFile(dir), sources).mode('codex'), 'api')
  writeFileSync(providerAccessFile(dir), '{not json')
  assert.equal(new ProviderAccess(providerAccessFile(dir), sources).mode('codex'), 'subscription')
}))

test('removing the key leaves API mode, so a later key does not bill without a new choice', () => withDir((dir) => {
  const { values, sources } = keys({ codex: 'sk-proj-saved' })
  const access = new ProviderAccess(providerAccessFile(dir), sources)
  access.set('codex', 'api')
  access.forgetKey('codex')
  values.codex = 'sk-proj-replacement'
  assert.equal(access.mode('codex'), 'subscription')
  assert.equal(access.credential('codex'), null)
  assert.match(readFileSync(providerAccessFile(dir), 'utf8'), /"codex": "subscription"/)
}))
