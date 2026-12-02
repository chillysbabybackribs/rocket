import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = join(dirname(fileURLToPath(import.meta.url)), 'rocket.mjs')

test('where --help documents --chat and send parses flags on the send command', () => {
  const help = spawnSync(process.execPath, [script, 'help'], { encoding: 'utf8' })
  assert.match(help.stdout, /where \[--chat id\]/)
  const send = spawnSync(process.execPath, [script, 'send', '--chat', 'c1', '--provider', 'codex', '--text', 'hi'], { encoding: 'utf8' })
  assert.notEqual(send.stderr, '', 'send without Rocket should fail with a message, not "needs --chat"')
  assert.doesNotMatch(send.stderr, /send needs --chat/)
})
