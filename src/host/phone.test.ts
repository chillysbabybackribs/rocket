import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { PhoneBridge, phoneConfig, finalPhoneReply, phoneAttachments, splitPhoneReply } from './phone.ts'
import { voiceMessages, type PhoneMessage, type PhoneOutgoing } from './phone-voice.ts'
import type { PhoneConfig, Turn, Item } from '../shared/types.ts'

const config: PhoneConfig = { phone: '+15551234567', voiceUrl: 'https://voice.google.com/u/0/messages', chatId: 'phone-chat', provider: 'codex', model: null }
const msg = (id: string, incoming = true): PhoneMessage => ({ id, at: Date.now() + 100, text: id, incoming })

function harness(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'rocket-phone-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  let messages = [msg('old')]
  let busy = false
  let failure = false
  const sent: string[] = []
  const replies: string[] = []
  const file = join(dir, 'phone.json')
  const deps = { exists: () => true, read: async () => { if (failure) throw new Error('Offline. Reconnect.'); return messages }, reply: async (_config: PhoneConfig, outgoing: PhoneOutgoing, _active: () => boolean) => { replies.push(outgoing.file ? `image ${outgoing.file}` : outgoing.text) }, busy: () => busy,
    folder: () => dir,
    send: (_id: string, _config: PhoneConfig, message: PhoneMessage) => { sent.push(message.id) }, report: () => {} }
  return { dir, file, deps, sent, replies, messages: (value: PhoneMessage[]) => { messages = value }, busy: (value: boolean) => { busy = value }, failure: (value: boolean) => { failure = value } }
}

test('baselines history, ignores outgoing, queues while busy, deduplicates and resumes after restart', async t => {
  const h = harness(t)
  let bridge = new PhoneBridge(h.file, h.deps)
  await bridge.enable(config)
  await bridge.tick()
  assert.deepEqual(h.sent, [])
  h.messages([msg('old'), msg('reply', false), msg('a'), msg('b')])
  h.busy(true)
  await bridge.tick()
  assert.equal(bridge.status().pending, 2)
  bridge.shutdown()
  bridge = new PhoneBridge(h.file, h.deps)
  h.busy(false)
  await bridge.tick()
  await bridge.tick()
  await bridge.tick()
  assert.deepEqual(h.sent, ['a', 'b'])
  bridge.disable()
  h.messages([msg('old'), msg('reply', false), msg('a'), msg('b'), msg('off')])
  await bridge.tick()
  assert.deepEqual(h.sent, ['a', 'b'])
  await bridge.enable(config)
  await bridge.tick()
  assert.deepEqual(h.sent, ['a', 'b'], 'texts received while off are baselined')
})

test('a cancelled read cannot dispatch and temporary read failures preserve pending work', async t => {
  const h = harness(t)
  const bridge = new PhoneBridge(h.file, h.deps)
  await bridge.enable(config)
  h.failure(true)
  await bridge.tick()
  assert.match(bridge.status().error!, /Offline/)
  h.failure(false)
  h.messages([msg('old'), msg('new')])
  const original = h.deps.read
  let release!: () => void
  h.deps.read = async () => { await new Promise<void>(resolve => { release = resolve }); return original() }
  const checking = bridge.tick()
  bridge.disable()
  release()
  await checking
  assert.deepEqual(h.sent, [])
})

test('a gap pauses delivery instead of silently skipping older messages', async t => {
  const h = harness(t)
  const bridge = new PhoneBridge(h.file, h.deps)
  await bridge.enable(config)
  h.messages([msg('new')])
  await bridge.tick()
  assert.match(bridge.status().error!, /recent window/)
  assert.deepEqual(h.sent, [])
})

test('an ambiguous dispatch is not repeated after a crash or explicit re-enable', async t => {
  const h = harness(t)
  const bridge = new PhoneBridge(h.file, h.deps)
  await bridge.enable(config)
  h.messages([msg('old'), msg('new')])
  h.deps.send = () => { throw new Error('Dispatch interrupted. Review the connected chat.') }
  await bridge.tick()
  assert.equal(bridge.status().enabled, false)
  const restored = new PhoneBridge(h.file, h.deps)
  assert.equal(restored.status().enabled, false)
  assert.equal(restored.status().pending, 0)
  assert.match(restored.status().error!, /Review the connected chat/)
  await bridge.enable(config)
  assert.equal(bridge.status().pending, 0)
})

test('corrupt state fails closed and invalid configuration is rejected', async t => {
  const h = harness(t)
  writeFileSync(h.file, '{')
  const bridge = new PhoneBridge(h.file, h.deps)
  assert.equal(bridge.status().enabled, false)
  assert.match(bridge.status().error!, /could not be restored/)
  assert.throws(() => phoneConfig({ ...config, phone: '555' }), /country code/)
  assert.throws(() => phoneConfig({ ...config, voiceUrl: 'https://example.com/u/0/' }), /Google Voice/)
  assert.equal(phoneConfig({ ...config, phone: '+1 (555) 123-4567' }).phone, config.phone)
  await bridge.enable(config)
  assert.equal(JSON.parse(readFileSync(h.file, 'utf8')).enabled, true)
})

test('Voice decoder checks thread and sender, preserves repeated texts with distinct ids and rejects unknown direction', () => {
  const row = (id: string, direction: number, phone = config.phone): unknown[] => {
    const value: unknown[] = Array(30).fill(null)
    value[0] = id; value[1] = 100; value[4] = direction; value[9] = 'Hello'; value[15] = phone; value[29] = `t.${phone}`
    return value
  }
  const body = (rows: unknown[]) => [[[`t.${config.phone}`, 1, rows]]]
  assert.deepEqual(voiceMessages(body([row('a', 10), row('b', 10), row('c', 11)]), config.phone).map(m => [m.id, m.incoming]), [['a', true], ['b', true], ['c', false]])
  assert.throws(() => voiceMessages(body([row('a', 12)]), config.phone), /format/)
  assert.throws(() => voiceMessages(body([row('a', 10, '+15557654321')]), config.phone), /format/)
  assert.throws(() => voiceMessages([[]], config.phone), /recent/)
  // Pictures travel as attachment ids; their words stay the message, other media are named.
  const media = (id: string, text: string | null, items: Array<[string, string]>) => {
    const value = row(id, 10); value[9] = text; value[14] = ['', '', items.map(([mime, key]) => [mime, key, 1])]
    return value
  }
  const parsed = voiceMessages(body([
    media('pic', 'Look at this', [['image/jpeg', 'pic-1']]),
    media('bare', 'MMS Received', [['image/png', 'bare-1'], ['image/gif', 'bare-2']]),
    media('clip', null, [['video/mp4', 'clip-1']]),
    media('mixed', 'Both', [['image/jpeg', 'mixed-1'], ['text/x-vcard', 'mixed-2']])
  ]), config.phone)
  assert.deepEqual(parsed.map(m => [m.id, m.text, m.images ?? []]), [
    ['bare', '', ['bare-1', 'bare-2']],
    ['clip', '[Your phone also sent video/mp4, which Rocket cannot read.]', []],
    ['mixed', 'Both\n\n[Your phone also sent text/x-vcard, which Rocket cannot read.]', ['mixed-1']],
    ['pic', 'Look at this', ['pic-1']]
  ])
})


test('a deleted chat cannot be enabled and switching chats does not carry pending texts', async t => {
  const h = harness(t)
  const bridge = new PhoneBridge(h.file, h.deps)
  await bridge.enable(config)
  h.busy(true)
  h.messages([msg('old'), msg('pending')])
  await bridge.tick()
  bridge.disable()
  h.deps.exists = () => false
  await assert.rejects(bridge.enable(config), /no longer exists/)
  h.deps.exists = () => true
  await bridge.enable({ ...config, chatId: 'other-chat' })
  assert.equal(bridge.status().chatId, 'other-chat')
  assert.equal(bridge.status().pending, 0)
})

const turn = (id: string, status: Turn['status'], chatId = config.chatId) => ({ id, status, chatId }) as Turn
const answer = (text: string): Item => ({ type: 'assistant', id: 'answer', turnId: 't', text, streaming: false })

test('only newly started connected turns forward final answers, once, including desktop turns', async t => {
  const h = harness(t)
  const bridge = new PhoneBridge(h.file, h.deps)
  await bridge.enable(config)
  bridge.observe(turn('old', 'completed'), [answer('Old answer')])
  bridge.observe(turn('other', 'running', 'other'))
  bridge.observe(turn('other', 'completed', 'other'), [answer('Other chat')])
  bridge.observe(turn('desktop', 'running'))
  bridge.observe(turn('desktop', 'completed'), [answer('Final reply')])
  bridge.observe(turn('desktop', 'completed'), [answer('Final reply')])
  await bridge.tick()
  await bridge.tick()
  assert.deepEqual(h.replies, ['Final reply'])
  bridge.observe(turn('stopped', 'running'))
  bridge.observe(turn('stopped', 'interrupted'), [answer('Partial')])
  await bridge.tick()
  assert.deepEqual(h.replies, ['Final reply'])
})

test('switching off discards unsent replies; uncertain delivery pauses and cannot be replayed after restart', async t => {
  const h = harness(t)
  const bridge = new PhoneBridge(h.file, h.deps)
  await bridge.enable(config)
  bridge.observe(turn('a', 'running'))
  bridge.observe(turn('a', 'completed'), [answer('No send')])
  bridge.disable()
  await bridge.tick()
  assert.deepEqual(h.replies, [])
  await bridge.enable(config)
  bridge.observe(turn('b', 'running'))
  bridge.observe(turn('b', 'completed'), [answer('Uncertain')])
  h.deps.reply = async () => { throw new Error('Delivery uncertain. Check Voice.') }
  await bridge.tick()
  assert.equal(bridge.status().enabled, false)
  const restored = new PhoneBridge(h.file, h.deps)
  assert.equal(restored.status().enabled, false)
  assert.match(restored.status().error!, /uncertain reply/)
  await restored.enable(config)
  await restored.tick()
  assert.deepEqual(h.replies, [])
})

test('reply extraction omits reasoning, progress before tools, and unfinished text; splitting loses no Unicode', () => {
  const tool = { type: 'tool' } as Item
  assert.equal(finalPhoneReply([answer('Checking...'), tool, answer('Finished.')]), 'Finished.')
  assert.equal(finalPhoneReply([answer('Checking...'), tool]), '')
  assert.equal(finalPhoneReply([{ ...answer('Streaming'), streaming: true } as Item]), '')
  const long = '🚀 A long answer\n'.repeat(500)
  const parts = splitPhoneReply(long)
  assert.equal(parts.join(''), long)
  assert.ok(parts.every(part => Array.from(part).length <= 900))
})

test('model selection updates without replacing the connected chat or its queue', async t => {
  const h = harness(t)
  const bridge = new PhoneBridge(h.file, h.deps)
  await bridge.enable(config)
  bridge.selection({ chatId: config.chatId, provider: 'claude', model: 'chosen-live-id', orchestrate: true })
  assert.equal(bridge.status().config?.provider, 'claude')
  assert.equal(bridge.status().config?.model, 'chosen-live-id')
  assert.equal(bridge.status().chatId, config.chatId)
  assert.match(bridge.context(config.chatId)!, /automatically forwards/)
  bridge.disable()
  assert.match(bridge.context(config.chatId)!, /off/)
})

test('legacy setup migrates without losing phone details or replaying pending work', async t => {
  const h = harness(t)
  const { chatId, ...legacyConfig } = config
  writeFileSync(h.file, JSON.stringify({
    enabled: true, config: { ...legacyConfig, cwd: '/old/workspace' }, chatId,
    since: 1, anchor: 'old', seen: ['old'], pending: [msg('pending')], dispatching: 'pending'
  }))
  const bridge = new PhoneBridge(h.file, h.deps)
  assert.deepEqual(bridge.status().config, config)
  assert.equal(bridge.status().enabled, false)
  assert.equal(bridge.status().error, null)
  assert.equal(bridge.status().pending, 0)
  await bridge.tick()
  assert.deepEqual(h.sent, [])
  assert.deepEqual(h.replies, [])
  const saved = JSON.parse(readFileSync(h.file, 'utf8'))
  assert.equal(saved.version, 2)
  assert.equal(saved.dispatching, null)
  assert.deepEqual(new PhoneBridge(h.file, h.deps).status(), bridge.status())
  await bridge.enable({ ...config, chatId: 'chosen-existing-chat' })
  assert.equal(bridge.status().chatId, 'chosen-existing-chat')
})

test('unknown state versions are not migrated or overwritten', t => {
  const h = harness(t)
  const saved = JSON.stringify({ version: 99, enabled: false, config, chatId: config.chatId,
    since: 1, anchor: null, seen: [], pending: [], dispatching: null })
  writeFileSync(h.file, saved)
  assert.match(new PhoneBridge(h.file, h.deps).status().error!, /could not be restored/)
  assert.equal(readFileSync(h.file, 'utf8'), saved)
})

test('linked local images leave the text and follow it as picture messages', async t => {
  const h = harness(t)
  writeFileSync(join(h.dir, 'shot.png'), 'png')
  mkdirSync(join(h.dir, 'out'))
  writeFileSync(join(h.dir, 'out', 'two photo.JPG'), 'jpg')
  writeFileSync(join(h.dir, 'notes.pdf'), 'pdf')
  const parsed = phoneAttachments([
    'Here is the app:', '', `![Rocket](${join(h.dir, 'shot.png')})`, '',
    'And [the second](<out/two photo.JPG>), plus [again](file://' + join(h.dir, 'shot.png') + ').',
    '[Notes](notes.pdf) and ![gone](/nowhere/missing.png) and [site](https://example.com/a.png)'
  ].join('\n'), h.dir)
  assert.deepEqual(parsed.files, [join(h.dir, 'shot.png'), join(h.dir, 'out', 'two photo.JPG')])
  assert.equal(parsed.text, 'Here is the app:\n\nAnd the second, plus again.\n[Notes](notes.pdf) and ![gone](/nowhere/missing.png) and [site](https://example.com/a.png)')
  assert.deepEqual(phoneAttachments(`![](${join(h.dir, 'shot.png')})`, null), { text: '', files: [join(h.dir, 'shot.png')] })
  assert.deepEqual(phoneAttachments('![x](shot.png)', null).files, [], 'a relative link needs the chat folder')

  const bridge = new PhoneBridge(h.file, h.deps)
  await bridge.enable(config)
  const turn = (id: string, status: Turn['status']): Turn => ({ id, chatId: config.chatId, status } as Turn)
  bridge.observe(turn('shot', 'running'))
  bridge.observe(turn('shot', 'completed'), [{ type: 'assistant', id: 'a', turnId: 'shot', text: 'Done.\n\n![Rocket](shot.png)', streaming: false } as Item])
  for (let i = 0; i < 3; i++) await bridge.tick()
  assert.deepEqual(h.replies, ['Done.', `image ${join(h.dir, 'shot.png')}`])
  assert.match(bridge.context(config.chatId)!, /PNG, JPEG, GIF or BMP image/)
})
