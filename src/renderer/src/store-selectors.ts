import { launchStatus, type LaunchStatus } from './launch.ts'
import { strongestEffort } from '../../shared/effort.ts'
import type { Item, ModelInfo, ProviderId } from '../../shared/types.ts'
import type { AppState, ChatView, Pane, PaneColumn } from './store.ts'

const EMPTY_VIEW: ChatView = { turns: [], turnItems: {}, queued: [], hasOlder: false }

export function paneAt(state: AppState, pane: number): Pane {
  return state.panes[pane] ?? state.panes[0]!
}

/** The model a pane's next message goes to, from its provider's live list: the one picked, else the provider's default. Undefined until the list is read. */
export function modelOf(state: AppState, pane: number): ModelInfo | undefined {
  const { provider, modelChoice } = paneAt(state, pane)
  const models = state.models[provider]
  const chosen = modelChoice[provider]?.id
  return chosen ? models?.find((model) => model.id === chosen) : models?.find((model) => model.isDefault)
}

/**
 * The effort a pane's next message is sent with: an explicit level wins; otherwise Rocket uses the
 * strongest level in the live catalog. Before the model list is read an existing pick is sent as-is.
 */
export function effortOf(state: AppState, pane: number): string | null {
  const { provider, effortChoice } = paneAt(state, pane)
  const chosen = effortChoice[provider]
  if (!chosen) return strongestEffort(modelOf(state, pane))
  if (!state.models[provider]) return chosen
  const model = modelOf(state, pane)
  return model?.efforts?.some((option) => option.id === chosen) ? chosen : strongestEffort(model)
}

export function paneColumnOf(pane: Pane): PaneColumn {
  return pane.column ?? 'main'
}

export function paneIndicesInColumn(state: AppState, column: PaneColumn): number[] {
  return state.panes.flatMap((pane, index) => (paneColumnOf(pane) === column ? [index] : []))
}

export function hasEastColumn(state: AppState): boolean {
  return state.panes.some((pane) => paneColumnOf(pane) === 'east')
}

export function eastPaneCount(state: AppState): number {
  return state.panes.filter((pane) => paneColumnOf(pane) === 'east').length
}

export function mainPaneCount(state: AppState): number {
  return state.panes.filter((pane) => paneColumnOf(pane) === 'main').length
}

export function chatIdOf(state: AppState, pane: number): string | null {
  return paneAt(state, pane).chatId
}

/** The chat the focused pane shows: what the toolbar means by "the open chat". */
export function focusedChatId(state: AppState): string | null {
  return chatIdOf(state, state.focused)
}

export function viewOf(state: AppState, chatId: string | null): ChatView {
  return (chatId && state.views[chatId]) || EMPTY_VIEW
}


/** What the chat's tab and composer show of it (shared/launch-status.ts), and whose colour. */
export function chatStatus(state: AppState, chatId: string | null, itemFor: (id: string) => Item | undefined): { status: LaunchStatus; provider: ProviderId | null } {
  if (!chatId) return { status: 'idle', provider: null }
  const last = viewOf(state, chatId).turns.at(-1)
  const status = launchStatus({ running: state.running.has(chatId), last, question: last && itemFor(`${last.id}:question`), unread: state.unread.has(chatId) })
  return { status, provider: last?.provider ?? null }
}


/** The folder a pane's chat works in, or the one new chats start in. */
export function cwdOf(state: AppState, pane: number): string {
  const chatId = chatIdOf(state, pane)
  return (state.chats.find((chat) => chat.id === chatId) ?? (chatId ? state.workerChats[chatId] : undefined))?.cwd ?? state.defaultCwd
}
