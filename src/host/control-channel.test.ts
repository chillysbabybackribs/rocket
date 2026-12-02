import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { ControlChannel } from './control-channel.ts'

test('control channel serves ui.where and refuses unknown places', async () => {
  const file = join(tmpdir(), `rocket-control-${Date.now()}.json`)
  const channel = new ControlChannel(file, {
    chatCreate: async () => ({ id: 'c1', cwd: '/tmp' }),
    chatSend: async () => null,
    chatsList: async () => [],
    uiMap: async (op) => op.call === 'where'
      ? { place: 'chat', panes: [{ index: 0, chatId: 'c1', title: 'Hi', provider: 'codex', focused: true, running: false, planOpen: false, orchestrate: false }], focused: 0, side: 'tools', artifact: null, library: null, dialogs: [] }
      : { ok: true, where: {} },
    browser: async (op) => ({ ran: op.op })
  })
  await channel.start()
  const { port, secret } = JSON.parse(readFileSync(file, 'utf8')) as { port: number; secret: string }
  const post = async (method: string, params: Record<string, unknown> = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}/control/${secret}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method, params })
    })
    return response.json() as Promise<{ ok: boolean; error?: string; result?: unknown }>
  }
  const where = await post('ui.where', { chatId: 'c1' })
  assert.equal(where.ok, true)
  assert.match(String((where.result as { line: string }).line), /tool-usage report/)
  const bad = await post('ui.go', { place: 'nowhere' })
  assert.equal(bad.ok, false)
  assert.match(bad.error!, /Unknown place/)
  assert.deepEqual((await post('browser.op', { op: { op: 'tabs' } })).result, { ran: 'tabs' })
  assert.equal((await post('browser.op', { op: { op: 'uiSnapshot' } })).ok, false, 'the shell is not a browser op')
  assert.equal((await post('browser.op', {})).ok, false)
  channel.stop()
})
