import type { ProviderId } from './types.ts'

// Which of Rocket's tools a model is offered. A tool is On (its whole definition goes ahead of every
// turn), Deferred (only its name does, and the model looks the rest up when it needs the tool) or
// Off (not offered at all). One setting applies to every provider, and a provider can override it
// per tool. Only Claude Code and Antigravity can defer a tool; for the others a deferred tool is On.
// Read by the host (what each provider's `tools/list` holds) and by the Tools panel (what that costs).

export type ToolState = 'on' | 'defer' | 'off'
export const TOOL_STATES: readonly ToolState[] = ['on', 'defer', 'off']

export type ToolScope = 'all' | ProviderId

export type ToolSettings = {
  /** The setting for every provider; a tool absent here is On. */
  all: Record<string, ToolState>
  /** A provider's own choices, which win over `all` for that provider. */
  providers: Partial<Record<ProviderId, Record<string, ToolState>>>
}

export const EMPTY_TOOL_SETTINGS: ToolSettings = { all: {}, providers: {} }

/** A model needs these before it can ask for anything else, so they are always On. */
export const LOCKED_TOOLS: readonly string[] = []

/** Providers whose CLI can leave a tool's definition out of the prompt until it is looked up. */
export const DEFER_PROVIDERS: readonly ProviderId[] = ['claude', 'antigravity']

/** What a deferred tool still costs: its name in a list. */
export const DEFERRED_NAME_BYTES = 60

export const canDefer = (provider: ProviderId): boolean => DEFER_PROVIDERS.includes(provider)
export const isLocked = (name: string): boolean => LOCKED_TOOLS.includes(name)

/**
 * Merged or removed tools. Values are the successor name, or null when the tool is gone with no
 * replacement setting (the action moved under another tool the user cannot turn off).
 */
export const RETIRED_TOOL_SUCCESSORS: Readonly<Record<string, string | null>> = {
  rocket_ui_where: null,
  rocket_ui_go: null,
  rocket_ui_act: null,
  rocket_ui_snapshot: null,
  rocket_ui: null,
  browser_run: null,
  browser_screenshot: null,
  browser_download: 'browser_save',
  chat_search: 'chat_history',
  chat_read: 'chat_history',
  rocket_tool_history: null,
  rocket_tool_review: null,
  rocket_tool_ledger: null,
  library_remove: null,
  library_list: null,
  remember: null,
  rocket_ui_run: null,
  present: null,
  web_search: null,
  ask_user: null
}

const STATE_RANK: Record<ToolState, number> = { off: 0, defer: 1, on: 2 }

function strictest(a: ToolState, b: ToolState): ToolState {
  return STATE_RANK[a] <= STATE_RANK[b] ? a : b
}

/** Fold retired tool names into their successors before `normalizeToolSettings` drops unknowns. */
export function migrateRetiredToolSettings(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw
  const record = raw as Record<string, unknown>
  const migrateMap = (map: unknown, keepOn: boolean): Record<string, ToolState> => {
    const out: Record<string, ToolState> = {}
    if (!map || typeof map !== 'object') return out
    for (const [name, state] of Object.entries(map as Record<string, unknown>)) {
      if (!isState(state)) continue
      const successor = RETIRED_TOOL_SUCCESSORS[name]
      if (successor === null) continue
      const target = successor ?? name
      if (isLocked(target)) continue
      const next = out[target] ? strictest(out[target]!, state) : state
      if (keepOn || next !== 'on') out[target] = next
    }
    return out
  }
  const providers: ToolSettings['providers'] = {}
  const saved = record.providers && typeof record.providers === 'object' ? record.providers as Record<string, unknown> : {}
  for (const id of Object.keys(saved)) {
    const map = migrateMap(saved[id], true)
    if (Object.keys(map).length) providers[id as ProviderId] = map
  }
  return { all: migrateMap(record.all, false), providers }
}

/** When a model calls a retired name, say what to use instead. */
export function retiredToolMessage(name: string): string | null {
  if (!(name in RETIRED_TOOL_SUCCESSORS)) return null
  const successor = RETIRED_TOOL_SUCCESSORS[name]
  if (successor === null) {
    return `There is no tool named ${name}; it was removed.`
  }
  return `There is no tool named ${name}; use ${successor} instead.`
}

/** The state a scope chooses for a tool, before what a provider can do. */
export function chosenState(settings: ToolSettings, scope: ToolScope, name: string): ToolState {
  if (isLocked(name)) return 'on'
  return (scope === 'all' ? undefined : settings.providers[scope]?.[name]) ?? settings.all[name] ?? 'on'
}

/** What a provider actually does with a tool: a deferral it cannot honour is On. */
export function effectiveState(settings: ToolSettings, provider: ProviderId, name: string): ToolState {
  const state = chosenState(settings, provider, name)
  return state === 'defer' && !canDefer(provider) ? 'on' : state
}

/** True when a provider's own choice differs from the setting for every provider. */
export function isOverridden(settings: ToolSettings, provider: ProviderId, name: string): boolean {
  const own = settings.providers[provider]?.[name]
  return own !== undefined && own !== (settings.all[name] ?? 'on')
}

const isState = (value: unknown): value is ToolState => typeof value === 'string' && (TOOL_STATES as readonly string[]).includes(value)

function cleanMap(raw: unknown, known: ReadonlySet<string> | null, keepOn: boolean): Record<string, ToolState> {
  const out: Record<string, ToolState> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [name, state] of Object.entries(raw as Record<string, unknown>)) {
    // For every provider, On is the default and is not kept. A provider's own On is a real choice when the setting for all is not On. A tool that no longer exists is dropped.
    if (isState(state) && (keepOn || state !== 'on') && !isLocked(name) && (!known || known.has(name))) out[name] = state
  }
  return out
}

/** Saved settings as they can be trusted. `known` drops tools that are not registered any more. */
export function normalizeToolSettings(raw: unknown, known: Iterable<string> | null = null): ToolSettings {
  const record = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const names = known ? new Set(known) : null
  const providers: ToolSettings['providers'] = {}
  const saved = record.providers && typeof record.providers === 'object' ? record.providers as Record<string, unknown> : {}
  for (const id of Object.keys(saved)) {
    const map = cleanMap(saved[id], names, true)
    if (Object.keys(map).length) providers[id as ProviderId] = map
  }
  return { all: cleanMap(record.all, names, false), providers }
}

/**
 * Apply a set of changes to one scope. A provider's own choice that matches the setting for every
 * provider is dropped, so "same as everyone" is never stored twice; a null removes the choice.
 */
export function applyToolChanges(settings: ToolSettings, scope: ToolScope, changes: Record<string, ToolState | null>): ToolSettings {
  const all = { ...settings.all }
  const providers = { ...settings.providers }
  const own = scope === 'all' ? null : { ...(providers[scope] ?? {}) }
  for (const [name, state] of Object.entries(changes)) {
    if (isLocked(name)) continue
    if (scope === 'all') {
      if (state === null || state === 'on') delete all[name]
      else all[name] = state
    } else if (state === null || state === (all[name] ?? 'on')) delete own![name]
    else own![name] = state
  }
  if (scope !== 'all') {
    if (Object.keys(own!).length) providers[scope] = own!
    else delete providers[scope]
  }
  return { all, providers }
}

export type ToolSize = { name: string; definitionBytes: number }

/** What one provider is sent ahead of every turn, given its settings. */
export function promptCost(settings: ToolSettings, scope: ToolScope, tools: ToolSize[]): { bytes: number; on: number; defer: number; off: number } {
  const total = { bytes: 0, on: 0, defer: 0, off: 0 }
  for (const tool of tools) {
    const state = scope === 'all' ? chosenState(settings, 'all', tool.name) : effectiveState(settings, scope, tool.name)
    total[state]++
    if (state === 'on') total.bytes += tool.definitionBytes
    else if (state === 'defer') total.bytes += Math.min(DEFERRED_NAME_BYTES, tool.definitionBytes)
  }
  return total
}
