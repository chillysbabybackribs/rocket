import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ToolSettingsStore } from './tool-settings.ts'

test('a choice is kept across a restart, and a tool that is gone is forgotten', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rocket-tool-settings-'))
  const file = join(dir, 'tool-settings.json')
  try {
    const first = new ToolSettingsStore(file, () => ['a', 'b'])
    first.set('all', { a: 'defer' })
    first.set('codex', { b: 'off' })
    const again = new ToolSettingsStore(file, () => ['a', 'b'])
    assert.deepEqual(again.current(), { all: { a: 'defer' }, providers: { codex: { b: 'off' } } })
    assert.deepEqual(new ToolSettingsStore(file, () => ['b']).current(), { all: {}, providers: { codex: { b: 'off' } } })
    writeFileSync(file, '{ not json')
    assert.deepEqual(new ToolSettingsStore(file, () => ['a']).current(), { all: {}, providers: {} })
    assert.match(readFileSync(join(dir, 'tool-settings.json'), 'utf8'), /not json/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('retired tool names are rewritten on disk when the profile loads', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rocket-tool-settings-migrate-'))
  const file = join(dir, 'tool-settings.json')
  try {
    writeFileSync(file, JSON.stringify({
      all: { chat_search: 'defer', library_remove: 'defer', browser_download: 'defer' },
      providers: {}
    }, null, 2) + '\n')
    const store = new ToolSettingsStore(file, () => ['chat_history', 'browser_read'])
    assert.deepEqual(store.current(), { all: { chat_history: 'defer' }, providers: {} })
    assert.doesNotMatch(readFileSync(file, 'utf8'), /chat_search|library_remove|browser_download/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
