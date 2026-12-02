import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { antigravityUsage } from '../usage-parsers.ts'
import { foldAntigravityModels, readTranscriptTurnUsage, resolveAntigravityModel, StepTranslator, toolBrief, withoutLegacySubprocessMcpServers } from './antigravity.ts'

test('a new conversation is told each tool, its arguments and how to call it', () => {
  const brief = toolBrief('rocket', [
    {
      name: 'rocket_diagnostics',
      description: 'Read the journal.',
      inputSchema: {
        type: 'object',
        properties: {
          severity: { enum: ['info', 'warn'], description: 'The least severe entry to list.' },
          limit: { type: 'number' }
        },
        required: ['severity']
      }
    },
    { name: 'rocket_check', description: 'Run typecheck and tests.', inputSchema: { type: 'object', properties: {} } }
  ])
  assert.match(brief, /call_mcp_tool, giving ServerName "rocket"/)
  assert.match(brief, /## rocket_diagnostics\nRead the journal\.\nArguments:\n {2}- severity \("info" \| "warn", required\): The least severe entry to list\.\n {2}- limit \(number\)/)
  assert.match(brief, /## rocket_check\nRun typecheck and tests\.\nNo arguments\./)
})

test('with no tools there is nothing to tell', () => {
  assert.equal(toolBrief('rocket', []), '')
})

test('withoutLegacySubprocessMcpServers drops retired subprocess MCP entries', () => {
  const pruned = withoutLegacySubprocessMcpServers({
    rocket: { serverUrl: 'http://127.0.0.1:1/mcp/x/antigravity/shared' },
    rocket_browser: { command: 'node', args: ['browser-mcp.mjs'] },
    rocket_screen: { command: 'node', args: ['screenshot-mcp.mjs'] },
    search_16847m6: { serverUrl: 'http://127.0.0.1:1/mcp/x/search' }
  })
  assert.deepEqual(Object.keys(pruned).sort(), ['rocket', 'search_16847m6'])
})

test('a step that was only thinking carries no text and shows nothing', () => {
  // As agy 1.2.17 sends it: DONE at once, with a thinking token count and no delta.
  const translator = new StepTranslator('t')
  const out = translator.handle({
    event: 'step_update',
    step_update: { conversation_id: 'c', step_index: 1, state: 'DONE', step_type: 'agent_response', usage: { thinking_tokens: 152 } }
  })
  assert.deepEqual(out.ops, [])
  assert.equal(out.conversationId, 'c')
})

test('lazy call_mcp_tool and eager mcp_<server>_<tool> steps are classified as mcp with server · tool labels', () => {
  const translator = new StepTranslator('t')
  const lazy = translator.handle({
    event: 'step_update',
    step_update: {
      step_index: 2,
      state: 'RUNNING',
      step_type: 'tool',
      tool_name: 'call_mcp_tool',
      tool_info: {
        name: 'call_mcp_tool',
        parameters: { ServerName: 'rocket', ToolName: 'browser_read', Arguments: { tab: 't1' } }
      }
    }
  })
  assert.equal(lazy.ops.length, 1)
  assert.equal(lazy.ops[0]?.type, 'item')
  if (lazy.ops[0]?.type === 'item' && lazy.ops[0].item.type === 'tool') {
    assert.equal(lazy.ops[0].item.kind, 'mcp')
    assert.equal(lazy.ops[0].item.label, 'rocket · browser_read {"tab":"t1"}')
  } else {
    assert.fail('expected tool item')
  }

  const eager = translator.handle({
    event: 'step_update',
    step_update: {
      step_index: 3,
      state: 'RUNNING',
      step_type: 'tool',
      tool_name: 'mcp_rocket_web_read',
      tool_info: {
        name: 'mcp_rocket_web_read',
        parameters: { url: 'https://example.com' }
      }
    }
  })
  assert.equal(eager.ops.length, 1)
  if (eager.ops[0]?.type === 'item' && eager.ops[0].item.type === 'tool') {
    assert.equal(eager.ops[0].item.kind, 'mcp')
    assert.equal(eager.ops[0].item.label, 'rocket · web_read {"url":"https://example.com"}')
  } else {
    assert.fail('expected tool item')
  }
})

test("an eager step on the app's own server splits after its whole name, even one with an underscore", () => {
  const translator = new StepTranslator('t', 'rocket_check')
  const out = translator.handle({
    event: 'step_update',
    step_update: { step_index: 1, state: 'RUNNING', step_type: 'tool', tool_name: 'mcp_rocket_check_browser_read', tool_info: { name: 'mcp_rocket_check_browser_read', parameters: {} } }
  })
  const item = out.ops[0]?.type === 'item' ? out.ops[0].item : null
  assert.equal(item?.type === 'tool' ? item.label : null, 'rocket_check · browser_read')
})

test('subagent steps translate to running and completed tool items', () => {
  const translator = new StepTranslator('t')
  const started = translator.handle({
    event: 'step_update',
    step_update: {
      step_index: 4,
      state: 'RUNNING',
      step_type: 'subagent',
      subagent_info: { role: 'Codebase Researcher', type_name: 'research', conversation_id: 'sub-1' }
    }
  })
  assert.equal(started.ops.length, 1)
  if (started.ops[0]?.type === 'item' && started.ops[0].item.type === 'tool') {
    assert.equal(started.ops[0].item.status, 'running')
    assert.equal(started.ops[0].item.label, 'Subagent · Codebase Researcher')
  } else {
    assert.fail('expected subagent tool item')
  }

  const finished = translator.handle({
    event: 'step_update',
    step_update: {
      step_index: 4,
      state: 'DONE',
      step_type: 'subagent',
      subagent_info: { role: 'Codebase Researcher', output: 'Found 3 files.' }
    }
  })
  assert.equal(finished.ops.length, 1)
  if (finished.ops[0]?.type === 'item' && finished.ops[0].item.type === 'tool') {
    assert.equal(finished.ops[0].item.status, 'done')
    assert.equal(finished.ops[0].item.output, 'Found 3 files.')
  } else {
    assert.fail('expected completed subagent tool item')
  }
})

test('turn usage adds uncached input + cache_read_tokens, keeps single-step context, and subtracts prior usageBase', () => {
  const turn1 = new StepTranslator('t1')
  const stepOut = turn1.handle({
    event: 'step_update',
    step_update: {
      step_index: 1,
      state: 'DONE',
      step_type: 'agent_response',
      text_delta: 'Hello',
      usage: { input_tokens: 3_000, cache_read_tokens: 9_000, output_tokens: 40, thinking_tokens: 60 }
    }
  })
  assert.deepEqual(stepOut.tokens, {
    input: 12_000,
    cached: 9_000,
    output: 100,
    context: 12_000,
    contextWindow: null
  })

  // `result.usage` is a multi-step cumulative sum: it reports total turn spend (4_000 + 11_000 = 15_000)
  // without overwriting `context` (which stays 12_000 from the single step, or null if no step reported input).
  const finalOut = turn1.handle({
    event: 'result',
    result: {
      status: 'SUCCESS',
      response: 'Hello',
      usage: { input_tokens: 4_000, cache_read_tokens: 11_000, output_tokens: 80, thinking_tokens: 120 }
    }
  })
  assert.deepEqual(finalOut.tokens, {
    input: 15_000,
    cached: 11_000,
    output: 200,
    context: 12_000,
    contextWindow: null
  })
  assert.deepEqual(turn1.cumulativeUsage, { input: 15_000, cached: 11_000, output: 200 })

  // Turn 2 in the same conversation passes `turn1.cumulativeUsage` as `usageBase`: `result.usage`
  // reports the conversation-wide total (9_000 uncached + 31_000 cached = 40_000 input, 550 output+thinking),
  // and StepTranslator emits only turn 2's delta (25_000 input, 20_000 cached, 350 output) with context: null.
  const turn2 = new StepTranslator('t2', 'rocket', turn1.cumulativeUsage)
  const finalOut2 = turn2.handle({
    event: 'result',
    result: {
      status: 'SUCCESS',
      response: 'World',
      usage: { input_tokens: 9_000, cache_read_tokens: 31_000, output_tokens: 250, thinking_tokens: 300 }
    }
  })
  assert.deepEqual(finalOut2.tokens, {
    input: 25_000,
    cached: 20_000,
    output: 350,
    context: null,
    contextWindow: null
  })
  assert.deepEqual(turn2.cumulativeUsage, { input: 40_000, cached: 31_000, output: 550 })
})

test('readTranscriptTurnUsage sums steps after the latest USER_INPUT and sets context from the latest PLANNER_RESPONSE', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rocket-agy-transcript-'))
  try {
    const file = join(dir, 'transcript.jsonl')
    const lines = [
      JSON.stringify({ step_index: 0, type: 'USER_INPUT', status: 'DONE' }),
      JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', input_tokens: 20_000, cache_read_tokens: 80_000, output_tokens: 500 }),
      JSON.stringify({ step_index: 2, type: 'USER_INPUT', status: 'DONE' }),
      JSON.stringify({ step_index: 3, type: 'PLANNER_RESPONSE', status: 'DONE', input_tokens: 2_500, cache_read_tokens: 100_000, output_tokens: 300 }),
      JSON.stringify({ step_index: 4, type: 'GENERIC', status: 'DONE', input_tokens: null, cache_read_tokens: null, output_tokens: null }),
      JSON.stringify({ step_index: 5, type: 'PLANNER_RESPONSE', status: 'DONE', input_tokens: 3_000, cache_read_tokens: 103_000, output_tokens: 450 })
    ]
    writeFileSync(file, `${lines.join('\n')}\n`, 'utf8')
    const usage = readTranscriptTurnUsage(null, file)
    assert.deepEqual(usage, {
      input: 102_500 + 106_000,
      cached: 203_000,
      output: 750,
      context: 106_000,
      contextWindow: null
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('interleaved text steps close streaming before a tool step starts and late tool parameters update the label', () => {
  const translator = new StepTranslator('t')
  const textStart = translator.handle({
    event: 'step_update',
    step_update: { step_index: 1, state: 'RUNNING', step_type: 'agent_response', text_delta: 'Checking files...' }
  })
  assert.equal(textStart.ops.length, 1)
  assert.deepEqual(textStart.ops[0], {
    type: 'item',
    item: { type: 'assistant', id: 't:s1', turnId: 't', text: 'Checking files...', streaming: true }
  })

  // Tool starts at step 2 with empty parameters while step 1 was still streaming.
  const toolStart = translator.handle({
    event: 'step_update',
    step_update: { step_index: 2, state: 'RUNNING', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: {} } }
  })
  assert.equal(toolStart.ops.length, 2)
  assert.deepEqual(toolStart.ops[0], {
    type: 'item',
    item: { type: 'assistant', id: 't:s1', turnId: 't', text: 'Checking files...', streaming: false }
  })
  if (toolStart.ops[1]?.type === 'item' && toolStart.ops[1].item.type === 'tool') {
    assert.equal(toolStart.ops[1].item.label, 'run_command')
  } else {
    assert.fail('expected running tool item')
  }

  // Tool finishes with parameters populated on the DONE frame.
  const toolDone = translator.handle({
    event: 'step_update',
    step_update: {
      step_index: 2,
      state: 'DONE',
      step_type: 'tool',
      tool_name: 'run_command',
      tool_info: { name: 'run_command', parameters: { CommandLine: 'npm test' }, output: 'PASS' }
    }
  })
  assert.equal(toolDone.ops.length, 1)
  if (toolDone.ops[0]?.type === 'item' && toolDone.ops[0].item.type === 'tool') {
    assert.equal(toolDone.ops[0].item.status, 'done')
    assert.equal(toolDone.ops[0].item.kind, 'command')
    assert.equal(toolDone.ops[0].item.label, 'npm test')
    assert.equal(toolDone.ops[0].item.output, 'PASS')
  } else {
    assert.fail('expected completed tool item')
  }
})

test('antigravityUsage keeps Gemini Models and Gemini 4 Argon quota windows distinct', () => {
  const parsed = antigravityUsage({
    command: {
      name: 'quota',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { window: '5h', remaining_fraction: 1, reset_time: '2026-10-18T23:00:00Z' },
              { window: 'weekly', remaining_fraction: 0.78, reset_time: '2026-10-24T17:00:00Z' }
            ]
          },
          {
            name: 'Claude and GPT models',
            buckets: [{ window: 'weekly', remaining_fraction: 0.6, reset_time: '2026-10-23T00:00:00Z' }]
          },
          {
            name: 'Gemini 4 Argon',
            buckets: [{ window: 'weekly', remaining_fraction: 0.8, reset_time: '2026-10-25T10:00:00Z' }]
          }
        ]
      }
    }
  })
  assert.ok(parsed)
  assert.deepEqual(
    parsed.windows.map((w) => ({ label: w.label, percent: w.percent })),
    [
      { label: '5-hour (Gemini)', percent: 0 },
      { label: 'Weekly (Gemini)', percent: 22 },
      { label: 'Weekly (Claude & GPT)', percent: 40 },
      { label: 'Weekly (Gemini 4 Argon)', percent: 20 }
    ]
  )
})

test('foldAntigravityModels folds multi-level models into one entry with Low→High efforts and resolveAntigravityModel maps back to CLI ids', () => {
  const raw = [
    { id: 'gemini-4-argon-medium', label: 'Gemini 4 Argon (Medium)', description: 'Medium effort', isDefault: true },
    { id: 'gemini-4-argon-high', label: 'Gemini 4 Argon (High)', description: 'High effort', isDefault: false },
    { id: 'gemini-4-argon-low', label: 'Gemini 4 Argon (Low)', description: 'Low effort', isDefault: false },
    { id: 'gpt-oss-120b-medium', label: 'GPT-OSS 120B (Medium)', description: 'Medium effort', isDefault: false }
  ]
  const folded = foldAntigravityModels(raw)
  assert.deepEqual(folded, [
    {
      id: 'gemini-4-argon-medium',
      label: 'Gemini 4 Argon',
      description: '',
      isDefault: true,
      efforts: [
        { id: 'low', description: '' },
        { id: 'medium', description: '' },
        { id: 'high', description: '' }
      ],
      defaultEffort: 'medium'
    },
    { id: 'gpt-oss-120b-medium', label: 'GPT-OSS 120B (Medium)', description: 'Medium effort', isDefault: false }
  ])
  assert.equal(resolveAntigravityModel(raw, 'gemini-4-argon-medium', 'high'), 'gemini-4-argon-high')
  assert.equal(resolveAntigravityModel(raw, 'gemini-4-argon-medium', 'low'), 'gemini-4-argon-low')
  assert.equal(resolveAntigravityModel(raw, null, 'high'), 'gemini-4-argon-high')
  assert.equal(resolveAntigravityModel(raw, 'gpt-oss-120b-medium', null), 'gpt-oss-120b-medium')
})

test('foldAntigravityModels folds XHigh and Max variants in effort order and resolveAntigravityModel resolves them', () => {
  const raw = [
    { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)', description: 'High effort', isDefault: true },
    { id: 'gemini-4-hydrogen-xhigh', label: 'Gemini 4 Hydrogen (XHigh)', description: 'XHigh effort', isDefault: false },
    { id: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)', description: 'Medium effort', isDefault: false },
    { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)', description: 'Low effort', isDefault: false },
    { id: 'gemini-4-hydrogen-max', label: 'Gemini 4 Hydrogen (Max)', description: 'Max effort', isDefault: false }
  ]
  const folded = foldAntigravityModels(raw)
  assert.deepEqual(folded, [
    {
      id: 'gemini-4-hydrogen-high',
      label: 'Gemini 4 Hydrogen',
      description: '',
      isDefault: true,
      efforts: [
        { id: 'low', description: '' },
        { id: 'medium', description: '' },
        { id: 'high', description: '' },
        { id: 'xhigh', description: '' },
        { id: 'max', description: '' }
      ],
      defaultEffort: 'high'
    }
  ])
  assert.equal(resolveAntigravityModel(raw, 'gemini-4-hydrogen-high', 'xhigh'), 'gemini-4-hydrogen-xhigh')
  assert.equal(resolveAntigravityModel(raw, 'gemini-4-hydrogen-high', 'max'), 'gemini-4-hydrogen-max')
  assert.equal(resolveAntigravityModel(raw, null, 'xhigh'), 'gemini-4-hydrogen-xhigh')
  assert.equal(resolveAntigravityModel(null, 'gemini-4-hydrogen-xhigh', 'medium'), 'gemini-4-hydrogen-medium')
})
