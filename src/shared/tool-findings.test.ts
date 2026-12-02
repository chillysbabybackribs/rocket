import assert from 'node:assert/strict'
import { test } from 'node:test'
import { approxTokens, findings } from './tool-findings.ts'
import type { ToolUsagePanel } from './types.ts'

const tool = (name: string, calls: number, failures: number, bytes: number) => ({
  name, calls, successes: calls - failures, failures, interrupted: 0, running: 0,
  failRate: calls ? failures / calls : null, descriptionBytes: bytes, descriptionKiB: bytes / 1024, lastCallAt: null, operations: []
})

function panel(): ToolUsagePanel {
  return {
    available: true,
    registeredTools: [
      { name: 'browser_read', descriptionBytes: 3000, definitionBytes: 3000, version: 1 }, { name: 'web_read', descriptionBytes: 1000, definitionBytes: 1000, version: 1 },
      { name: 'orchestrator', descriptionBytes: 3000, definitionBytes: 3000, version: 1 }, { name: 'generate_image', descriptionBytes: 300, definitionBytes: 300, version: 1 }
    ],
    digest: {
      periodSince: 0, periodLabel: 'all', totalCalls: 106, registeredToolCount: 4, registeredSchemaKiB: 7,
      unusedTools: ['generate_image', 'orchestrator'], lowUseTools: ['web_read'],
      tools: [tool('browser_read', 100, 30, 3000), tool('web_read', 2, 0, 1000), tool('orchestrator', 4, 4, 500)],
      failures: [{ tool: 'browser_read', code: 'x', message: 'Element not found', count: 20, examples: [] }, { tool: 'browser_read', code: 'y', message: 'Timed out', count: 10, examples: [] }]
    }
  }
}

test('a tool that fails often is a finding, but only once it has been called enough to mean something', () => {
  const found = findings(panel()).filter((finding) => finding.kind === 'failing')
  assert.equal(found.length, 1)
  assert.deepEqual(found[0]!.tools, ['browser_read'])
  assert.equal(found[0]!.title, 'fails 30% of the time')
  assert.match(found[0]!.detail, /30 of 100 calls failed, most often “Element not found” \(20×\)/)
})

test('unused tools are totalled by prompt cost, largest first', () => {
  const unused = findings(panel()).find((finding) => finding.kind === 'unused')!
  assert.deepEqual(unused.tools, ['orchestrator', 'generate_image'])
  assert.equal(unused.title, '2 tools were not called in this period, 3.2 KiB of definitions')
})

test('there is nothing to say without a digest, and a quiet ledger gives no findings', () => {
  assert.deepEqual(findings({ available: false }), [])
  const quiet = panel()
  quiet.digest = { ...quiet.digest!, unusedTools: [], lowUseTools: [], tools: [tool('web_read', 50, 1, 1000)], failures: [] }
  assert.deepEqual(findings(quiet), [])
})

test('a prompt\'s cost is told in tokens to the nearest hundred', () => {
  assert.equal(approxTokens(24.9), 6400)
})


test('large output suggestions require measured results and do not claim token savings', () => {
  const data = panel()
  data.digest!.tools[0] = { ...data.digest!.tools[0]!, output: { measuredCalls: 3, textBytes: 60_000, maxTextBytes: 20_000, imageCount: 0, durationMs: 30 } }
  const note = findings(data).find(f => f.kind === 'output')!
  assert.match(note.detail, /across 3 measured calls/)
  assert.match(note.detail, /does not prove waste/)
  data.digest!.tools[0].output!.measuredCalls = 2
  assert.equal(findings(data).some(f => f.kind === 'output'), false)
})
