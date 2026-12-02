import assert from 'node:assert/strict'
import test from 'node:test'
import { BrowserJobResources, browserResource } from './browser-job-resources.ts'

test('exclusive work waits for all tabs and prevents later work overtaking it', async () => {
  const resources = new BrowserJobResources()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const seen: string[] = []
  const a = resources.run('tab:a', async () => { seen.push('a'); await gate })
  const global = resources.run('*', async () => { seen.push('global') })
  const b = resources.run('tab:b', async () => { seen.push('b') })
  assert.deepEqual(seen, ['a'])
  release()
  await Promise.all([a, global, b])
  assert.deepEqual(seen, ['a', 'global', 'b'])
  assert.equal(browserResource({ op: 'cdp', tab: 't1' }), '*')
  assert.equal(browserResource({ op: 'read', tab: 't1' }), 'tab:t1')
  assert.equal(browserResource({ op: 'read' }), '*')
  assert.equal(browserResource({ op: 'tabs' }), null)
})

test('dialog answers bypass the suspended operation lock without unlocking navigation reads', () => {
  assert.equal(browserResource({ op: 'read', tab: 't2', answerDialog: false }), null)
  assert.equal(browserResource({ op: 'read', tab: 't2', answerDialog: true, url: 'https://example.com' }), 'tab:t2')
  assert.equal(browserResource({ op: 'dialogs', tab: 't2', accept: false }), null)
})
