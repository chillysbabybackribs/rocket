import type { ToolUsagePanel } from './types.ts'

// The tool-usage panel's plain-language findings, worked out from the ledger's digest: which tools
// fail often, which were never called and cost prompt tokens anyway, which are barely used. Kept
// out of the component so the rules can be tested and the panel only has to draw them.

type Digest = NonNullable<ToolUsagePanel['digest']>

export type Finding = {
  kind: 'failing' | 'unused' | 'low' | 'output'
  /** `bad` for wasted turns, `warn` for wasted prompt, `mute` for a note. */
  tone: 'bad' | 'warn' | 'mute'
  /** Tool names. The headline draws them as code, except for `unused`, whose headline counts them and whose detail names the largest. */
  tools: string[]
  title: string
  detail: string
}

/** A tool has to be called this often before its failure rate means anything. */
const MIN_CALLS = 5
const FAILING_RATE = 0.1

const kib = (bytes: number): string => `${(Math.round(bytes / 1024 * 10) / 10).toFixed(1)} KiB`
const pct = (rate: number): string => `${Math.round(rate * 100)}%`
const list = (names: string[]): string => names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`

/** What each registered tool costs in every prompt, by name: its whole definition, not just the description. */
export function schemaBytes(panel: ToolUsagePanel): Map<string, number> {
  return new Map((panel.registeredTools ?? []).map((tool) => [tool.name, tool.definitionBytes]))
}

export function findings(panel: ToolUsagePanel): Finding[] {
  const digest: Digest | undefined = panel.digest
  if (!digest) return []
  const bytes = schemaBytes(panel)
  const out: Finding[] = []

  const failing = digest.tools
    .filter((tool) => tool.successes + tool.failures >= MIN_CALLS && tool.failRate !== null && tool.failRate >= FAILING_RATE)
    .sort((a, b) => b.failures - a.failures)
  for (const tool of failing) {
    const top = digest.failures.filter((group) => group.tool === tool.name).sort((a, b) => b.count - a.count)[0]
    out.push({
      kind: 'failing',
      tone: 'bad',
      tools: [tool.name],
      title: `fails ${pct(tool.failRate!)} of the time`,
      detail: `${tool.failures} of ${tool.calls} calls failed${top ? `, most often “${top.message}” (${top.count}×)` : ''}. Inspect the cause and recovery; a diagnostic failure can be useful.`
    })
  }

  for (const tool of [...digest.tools].sort((a, b) => (b.output?.textBytes ?? 0) - (a.output?.textBytes ?? 0))) {
    const output = tool.output
    if (!output || output.measuredCalls < 3 || output.textBytes / output.measuredCalls < 16_384) continue
    out.push({ kind: 'output', tone: 'warn', tools: [tool.name], title: 'returns large text results',
      detail: `${kib(output.textBytes)} across ${output.measuredCalls} measured calls; average ${kib(output.textBytes / output.measuredCalls)}. Consider selected fields or a saved artifact with a short summary. Keep details available; size alone does not prove waste.` })
  }

  const unused = [...digest.unusedTools].sort((a, b) => (bytes.get(b) ?? 0) - (bytes.get(a) ?? 0))
  if (unused.length) {
    const cost = unused.reduce((sum, name) => sum + (bytes.get(name) ?? 0), 0)
    const biggest = unused.slice(0, 3)
    out.push({
      kind: 'unused',
      tone: 'warn',
      tools: biggest,
      title: `${unused.length === 1 ? '1 tool was' : `${unused.length} tools were`} not called in this period, ${kib(cost)} of definitions`,
      detail: `Largest: ${biggest.map((name) => `${name} ${kib(bytes.get(name) ?? 0)}`).join(', ')}. Candidates to shorten, or to offer only when asked for.`
    })
  }

  const low = digest.lowUseTools
  if (low.length) {
    const cost = low.reduce((sum, name) => sum + (bytes.get(name) ?? 0), 0)
    out.push({
      kind: 'low',
      tone: 'mute',
      tools: low.slice(0, 3),
      title: `${low.length === 1 ? 'was' : 'were'} used twice or less`,
      detail: `${list(low)} have ${kib(cost)} of definitions before tool settings are applied. Rare but cheap ones are fine to keep; check their failures before cutting.`
    })
  }
  return out
}

/** Roughly four bytes to a token, which is close enough to say what a prompt costs. */
export function approxTokens(kibibytes: number): number {
  return Math.round(kibibytes * 1024 / 4 / 100) * 100
}
