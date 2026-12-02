import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { SPILL_AT, ToolRegistry, textResult } from './registry.ts'

const context = { provider: 'claude' as const, chatId: 'chat-1' }

test('a long result is saved whole, and the model gets its head, an outline and the path', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rocket-spill-'))
  try {
    const body = Array.from({ length: 2_000 }, (_, index) => index % 400 === 0 ? `## Part ${index / 400}` : `line ${index} ${'x'.repeat(20)}`).join('\n')
    assert.ok(body.length > SPILL_AT)
    const registry = new ToolRegistry(undefined, undefined, dir).add({
      name: 'long', description: '', inputSchema: {},
      run: () => ({ content: [{ type: 'text', text: body }, { type: 'image', data: 'AAAA', mimeType: 'image/png' }, { type: 'text', text: 'short' }] })
    })
    const result = await registry.call('long', {}, context)
    const text = (result.content[0] as { text: string }).text
    assert.ok(text.length < 6_000, `the model reads ${text.length} characters, not ${body.length}`)
    assert.ok(text.startsWith('## Part 0\nline 1 '))
    assert.match(text, /Nothing was cut/)
    const path = text.match(/saved at (\S+\.txt)\./)![1]!
    assert.ok(path.startsWith(join(dir, 'chat-1')))
    assert.equal(readFileSync(path, 'utf8'), body, 'the saved file is the whole result')
    assert.match(text, /\n1601: ## Part 4/, 'later headings are listed with their line numbers')
    assert.deepEqual(result.content.slice(1), [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }, { type: 'text', text: 'short' }])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a short result, or a registry without a results folder, passes through unchanged', async () => {
  const long = 'y'.repeat(SPILL_AT + 1)
  const tool = (text: string) => ({ name: 't', description: '', inputSchema: {}, run: () => textResult(text) })
  assert.equal((await new ToolRegistry(undefined, undefined, '/nonexistent').add(tool('hi')).call('t', {}, context)).content[0]!.type === 'text', true)
  const whole = await new ToolRegistry().add(tool(long)).call('t', {}, context)
  assert.equal((whole.content[0] as { text: string }).text, long)
})
