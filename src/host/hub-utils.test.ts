import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Item } from '../shared/types.ts'
import { timedTool } from './hub-utils.ts'

type Tool = Extract<Item, { type: 'tool' }>

const call = (status: Tool['status']): Tool => ({
  type: 'tool', id: 'call-1', turnId: 'turn-1', kind: 'command', label: 'npm test', status, output: ''
})

test('a tool call is stamped with its start the first time the host sees it', () => {
  const running = timedTool(undefined, call('running'), 1_000)
  assert.equal(running.type === 'tool' && running.startedAt, 1_000)
  assert.equal(running.type === 'tool' && running.endedAt, undefined)
})

test('the finish is stamped when the call first reports done, and a repeat does not move it', () => {
  const started = timedTool(undefined, call('running'), 1_000)
  const done = timedTool(started, call('done'), 5_000)
  assert.equal(done.type === 'tool' && done.startedAt, 1_000)
  assert.equal(done.type === 'tool' && done.endedAt, 5_000)
  const again = timedTool(done, call('done'), 9_000)
  assert.equal(again.type === 'tool' && again.endedAt, 5_000)
  assert.equal(again.type === 'tool' && again.startedAt, 1_000)
})

test('a call that arrives already finished is stamped with start and finish at the same moment', () => {
  const done = timedTool(undefined, call('failed'), 2_000)
  assert.equal(done.type === 'tool' && done.startedAt, 2_000)
  assert.equal(done.type === 'tool' && done.endedAt, 2_000)
})
