import type { ToolOutputTotals, ToolRecoveryTotals } from '../shared/types.ts'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ToolListing } from './tools/registry.ts'
import type { ToolLedger } from './tool-ledger.ts'
import { loadToolLedgerPanel, type ToolLedgerPanelData } from './tool-ledger-panel.ts'

export const TOOL_STATS_EPOCH_FILE = 'tool-stats-epoch.json'

export function readStatsEpoch(dataDir: string): number {
  try {
    const parsed = JSON.parse(readFileSync(join(dataDir, TOOL_STATS_EPOCH_FILE), 'utf8')) as { resetAt?: unknown }
    return typeof parsed.resetAt === 'number' && Number.isFinite(parsed.resetAt) ? parsed.resetAt : 0
  } catch {
    return 0
  }
}

export function writeStatsEpoch(dataDir: string, resetAt: number): void {
  mkdirSync(dataDir, { recursive: true })
  writeFileSync(join(dataDir, TOOL_STATS_EPOCH_FILE), JSON.stringify({ resetAt }, null, 2) + '\n', { mode: 0o600 })
}

export function resetToolTelemetry(dataDir: string, ledger: ToolLedger | undefined): { resetAt: number; path: string | null } {
  const resetAt = Date.now()
  writeStatsEpoch(dataDir, resetAt)
  ledger?.clear()
  return { resetAt, path: ledger?.path ?? null }
}

export type ToolUsageRow = {
  name: string
  calls: number
  successes: number
  failures: number
  interrupted: number
  running: number
  failRate: number | null
  descriptionBytes: number
  descriptionKiB: number
  lastCallAt: number | null
  output?: ToolOutputTotals
  operations: Array<{ operation: string; count: number }>
}

export type ToolTelemetryDigest = {
  periodSince: number
  periodLabel: string
  totalCalls: number
  registeredToolCount: number
  registeredSchemaKiB: number
  unusedTools: string[]
  lowUseTools: string[]
  tools: ToolUsageRow[]
  failures: Array<{ tool: string; code: string; message: string; count: number; examples: string[]; recovery?: ToolRecoveryTotals }>
}

function formatWhen(epoch: number): string {
  if (!epoch) return 'all retained history'
  return new Date(epoch).toISOString().replace('T', ' ').slice(0, 19) + ' UTC'
}

/** A registered tool; `definitionBytes` stands in for the definition when only its size is known (the saved manifest). */
export type RegisteredTool = ToolListing & { definitionBytes?: number }

/** What a provider is sent for a tool that is On: its name, description and argument schema. */
export function definitionBytes(tool: RegisteredTool): number {
  return tool.definitionBytes ?? Buffer.byteLength(JSON.stringify({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema }))
}

export function buildToolTelemetryDigest(
  ledger: ToolLedger,
  registered: RegisteredTool[],
  periodSince: number
): ToolTelemetryDigest {
  const stats = ledger.statsSince(periodSince)
  const registeredSchemaBytes = registered.reduce((sum, tool) => sum + definitionBytes(tool), 0)
  const used = new Set(stats.tools.map(row => row.name))
  const unusedTools = registered.map(tool => tool.name).filter(name => !used.has(name)).sort()
  const lowUseTools = stats.tools.filter(row => row.calls > 0 && row.calls <= 2).map(row => row.name)
  return {
    periodSince,
    periodLabel: formatWhen(periodSince),
    totalCalls: stats.totalCalls,
    registeredToolCount: registered.length,
    registeredSchemaKiB: Math.round(registeredSchemaBytes / 1024 * 10) / 10,
    unusedTools,
    lowUseTools,
    tools: stats.tools.map(({ operations, ...row }) => ({
      name: row.name ?? '',
      calls: row.calls,
      successes: row.successes,
      failures: row.failures,
      interrupted: row.interrupted,
      running: row.running,
      failRate: row.failRate,
      descriptionBytes: row.descriptionBytes,
      descriptionKiB: row.descriptionKiB,
      lastCallAt: row.lastCallAt,
      output: row.output,
      operations
    })),
    failures: stats.failureGroups
  }
}

export type ToolTelemetryPanel = ToolLedgerPanelData & { digest?: ToolTelemetryDigest }

export function loadToolTelemetryPanel(
  ledger: ToolLedger | undefined,
  registered: RegisteredTool[],
  dataDir: string
): ToolTelemetryPanel {
  const panel = loadToolLedgerPanel(ledger, registered)
  if (!ledger) return panel
  const periodSince = readStatsEpoch(dataDir)
  return { ...panel, digest: buildToolTelemetryDigest(ledger, registered, periodSince) }
}

function pct(rate: number | null): string {
  if (rate == null) return '—'
  return `${Math.round(rate * 100)}%`
}

function bar(value: number, max: number, width = 12): string {
  if (max <= 0) return '·'.repeat(width)
  const filled = Math.max(0, Math.min(width, Math.round((value / max) * width)))
  return '█'.repeat(filled) + '·'.repeat(width - filled)
}

/** Plain-language report for `npm run tools:telemetry` and the artifact panel. */
export function formatToolTelemetryMarkdown(panel: ToolTelemetryPanel): string {
  const lines: string[] = [
    '# Rocket tool telemetry',
    '',
    'Counts are **Rocket MCP tools only** (not provider-native shell tools). History is **not** sent to models.',
    ''
  ]
  if (!panel.available || !panel.digest) {
    lines.push(panel.message ?? 'Ledger unavailable.', '')
    return lines.join('\n')
  }
  const d = panel.digest
  lines.push(
    `**Period:** since ${d.periodLabel}`,
    `**Database:** \`${panel.path ?? 'unknown'}\``,
    `**Synced:** ${panel.syncedAt ?? '—'}`,
    '',
    '## Summary',
    '',
    `| Metric | Value |`,
    `| --- | --- |`,
    `| Tool calls in period | ${d.totalCalls} |`,
    `| Registered tools | ${d.registeredToolCount} |`,
    `| Tool definitions if all are On (name, description, arguments) | ~${d.registeredSchemaKiB} KiB of definitions; configured estimates, not measured provider context or billing |`,
    `| Never called in period | ${d.unusedTools.length ? d.unusedTools.join(', ') : '—'} |`,
    `| Called ≤2 times (rare / maybe wrong tool) | ${d.lowUseTools.length ? d.lowUseTools.join(', ') : '—'} |`,
    '',
    '## Usage by tool',
    '',
    '**description KiB** is the size of a tool’s description when it was last called (its argument schema is not counted here). **fail%** is failures ÷ completed calls for that tool in this period.',
    '',
    '| Tool | Calls | OK | Fail | fail% | description KiB | bar |',
    `| --- | ---: | ---: | ---: | ---: | ---: | --- |`
  )
  const maxCalls = d.tools[0]?.calls ?? 0
  for (const row of d.tools) {
    lines.push(`| \`${row.name}\` | ${row.calls} | ${row.successes} | ${row.failures} | ${pct(row.failRate)} | ${row.descriptionKiB} | ${bar(row.calls, maxCalls)} |`)
  }
  if (!d.tools.length) lines.push('| — | 0 | — | — | — | — | |')
  lines.push('', '## Returned content', '', 'Rocket MCP results before transcript clipping. Text bytes are not billed tokens; images are counted separately. Older calls have no measurements.', '',
    '| Tool | Measured calls | Text KiB | Largest KiB | Images |', '| --- | ---: | ---: | ---: | ---: |')
  for (const row of [...d.tools].sort((a, b) => (b.output?.textBytes ?? 0) - (a.output?.textBytes ?? 0))) {
    const o = row.output
    lines.push(`| ${row.name} | ${o?.measuredCalls ?? 0}/${row.successes + row.failures} | ${o?.measuredCalls ? (o.textBytes / 1024).toFixed(1) : '—'} | ${o?.measuredCalls ? (o.maxTextBytes / 1024).toFixed(1) : '—'} | ${o?.measuredCalls ? o.imageCount : '—'} |`)
  }
  lines.push('', '## Failures (grouped)', '')
  if (!d.failures.length) {
    lines.push('No failed calls in this period.', '')
  } else {
    lines.push('| Tool | Code | Count | Message | Linked success | Same-input success | Repeated failure | Unknown |', '| --- | --- | ---: | --- | ---: | ---: | ---: | ---: |')
    for (const row of d.failures.slice(0, 20)) {
      const msg = row.message.replace(/\|/g, '\\|').replace(/\n/g, ' ')
      const r = row.recovery
      lines.push(`| \`${row.tool}\` | \`${row.code}\` | ${row.count} | ${msg} | ${r?.linkedSuccess ?? 0} | ${r?.sameInputSuccess ?? 0} | ${r?.repeatedFailure ?? 0} | ${r?.unknown ?? row.count} |`)
    }
    lines.push('', 'Same-input outcomes describe the next matching call within the same turn and ten minutes, not confirmed task recovery. Unknown does not mean abandoned. Linked successes are explicitly reviewed.')
    lines.push('')
  }
  lines.push(
    '## Token-oriented hints',
    '',
    '- **Defer or turn off unused tools** listed above in the Tools panel if they stay at zero across real work — check availability and successful deferred discovery before changing settings.',
    '- **Large description KiB** on tools you use often → shorten descriptions or split rarely used tools behind a pointer doc.',
    '- **High fail%** → inspect a `callId` via SQLite at the database path.',
    '- **Reset stats:** `npm run tools:telemetry -- --reset` (clears the ledger and starts a new period).',
    ''
  )
  return lines.join('\n')
}
