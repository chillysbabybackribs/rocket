import assert from 'node:assert/strict'
import test from 'node:test'
import type { AgentTab, BrowserAgentOp } from '../../shared/types.ts'
import { browserContext, browserTools, fanOut } from './browser.ts'
import { RESEARCH_GUIDE } from './research.ts'
import { verificationNotice } from '../../shared/browser-verification.ts'

test('batch verification keeps its tab, closes completed tabs, and credits only real content', async () => {
  const closed: string[] = []
  const opened: string[] = []
  let next = 0
  let verified = false
  const read = browserTools({ request: async op => {
    if (op.op === 'open') return { id: `t${++next}` }
    if (op.op === 'close') { closed.push(op.tab!); return null }
    if (op.op === 'read') {
      if (op.tab === 't1' && !verified) return verificationNotice('t1', 'https://example.org/account')
      return `# Account\nhttps://example.org/${op.tab} · tab ${op.tab}\nAccount content.`
    }
    return null
  } }, '/tmp/unused', () => null, (_, url) => opened.push(url)).find(tool => tool.name === 'browser_read')!
  const context = { provider: 'codex' as const, chatId: 'verification' }
  const blocked = await read.run({ urls: ['https://example.org/account', 'https://example.org/news'] }, context)
  assert.equal(blocked.isError, true)
  assert.match(JSON.stringify(blocked), /BROWSER_VERIFICATION_REQUIRED/)
  assert.deepEqual(closed, ['t2'])
  assert.deepEqual(opened, ['https://example.org/t2'])
  verified = true
  assert.ok(!(await read.run({ tab: 't1' }, context)).isError)
  assert.deepEqual(opened, ['https://example.org/t2', 'https://example.org/t1'])
})

const sampleTabs: AgentTab[] = [{
  id: 't1', url: 'https://example.com/doc', title: 'Doc', active: true, loading: false, agent: true, dialog: null
}]

test('browser context supplies current tabs on every turn including resumed sessions', async () => {
  let tabs = sampleTabs
  const context = browserContext({ request: async () => tabs })
  const first = await context('chat-1', 'codex', true)
  assert.match(first!, /<browser>[\s\S]*example\.com/)
  assert.match(await context('chat-1', 'codex', false), /example\.com/)
  assert.match((await context('chat-1', 'claude', true))!, /example\.com/, 'each provider session is told for itself')
  tabs = [...sampleTabs, { ...sampleTabs[0]!, id: 't2', url: 'https://example.org/', active: false }]
  assert.match((await context('chat-1', 'codex', false))!, /example\.org/)
  tabs = [{ ...sampleTabs[0]!, dialog: 'confirm: Proceed with demo?' }]
  assert.match((await context('chat-1', 'codex', false))!, /\[JS dialog: confirm: Proceed with demo/)
})

test('browser context explicitly reports no tabs, and research guidance is on web_read not browser_read', async () => {
  const context = browserContext({ request: async () => [] as AgentTab[] })
  assert.match(await context('chat-2', 'codex', true), /No browser tabs are open/)
  const tools = browserTools({ request: async () => null }, '/tmp/unused')
  const read = tools.find((tool) => tool.name === 'browser_read')!
  const webRead = tools.find((tool) => tool.name === 'web_read')!
  assert.ok(webRead.description.includes(RESEARCH_GUIDE))
  assert.ok(!read.description.includes(RESEARCH_GUIDE))
  assert.match(read.description, /prefer web_read/)
  assert.equal(tools.some((tool) => tool.name === 'browser_run'), false)
})

test('the pages a chat asks the browser for are reported with the chat, and a read of the tab as it is reports nothing', async () => {
  const opened: Array<[string | null, string]> = []
  const tools = browserTools({ request: async () => 'page text' }, '/tmp/unused', () => null, (chatId, url) => opened.push([chatId, url]))
  const read = tools.find((tool) => tool.name === 'browser_read')!
  const context = { provider: 'claude' as const, chatId: 'chat-1' }
  await read.run({ url: 'https://example.com/docs' }, context)
  await read.run({ tab: 't2' }, context)
  assert.deepEqual(opened, [['chat-1', 'https://example.com/docs']])
})

test('browser challenge and rejected navigation never earn evidence; tab-only reads do', async () => {
  const opened: string[] = []
  let body = '# Just a moment...\nhttps://example.com/ · tab t2'
  const tools = browserTools({ request: async () => body }, '/tmp/unused', () => null, (_, url) => opened.push(url))
  const read = tools.find(t => t.name === 'browser_read')!
  const context = { provider: 'codex' as const, chatId: 'challenge-test' }
  assert.equal((await read.run({ url: 'https://example.com' }, context)).isError, true)
  assert.deepEqual(opened, [])
  body = '# Research\nhash: (no hash)\nhttps://example.com/article · tab t2\n\nActual source text.'
  assert.ok(!(await read.run({ tab: 't2' }, context)).isError)
  assert.deepEqual(opened, ['https://example.com/article'])
})

test('browser_save downloads an image URL or a page target and rejects ambiguous requests', async () => {
  let received: BrowserAgentOp | null = null
  const save = browserTools({ request: async (op) => {
    received = op
    return { id: 'd1', chat: 'save-test', url: 'https://cdn.example/image.jpg', name: 'image.jpg', path: '/tmp/image.jpg', mime: 'image/jpeg', size: 1234, received: 1234, state: 'completed', startedAt: 1 }
  } }, '/tmp/unused').find(tool => tool.name === 'browser_save')!
  const context = { provider: 'codex' as const, chatId: 'save-test' }
  const result = await save.run({ url: 'https://cdn.example/image.jpg', tab: 't2' }, context)
  assert.equal(result.isError, undefined)
  assert.match(result.content[0]!.type === 'text' ? result.content[0]!.text : '', /Saved image\.jpg .* at \/tmp\/image\.jpg/)
  const captured = received as unknown as Record<string, unknown> | null
  assert.deepEqual(captured && { op: captured.op, tab: captured.tab, url: captured.url, target: captured.target, chat: captured.chat },
    { op: 'download', tab: 't2', url: 'https://cdn.example/image.jpg', target: null, chat: 'save-test' })
  const invalid = await save.run({ url: 'https://cdn.example/image.jpg', target: 'e1' }, context)
  assert.equal(invalid.isError, true)
  assert.match(JSON.stringify(invalid), /exactly one of url or target/)
})

test('network-only and controls-only inspections do not count as reading source content', async () => {
  const opened: string[] = []
  const read = browserTools({ request: async () => '# Page\nhttps://example.org/ · tab t2\nRequests and controls' }, '/tmp/unused', () => null, (_, url) => opened.push(url)).find(t => t.name === 'browser_read')!
  for (const focus of ['network', 'elements']) await read.run({ url: 'https://example.org/', focus }, { provider: 'cursor', chatId: 'c' })
  assert.deepEqual(opened, [])
})

test('urls are read side by side in background tabs, each closed, a failure kept to its own section', async () => {
  const ops: string[] = []
  let tab = 0
  let running = 0
  let peak = 0
  const read = browserTools({
    request: async (op) => {
      ops.push(op.op)
      if (op.op === 'open') { assert.equal(op.background, true); return { id: `t${++tab}` } }
      if (op.op === 'read') {
        running++
        peak = Math.max(peak, running)
        await new Promise((resolve) => setTimeout(resolve, 5))
        running--
        if (op.url!.includes('bad')) throw new Error('blocked')
        return `# Page\n${op.url} · tab ${op.tab}\n\ntext`
      }
      return null
    }
  }, '/tmp/unused').find((tool) => tool.name === 'browser_read')!
  const urls = ['https://a.com/1', 'https://bad.com/', 'https://a.com/3', 'https://a.com/4', 'https://a.com/5']
  const result = await read.run({ urls }, { provider: 'claude', chatId: 'c' })
  const text = result.content.map((part) => ('text' in part ? part.text : '')).join('')
  assert.equal(text.split('\n\n---\n\n').length, 5)
  assert.match(text, /# Unreadable: https:\/\/bad\.com\/\nblocked/)
  assert.equal(ops.filter((op) => op === 'close').length, 5)
  assert.ok(peak <= 4 && peak > 1, `ran ${peak} at once`)
})

test('fan-out keeps the items in order', async () => {
  assert.deepEqual(await fanOut([30, 10, 20], 2, async (ms) => { await new Promise((r) => setTimeout(r, ms)); return ms }), [30, 10, 20])
})


test('browser snapshot distinguishes lookup failure from closed tabs and includes selection beyond list limit', async () => {
  const failed = browserContext({ request: async () => { throw new Error('offline') } })
  assert.match(await failed('c', 'codex', false), /could not be read/)
  const tabs = Array.from({ length: 15 }, (_, i) => ({ ...sampleTabs[0]!, id: `t${i}`, active: i === 14 }))
  const context = browserContext({ request: async () => tabs })
  const snapshot = await context('c', 'claude', false)
  assert.match(snapshot, /\* t14/)
  assert.match(snapshot, /3 other tabs omitted/)
  assert.match(snapshot, /only visible.*browser panel is open/)
  tabs[14]!.active = false
  tabs[3]!.active = true
  assert.match(await context('c', 'cursor', false), /\* t3/)
})
