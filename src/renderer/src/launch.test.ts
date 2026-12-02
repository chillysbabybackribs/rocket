import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Item, ProviderId, Turn, TurnStatus } from '../../shared/types.ts'
import { launchStatus } from './launch.ts'

const turn = (status: TurnStatus, provider: ProviderId = 'claude'): Turn =>
  ({ id: 't', chatId: 'c', provider, model: null, status, error: null, handoffTurns: 0 } as Turn)
const question = (answer: string | null): Item =>
  ({ type: 'question', id: 't:question', turnId: 't', text: 'Which database?', options: [], recommended: 0, answer })

test('every provider in the same state shows the same status', () => {
  for (const provider of ['claude', 'codex', 'cursor', 'antigravity'] as const) {
    assert.equal(launchStatus({ running: true, last: turn('running', provider), question: undefined, unread: false }), 'working')
    assert.equal(launchStatus({ running: false, last: turn('failed', provider), question: undefined, unread: false }), 'failed')
    assert.equal(launchStatus({ running: false, last: turn('completed', provider), question: question(null), unread: false }), 'waiting')
    assert.equal(launchStatus({ running: false, last: turn('completed', provider), question: undefined, unread: true }), 'done')
  }
})

test('a question still open while the turn runs is working; once answered it is not waiting', () => {
  assert.equal(launchStatus({ running: true, last: turn('running'), question: question(null), unread: false }), 'working')
  assert.equal(launchStatus({ running: false, last: turn('completed'), question: question('SQLite'), unread: false }), 'idle')
})

test('a stopped turn, a read chat and a new chat are idle', () => {
  assert.equal(launchStatus({ running: false, last: turn('interrupted'), question: undefined, unread: false }), 'idle')
  assert.equal(launchStatus({ running: false, last: turn('completed'), question: undefined, unread: false }), 'idle')
  assert.equal(launchStatus({ running: false, last: undefined, question: undefined, unread: false }), 'idle')
})
