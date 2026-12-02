import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Delegation, orchestrateBlock, type DelegationHub } from './delegate.ts'
import { delegateTools } from './tools/delegate.ts'
import { preferredModels, workerUsageBlocked } from '../shared/orchestrate.ts'
import type { Chat, Item, ModelInfo, ProviderId, Turn, UsageSnapshot } from '../shared/types.ts'

const model = (id: string, label: string, description = ''): ModelInfo => ({ id, label, description, isDefault: false })

// The model lists as the CLIs gave them on 2026-10-19, cut down; Claude's names Haiku by alias.
const MODELS: Record<ProviderId, ModelInfo[]> = {
  cursor: [model('auto', 'Auto'), model('composer-2.5', 'Composer 2.5'), model('gpt-5.3-codex', 'Codex 5.3')],
  antigravity: [model('gemini-3.8-flash-high', 'Gemini 3.8 Flash (High)'), model('gemini-3.8-flash-medium', 'Gemini 3.8 Flash (Medium)'), model('gemini-3.8-flash-low', 'Gemini 3.8 Flash (Low)'), model('gemini-4-argon-high', 'Gemini 4 Argon (High)')],
  claude: [model('opus', 'Opus', 'Opus 5.5 · Most capable'), model('haiku', 'Haiku', 'Haiku 5.5 · Fastest')],
  codex: [model('gpt-5.6-sol', 'GPT-5.6 Sol')]
}

function fixture(options: { usage?: Partial<Record<ProviderId, number>> } = {}) {
  const chats = new Map<string, Chat>()
  const live = new Map<string, Turn>()
  const sent: Array<{ chatId: string; provider: ProviderId; model: string | null; text: string; turnId: string }> = []
  const stopped: string[] = []
  const items = new Map<string, Item>()
  const turnItems = new Map<string, Item[]>()
  let seq = 0
  const hub: DelegationHub = {
    createChat(cwd, title, parentId) {
      const chat: Chat = { id: `chat-${++seq}`, cwd, title, lastProvider: null, createdAt: 1, updatedAt: 1, ...(parentId ? { parentId } : {}) }
      chats.set(chat.id, chat)
      return chat
    },
    send(chatId, provider, model, text) {
      const turn: Turn = { id: `turn-${++seq}`, chatId, provider, model, status: 'running', error: null, handoffTurns: 0, goalRole: null, changes: null, sources: null, tokens: null, startedAt: 1, endedAt: null }
      live.set(chatId, turn)
      sent.push({ chatId, provider, model, text, turnId: turn.id })
      return turn.id
    },
    async stop(chatId) { stopped.push(chatId) },
    turnItems: (_chatId, turnId) => turnItems.get(turnId) ?? [],
    working: () => [...live.values()],
    addItem(chatId, make) {
      const turn = live.get(chatId)
      if (!turn) return null
      const item = make(turn.id)
      items.set(item.id, item)
      return turn.id
    },
    updateItem(_chatId, item) { items.set(item.id, item) },
    models: async (provider) => MODELS[provider],
    usage: async (provider): Promise<UsageSnapshot> => ({
      provider, account: null, plan: null, note: null, unavailable: null, updatedAt: 1,
      windows: [{ label: 'weekly', percent: options.usage?.[provider] ?? 10, resetsAt: null }]
    })
  }
  const owner = hub.createChat('/work', 'User chat', null)
  const delegation = new Delegation(hub, (id) => chats.get(id) ?? null, () => 1_000)
  // The orchestrating turn, as the hub would have it running.
  const ownerTurn = hub.send(owner.id, 'claude', 'opus', 'plan this')
  sent.length = 0
  const end = (chatId: string, status: Turn['status'], reply = '', edited: string[] = []) => {
    const turn = live.get(chatId)!
    live.delete(chatId)
    turnItems.set(turn.id, [
      ...edited.map((path, index): Item => ({ type: 'tool', id: `${turn.id}:edit-${index}`, turnId: turn.id, kind: 'edit', label: path, status: 'done', output: '' })),
      ...(reply ? [{ type: 'assistant', id: `${turn.id}:reply`, turnId: turn.id, text: reply, streaming: false } as Item] : [])
    ])
    delegation.turnEnded({ ...turn, status, error: status === 'failed' ? 'boom' : null, endedAt: 2 })
  }
  const workerItems = () => [...items.values()].filter((item): item is Extract<Item, { type: 'worker' }> => item.type === 'worker')
  return { hub, delegation, owner, ownerTurn, sent, stopped, end, workerItems, chats }
}

test('Composer and Gemini Flash workers ignore unrelated usage buckets', () => {
  const composer = model('composer-2.5', 'Composer 2.5')
  const flash = model('gemini-3.8-flash-medium', 'Gemini 3.8 Flash (Medium)')
  const cursorUsage: UsageSnapshot = {
    provider: 'cursor', account: null, plan: null, note: null, unavailable: null, updatedAt: 1,
    windows: [
      { label: 'Monthly included', percent: 48, resetsAt: null },
      { label: 'Monthly API', percent: 100, resetsAt: 1_762_000_000_000 }
    ]
  }
  const agUsage: UsageSnapshot = {
    provider: 'antigravity', account: null, plan: null, note: null, unavailable: null, updatedAt: 1,
    windows: [
      { label: '5-hour (Gemini)', percent: 4, resetsAt: null },
      { label: 'Weekly (Gemini)', percent: 4, resetsAt: null },
      { label: 'Weekly (Claude & GPT)', percent: 100, resetsAt: 1_761_000_000_000 },
      { label: 'Weekly (Gemini 4 Argon)', percent: 100, resetsAt: 1_761_000_000_000 }
    ]
  }
  assert.equal(workerUsageBlocked('cursor', cursorUsage, composer, [composer]), null)
  assert.equal(workerUsageBlocked('antigravity', agUsage, flash, [flash]), null)
  assert.equal(
    workerUsageBlocked('antigravity', { ...agUsage, windows: [{ label: 'Weekly (Gemini)', percent: 100, resetsAt: null }] }, flash, [flash])?.label,
    'Weekly (Gemini)'
  )
  assert.equal(workerUsageBlocked('cursor', { ...cursorUsage, windows: [{ label: 'Monthly included', percent: 100, resetsAt: null }] }, composer, [composer])?.label, 'Monthly included')
})

test('the preferred workers are found in the live lists, Gemini Flash at medium first and never low', () => {
  assert.deepEqual(preferredModels('cursor', MODELS.cursor).map((each) => each.id), ['composer-2.5'])
  assert.deepEqual(preferredModels('antigravity', MODELS.antigravity).map((each) => each.id), ['gemini-3.8-flash-medium', 'gemini-3.8-flash-high'])
  assert.deepEqual(preferredModels('claude', MODELS.claude).map((each) => each.id), ['haiku'])
  assert.deepEqual(preferredModels('codex', MODELS.codex), [])
})

test('a newer version of a preferred family replaces the older one without a code change', () => {
  const cursor = [model('composer-2.5', 'Composer 2.5'), model('composer-3', 'Composer 3'), model('auto', 'Auto')]
  assert.deepEqual(preferredModels('cursor', cursor).map((each) => each.id), ['composer-3'])
  const antigravity = [
    model('gemini-3.8-flash-medium', 'Gemini 3.8 Flash (Medium)'), model('gemini-3.10-flash-high', 'Gemini 3.10 Flash (High)'),
    model('gemini-3.10-flash-medium', 'Gemini 3.10 Flash (Medium)'), model('gemini-3.10-flash-low', 'Gemini 3.10 Flash (Low)'),
    model('gemini-4-flash-lite-medium', 'Gemini 4 Flash Lite (Medium)')
  ]
  assert.deepEqual(preferredModels('antigravity', antigravity).map((each) => each.id), ['gemini-3.10-flash-medium', 'gemini-3.10-flash-high'], '3.10 is newer than 3.8, and Flash Lite is not Flash')
  const claude = [model('claude-haiku-5-5-20260901', 'Haiku 5.5'), model('claude-haiku-6', 'Haiku 6'), model('opus', 'Opus', 'Opus 6 · Most capable')]
  assert.deepEqual(preferredModels('claude', claude).map((each) => each.id), ['claude-haiku-6'], 'a date in the id is not a version')
  const foldedFlash: ModelInfo[] = [{
    id: 'gemini-4-flash-xhigh',
    label: 'Gemini 4 Flash',
    description: '',
    isDefault: true,
    efforts: [{ id: 'low', description: '' }, { id: 'medium', description: '' }, { id: 'high', description: '' }, { id: 'xhigh', description: '' }],
    defaultEffort: 'xhigh'
  }]
  assert.deepEqual(preferredModels('antigravity', foldedFlash).map((each) => each.id), ['gemini-4-flash-medium', 'gemini-4-flash-high'])
})

test('delegation is refused outside a message sent with Orchestrate on', async () => {
  const { delegation, owner } = fixture()
  await assert.rejects(delegation.start(owner.id, [{ brief: 'read the README' }]), /Orchestrate on/)
})

test('an orchestrating turn is told its workers, their usage and the rules', async () => {
  const { delegation, owner, ownerTurn } = fixture({ usage: { codex: 100 } })
  const block = await delegation.begin(owner.id, ownerTurn, 'claude')
  assert.match(block, /^<orchestrate>/)
  assert.match(block, /cursor: composer-2\.5 \(Composer 2\.5, the default\)/)
  assert.match(block, /antigravity: gemini-3\.8-flash-medium .*the default\); gemini-3\.8-flash-high .* only when the assignment needs more reasoning/)
  assert.match(block, /claude: haiku .*scarce/)
  assert.match(block, /codex: gpt-5\.6-sol\. weekly 100% used\. Unavailable: Codex is at its weekly usage limit/)
  assert.doesNotMatch(block, /gemini-3\.8-flash-low \(/)
})

test('assignments go to the first free preferred worker, each in a hidden chat of its own', async () => {
  const { delegation, owner, ownerTurn, sent, workerItems, chats } = fixture()
  await delegation.begin(owner.id, ownerTurn, 'claude')
  const started = await delegation.start(owner.id, [{ brief: 'List the tools' }, { brief: 'Scan the docs' }, { brief: 'Fix the README' }])
  assert.deepEqual(started.map((each) => 'provider' in each ? `${each.provider}:${each.model}` : each.error), ['cursor:composer-2.5', 'antigravity:gemini-3.8-flash-medium', 'claude:haiku'])
  assert.deepEqual(sent.map((each) => each.model), ['composer-2.5', 'gemini-3.8-flash-medium', 'haiku'])
  // The brief is the worker's message; its rules go ahead of it, for that turn only.
  assert.equal(sent[0]!.text, 'List the tools')
  assert.match(delegation.workerContext(sent[0]!.chatId) ?? '', /^<rocket-worker>/)
  assert.equal(delegation.workerContext(owner.id), null)
  for (const each of sent) assert.equal(chats.get(each.chatId)?.parentId, owner.id)
  assert.deepEqual(workerItems().map((item) => [item.provider, item.status, item.reason]), [['cursor', 'running', null], ['antigravity', 'running', null], ['claude', 'running', null]])
  // A fourth has no free preferred worker left.
  const [refused] = await delegation.start(owner.id, [{ brief: 'One more' }])
  assert.ok(refused && 'error' in refused && /busy or unavailable/.test(refused.error))
})

test('a model outside the preferred ones needs a reason, and an unknown one is refused with the list', async () => {
  const { delegation, owner, ownerTurn, workerItems } = fixture()
  await delegation.begin(owner.id, ownerTurn, 'claude')
  const [noReason] = await delegation.start(owner.id, [{ brief: 'Hard design question', provider: 'antigravity', model: 'gemini-4-argon-high' }])
  assert.ok(noReason && 'error' in noReason && /Give a reason/.test(noReason.error))
  const [unknown] = await delegation.start(owner.id, [{ brief: 'x', provider: 'cursor', model: 'nope' }])
  assert.ok(unknown && 'error' in unknown && /does not offer "nope".*composer-2\.5/.test(unknown.error))
  const [high] = await delegation.start(owner.id, [{ brief: 'Tricky refactor plan', provider: 'antigravity', model: 'gemini-3.8-flash-high' }])
  assert.ok(high && 'provider' in high && high.model === 'gemini-3.8-flash-high', 'the higher Flash tier is still a preferred worker')
  const [argon] = await delegation.start(owner.id, [{ brief: 'Read the long spec', provider: 'cursor', model: 'gpt-5.3-codex', reason: 'Needs a long context' }])
  assert.ok(argon && 'provider' in argon)
  assert.equal(workerItems().find((item) => item.model === 'gpt-5.3-codex')?.reason, 'Needs a long context')
})

test('Antigravity is never a worker for an Antigravity orchestrator, and a provider at its limit is refused', async () => {
  const { delegation, owner, ownerTurn, hub } = fixture()
  const realUsage = hub.usage
  hub.usage = async (provider) => {
    if (provider === 'cursor') {
      return {
        provider: 'cursor', account: null, plan: null, note: null, unavailable: null, updatedAt: 1,
        windows: [{ label: 'Monthly included', percent: 100, resetsAt: null }]
      }
    }
    return realUsage(provider)
  }
  await delegation.begin(owner.id, ownerTurn, 'antigravity')
  const [ag] = await delegation.start(owner.id, [{ brief: 'x', provider: 'antigravity' }])
  assert.ok(ag && 'error' in ag && /cannot tell two chats apart/.test(ag.error))
  const [full] = await delegation.start(owner.id, [{ brief: 'x', provider: 'cursor' }])
  assert.ok(full && 'error' in full && /usage limit/.test(full.error))
  const [chosen] = await delegation.start(owner.id, [{ brief: 'x' }])
  assert.ok(chosen && 'provider' in chosen && chosen.provider === 'claude', 'skips both and picks Haiku')
})

test('a Composer worker still starts when Monthly API is full but included usage is not', async () => {
  const { delegation, owner, ownerTurn, sent, hub } = fixture()
  const realUsage = hub.usage
  hub.usage = async (provider) => {
    if (provider === 'cursor') {
      return {
        provider: 'cursor', account: null, plan: null, note: null, unavailable: null, updatedAt: 1,
        windows: [
          { label: 'Monthly included', percent: 48, resetsAt: null },
          { label: 'Monthly API', percent: 100, resetsAt: 1_762_000_000_000 }
        ]
      }
    }
    return realUsage(provider)
  }
  await delegation.begin(owner.id, ownerTurn, 'claude')
  const [started] = await delegation.start(owner.id, [{ brief: 'Scan tools', provider: 'cursor' }])
  assert.ok(started && 'provider' in started && started.model === 'composer-2.5')
  assert.equal(sent[0]?.model, 'composer-2.5')
})

test('collect returns each finished report once, with its edits, and the card settles', async () => {
  const { delegation, owner, ownerTurn, sent, end, workerItems } = fixture()
  await delegation.begin(owner.id, ownerTurn, 'claude')
  await delegation.start(owner.id, [{ brief: 'Scan' }, { brief: 'Edit' }])
  setTimeout(() => end(sent[0]!.chatId, 'completed', 'Found 3 stale names at docs/a.md:4'), 10)
  const first = await delegation.collect(owner.id, 5) as { finished: Array<{ report: string; status: string }>; running: unknown[] }
  assert.deepEqual(first.finished.map((each) => [each.status, each.report]), [['done', 'Found 3 stale names at docs/a.md:4']])
  assert.equal(first.running.length, 1)
  end(sent[1]!.chatId, 'completed', 'Edited README', ['/work/README.md'])
  const second = await delegation.collect(owner.id, 5) as { finished: Array<{ edited: string[] }>; running: unknown[] }
  assert.deepEqual(second.finished.map((each) => each.edited), [['/work/README.md']])
  assert.deepEqual(second.running, [])
  assert.deepEqual(workerItems().map((item) => item.status), ['done', 'done'])
})

test('when the orchestrating turn ends its running workers are stopped, and their cards still settle', async () => {
  const { delegation, owner, ownerTurn, sent, stopped, end, workerItems } = fixture()
  await delegation.begin(owner.id, ownerTurn, 'claude')
  await delegation.start(owner.id, [{ brief: 'Long job' }])
  end(owner.id, 'interrupted')
  assert.deepEqual(stopped, [sent[0]!.chatId])
  assert.equal(delegation.orchestrating(owner.id), false)
  end(sent[0]!.chatId, 'interrupted')
  assert.equal(workerItems()[0]!.status, 'stopped')
})

test('review records outcome on the worker card and journals when the orchestrating turn ends', async () => {
  const journal: Array<{ outcome: string | null }> = []
  const chats = new Map<string, Chat>()
  const live = new Map<string, Turn>()
  const sent: Array<{ chatId: string; provider: ProviderId; model: string | null; text: string; turnId: string }> = []
  const items = new Map<string, Item>()
  const turnItems = new Map<string, Item[]>()
  let seq = 0
  const hub: DelegationHub = {
    createChat(cwd, title, parentId) {
      const chat: Chat = { id: `chat-${++seq}`, cwd, title, lastProvider: null, createdAt: 1, updatedAt: 1, ...(parentId ? { parentId } : {}) }
      chats.set(chat.id, chat)
      return chat
    },
    send(chatId, provider, model, text) {
      const turn: Turn = { id: `turn-${++seq}`, chatId, provider, model, status: 'running', error: null, handoffTurns: 0, goalRole: null, changes: null, sources: null, tokens: null, startedAt: 1, endedAt: null }
      live.set(chatId, turn)
      sent.push({ chatId, provider, model, text, turnId: turn.id })
      return turn.id
    },
    async stop() {},
    turnItems: (_chatId, turnId) => turnItems.get(turnId) ?? [],
    working: () => [...live.values()],
    addItem(chatId, make) {
      const turn = live.get(chatId)
      if (!turn) return null
      const item = make(turn.id)
      items.set(item.id, item)
      return turn.id
    },
    updateItem(_chatId, item) { items.set(item.id, item) },
    models: async (provider) => MODELS[provider],
    usage: async (provider): Promise<UsageSnapshot> => ({ provider, account: null, plan: null, note: null, unavailable: null, updatedAt: 1, windows: [{ label: 'weekly', percent: 10, resetsAt: null }] })
  }
  const owner = hub.createChat('/work', 'User chat', null)
  const delegation = new Delegation(hub, (id) => chats.get(id) ?? null, () => 1_000, (records) => {
    for (const record of records) journal.push({ outcome: record.outcome })
  })
  const ownerTurn = hub.send(owner.id, 'claude', 'opus', 'plan')
  sent.length = 0
  await delegation.begin(owner.id, ownerTurn, 'claude')
  const [started] = await delegation.start(owner.id, [{ brief: 'Scan' }])
  assert.ok(started && 'worker' in started)
  endWorker(sent[0]!.chatId, delegation, live, turnItems)
  const reviewed = delegation.review(owner.id, started.worker, 'kept', 'Used the list')
  assert.deepEqual(reviewed, { worker: started.worker, outcome: 'kept', note: 'Used the list' })
  assert.equal([...items.values()].find((item) => item.type === 'worker')?.outcome, 'kept')
  delegation.turnEnded({ id: ownerTurn, chatId: owner.id, provider: 'claude', model: 'opus', status: 'completed', error: null, handoffTurns: 0, goalRole: null, changes: null, sources: null, tokens: null, startedAt: 1, endedAt: 2 })
  assert.deepEqual(journal, [{ outcome: 'kept' }])
})

function endWorker(chatId: string, delegation: Delegation, live: Map<string, Turn>, turnItems: Map<string, Item[]>) {
  const turn = live.get(chatId)!
  live.delete(chatId)
  turnItems.set(turn.id, [{ type: 'assistant', id: `${turn.id}:reply`, turnId: turn.id, text: 'Done.', streaming: false }])
  delegation.turnEnded({ ...turn, status: 'completed', endedAt: 2 })
}

test('the delegate tool needs a chat and passes assignments through', async () => {
  const { delegation, owner, ownerTurn, sent } = fixture()
  const [tool] = delegateTools(() => delegation)
  const anonymous = await tool!.run({ action: 'start', tasks: [{ brief: 'x' }] }, { provider: 'claude', chatId: null })
  assert.equal(anonymous.isError, true)
  await delegation.begin(owner.id, ownerTurn, 'claude')
  const result = await tool!.run({ action: 'start', tasks: [{ brief: 'Read it', provider: 'cursor' }] }, { provider: 'claude', chatId: owner.id })
  assert.equal(result.isError, undefined)
  assert.match((result.content[0] as { text: string }).text, /"provider":"cursor","model":"composer-2.5"/)
  assert.equal(sent.length, 1)
})

test('the block names a preferred worker missing from the live list instead of offering it', () => {
  const block = orchestrateBlock([{ provider: 'claude', models: [model('opus', 'Opus')], preferred: [], usage: null, blocked: null }])
  assert.match(block, /claude: Haiku is not in its live model list, so skip it\./)
})
