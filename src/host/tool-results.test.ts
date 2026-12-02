import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pruneToolResults, removeToolResultsForChat } from './tool-results.ts'
import { RETENTION_MS } from './tool-ledger.ts'

test('prune drops old files and empty chat folders; chat delete removes the whole folder', () => {
  const root = mkdtempSync(join(tmpdir(), 'rocket-tool-results-'))
  try {
    const chat = join(root, 'chat-a')
    mkdirSync(chat, { recursive: true })
    const oldFile = join(chat, 'web_read-old.txt')
    const freshFile = join(chat, 'web_read-fresh.txt')
    writeFileSync(oldFile, 'old')
    writeFileSync(freshFile, 'fresh')
    const ancient = Date.now() - RETENTION_MS - 86_400_000
    utimesSync(oldFile, ancient / 1000, ancient / 1000)
    assert.equal(pruneToolResults(root).files, 1)
    assert.ok(statSync(freshFile).isFile())

    mkdirSync(join(root, 'chat-b'), { recursive: true })
    const emptyOld = join(root, 'chat-b', 'gone.txt')
    writeFileSync(emptyOld, 'x')
    utimesSync(emptyOld, ancient / 1000, ancient / 1000)
    const pruned = pruneToolResults(root)
    assert.equal(pruned.files, 1)
    assert.equal(pruned.dirs, 1)

    mkdirSync(join(root, 'chat-c'), { recursive: true })
    writeFileSync(join(root, 'chat-c', 'keep.txt'), 'y')
    removeToolResultsForChat(root, 'chat-c')
    assert.throws(() => statSync(join(root, 'chat-c')))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
