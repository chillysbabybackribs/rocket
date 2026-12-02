import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizeToolSettings } from '../../shared/tool-settings.ts'
import { ToolChannel } from './channel.ts'
import { textResult, ToolRegistry, type Tool } from './registry.ts'

const tool = (name: string): Tool => ({ name, description: `${name} tool`, inputSchema: { type: 'object', properties: {} }, run: () => textResult('ok') })

function channel(settings: unknown): ToolChannel {
  const registry = new ToolRegistry().add(tool('a'), tool('b'), tool('c'), tool('d'))
  return new ToolChannel(registry, null, () => null, () => normalizeToolSettings(settings))
}

test('an Off tool is left out of what a provider is served, and an On tool is marked always-loaded where the CLI defers', () => {
  const served = channel({ all: { b: 'off', c: 'defer' } }).served('claude')
  assert.deepEqual(served.map((spec) => spec.name), ['a', 'c', 'd'])
  assert.deepEqual(served[0]!._meta, { 'anthropic/alwaysLoad': true })
  assert.equal(served[1]!._meta, undefined)
  assert.deepEqual(channel({}).served('antigravity')[0]!._meta, { 'antigravity/alwaysLoad': true })
  assert.equal(channel({}).served('codex')[0]!._meta, undefined)
})

test('a provider that cannot defer is served a deferred tool as On, and its own choice wins', () => {
  const settings = { all: { c: 'defer' }, providers: { cursor: { a: 'off' } } }
  assert.deepEqual(channel(settings).served('codex').map((spec) => spec.name), ['a', 'b', 'c', 'd'])
  assert.deepEqual(channel(settings).served('cursor').map((spec) => spec.name), ['b', 'c', 'd'])
  assert.equal(channel(settings).defers('claude'), true)
  assert.equal(channel(settings).defers('codex'), false)
})

test('the brief for a CLI that does not show tools holds only the ones it has to look up', () => {
  assert.deepEqual(channel({ all: { c: 'defer' } }).list('antigravity').map((spec) => spec.name), ['c'])
  assert.deepEqual(channel({}).list('antigravity'), [])
  assert.equal(channel({}).list().length, 4)
})

async function callShared(running: number): Promise<{ isError?: boolean; text: string }> {
  const registry = new ToolRegistry().add(tool('a'))
  const server = new ToolChannel(registry, null, () => null, () => normalizeToolSettings({}), () => running)
  await server.start()
  try {
    const response = await fetch(server.url('antigravity', 'shared'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'a', arguments: {} } })
    })
    const result = (await response.json() as { result: { isError?: boolean; content: Array<{ text: string }> } }).result
    return { isError: result.isError, text: result.content[0]!.text }
  } finally { server.stop() }
}

test('a call on a shared URL fails clearly while two turns of the provider run, and works with one', async () => {
  const ambiguous = await callShared(2)
  assert.equal(ambiguous.isError, true)
  assert.match(ambiguous.text, /more than one chat/)
  const single = await callShared(1)
  assert.equal(single.isError, undefined)
  assert.equal(single.text, 'ok')
})
