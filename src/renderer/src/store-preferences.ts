import { PROVIDERS, type ModelInfo, type ProviderId } from '../../shared/types.ts'
import type { ToolbarPrefs } from './toolbar.ts'
import type { EffortChoices, ModelChoices, PaneColumn } from './store.ts'

// Preferences remain best-effort so a storage failure cannot prevent the chat from opening.
export type Selection = { provider: ProviderId; modelChoice: ModelChoices; orchestrate?: boolean; effortChoice?: EffortChoices }

const PREFS_KEY = 'rocket.prefs'
export type Prefs = {
  provider?: ProviderId
  modelChoice?: ModelChoices
  orchestrate?: boolean
  effortChoice?: EffortChoices
  selections?: Record<string, Selection>
  browserOpen?: boolean
  readingSpeed?: number
  libraryOpen?: boolean
  toolsOpen?: boolean
  libraryView?: 'grid' | 'list'
  toolbar?: ToolbarPrefs
  browserWidth?: number | null
  eastWidth?: number | null
  panes?: { chatId: string | null; tabs: string[]; key?: number; column?: PaneColumn }[]
  focused?: number
  activeChatId?: string | null
  tabs?: string[]
  cwd?: string
}

export function readPrefs(): Prefs {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Prefs
  } catch {
    return {}
  }
}

export function writePrefs(patch: Prefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ ...readPrefs(), ...patch }))
  } catch {
    // Preferences are a convenience; the app works without them.
  }
}

export function selectionFor(chatId: string | null, models: Partial<Record<ProviderId, ModelInfo[]>>): Required<Selection> {
  const saved = readPrefs()
  const own = chatId ? saved.selections?.[chatId] : undefined
  const provider = own?.provider ?? saved.provider
  const modelChoice = { ...(own?.modelChoice ?? saved.modelChoice) }
  // A remembered model the provider no longer offers would fail the turn; fall back to default.
  for (const entry of PROVIDERS) {
    const offered = models[entry.id]
    const chosen = modelChoice[entry.id]
    if (!offered?.length || !chosen) continue
    if (offered.some((model) => model.id === chosen.id)) continue
    const base = chosen.label.replace(/ \((Low|Medium|High)\)$/i, '').trim().toLowerCase()
    const folded = offered.find((model) => model.label.toLowerCase() === base)
    if (folded) modelChoice[entry.id] = { id: folded.id, label: folded.label }
    else delete modelChoice[entry.id]
  }
  const orchestrate = (own ? own.orchestrate : saved.orchestrate) === true
  const effortChoice = { ...(own?.effortChoice ?? saved.effortChoice) }
  return { provider: PROVIDERS.some((entry) => entry.id === provider) ? provider! : 'claude', modelChoice, orchestrate, effortChoice }
}

export function saveSelection(chatId: string | null, selection: Selection): void {
  const selections = readPrefs().selections
  if (chatId) writePrefs({ selections: { ...selections, [chatId]: { ...selections?.[chatId], ...selection } } })
  else writePrefs(selection)
}

export function forgetSelection(chatId: string): void {
  const saved = readPrefs()
  const { [chatId]: _gone, ...selections } = saved.selections ?? {}
  writePrefs({ selections })
}
