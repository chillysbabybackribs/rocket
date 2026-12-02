import { antigravityMessageText } from './images.ts'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Item, ModelInfo, ToolKind, TurnTokens, UsageSnapshot } from '../../shared/types.ts'
import { strongestEffort } from '../../shared/effort.ts'
import { withHandoff } from '../handoff.ts'
import { clipOutput, jsonPreview, messageOf, oneLine, recordOf, stringOf } from '../json.ts'
import { ownProcessGroup, stopProcessGroup, trackProcessGroup } from '../process-tree.ts'
import { antigravityUsage } from '../usage-parsers.ts'
import { SHARED } from '../tools/channel.ts'
import {
  itemId, TOOL_SERVER, unavailableUsage,
  type PrepareRequest, type ProviderAdapter, type RunRequest, type RunResult, type ToolBrief, type ToolEndpoint, type TurnSink
} from './provider.ts'

// Antigravity through Google's `agy` CLI in headless stream-json mode: one process per chat,
// one JSON turn per stdin line, NDJSON events on stdout. Facts the code depends on, verified
// live by the reference build against agy in September 2026:
// - `--print=` (an EMPTY value) with `--input-format stream-json` keeps the process alive across
//   turns. A bare `--print` swallows the next flag as its prompt.
// - `--dangerously-skip-permissions` is required: without it a headless turn stalls on a prompt
//   that has no channel to be answered on.
// - `--add-dir <workspace>` must come first; the spawn cwd alone does not reach the model's shell.
// - Every line is `{"event": <kind>, <kind>: {...}}`. `step_update` carries text deltas and tool
//   steps; `result` closes the turn and its `response` is the authoritative final text, because
//   the delta stream sometimes comes up short.
// - There is no interrupt in the protocol: a stop kills the process and the conversation resumes
//   in a fresh one with `--conversation <id>`.
// - `agy models` prints one `<id>\t<display name>` line per model after a banner; the reasoning
//   effort is part of the id. The model is fixed per process (`--model`), so changing it means a
//   fresh process on the same conversation.
// - (agy 1.5.21, verified live 2026-12-01) `agy models` reports `gemini-4-hydrogen-{high,xhigh,
//   medium,low}\tGemini 4 Hydrogen ({High,XHigh,Medium,Low})`, and `agy --help` documents
//   `--effort (low|medium|high|xhigh|max)`. `foldAntigravityModels` and `resolveAntigravityModel`
//   fold/resolve `Minimal`, `Low`, `Medium`, `High`, `XHigh`, and `Max`.
// - MCP servers come only from the CLI's own global config (`agy mcp add`); a process cannot be
//   given one of its own. So the app's tools are registered there once, at a URL every chat
//   shares, and the app works out which chat is calling from the turn that is running.
// - (agy 1.4.2, binary and changelog read 2026-10-18; not yet run live) `_meta: {"antigravity/alwaysLoad":
//   true}` on a tool in `tools/list` gives the agent that tool directly instead of on demand. The app
//   marks every On tool so, and `toolBrief` then covers only the tools the user deferred.
// Verified live against agy 1.2.17 on 2026-10-05:
// - MCP tools are not in the model's prompt. `init.tools` lists only the CLI's own tools; the
//   model reaches an MCP tool through `call_mcp_tool {ServerName, ToolName, Arguments}` and, told
//   nothing, first spends several steps reading the schema files the CLI keeps under
//   ~/.gemini/antigravity-cli/mcp/<server>/. So a new conversation's first message opens with
//   the app's tools and how to call them (`toolBrief`); with alwaysLoad above, only deferred ones.
// - Thinking is never in the stream. A step that was only thinking arrives as one `agent_response`
//   with state DONE, no `text_delta`, and a `usage.thinking_tokens` count; there is no text to show.
// - Step types seen: `user_input`, `agent_response`, `tool`.
// From the agy 1.4.2 binary (docs/antigravity-provider-review.md, read 2026-10-18; not yet run live):
// - `step_type` may also be `subagent` (with `subagent_info`), `checkpoint`, `system_message` or
//   `error_message`; `StepTranslator` shows `subagent` as a tool row and drops the rest.
// - `step_update.usage` and `result.usage` carry `{input_tokens, output_tokens, thinking_tokens,
//   cache_read_tokens, total_tokens}`; when non-zero, `StepTranslator` forwards them to `sink.tokens`.
// - An always-loaded tool is offered as `mcp_<server>_<tool>`; `describeStep` reads both forms.
// - The global MCP config is ~/.gemini/config/mcp_config.json (`mcpServers.<name>.serverUrl`, seen
//   on disk 2026-10-18; it also holds other apps' servers, whose names can contain `_`), so
//   `registerTools` skips `agy mcp list` when the app's URL is already there.
// The CLI owns its conversation store, so missed turns ride at the head of the message.
// `prepare` starts the process while the message is still being typed, and keeps one spare for
// the next new chat, so a first message (or the one after a stop) does not wait on the spawn.

const execFileAsync = promisify(execFile)
const IDLE_RETIRE_MS = 15 * 60_000
/** Processes kept waiting with no turn running. */
const MAX_IDLE_PROCESSES = 3
/** The key the spare process is held under until a new chat takes it. */
const SPARE = ''

/** Subprocess CDP MCP entries superseded by `rocket` (`browser_read`, …). */
export const LEGACY_SUBPROCESS_MCP = ['rocket_browser', 'rocket_screen'] as const

export function withoutLegacySubprocessMcpServers(mcpServers: Record<string, unknown>): Record<string, unknown> {
  const next = { ...mcpServers }
  for (const name of LEGACY_SUBPROCESS_MCP) delete next[name]
  return next
}

function pruneLegacySubprocessMcpConfig(): void {
  const path = join(homedir(), '.gemini', 'config', 'mcp_config.json')
  try {
    const parsed = recordOf(JSON.parse(readFileSync(path, 'utf8')))
    const servers = recordOf(parsed.mcpServers)
    const next = withoutLegacySubprocessMcpServers(servers)
    if (Object.keys(next).length === Object.keys(servers).length) return
    writeFileSync(path, `${JSON.stringify({ ...parsed, mcpServers: next }, null, 2)}\n`, { mode: 0o600 })
  } catch {
    // Missing or unreadable config is normal on machines without Antigravity.
  }
}

async function removeLegacySubprocessMcpServers(options: { cwd: string; timeout: number; maxBuffer: number }): Promise<void> {
  pruneLegacySubprocessMcpConfig()
  for (const name of LEGACY_SUBPROCESS_MCP) {
    await execFileAsync(agyBinary(), ['mcp', 'remove', name], options).catch(() => {})
  }
}

function agyBinary(): string {
  const installed = join(homedir(), '.local', 'bin', 'agy')
  return existsSync(installed) ? installed : 'agy'
}

function configuredAgyModel(): string {
  for (const rel of [['.gemini', 'antigravity-cli', 'settings.json'], ['.gemini', 'config', 'config.json']]) {
    try {
      const parsed = recordOf(JSON.parse(readFileSync(join(homedir(), ...rel), 'utf8')))
      const model = stringOf(parsed.model).trim()
      if (model) return model
    } catch {
      // Missing or unreadable config is normal; fall back to the first model in `agy models`.
    }
  }
  return ''
}

function modelDescription(id: string, label: string): string {
  const paren = /\(([^)]+)\)\s*$/.exec(label)?.[1]?.trim()
  if (paren) return `${paren} effort`
  const tier = /-thinking-(minimal|low|medium|high|xhigh|max)$/i.exec(id)?.[1]
  if (tier) return `${tier[0]!.toUpperCase()}${tier.slice(1).toLowerCase()} thinking`
  return ''
}

const EFFORT_ORDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
const EFFORT_LABEL_RE = /^(.*) \((Minimal|Low|Medium|High|XHigh|Max)\)$/i
const EFFORT_LABEL_SUFFIX_RE = / \((Minimal|Low|Medium|High|XHigh|Max)\)$/i
const EFFORT_SUFFIX_RE = /-(minimal|low|medium|high|xhigh|max)$/i

/**
 * Antigravity lists each reasoning level as its own model ("Gemini 4 Hydrogen (High)"). Fold models
 * that offer more than one level into a single model entry with `efforts` in `EFFORT_ORDER`, so
 * the effort rail works the same across providers; `resolveAntigravityModel` maps `(model, effort)`
 * back to the concrete CLI model id.
 */
export function foldAntigravityModels(raw: readonly ModelInfo[]): ModelInfo[] {
  type Group = { base: string; entries: Array<{ model: ModelInfo; level: string | null }> }
  const groups = new Map<string, Group>()
  for (const model of raw) {
    const match = EFFORT_LABEL_RE.exec(model.label)
    const base = match ? match[1]!.trim() : model.label
    const level = match ? match[2]!.toLowerCase() : null
    let group = groups.get(base)
    if (!group) groups.set(base, group = { base, entries: [] })
    group.entries.push({ model, level })
  }
  const folded: ModelInfo[] = []
  for (const { base, entries } of groups.values()) {
    const leveled = entries.filter((entry): entry is { model: ModelInfo; level: string } => entry.level !== null)
    if (leveled.length < 2) {
      for (const { model } of entries) folded.push({ ...model })
      continue
    }
    leveled.sort((a, b) => EFFORT_ORDER.indexOf(a.level as typeof EFFORT_ORDER[number]) - EFFORT_ORDER.indexOf(b.level as typeof EFFORT_ORDER[number]))
    const defaultEntry = leveled.find(({ model }) => model.isDefault)
      ?? leveled.find(({ level }) => level === 'medium')
      ?? leveled[0]!
    folded.push({
      id: defaultEntry.model.id,
      label: base,
      description: '',
      isDefault: entries.some(({ model }) => model.isDefault),
      efforts: leveled.map(({ level }) => ({ id: level, description: '' })),
      defaultEffort: defaultEntry.level
    })
  }
  return folded
}

/** Resolve a `(model, effort)` request against the raw `agy models` list into the CLI's concrete model id. */
export function resolveAntigravityModel(raw: readonly ModelInfo[] | null, model: string | null, effort?: string | null): string | null {
  if (!raw?.length) {
    if (model && effort) return model.replace(EFFORT_SUFFIX_RE, `-${effort.toLowerCase()}`)
    return model
  }
  const baseEntry = (model
    ? raw.find((entry) => entry.id.toLowerCase() === model.toLowerCase() || entry.label.toLowerCase() === model.toLowerCase())
      ?? raw.find((entry) => entry.label.replace(EFFORT_LABEL_SUFFIX_RE, '').toLowerCase() === model.toLowerCase())
    : null) ?? raw.find((entry) => entry.isDefault) ?? raw[0] ?? null
  if (!effort) return model
  if (!baseEntry) return model ? model.replace(EFFORT_SUFFIX_RE, `-${effort.toLowerCase()}`) : null
  const baseLabel = baseEntry.label.replace(EFFORT_LABEL_SUFFIX_RE, '').trim().toLowerCase()
  const target = raw.find((entry) => {
    const match = EFFORT_LABEL_RE.exec(entry.label)
    return match !== null && match[1]!.trim().toLowerCase() === baseLabel && match[2]!.toLowerCase() === effort.toLowerCase()
  })
  return target?.id ?? model
}

function hasRegisteredMcpUrl(serverName: string, url: string): boolean {
  try {
    const parsed = recordOf(JSON.parse(readFileSync(join(homedir(), '.gemini', 'config', 'mcp_config.json'), 'utf8')))
    const entry = recordOf(recordOf(parsed.mcpServers)[serverName])
    return stringOf(entry.serverUrl) === url && entry.disabled !== true
  } catch {
    return false
  }
}

/**
 * Read the current turn's per-step token spend and latest single-call context occupancy from agy's
 * local `transcript.jsonl` (written per step under `~/.gemini/antigravity-cli/brain/<id>/`).
 * Unlike `result.usage` (which sums every step across every turn in the conversation and omits
 * single-step context), `transcript.jsonl` records each `USER_INPUT` boundary and each
 * `PLANNER_RESPONSE` step's own `input_tokens`, `cache_read_tokens`, and `output_tokens`.
 */
export function readTranscriptTurnUsage(conversationId: string | null, transcriptPath?: string): TurnTokens | null {
  if (!conversationId && !transcriptPath) return null
  const file = transcriptPath ?? join(homedir(), '.gemini', 'antigravity-cli', 'brain', conversationId!, '.system_generated', 'logs', 'transcript.jsonl')
  let content: string
  try {
    content = readFileSync(file, 'utf8')
  } catch {
    return null
  }
  const lines = content.split('\n')
  let input = 0
  let cached = 0
  let output = 0
  let context: number | null = null
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim()
    if (!line) continue
    try {
      const entry = recordOf(JSON.parse(line))
      if (entry.type === 'USER_INPUT') break
      if (entry.type !== 'PLANNER_RESPONSE') continue
      const stepIn = typeof entry.input_tokens === 'number' ? entry.input_tokens : 0
      const stepCache = typeof entry.cache_read_tokens === 'number' ? entry.cache_read_tokens : 0
      const stepOut = typeof entry.output_tokens === 'number' ? entry.output_tokens : 0
      const stepTotalIn = stepIn + stepCache
      if (context === null && stepTotalIn > 0) context = stepTotalIn
      input += stepTotalIn
      cached += stepCache
      output += stepOut
    } catch {
      // Ignore malformed line.
    }
  }
  if (input === 0 && output === 0) return null
  return { input, cached, output, context, contextWindow: null }
}

export type UsageTotals = { input: number; cached: number; output: number }

type RunningTurn = {
  request: RunRequest
  sink: TurnSink
  translator: StepTranslator
  sawEvent: boolean
  stopped: boolean
  finish: (result: RunResult) => void
}

class AgyProcess {
  private readonly child: ChildProcess
  private buffer = ''
  private stderrTail = ''
  private idleTimer: NodeJS.Timeout | null = null
  exited = false
  /** The CLI itself could not be started, which says nothing about its conversations. */
  spawnFailed = false
  turn: RunningTurn | null = null
  /** Model label or id reported by `init.model` on the process's first turn. */
  resolvedModel: string | null = null
  /** Cumulative conversation token totals at the end of the last completed turn. */
  usageBase: UsageTotals | null = null

  constructor(
    readonly cwd: string,
    public conversationId: string | null,
    readonly model: string | null,
    readonly toolSignature: string,
    private readonly onEvent: (event: Record<string, unknown>) => void,
    private readonly onExit: (detail: string) => void
  ) {
    const args = [
      '--print=',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--dangerously-skip-permissions',
      '--disable-slash-commands',
      '--print-timeout', '60m',
      ...(model ? ['--model', model] : []),
      ...(conversationId ? ['--conversation', conversationId] : []),
      '--add-dir', cwd
    ]
    this.child = spawn(agyBinary(), args, { cwd, env: process.env, stdio: ['pipe', 'pipe', 'pipe'], ...ownProcessGroup() })
    trackProcessGroup(this.child)
    this.child.stdout?.setEncoding('utf8')
    this.child.stdout?.on('data', (chunk: string) => this.read(chunk))
    this.child.stderr?.setEncoding('utf8')
    this.child.stderr?.on('data', (chunk: string) => { this.stderrTail = (this.stderrTail + chunk).slice(-2_000) })
    this.child.on('error', (error: NodeJS.ErrnoException) => {
      this.spawnFailed = true
      this.end(error.code === 'ENOENT' ? 'The Antigravity CLI (agy) was not found. Install it and sign in, then try again.' : error.message)
    })
    this.child.on('close', (code, signal) => {
      this.read('\n')
      const tail = oneLine(this.stderrTail, 300)
      this.end(tail || `Antigravity exited with ${signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`}`)
    })
  }

  write(content: string): void {
    const stdin = this.child.stdin
    if (this.exited || !stdin || stdin.destroyed || !stdin.writable) throw new Error('Antigravity is not running')
    stdin.write(`${JSON.stringify({ event: 'user', message: { role: 'user', content } })}\n`)
  }

  armIdle(retire: () => void): void {
    this.disarmIdle()
    this.idleTimer = setTimeout(retire, IDLE_RETIRE_MS)
    this.idleTimer.unref?.()
  }

  disarmIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
  }

  kill(): void {
    this.disarmIdle()
    stopProcessGroup(this.child)
  }

  private read(chunk: string): void {
    this.buffer += chunk
    let newline = this.buffer.indexOf('\n')
    while (newline !== -1) {
      const line = this.buffer.slice(0, newline).trim()
      this.buffer = this.buffer.slice(newline + 1)
      if (line) {
        try {
          this.onEvent(recordOf(JSON.parse(line)))
        } catch {
          // A non-JSON line is diagnostic noise, not a turn failure.
        }
      }
      newline = this.buffer.indexOf('\n')
    }
  }

  private end(detail: string): void {
    if (this.exited) return
    this.exited = true
    this.disarmIdle()
    this.onExit(detail)
  }
}

export class AntigravityAdapter implements ProviderAdapter {
  readonly id = 'antigravity' as const
  private readonly processes = new Map<string, AgyProcess>()
  private readonly usageByConversation = new Map<string, UsageTotals>()
  private registering: Promise<void> | null = null
  private rawCatalog: ModelInfo[] | null = null
  private catalog: ModelInfo[] | null = null
  private modelsInFlight: Promise<ModelInfo[]> | null = null
  private usageInFlight: Promise<UsageSnapshot> | null = null

  /** `serverName` is the entry in agy's MCP config; a second instance of the host needs its own. */
  constructor(private readonly tools: ToolEndpoint = null, private readonly serverName = TOOL_SERVER) {}

  async run(request: RunRequest, sink: TurnSink): Promise<RunResult> {
    await this.registerTools()
    if (!this.rawCatalog) await this.models().catch(() => {})
    const selected = this.catalog?.find((entry) => entry.id === request.model) ?? (request.model ? undefined : this.catalog?.find((entry) => entry.isDefault))
    const effort = request.effort ?? strongestEffort(selected)
    const resolvedModel = resolveAntigravityModel(this.rawCatalog, request.model, effort)
    return new Promise<RunResult>((resolve) => {
      let agy: AgyProcess
      try {
        agy = this.processFor(request.chatId, { ...request, model: resolvedModel })
      } catch (error) {
        resolve({ status: 'failed', error: messageOf(error) })
        return
      }
      agy.disarmIdle()
      const usageBase = agy.usageBase ?? (agy.conversationId ? this.usageByConversation.get(agy.conversationId) ?? null : null)
      const turn: RunningTurn = {
        request,
        sink,
        translator: new StepTranslator(request.turnId, this.serverName, usageBase),
        sawEvent: false,
        stopped: false,
        finish: (result) => {
          if (agy.turn !== turn) return
          agy.turn = null
          if (!agy.exited) agy.armIdle(() => this.retire(agy))
          resolve(result)
        }
      }
      agy.turn = turn
      // `init` is emitted only on a process's first turn; warm turns report the resolved model up front.
      const initialModel = agy.resolvedModel ?? this.modelLabel(agy.model ?? resolvedModel)
      if (initialModel) sink.model(initialModel)
      try {
        // A conversation that has not started has not been told about the app's tools.
        const brief = agy.conversationId === null && this.tools ? toolBrief(this.serverName, this.tools.list('antigravity')) : ''
        const message = antigravityMessageText(withHandoff(request.handoff, request.text), request.attachments)
        agy.write(brief ? `${brief}\n\n${message}` : message)
      } catch (error) {
        turn.finish({ status: 'failed', error: messageOf(error) })
      }
    })
  }

  async prepare(request: PrepareRequest): Promise<void> {
    await this.registerTools()
    if (!this.rawCatalog) await this.models().catch(() => {})
    const selected = this.catalog?.find((entry) => entry.id === request.model) ?? (request.model ? undefined : this.catalog?.find((entry) => entry.isDefault))
    const resolvedModel = resolveAntigravityModel(this.rawCatalog, request.model, strongestEffort(selected))
    const agy = this.processFor(request.chatId ?? SPARE, { ...request, model: resolvedModel })
    if (!agy.turn) agy.armIdle(() => this.retire(agy))
    const idle = [...this.processes.values()].filter((other) => !other.turn && other !== agy)
    for (const other of idle.slice(0, Math.max(0, idle.length + 1 - MAX_IDLE_PROCESSES))) this.retire(other)
  }

  async stop(chatId: string): Promise<void> {
    const agy = this.processes.get(chatId)
    if (!agy?.turn) return
    agy.turn.stopped = true
    this.retire(agy)
  }

  forget(chatId: string): void {
    const agy = this.processes.get(chatId)
    if (!agy) return
    if (agy.conversationId) this.usageByConversation.delete(agy.conversationId)
    this.retire(agy)
  }

  usage(): Promise<UsageSnapshot> {
    this.usageInFlight ??= (async (): Promise<UsageSnapshot> => {
      try {
        const { stdout } = await execFileAsync(agyBinary(), ['-p', '/quota', '--output-format', 'json'], {
          cwd: homedir(), timeout: 30_000, maxBuffer: 1_000_000
        })
        const parsed = antigravityUsage(JSON.parse(stdout))
        if (!parsed) return unavailableUsage('antigravity', 'The agy CLI did not report subscription usage.')
        return { provider: 'antigravity', account: null, plan: parsed.plan, windows: parsed.windows, note: parsed.note, unavailable: null, updatedAt: Date.now() }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        return unavailableUsage('antigravity', code === 'ENOENT' ? 'The Antigravity CLI (agy) is not installed.' : 'Could not read usage from the agy CLI.')
      } finally {
        this.usageInFlight = null
      }
    })()
    return this.usageInFlight
  }

  models(): Promise<ModelInfo[]> {
    this.modelsInFlight ??= (async (): Promise<ModelInfo[]> => {
      try {
        const { stdout } = await execFileAsync(agyBinary(), ['models'], { cwd: homedir(), timeout: 30_000, maxBuffer: 1_000_000 })
        const configured = configuredAgyModel().toLowerCase()
        const models: ModelInfo[] = []
        for (const line of stdout.split('\n')) {
          const match = /^([a-z0-9][a-z0-9.-]*)\t(.+)$/i.exec(line.trim())
          if (!match) continue
          const id = match[1]!
          const label = match[2]!.trim()
          const isDefault = Boolean(configured) && (id.toLowerCase() === configured || label.toLowerCase() === configured)
          models.push({ id, label, description: modelDescription(id, label), isDefault })
        }
        if (models.length > 0 && !models.some((model) => model.isDefault)) models[0]!.isDefault = true
        const folded = foldAntigravityModels(models)
        if (models.length > 0) {
          this.rawCatalog = models
          this.catalog = folded
        }
        return folded
      } finally {
        this.modelsInFlight = null
      }
    })()
    return this.modelsInFlight
  }

  shutdown(): void {
    for (const agy of this.processes.values()) agy.kill()
    this.processes.clear()
  }

  /**
   * Point agy's MCP config at the app's tools, before the first process starts. Done once per
   * run, and only written when the URL there is not already this one. A failure leaves agy
   * without the app's tools and is not an error for the turn.
   */
  private registerTools(): Promise<void> {
    if (!this.tools) return Promise.resolve()
    const url = this.tools.url('antigravity', SHARED)
    this.registering ??= (async () => {
      const options = { cwd: homedir(), timeout: 30_000, maxBuffer: 1_000_000 }
      await removeLegacySubprocessMcpServers(options)
      if (hasRegisteredMcpUrl(this.serverName, url)) return
      const { stdout } = await execFileAsync(agyBinary(), ['mcp', 'list'], options)
      const listed = stdout.split('\n').some((line) => {
        const columns = line.trim().split(/\s+/)
        return columns[0] === this.serverName && columns.includes(url)
      })
      if (!listed) await execFileAsync(agyBinary(), ['mcp', 'add', this.serverName, url], options)
    })().catch(() => {})
    return this.registering
  }

  /** Take the app's tools back out of agy's config. */
  async unregisterTools(): Promise<void> {
    await execFileAsync(agyBinary(), ['mcp', 'remove', this.serverName], { cwd: homedir(), timeout: 30_000 }).catch(() => {})
  }

  /** The live process for a chat (or the spare, under `SPARE`), started if there is none. */
  private processFor(key: string, request: Pick<PrepareRequest, 'cwd' | 'sessionId' | 'model'>): AgyProcess {
    const existing = this.processes.get(key)
    const signature = this.toolSignature()
    // The spare (or an unstarted process) must also match current tool settings; a running chat keeps the tools it began with.
    const existingToolsMatch = existing ? (existing.conversationId !== null || existing.toolSignature === signature) : false
    if (existing && !existing.exited && existingToolsMatch && this.sameModel(existing.model, request.model)
      && (key !== SPARE || existing.cwd === request.cwd)) {
      return this.hold(key, existing)
    }
    // A different model needs a new process; it picks the conversation up where the old one left it.
    if (existing) this.retire(existing)
    const conversationId = (key === SPARE ? null : existing?.conversationId) ?? request.sessionId
    const spare = this.processes.get(SPARE)
    if (key !== SPARE && conversationId === null && spare && !spare.exited && !spare.turn
      && spare.toolSignature === signature && this.sameModel(spare.model, request.model) && spare.cwd === request.cwd) {
      // A new chat takes the process that was warmed for it.
      this.processes.delete(SPARE)
      return this.hold(key, spare)
    }
    if (key !== SPARE && conversationId === null && spare && !spare.turn && spare.toolSignature !== signature) {
      this.retire(spare)
    }
    const agy: AgyProcess = new AgyProcess(
      request.cwd,
      conversationId,
      request.model,
      signature,
      (event) => this.onEvent(agy, event),
      (detail) => this.onExit(agy, detail)
    )
    if (conversationId) agy.usageBase = this.usageByConversation.get(conversationId) ?? existing?.usageBase ?? null
    return this.hold(key, agy)
  }

  /** Treat `null` (CLI default) and the explicit default model id as the same model. */
  private sameModel(a: string | null, b: string | null): boolean {
    if (a === b) return true
    const defaultId = this.catalog?.find((model) => model.isDefault)?.id ?? null
    return defaultId !== null && ((a === null && b === defaultId) || (a === defaultId && b === null))
  }

  private modelLabel(model: string | null): string | null {
    if (!model) return null
    return this.rawCatalog?.find((entry) => entry.id === model)?.label ?? this.catalog?.find((entry) => entry.id === model)?.label ?? model
  }

  /** Fingerprint of the tools `tools/list` serves Antigravity right now, so a stale `SPARE` is refreshed after UI toggles. */
  private toolSignature(): string {
    if (!this.tools) return ''
    const entries = this.tools.served ? this.tools.served('antigravity') : this.tools.list('antigravity')
    return entries
      .map((tool) => {
        const meta = recordOf((tool as { _meta?: unknown })._meta)
        return `${tool.name}:${meta['antigravity/alwaysLoad'] === true ? 'on' : 'defer'}`
      })
      .join(',')
  }

  /** File a process under its key as the most recently wanted one. */
  private hold(key: string, agy: AgyProcess): AgyProcess {
    this.processes.delete(key)
    this.processes.set(key, agy)
    return agy
  }

  private release(agy: AgyProcess): void {
    for (const [key, held] of this.processes) if (held === agy) this.processes.delete(key)
  }

  private retire(agy: AgyProcess): void {
    this.release(agy)
    agy.kill()
  }

  private onEvent(agy: AgyProcess, event: Record<string, unknown>): void {
    const turn = agy.turn
    if (!turn) return
    turn.sawEvent = true
    const hadUsageBase = turn.translator.hasUsageBase
    const out = turn.translator.handle(event)
    if (out.conversationId) {
      agy.conversationId = out.conversationId
      turn.sink.session(out.conversationId)
    }
    if (out.model) {
      agy.resolvedModel = out.model
      turn.sink.model(out.model)
    }
    if (turn.translator.cumulativeUsage) {
      agy.usageBase = turn.translator.cumulativeUsage
      if (agy.conversationId) this.usageByConversation.set(agy.conversationId, turn.translator.cumulativeUsage)
    }
    const checkTranscript = event.event === 'result' || (event.event === 'step_update' && recordOf(event.step_update).state === 'DONE')
    const transcriptTokens = checkTranscript ? readTranscriptTurnUsage(agy.conversationId) : null
    if (transcriptTokens) {
      turn.sink.tokens({
        ...transcriptTokens,
        output: hadUsageBase && out.tokens ? Math.max(transcriptTokens.output, out.tokens.output) : transcriptTokens.output
      })
    } else if (out.tokens) {
      turn.sink.tokens(out.tokens)
    }
    for (const op of out.ops) {
      if (op.type === 'item') turn.sink.item(op.item)
      else turn.sink.delta(op.itemId, op.delta)
    }
    if (out.end) turn.finish(out.end)
  }

  private onExit(agy: AgyProcess, detail: string): void {
    this.release(agy)
    const turn = agy.turn
    if (!turn) return
    for (const item of turn.translator.finish()) turn.sink.item(item)
    if (turn.stopped) turn.finish({ status: 'interrupted' })
    // Exiting before a single event, when asked to continue a conversation, means the CLI no
    // longer has that conversation.
    else if (!turn.sawEvent && agy.conversationId && !agy.spawnFailed) turn.finish({ status: 'failed', sessionLost: true })
    else turn.finish({ status: 'failed', error: detail })
  }
}

/**
 * What a new conversation is told about the app's tools, since agy leaves MCP tools out of the
 * prompt: each tool's description and arguments, and the one call that reaches them.
 */
export function toolBrief(serverName: string, tools: ToolBrief[]): string {
  if (tools.length === 0) return ''
  const blocks = tools.map((tool) => {
    const schema = recordOf(tool.inputSchema)
    const required = new Set(Array.isArray(schema.required) ? schema.required : [])
    const args = Object.entries(recordOf(schema.properties)).map(([name, value]) => {
      const property = recordOf(value)
      const choices = Array.isArray(property.enum) ? property.enum.map((choice) => JSON.stringify(choice)).join(' | ') : ''
      const type = choices || stringOf(property.type) || 'any'
      const description = stringOf(property.description)
      return `  - ${name} (${type}${required.has(name) ? ', required' : ''})${description ? `: ${description}` : ''}`
    })
    return [`## ${tool.name}`, tool.description.trim(), args.length ? `Arguments:\n${args.join('\n')}` : 'No arguments.'].join('\n')
  })
  return [
    '<app-tools>',
    `This app serves the tools below on the MCP server "${serverName}". Call one with call_mcp_tool, giving ServerName "${serverName}", ToolName as named here and Arguments as described. This is the whole list with every argument, so do not look the tools or their schema files up first.`,
    '',
    blocks.join('\n\n'),
    '</app-tools>'
  ].join('\n')
}

type Op = { type: 'item'; item: Item } | { type: 'delta'; itemId: string; delta: string }
type ToolItem = Extract<Item, { type: 'tool' }>
type Translation = { ops: Op[]; conversationId?: string; model?: string; tokens?: TurnTokens; end?: RunResult }

const INTERRUPTED = new Set(['CANCELED', 'CANCELLED', 'INTERRUPTED'])

/** Pure translation from one turn's `agy` stream-json events to transcript operations. */
export class StepTranslator {
  private readonly tools = new Map<number, ToolItem>()
  private readonly texts = new Map<number, string>()
  private lastText: { id: string; text: string; streaming: boolean } | null = null
  private lastContext: number | null = null
  private settled = false
  /** Cumulative conversation usage reported by `result.usage`, for the next turn's baseline. */
  cumulativeUsage: UsageTotals | null = null

  /**
   * `serverName` is the app's own MCP server, whose name may itself contain `_`.
   * `usageBase` is the conversation's cumulative `result.usage` at the end of the previous turn.
   */
  constructor(
    private readonly turnId: string,
    private readonly serverName = TOOL_SERVER,
    private readonly usageBase: UsageTotals | null = null
  ) {}

  get hasUsageBase(): boolean {
    return this.usageBase !== null
  }

  handle(event: Record<string, unknown>): Translation {
    const conversation = typeof event.conversation_id === 'string' ? { conversationId: event.conversation_id } : {}
    switch (event.event) {
      case 'init': {
        const model = stringOf(recordOf(event.init).model)
        return { ops: [], ...conversation, ...(model ? { model } : {}) }
      }
      case 'step_update': {
        const step = recordOf(event.step_update)
        const id = typeof step.conversation_id === 'string' ? { conversationId: step.conversation_id } : conversation
        const tokens = this.readUsage(recordOf(step.usage), false)
        return { ops: this.step(step), ...id, ...(tokens ? { tokens } : {}) }
      }
      case 'result':
        return { ...this.result(recordOf(event.result)), ...conversation }
      default:
        return { ops: [] }
    }
  }

  /** Close every tool still running and settle the last text when the turn ends. */
  finish(): Item[] {
    if (this.settled) return []
    this.settled = true
    const items: Item[] = []
    for (const [index, tool] of this.tools) {
      if (tool.status !== 'running') continue
      const closed: ToolItem = { ...tool, status: 'failed', output: 'The turn ended before this call reported a result.' }
      this.tools.set(index, closed)
      items.push(closed)
    }
    if (this.lastText?.streaming) {
      this.lastText.streaming = false
      items.push(this.assistant(this.lastText.id, this.lastText.text, false))
    }
    return items
  }

  private step(step: Record<string, unknown>): Op[] {
    const index = typeof step.step_index === 'number' ? step.step_index : -1
    if (index < 0) return []
    if (step.step_type === 'agent_response') return this.text(index, step)
    if (step.step_type === 'tool') return this.tool(index, step)
    if (step.step_type === 'subagent') return this.subagent(index, step)
    return []
  }

  private closeOpenText(exceptId?: string): Op[] {
    if (!this.lastText || !this.lastText.streaming || this.lastText.id === exceptId) return []
    this.lastText.streaming = false
    return [{ type: 'item', item: this.assistant(this.lastText.id, this.lastText.text, false) }]
  }

  private text(index: number, step: Record<string, unknown>): Op[] {
    const delta = stringOf(step.text_delta)
    const done = step.state === 'DONE'
    const known = this.texts.has(index)
    if (!delta && !known) return []
    const id = itemId(this.turnId, `s${index}`)
    const ops = this.closeOpenText(id)
    const text = (this.texts.get(index) ?? '') + delta
    this.texts.set(index, text)
    this.lastText = { id, text, streaming: !done }
    if (!known) {
      ops.push({ type: 'item', item: this.assistant(id, text, !done) })
      return ops
    }
    if (delta) ops.push({ type: 'delta', itemId: id, delta })
    if (done) ops.push({ type: 'item', item: this.assistant(id, text, false) })
    return ops
  }

  private tool(index: number, step: Record<string, unknown>): Op[] {
    const info = recordOf(step.tool_info)
    const name = stringOf(step.tool_name) || stringOf(info.name) || 'tool'
    const parameters = recordOf(info.parameters)
    const ops = this.closeOpenText()
    let item = this.tools.get(index)
    if (!item) {
      item = { type: 'tool', id: itemId(this.turnId, `s${index}`), turnId: this.turnId, status: 'running', output: '', ...describeStep(name, parameters, this.serverName) }
      this.tools.set(index, item)
      ops.push({ type: 'item', item })
    }
    if (item.status !== 'running' || (step.state !== 'DONE' && step.state !== 'ERROR')) return ops
    const failed = step.state === 'ERROR'
    const error = typeof info.error === 'string' ? info.error : stringOf(recordOf(info.error).message)
    const updatedDesc = Object.keys(parameters).length > 0 ? describeStep(name, parameters, this.serverName) : null
    item = {
      ...item,
      ...(updatedDesc ?? {}),
      status: failed ? 'failed' : 'done',
      output: clipOutput(stringOf(info.output) || (failed ? error || 'The tool call failed' : ''))
    }
    this.tools.set(index, item)
    ops.push({ type: 'item', item })
    return ops
  }

  private subagent(index: number, step: Record<string, unknown>): Op[] {
    const info = recordOf(step.subagent_info)
    const entries = Array.isArray(info.subagents) ? info.subagents.map(recordOf) : [info]
    const names = entries.map((entry) => stringOf(entry.role) || stringOf(entry.type_name)).filter(Boolean)
    const label = names.length > 0 ? `Subagent · ${names.join(', ')}` : 'Subagent'
    const details = entries
      .map((entry) => [stringOf(entry.conversation_id), stringOf(entry.log_uri)].filter(Boolean).join(' · '))
      .filter(Boolean)
      .join('\n')
    const ops = this.closeOpenText()
    let item = this.tools.get(index)
    if (!item) {
      item = { type: 'tool', id: itemId(this.turnId, `s${index}`), turnId: this.turnId, status: 'running', kind: 'other', label, output: details }
      this.tools.set(index, item)
      ops.push({ type: 'item', item })
    }
    if (item.status !== 'running' || (step.state !== 'DONE' && step.state !== 'ERROR')) return ops
    const failed = step.state === 'ERROR'
    item = { ...item, status: failed ? 'failed' : 'done', output: clipOutput(stringOf(info.output) || details || (failed ? 'The subagent step failed' : '')) }
    this.tools.set(index, item)
    ops.push({ type: 'item', item })
    return ops
  }

  private result(result: Record<string, unknown>): Translation {
    const status = stringOf(result.status) || 'SUCCESS'
    const response = stringOf(result.response)
    const tokens = this.readUsage(recordOf(result.usage), true)
    const ops: Op[] = this.finish().map((item) => ({ type: 'item', item }))
    if (INTERRUPTED.has(status)) return { ops, ...(tokens ? { tokens } : {}), end: { status: 'interrupted' } }
    if (status !== 'SUCCESS') {
      return { ops, ...(tokens ? { tokens } : {}), end: { status: 'failed', error: stringOf(result.error) || `Antigravity turn ended: ${status.toLowerCase()}` } }
    }
    // Trust `response` over a delta stream that came up short.
    if (response.trim()) {
      if (!this.lastText) ops.push({ type: 'item', item: this.assistant(itemId(this.turnId, 'final'), response, false) })
      else if (this.lastText.text.trim() !== response.trim() && this.lastText.text.length < response.length) {
        ops.push({ type: 'item', item: this.assistant(this.lastText.id, response, false) })
      }
    }
    return { ops, ...(tokens ? { tokens } : {}), end: { status: 'completed' } }
  }

  private readUsage(usage: Record<string, unknown>, isFinal: boolean): TurnTokens | null {
    const input = typeof usage.input_tokens === 'number' ? usage.input_tokens : 0
    const cached = typeof usage.cache_read_tokens === 'number' ? usage.cache_read_tokens : 0
    const output = typeof usage.output_tokens === 'number' ? usage.output_tokens : 0
    const thinking = typeof usage.thinking_tokens === 'number' ? usage.thinking_tokens : 0
    // In agy (as in Claude), `input_tokens` is uncached input and `cache_read_tokens` is cached input.
    const totalInput = input + cached
    const totalCached = cached
    const totalOutput = output + thinking
    // `step_update.usage` is a single step; `result.usage` (`isFinal`) sums every step across
    // the whole conversation trajectory, so it is never a single call's context window occupancy.
    if (!isFinal && totalInput > 0) this.lastContext = totalInput
    if (!isFinal && totalInput === 0 && output === 0) return null
    if (totalInput === 0 && totalOutput === 0) return null
    if (isFinal) {
      this.cumulativeUsage = { input: totalInput, cached: totalCached, output: totalOutput }
      const base = this.usageBase
      if (base && totalInput >= base.input && totalOutput >= base.output) {
        const deltaInput = totalInput - base.input
        const deltaCached = Math.max(0, Math.min(totalCached - base.cached, deltaInput))
        const deltaOutput = totalOutput - base.output
        if (deltaInput === 0 && deltaOutput === 0) return null
        return {
          input: deltaInput,
          cached: deltaCached,
          output: deltaOutput,
          context: this.lastContext,
          contextWindow: null
        }
      }
    }
    return {
      input: totalInput,
      cached: totalCached,
      output: totalOutput,
      context: this.lastContext,
      contextWindow: null
    }
  }

  private assistant(id: string, text: string, streaming: boolean): Item {
    return { type: 'assistant', id, turnId: this.turnId, text, streaming }
  }
}

function describeStep(name: string, parameters: Record<string, unknown>, ownServer: string): { kind: ToolKind; label: string } {
  if (name === 'call_mcp_tool') {
    const server = stringOf(parameters.ServerName)
    const tool = stringOf(parameters.ToolName)
    const title = [server, tool].filter(Boolean).join(' · ') || name
    const args = jsonPreview(parameters.Arguments, 120)
    return { kind: 'mcp', label: args && args !== '{}' ? `${title} ${args}` : title }
  }
  // Other servers' names are not known here, so their split at the first `_` is a best guess.
  const own = `mcp_${ownServer}_`
  const mcpMatch = name.startsWith(own) ? [name, ownServer, name.slice(own.length)] : /^mcp_([^_]+)_(.+)$/.exec(name)
  if (mcpMatch) {
    const title = `${mcpMatch[1]} · ${mcpMatch[2]}`
    const args = jsonPreview(parameters, 120)
    return { kind: 'mcp', label: args && args !== '{}' ? `${title} ${args}` : title }
  }
  const text = (...keys: string[]): string => keys.map((key) => stringOf(parameters[key])).find(Boolean) ?? ''
  if (/command|shell|terminal|bash/i.test(name)) return { kind: 'command', label: text('CommandLine', 'command', 'cmd') || name }
  if (/write|edit|replace|create|patch/i.test(name)) return { kind: 'edit', label: text('TargetFile', 'AbsolutePath', 'path', 'file_path') || name }
  if (/view|read|list_dir|outline/i.test(name)) return { kind: 'read', label: text('AbsolutePath', 'DirectoryPath', 'path', 'file_path') || name }
  if (/grep|find|search_dir|codebase/i.test(name)) return { kind: 'search', label: text('Query', 'Pattern', 'query', 'pattern') || name }
  if (/web|url|browser/i.test(name)) return { kind: 'web', label: text('Url', 'url', 'query', 'Query') || name }
  const args = jsonPreview(parameters, 120)
  return { kind: 'other', label: args && args !== '{}' ? `${name} ${args}` : name }
}
