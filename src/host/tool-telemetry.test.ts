import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ToolLedger } from './tool-ledger.ts'
import { buildToolTelemetryDigest, definitionBytes, formatToolTelemetryMarkdown, readStatsEpoch, resetToolTelemetry, writeStatsEpoch } from './tool-telemetry.ts'
import { failureResult, textResult, type Tool } from './tools/registry.ts'

const tool: Tool = { name: 'probe', description: 'Probe tool.', inputSchema: { type: 'object', properties: {} }, run: () => textResult('') }
const browser: Tool = { name: 'browser_read', description: 'x'.repeat(4000), inputSchema: { type: 'object', properties: { url: { type: 'string' } } }, run: () => textResult('') }

test('reset clears the ledger and starts a new stats period', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rocket-telemetry-'))
  const ledger = new ToolLedger(join(dir, 'tool-calls.db'), 'build', () => ({ model: null, turnId: null }), () => 1_000)
  try {
    const id = ledger.start('probe', tool, {}, { provider: 'claude', chatId: 'c1' })
    ledger.finish(id, failureResult('INVALID_ARGUMENT', 'bad arg'))
    assert.equal(ledger.statsSince(0).totalCalls, 1)
    const reset = resetToolTelemetry(dir, ledger)
    assert.ok(reset.resetAt >= 1_000)
    assert.equal(readStatsEpoch(dir), reset.resetAt)
    assert.equal(ledger.statsSince(0).totalCalls, 0)
    assert.equal(ledger.statsSince(reset.resetAt).totalCalls, 0)
  } finally {
    ledger.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('digest highlights unused and low-use tools', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rocket-telemetry-'))
  let at = 5_000
  const ledger = new ToolLedger(join(dir, 'tool-calls.db'), 'build', () => ({ model: null, turnId: null }), () => at++)
  try {
    writeStatsEpoch(dir, 0)
    const once = ledger.start('probe', tool, {}, { provider: 'claude', chatId: 'c1' })
    ledger.finish(once, { isError: false, content: [{ type: 'text', text: 'ok' }] })
    const digest = buildToolTelemetryDigest(ledger, [tool, browser], 0)
    assert.deepEqual(digest.unusedTools, ['browser_read'])
    assert.deepEqual(digest.lowUseTools, ['probe'])
    const md = formatToolTelemetryMarkdown({ available: true, digest, path: ledger.path })
    assert.match(md, /browser_read/)
    assert.match(md, /Never called/)
  } finally {
    ledger.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the definition total counts each whole tool definition, or the size a saved manifest gives', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rocket-telemetry-'))
  const ledger = new ToolLedger(join(dir, 'tool-calls.db'), 'build', () => ({ model: null, turnId: null }))
  try {
    const whole = definitionBytes(browser)
    assert.ok(whole > Buffer.byteLength(browser.description))
    assert.equal(buildToolTelemetryDigest(ledger, [browser], 0).registeredSchemaKiB, Math.round(whole / 1024 * 10) / 10)
    assert.equal(buildToolTelemetryDigest(ledger, [{ ...tool, definitionBytes: 2048 }], 0).registeredSchemaKiB, 2)
  } finally {
    ledger.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('digest and Markdown preserve measurement coverage and conservative recovery evidence', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rocket-telemetry-'))
  const ledger = new ToolLedger(join(dir, 'calls.db'), 'build', () => ({ model: null, turnId: 'turn' }))
  try {
    const context = { provider: 'claude' as const, chatId: 'chat' }
    const failure = ledger.start('probe', tool, {}, context)
    ledger.finish(failure, failureResult('STALE', 'Missing target | retry.'))
    const success = ledger.start('probe', tool, {}, context)
    ledger.finish(success, textResult('x'.repeat(20_000)))
    const digest = buildToolTelemetryDigest(ledger, [tool], 0)
    assert.equal(digest.tools[0].output?.measuredCalls, 2)
    assert.equal(digest.tools[0].output?.maxTextBytes, 20_000)
    assert.equal(digest.failures[0].recovery?.sameInputSuccess, 1)
    const md = formatToolTelemetryMarkdown({ available: true, digest })
    assert.match(md, /Returned content/)
    assert.match(md, /2\/2/)
    assert.match(md, /19\.5/)
    assert.match(md, /Same-input success/)
    assert.match(md, /not confirmed task recovery/)
  } finally { ledger.close(); rmSync(dir, { recursive: true, force: true }) }
})
