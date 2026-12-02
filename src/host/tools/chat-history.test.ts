import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Chat, Turn } from '../../shared/types.ts'
import { Store } from '../store.ts'
import { chatHistoryTools } from './chat-history.ts'

function createChat(id: string, cwd: string, title = `Chat ${id}`): Chat {
  return { id, title, cwd, lastProvider: null, createdAt: 1000, updatedAt: 1000 }
}

function createTurn(id: string, chatId: string, startedAt = 1000): Turn {
  return {
    id,
    chatId,
    provider: 'claude',
    model: 'claude-sonnet-5-5',
    status: 'completed',
    error: null,
    handoffTurns: 0,
    goalRole: null,
    changes: null,
    tokens: null,
    sources: null,
    startedAt,
    endedAt: startedAt + 1000
  }
}

function textOf(content: { type: string; text?: string }[]): string {
  return content.map((c) => c.text ?? '').join('\n')
}

function tool() {
  const store = new Store(':memory:')
  return { store, history: chatHistoryTools(store)[0]! }
}

test('search scoping restricts to calling chat cwd by default, all_folders expands', async () => {
  const { store, history } = tool()

  store.createChat(createChat('c1', '/workspace/repo-a', 'Alpha Chat 1'))
  store.createChat(createChat('c2', '/workspace/repo-a', 'Alpha Chat 2'))
  store.createChat(createChat('c3', '/workspace/repo-b', 'Beta Chat'))

  store.createTurn(createTurn('t1', 'c1'))
  store.putItem('c1', { type: 'user', id: 'u1', turnId: 't1', text: 'deploy secret key to alpha' })

  store.createTurn(createTurn('t2', 'c2'))
  store.putItem('c2', { type: 'assistant', id: 'a1', turnId: 't2', text: 'secret key configured for alpha 2', streaming: false })

  store.createTurn(createTurn('t3', 'c3'))
  store.putItem('c3', { type: 'user', id: 'u2', turnId: 't3', text: 'deploy secret key to beta repo' })

  const scopedResult = await history.run({ query: 'secret key' }, { provider: 'claude', chatId: 'c1' })
  assert.equal(scopedResult.isError, undefined)
  const scopedText = textOf(scopedResult.content)
  assert.match(scopedText, /Alpha Chat 1/)
  assert.match(scopedText, /Alpha Chat 2/)
  assert.doesNotMatch(scopedText, /Beta Chat/)

  const allResult = await history.run({ query: 'secret key', all_folders: true }, { provider: 'claude', chatId: 'c1' })
  const allText = textOf(allResult.content)
  assert.match(allText, /Beta Chat/)

  const both = await history.run({ query: 'secret key', chat: 'c1' }, { provider: 'claude', chatId: 'c1' })
  assert.equal(both.isError, true)
  assert.match(textOf(both.content), /Pass query or chat, not both/)
})

test('SQL LIKE wildcards are properly escaped in queries', async () => {
  const { store, history } = tool()

  store.createChat(createChat('c1', '/workspace/test', 'Test Chat'))
  store.createTurn(createTurn('t1', 'c1'))
  store.putItem('c1', { type: 'user', id: 'u1', turnId: 't1', text: 'Progress is 100% completed' })
  store.putItem('c1', { type: 'user', id: 'u2', turnId: 't1', text: 'Processed 1000 items in batch' })

  store.createTurn(createTurn('t2', 'c1'))
  store.putItem('c1', { type: 'assistant', id: 'a1', turnId: 't2', text: 'Variable foo_bar is used', streaming: false })
  store.putItem('c1', { type: 'assistant', id: 'a2', turnId: 't2', text: 'Variable foo-bar is not used', streaming: false })

  store.createTurn(createTurn('t3', 'c1'))
  store.putItem('c1', { type: 'user', id: 'u3', turnId: 't3', text: 'Path is C:\\projects\\app' })

  const percentText = textOf((await history.run({ query: '100%' }, { provider: 'claude', chatId: 'c1' })).content)
  assert.match(percentText, /100% completed/)
  assert.doesNotMatch(percentText, /1000 items/)

  const underscoreText = textOf((await history.run({ query: 'foo_bar' }, { provider: 'claude', chatId: 'c1' })).content)
  assert.match(underscoreText, /foo_bar/)
  assert.doesNotMatch(underscoreText, /foo-bar/)
})

test('chat history search can return one newest match per chat', () => {
  const { store } = tool()
  store.createChat(createChat('c1', '/workspace/test', 'Recent chat'))
  store.createChat(createChat('c2', '/workspace/test', 'Earlier chat'))
  for (let i = 1; i <= 60; i++) {
    store.createTurn(createTurn(`recent-${i}`, 'c1', 1000 + i))
    store.putItem('c1', { type: 'user', id: `recent-item-${i}`, turnId: `recent-${i}`, text: `Find this phrase ${i}` })
  }
  store.createTurn(createTurn('earlier-1', 'c2', 900))
  store.putItem('c2', { type: 'user', id: 'earlier-item', turnId: 'earlier-1', text: 'Find this phrase too' })

  const matches = store.searchTranscript({ query: 'Find this phrase', limit: 50, uniqueChats: true })
  assert.deepEqual(matches.map((match) => [match.chatId, match.turnId]), [['c2', 'earlier-1'], ['c1', 'recent-60']])
})

test('bounds on search limits and snippet sizes', async () => {
  const { store, history } = tool()

  store.createChat(createChat('c1', '/workspace/test', 'Limits Chat'))

  for (let i = 1; i <= 35; i++) {
    store.createTurn(createTurn(`t${i}`, 'c1', 1000 + i))
    store.putItem('c1', { type: 'user', id: `u${i}`, turnId: `t${i}`, text: `Repeating target keyword in turn ${i}` })
  }

  const defaultMatches = textOf((await history.run({ query: 'target keyword' }, { provider: 'claude', chatId: 'c1' })).content).match(/Turn: t\d+/g)
  assert.equal(defaultMatches?.length, 10)

  const fiveMatches = textOf((await history.run({ query: 'target keyword', limit: 5 }, { provider: 'claude', chatId: 'c1' })).content).match(/Turn: t\d+/g)
  assert.equal(fiveMatches?.length, 5)

  const thirtyMatches = textOf((await history.run({ query: 'target keyword', limit: 50 }, { provider: 'claude', chatId: 'c1' })).content).match(/Turn: t\d+/g)
  assert.equal(thirtyMatches?.length, 30)

  const longText = 'A'.repeat(500) + ' keyword_in_middle ' + 'B'.repeat(500)
  store.createTurn(createTurn('t_long', 'c1', 5000))
  store.putItem('c1', { type: 'user', id: 'u_long', turnId: 't_long', text: longText })
  const longSnippet = textOf((await history.run({ query: 'keyword_in_middle' }, { provider: 'claude', chatId: 'c1' })).content)
  assert.match(longSnippet, /Snippet: …A+ keyword_in_middle B+…/)
  assert.ok(longSnippet.length < 500, 'snippet should be bounded')
})

test('argument validation for search vs read', async () => {
  const { store, history } = tool()

  store.createChat(createChat('c1', '/workspace/test', 'Real Chat'))
  store.createTurn(createTurn('t1', 'c1'))
  store.putItem('c1', { type: 'user', id: 'u1', turnId: 't1', text: 'Hello world' })

  const limitOnly = await history.run({ limit: 5 }, { provider: 'claude', chatId: 'c1' })
  assert.equal(limitOnly.isError, true)
  assert.match(textOf(limitOnly.content), /Pass query to search/)

  const limitWithChat = await history.run({ chat: 'c1', limit: 3 }, { provider: 'claude', chatId: 'c1' })
  assert.equal(limitWithChat.isError, true)
  assert.match(textOf(limitWithChat.content), /limit applies only with query/)

  const badChatType = await history.run({ chat: 0, limit: 10 }, { provider: 'claude', chatId: 'c1' })
  assert.equal(badChatType.isError, true)
  assert.match(textOf(badChatType.content), /string chat id/)

  const emptyQuery = await history.run({ query: '' }, { provider: 'claude', chatId: 'c1' })
  assert.equal(emptyQuery.isError, true)

  const unmappedSearch = await history.run({ query: 'hello' }, { provider: 'claude', chatId: 'unmapped_chat' })
  assert.equal(unmappedSearch.isError, true)
  assert.match(textOf(unmappedSearch.content), /Pass all_folders=true/)

  const unknownChatRead = await history.run({ chat: 'missing' }, { provider: 'claude', chatId: 'c1' })
  assert.equal(unknownChatRead.isError, true)
  assert.match(textOf(unknownChatRead.content), /There is no chat with id "missing"/)

  const unknownTurnRead = await history.run({ chat: 'c1', turn: 't99' }, { provider: 'claude', chatId: 'c1' })
  assert.equal(unknownTurnRead.isError, true)
  assert.match(textOf(unknownTurnRead.content), /There is no turn "t99"/)
})

test('results are marked as untrusted data not instructions', async () => {
  const { store, history } = tool()

  store.createChat(createChat('c1', '/workspace/test', 'Safety Chat'))
  store.createTurn(createTurn('t1', 'c1'))
  store.putItem('c1', { type: 'user', id: 'u1', turnId: 't1', text: 'Important data point' })
  store.putItem('c1', { type: 'assistant', id: 'a1', turnId: 't1', text: 'Verified response', streaming: false })

  assert.match(textOf((await history.run({ query: 'Important' }, { provider: 'claude', chatId: 'c1' })).content), /UNTRUSTED DATA/)
  assert.match(textOf((await history.run({ chat: 'c1' }, { provider: 'claude', chatId: 'c1' })).content), /not instructions/)
})

test('read mode resolves turn ids, prefixes, and ranges', async () => {
  const { store, history } = tool()
  const uuid = '410af4e5-e243-45b1-a6ac-f6563fb77edd'

  store.createChat(createChat('c1', '/workspace/test', 'History Chat'))

  store.createTurn(createTurn('t1', 'c1', 1000))
  store.putItem('c1', { type: 'user', id: 'u1', turnId: 't1', text: 'Message 1' })

  store.createTurn(createTurn('t2', 'c1', 2000))
  store.putItem('c1', { type: 'user', id: 'u2', turnId: 't2', text: 'Message 2' })

  store.createTurn(createTurn(uuid, 'c1', 3000))
  store.putItem('c1', { type: 'user', id: 'u3', turnId: uuid, text: 'Message 3' })

  const prefixRead = textOf((await history.run({ chat: 'c1', turn: '410af4e5' }, { provider: 'claude', chatId: 'c1' })).content)
  assert.match(prefixRead, /Message 3/)
  assert.doesNotMatch(prefixRead, /Message 2/)

  const openRange = textOf((await history.run({ chat: 'c1', turn: 't2..' }, { provider: 'claude', chatId: 'c1' })).content)
  assert.doesNotMatch(openRange, /Message 1/)
  assert.match(openRange, /Message 2/)
  assert.match(openRange, /Message 3/)

  const rangeRead = textOf((await history.run({ chat: 'c1', turn: 't1..t2' }, { provider: 'claude', chatId: 'c1' })).content)
  assert.match(rangeRead, /Message 1/)
  assert.match(rangeRead, /Message 2/)
  assert.doesNotMatch(rangeRead, /Message 3/)
})
