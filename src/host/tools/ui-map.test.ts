import assert from 'node:assert/strict'
import test from 'node:test'
import type { UiWhere } from '../../shared/types.ts'
import { describeWhere, whereForChat } from './ui-map.ts'

const where = (patch: Partial<UiWhere> = {}): UiWhere => ({
  place: 'chat',
  panes: [
    { index: 0, chatId: 'a', title: 'first chat', provider: 'claude', focused: true, running: false, orchestrate: false, effort: null, column: 'main' },
    { index: 1, chatId: 'b', title: 'second chat', provider: 'codex', focused: false, running: true, orchestrate: false, effort: null, column: 'east' }
  ],
  focused: 0, side: 'chat', artifact: null, library: null, dialogs: [], ...patch
})

test('the where line names the asking chat’s pane, the other panes and the side panel', () => {
  const own = whereForChat(where(), 'b')
  assert.equal(own.yourPane, 1)
  const line = describeWhere(own)
  assert.ok(line.includes('2 chat panes'))
  assert.ok(line.includes('this chat is pane 1 (ui.pane(1))'))
  assert.ok(line.includes('pane 0: first chat'))
  assert.ok(line.includes('east column'))
  assert.ok(line.includes('this chat is pane 1 (ui.pane(1)), east column'))
  assert.ok(line.includes('no side panel'))
  assert.equal(whereForChat(where(), 'zzz').yourPane, null)
  assert.ok(describeWhere(whereForChat(where(), null)).includes('this chat is not on screen'))
  const fresh = where({ panes: [{ index: 0, chatId: null, title: 'New chat', provider: 'claude', focused: true, running: false, orchestrate: false, effort: null, column: 'main' }] })
  assert.equal(whereForChat(fresh, 'new').yourPane, null)
  assert.equal(whereForChat(fresh, 'new', true).yourPane, 0)
  const library = describeWhere(whereForChat(where({ place: 'library', side: 'library', library: { filters: { kind: 'pdf' }, view: 'grid', shown: 3, total: 22 } }), 'a'))
  assert.ok(library.includes('the library is open beside the chat (grid, 3 of 22 files, filtered by kind pdf)'))
})
