import type { ModelInfo, ProviderId, UsageSnapshot, UsageWindow } from './types.ts'

// Orchestrate mode (README.md, Orchestrate mode): the model picked in the composer plans a
// message and hands assignments to cheaper workers. These are the workers it reaches for first,
// as the user chose them on 2026-10-19: Cursor's Composer and Antigravity's Gemini Flash cost
// nothing beyond those subscriptions, and Haiku is the cheap Claude. Each is a model family matched
// against the provider's live model list, never a model id assumed to exist, and the newest
// version in the list wins, so a new Composer, Flash or Haiku is picked up without a code change.

export type WorkerPreference = {
  provider: ProviderId
  /** What the user calls it, for the composer's tooltip when the live list has not been read. */
  name: string
  matches: (model: ModelInfo) => boolean
  /** The family version a model names, comparable across models (0 when it names none). Older versions are not offered. */
  version: (model: ModelInfo) => number
  /** Of the newest matching models, the one to use when the orchestrator names none; the others are its step up. */
  rank: (model: ModelInfo) => number
}

// The description counts too: Claude lists Haiku by alias, with its version only in the description.
const named = (model: ModelInfo): string => `${model.id} ${model.label}`.toLowerCase()
const text = (model: ModelInfo): string => `${named(model)} ${model.description}`.toLowerCase()
/** Antigravity puts the reasoning effort in the id. The user wants medium at least, high when needed. */
const flashTier = (model: ModelInfo): number => (/\bmedium\b/.test(named(model)) ? 0 : /\bhigh\b/.test(named(model)) ? 1 : -1)

/** A folded Antigravity model (efforts in minimal..max, id ending in -<effort>) expanded to its medium and high worker variants. */
function expandAntigravityWorkers(models: readonly ModelInfo[]): ModelInfo[] {
  return models.flatMap((model) => {
    if (!model.efforts?.length || /\((minimal|low|medium|high|xhigh|max)\)/i.test(model.label)) return [model]
    const stem = model.id.replace(/-(minimal|low|medium|high|xhigh|max)$/i, '')
    const tiers = model.efforts.map((effort) => effort.id).filter((id): id is 'medium' | 'high' => id === 'medium' || id === 'high')
    if (!tiers.length) return [model]
    return tiers.map((tier) => ({
      id: `${stem}-${tier}`,
      label: `${model.label} (${tier[0]!.toUpperCase()}${tier.slice(1)})`,
      description: `${tier[0]!.toUpperCase()}${tier.slice(1)} effort`,
      isDefault: model.isDefault && model.defaultEffort === tier
    }))
  })
}

/** The highest `major.minor` any match of `pattern` names, as major * 1000 + minor so 3.10 is above 3.8. */
function newestVersion(pattern: RegExp, value: string): number {
  let best = 0
  for (const match of value.matchAll(pattern)) {
    if (match[1]) best = Math.max(best, Number(match[1]) * 1_000 + Number(match[2] ?? 0))
  }
  return best
}

// Ids and labels write versions as `2.5`, `5-5` or `5.5`; a Claude id may end in a date, which is not read.
const COMPOSER = /composer(?:[\s-]?(\d+)(?:[.-](\d+))?)?/g
const FLASH = /gemini[\s-]?(\d+)(?:[.-](\d+))?[\s-]?flash(?![\s-]?lite)/g
const HAIKU = /haiku(?:[\s-]?(\d+)(?:[.-](\d+))?)?/g

export const WORKER_PREFERENCES: readonly WorkerPreference[] = [
  {
    provider: 'cursor', name: 'Composer',
    matches: (model) => /composer/.test(named(model)),
    version: (model) => newestVersion(COMPOSER, named(model)),
    rank: () => 0
  },
  {
    provider: 'antigravity', name: 'Gemini Flash',
    matches: (model) => newestVersion(FLASH, named(model)) > 0 && flashTier(model) >= 0,
    version: (model) => newestVersion(FLASH, named(model)),
    rank: flashTier
  },
  {
    provider: 'claude', name: 'Haiku',
    matches: (model) => /haiku/.test(text(model)),
    version: (model) => newestVersion(HAIKU, text(model)),
    rank: () => 0
  }
]

/** A provider's preferred worker models from its live list, newest family version only, the one to use by default first; empty when it offers none. */
export function preferredModels(provider: ProviderId, models: readonly ModelInfo[]): ModelInfo[] {
  const preference = WORKER_PREFERENCES.find((entry) => entry.provider === provider)
  if (!preference) return []
  const candidates = provider === 'antigravity' ? expandAntigravityWorkers(models) : models
  const matching = candidates.filter(preference.matches)
  const newest = Math.max(...matching.map(preference.version))
  return matching.filter((model) => preference.version(model) === newest).sort((a, b) => preference.rank(a) - preference.rank(b))
}

/** Whether a provider's usage reading blocks a worker on `model` (preferred worker when null). */
export function workerUsageBlocked(
  provider: ProviderId,
  usage: UsageSnapshot | null | undefined,
  model: ModelInfo | null,
  preferred: readonly ModelInfo[]
): UsageWindow | null {
  if (!usage?.windows.length) return null
  const exhausted = usage.windows.filter((window) => window.percent >= 100)
  if (!exhausted.length) return null
  const worker = model ?? preferred[0] ?? null
  const cursorPreference = WORKER_PREFERENCES.find((entry) => entry.provider === 'cursor')
  if (provider === 'cursor' && worker && cursorPreference?.matches(worker)) {
    const scoped = new Set(['Monthly included', 'Monthly Auto'])
    return exhausted.find((window) => scoped.has(window.label)) ?? null
  }
  if (provider === 'antigravity' && worker && preferredModels('antigravity', [worker]).length) {
    // agy quota groups: Flash draws on the shared "Gemini" buckets, not Argon or Claude/GPT pools.
    return exhausted.find((window) => /^(\d+-hour|Weekly) \(Gemini\)$/.test(window.label)) ?? null
  }
  return exhausted[0] ?? null
}
