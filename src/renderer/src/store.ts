import type { Orchestration } from '../../shared/orchestrator.ts'
import { collectAttachments, draftOf, restoreDraft, updateDraft } from './drafts.ts'
import { useSyncExternalStore } from 'react'
import type { PhoneStatus, ChatLinkTarget, Chat, Attachment, AttachmentPreview, FileAttachment, MessageDraft, HostEvent, Item, ModelInfo, ProviderId, QueuedMessage, Turn, TurnPatch, UsageSnapshot, ToolUsagePanel } from '../../shared/types.ts'

export type ArtifactView =
  | Extract<ChatLinkTarget, { kind: 'artifact' }>
  | { kind: 'changes'; chatId: string; turnId: string; patch: TurnPatch }
  /** An attached PDF or text file; `preview` is null while it loads. */
  | { kind: 'attachment'; attachment: FileAttachment; preview: AttachmentPreview | null; error: string | null }
  /** A file opened from the library; `view` is null while it loads. */
  | { kind: 'library'; entry: LibraryEntry; view: LibraryView | null; error: string | null }
import { CHAT_UNDO_MS, PROVIDERS, TURN_PAGE } from '../../shared/types.ts'
import { applyToolChanges, EMPTY_TOOL_SETTINGS, type ToolScope, type ToolSettings, type ToolState } from '../../shared/tool-settings.ts'
import type { LibraryEntry, LibraryFilters, LibraryPreview, LibraryView } from '../../shared/library.ts'
import { call, connectHost } from './host.ts'
import { clampSpeed } from '../../shared/reading.ts'
import { DEFAULT_TOOLBAR, normalizeToolbar, type ToolbarPrefs } from './toolbar.ts'
import type { LaunchStatus } from './launch.ts'
import { eastWidthOnSidePanelClose } from './column-layout.ts'
import { forgetSelection, readPrefs, saveSelection, selectionFor, writePrefs, type Prefs } from './store-preferences.ts'
import { chatIdOf, cwdOf, eastPaneCount, effortOf, hasEastColumn, mainPaneCount, paneAt, paneColumnOf, chatStatus as selectChatStatus } from './store-selectors.ts'
export { chatIdOf, cwdOf, eastPaneCount, effortOf, focusedChatId, hasEastColumn, mainPaneCount, modelOf, paneAt, paneColumnOf, paneIndicesInColumn, viewOf } from './store-selectors.ts'

// Client state. Two kinds of subscription keep a fast token stream cheap: components that care
// about structure (which chats, which turns, which items exist) read `useApp`, and each
// transcript row reads its own item with `useItem`. A text delta therefore re-renders exactly
// one row, never the list around it.
//
// The chat card holds one to four panes, each a whole chat with its own tabs and composer. What
// a pane shows is in `panes`; what a shown chat holds (its turns, their items, what is waiting)
// is in `views`, keyed by chat, so two panes on the same chat share one copy. Every action that
// means "in this chat" takes the pane it was asked in; the toolbar acts on the focused pane.

/** The most panes the card splits into: side by side, two over one, then quadrants. */
export const MAX_PANES = 4
/** The most panes in the east chat card (right of the side panel). */
export const MAX_EAST_PANES = 2

export type PaneColumn = 'main' | 'east'

export type Pane = {
  /** Stable while the pane is open, so closing one pane never remounts another. */
  key: number
  /** Which chat card shows this pane; default main (left of the side panel). */
  column?: PaneColumn
  /** The chat on screen, or null for a new chat that has not been sent to yet. */
  chatId: string | null
  /** The chats open as tabs over this pane's composer, in the order they were opened. */
  tabs: string[]
  /** The provider chosen in this pane's chat, or for the next new one. */
  provider: ProviderId
  /** The model chosen per provider, in the same place; a provider absent here runs its own default. */
  modelChoice: ModelChoices
  /** The effort level chosen per provider; absent uses Rocket's strongest live level. */
  effortChoice: EffortChoices
  /** Orchestrate mode: the chosen model plans each message and hands work to cheaper workers. Kept per chat. */
  orchestrate: boolean
  /** Text handed back to the composer (a waiting message taken back); `at` tells one hand-back from the next. */
  restored: { text: string; at: number } | null
}

export type ChatView = {
  turns: Turn[]
  /** turnId → its item ids, in order. */
  turnItems: Record<string, string[]>
  /** Messages waiting for the chat's turn in flight to end. */
  queued: QueuedMessage[]
  /** Whether the chat has turns before the first one loaded, which come as the reader scrolls up (`loadOlder`). */
  hasOlder: boolean
}

export type AppState = {
  phone: PhoneStatus | null
  phoneSetup: { pane: number; number: string; voiceUrl: string; busy: boolean; error: string | null } | null
  ready: boolean
  chats: Chat[]
  /** Orchestrate mode's worker chats, by id: shown in a pane from their card, never in the history. */
  workerChats: Record<string, Chat>
  panes: Pane[]
  /** The pane the user last worked in: where the toolbar opens chats, and whose chat it marks. */
  focused: number
  /** Each chat on screen, keyed by chat id. */
  views: Record<string, ChatView>
  /** Chats with a turn in flight, including ones not on screen. */
  running: ReadonlySet<string>
  /** Chats whose turn completed while no pane showed them; showing one clears it. */
  unread: ReadonlySet<string>
  orchestrations: Record<string, Orchestration>
  usage: Partial<Record<ProviderId, UsageSnapshot>>
  /** Each provider's models, once read. A provider absent here has not been asked yet. */
  models: Partial<Record<ProviderId, ModelInfo[]>>
  /** What the panel beside the chat shows: a file a link opened, or what a turn changed. */
  artifact: ArtifactView | null
  /** Hands-free reading's speed, one for web pages and files alike (shared/reading.ts). */
  readingSpeed: number
  browserOpen: boolean
  /** The library beside the chat: every file the chats touched (see README.md). */
  libraryOpen: boolean
  library: LibraryState
  /** The tool-usage report beside the chat; it shares the side with the library and browser. */
  toolsOpen: boolean
  tools: ToolsState
  /** Custom labels for Library and Browser beside the usage notch. */
  toolbar: ToolbarPrefs
  /** Width of the browser pane beside the chat, in pixels (null for default ratio). */
  browserWidth: number | null
  /** Width of the east chat card from the window's right edge (null for default). */
  eastWidth: number | null
  /** The folder a new chat starts in: the last one the user chose, or their home folder. */
  defaultCwd: string
  /**
   * The chat history, open over the whole window; null while closed. `pane` is where it was opened
   * from, `target` where a pick will open: a pane, outlined behind the history, or a new one.
   */
  history: { pane: number; target: number | 'new' } | null
  /** The chat last deleted from the history, while it can still be brought back. */
  deleted: DeletedChat | null
  error: string | null
}

/** The tool-usage report's last reading. `panel` is null until the first read. */
/** `settings` are which tools each provider is offered; `scope` is the provider the table is showing, or all of them. */
export type ToolsState = { panel: ToolUsagePanel | null; settings: ToolSettings; scope: ToolScope; loaded: boolean; error: string | null; resetting: boolean }

/** `shownIn` holds the keys of the panes that showed the chat, so Undo can put it back there. */
export type DeletedChat = { chat: Chat; shownIn: number[]; at: number }

export type ModelChoices = Partial<Record<ProviderId, { id: string; label: string }>>
export type EffortChoices = Partial<Record<ProviderId, string>>

/** The library panel's shelf, filters and card pictures. Filters live here, not in the panel, because the app map sets them too. */
export type LibraryState = {
  entries: LibraryEntry[]
  loaded: boolean
  error: string | null
  filters: LibraryFilters
  view: 'grid' | 'list'
  /** The card last opened, outlined when the grid comes back. */
  selected: string | null
  /** A card's picture: absent until asked for, null while it is made. */
  previews: Record<string, LibraryPreview | null>
}

const prefs = readPrefs()

let nextPaneKey = 1

function newPane(chatId: string | null = null, tabs: string[] = [], column: PaneColumn = 'main'): Pane {
  return { key: nextPaneKey++, chatId, tabs, column, restored: null, ...selectionFor(chatId, state.models) }
}

let state: AppState = {
  artifact: null,
  phone: null,
  phoneSetup: null,
  ready: false,
  chats: [],
  workerChats: {},
  panes: [],
  focused: 0,
  views: {},
  running: new Set(),
  unread: new Set(),
  orchestrations: {},
  usage: {},
  models: {},
  readingSpeed: clampSpeed(prefs.readingSpeed ?? 1),
  browserOpen: prefs.browserOpen === true,
  libraryOpen: prefs.libraryOpen === true,
  toolsOpen: prefs.toolsOpen === true,
  tools: { panel: null, settings: EMPTY_TOOL_SETTINGS, scope: 'all', loaded: false, error: null, resetting: false },
  library: { entries: [], loaded: false, error: null, filters: {}, view: prefs.libraryView === 'list' ? 'list' : 'grid', selected: null, previews: {} },
  toolbar: normalizeToolbar(prefs.toolbar),
  browserWidth: typeof prefs.browserWidth === 'number' ? prefs.browserWidth : null,
  eastWidth: typeof prefs.eastWidth === 'number' ? prefs.eastWidth : null,
  defaultCwd: prefs.cwd || window.rocket.homeDir,
  history: null,
  deleted: null,
  error: null
}
// The first pane exists before anything is loaded, so the composer has somewhere to be.
state.panes = [newPane()]
const items = new Map<string, Item>()
const stateListeners = new Set<() => void>()
const itemListeners = new Map<string, Set<() => void>>()

function setState(patch: Partial<AppState>): void {
  state = { ...state, ...patch }
  for (const listener of stateListeners) listener()
}

function notifyItem(id: string): void {
  for (const listener of itemListeners.get(id) ?? []) listener()
}

export function useApp<T>(select: (state: AppState) => T): T {
  return useSyncExternalStore(
    (listener) => {
      stateListeners.add(listener)
      return () => { stateListeners.delete(listener) }
    },
    () => select(state)
  )
}

/** An item as it stands, without subscribing. For what never changes about it, such as its type. */
export function peekItem(id: string): Item | undefined {
  return items.get(id)
}

export function useItem(id: string): Item | undefined {
  return useSyncExternalStore(
    (listener) => {
      let set = itemListeners.get(id)
      if (!set) itemListeners.set(id, set = new Set())
      set.add(listener)
      return () => {
        set.delete(listener)
        if (set.size === 0) itemListeners.delete(id)
      }
    },
    () => items.get(id)
  )
}

/** A string read from several items, read again whenever any of them changes. A string, so equal readings do not render. */
export function useItemsValue(ids: string[], read: (items: Array<Item | undefined>) => string): string {
  const key = ids.join(' ')
  return useSyncExternalStore(
    (listener) => {
      const sets = key.split(' ').filter(Boolean).map((id) => {
        let set = itemListeners.get(id)
        if (!set) itemListeners.set(id, set = new Set())
        set.add(listener)
        return [id, set] as const
      })
      return () => {
        for (const [id, set] of sets) {
          set.delete(listener)
          if (set.size === 0) itemListeners.delete(id)
        }
      }
    },
    () => read(ids.map((id) => items.get(id)))
  )
}

// ── Reading panes ─────────────────────────────────────────────────────

export function chatStatus(state: AppState, chatId: string | null): { status: LaunchStatus; provider: ProviderId | null } {
  return selectChatStatus(state, chatId, (id) => items.get(id))
}



function patchPane(pane: number, patch: Partial<Pane>): void {
  setState({ panes: state.panes.map((entry, index) => (index === pane ? { ...entry, ...patch } : entry)) })
}

function patchView(chatId: string, patch: Partial<ChatView>): void {
  const view = state.views[chatId]
  if (view) setState({ views: { ...state.views, [chatId]: { ...view, ...patch } } })
}

function savePanes(): void {
  writePrefs({
    panes: state.panes.map((pane) => ({ chatId: pane.chatId, tabs: pane.tabs, key: pane.key, column: paneColumnOf(pane) })),
    focused: state.focused
  })
}

// ── Events ────────────────────────────────────────────────────────────

function sortChats(chats: Chat[]): Chat[] {
  return [...chats].sort((a, b) => b.updatedAt - a.updatedAt)
}

function putItem(chatId: string, item: Item): void {
  const known = items.has(item.id)
  items.set(item.id, item)
  if (known) {
    notifyItem(item.id)
    return
  }
  const view = state.views[chatId]!
  const list = view.turnItems[item.turnId] ?? []
  patchView(chatId, { turnItems: { ...view.turnItems, [item.turnId]: [...list, item.id] } })
}

function applyEvents(events: HostEvent[]): void {
  for (const event of events) {
    switch (event.type) {
      case 'orchestrator':
        setState({ orchestrations: { ...state.orchestrations, [event.run.chatId]: event.run } })
        void refreshOrchestratorArtifact(event.run.progressFile)
        break
      case 'item':
        if (!state.views[event.chatId]) break
        putItem(event.chatId, event.item)
        break
      case 'delta': {
        const item = state.views[event.chatId] ? items.get(event.itemId) : undefined
        if (!item) break
        if (item.type === 'assistant' || item.type === 'reasoning') items.set(item.id, { ...item, text: item.text + event.delta })
        else if (item.type === 'tool') items.set(item.id, { ...item, output: item.output + event.delta })
        notifyItem(item.id)
        break
      }
      case 'turn': {
        const { turn } = event
        const running = new Set(state.running)
        if (turn.status === 'running') running.add(turn.chatId)
        else running.delete(turn.chatId)
        const unread = new Set(state.unread)
        if (turn.status === 'running') unread.delete(turn.chatId)
        else if (turn.status === 'completed' && state.running.has(turn.chatId) && !state.panes.some((pane) => pane.chatId === turn.chatId)) unread.add(turn.chatId)
        setState({ running, unread })
        const view = state.views[turn.chatId]
        // A turn above the loaded ones changed; it is read as it stands when the reader gets there.
        const above = view && view.hasOlder && !view.turns.some((entry) => entry.id === turn.id) && turn.startedAt < (view.turns[0]?.startedAt ?? 0)
        if (view && !above) {
          patchView(turn.chatId, {
            turns: view.turns.some((entry) => entry.id === turn.id)
              ? view.turns.map((entry) => (entry.id === turn.id ? turn : entry))
              : [...view.turns, turn]
          })
        }
        break
      }
      case 'chat': {
        // A worker's chat (Orchestrate mode) opens from its card, never from the history.
        if (event.chat.parentId) {
          setState({ workerChats: { ...state.workerChats, [event.chat.id]: event.chat } })
          break
        }
        const rest = state.chats.filter((chat) => chat.id !== event.chat.id)
        setState({ chats: sortChats([...rest, event.chat]) })
        break
      }
      case 'chatDeleted':
        updateDraft(event.chatId, { text: '', attachments: [] })
        setState({ chats: state.chats.filter((chat) => chat.id !== event.chatId) })
        forgetSelection(event.chatId)
        // Closing a pane shifts the ones after it, so the panes are walked from the end.
        for (let index = state.panes.length - 1; index >= 0; index--) {
          if (state.panes[index]!.tabs.includes(event.chatId)) closeTab(event.chatId, index)
        }
        break
      case 'usage':
        setState({ usage: { ...state.usage, [event.snapshot.provider]: event.snapshot } })
        break
      case 'queue':
        if (state.views[event.chatId]) patchView(event.chatId, { queued: event.queued })
        break
      case 'library':
        if (state.library.loaded) scheduleLibraryLoad()
        break
    }
  }
}

// ── Showing chats ─────────────────────────────────────────────────────

/**
 * Drop the views of chats no pane has open any more, and the items that were theirs. A chat open
 * as a tab keeps its view, which live events keep current, so going back to it asks the host for
 * nothing.
 */
function pruneViews(panes: Pane[]): Record<string, ChatView> {
  const open = new Set(panes.flatMap((pane) => [pane.chatId, ...pane.tabs]))
  const views: Record<string, ChatView> = {}
  for (const [chatId, view] of Object.entries(state.views)) {
    if (open.has(chatId)) views[chatId] = view
    else dropItems(view.turnItems)
  }
  return views
}

function dropItems(turnItems: Record<string, string[]>): void {
  for (const ids of Object.values(turnItems)) for (const id of ids) items.delete(id)
}

/**
 * A kept chat cut back to its newest page as it comes back on screen, so returning to it costs
 * the same however far up it was read. Not while another pane shows it, which would lose its place.
 */
function newestPage(view: ChatView): ChatView {
  if (view.turns.length <= TURN_PAGE) return view
  const turns = view.turns.slice(-TURN_PAGE)
  const kept = new Set(turns.map((turn) => turn.id))
  const turnItems: Record<string, string[]> = {}
  for (const [turnId, ids] of Object.entries(view.turnItems)) {
    if (kept.has(turnId)) turnItems[turnId] = ids
    else dropItems({ [turnId]: ids })
  }
  return { ...view, turns, turnItems, hasOlder: true }
}

/** What `chat.open` gave for a chat; without one, the chat's kept view is shown. */
type Page = { turns: Turn[]; items: Item[]; queued: QueuedMessage[]; hasOlder: boolean }

function showChat(pane: number, chatId: string | null, page?: Page): void {
  linkRequest++
  setState({ artifact: null })
  const running = new Set(state.running)
  for (const turn of page?.turns ?? []) if (turn.status === 'running') running.add(turn.chatId)
  const current = paneAt(state, pane)
  const tabs = chatId && !current.tabs.includes(chatId) ? [...current.tabs, chatId] : current.tabs
  const panes = state.panes.map((entry, index) => (index === pane ? { ...entry, chatId, tabs, restored: null, ...selectionFor(chatId, state.models) } : entry))
  const views = pruneViews(panes)
  if (chatId && page) {
    // A fresh snapshot replaces whatever another pane loaded of the same chat; it is the newer.
    if (views[chatId]) dropItems(views[chatId].turnItems)
    const turnItems: Record<string, string[]> = {}
    for (const item of page.items) {
      items.set(item.id, item)
      ;(turnItems[item.turnId] ??= []).push(item.id)
    }
    views[chatId] = { turns: page.turns, turnItems, queued: page.queued, hasOlder: page.hasOlder }
  } else if (chatId && views[chatId] && !state.panes.some((entry, index) => index !== pane && entry.chatId === chatId)) {
    views[chatId] = newestPage(views[chatId])
  }
  const unread = new Set(state.unread)
  if (chatId) unread.delete(chatId)
  setState({ panes, views, running, unread })
  savePanes()
}

function setTabs(pane: number, tabs: string[]): void {
  patchPane(pane, { tabs })
  // A tab closed in the background lets its chat go.
  setState({ views: pruneViews(state.panes) })
  savePanes()
}

function fail(error: unknown): void {
  setState({ error: error instanceof Error ? error.message : String(error) })
}

export function dismissError(): void {
  setState({ error: null })
}

/** Show a chat (or the new-chat screen) in a pane; the focused one unless said otherwise. */
export async function openChat(chatId: string | null, pane: number = state.focused): Promise<void> {
  if (chatId === null) {
    showChat(pane, null)
    return
  }
  // A chat open as a tab is kept current by live events, so it is shown as it stands.
  if (state.views[chatId]) {
    showChat(pane, chatId)
    return
  }
  try {
    const snapshot = await call('chat.open', { chatId })
    showChat(pane, chatId, { turns: snapshot.turns, items: snapshot.items, queued: snapshot.queued ?? [], hasOlder: snapshot.hasOlder })
  } catch (error) {
    setTabs(pane, paneAt(state, pane).tabs.filter((id) => id !== chatId))
    showChat(pane, null)
    fail(error)
  }
}

/**
 * Close a chat's tab in a pane. The chat stays in the history; closing the open one moves to its
 * neighbour. A pane whose last tab closes goes away, unless it is the only pane: that one shows
 * the new-chat screen instead.
 */
export function closeTab(chatId: string, pane: number): void {
  const current = paneAt(state, pane)
  const index = current.tabs.indexOf(chatId)
  if (index === -1) return
  const tabs = current.tabs.filter((id) => id !== chatId)
  if (tabs.length === 0 && state.panes.length > 1) {
    closePane(pane)
    return
  }
  setTabs(pane, tabs)
  if (current.chatId === chatId) void openChat(tabs[index] ?? tabs[index - 1] ?? null, pane)
}

// ── Panes ─────────────────────────────────────────────────────────────

export function focusPane(pane: number): void {
  if (pane === state.focused || !state.panes[pane]) return
  setState({ focused: pane })
  savePanes()
}

/** Add a pane after the one asked from, showing the new-chat screen, and give it the focus. */
export function addPane(after: number = state.focused, column?: PaneColumn): void {
  if (state.panes.length >= MAX_PANES) return
  const target = column ?? paneColumnOf(paneAt(state, after))
  if (target === 'east' && eastPaneCount(state) >= MAX_EAST_PANES) return
  // A new east card starts even with the main one, not at a width saved for an earlier one.
  if (target === 'east' && eastPaneCount(state) === 0) setEastWidth(null, true)
  const panes = [...state.panes]
  const at = target === 'east' ? panes.length : Math.min(after + 1, panes.length)
  panes.splice(at, 0, newPane(null, [], target))
  setState({ panes, focused: at })
  savePanes()
  if (target === 'east' && !state.browserOpen && !state.libraryOpen && !state.toolsOpen && state.artifact === null) {
    setBrowserOpen(true, true)
  }
}

/** Move a pane between the main and east chat cards. */
export function movePane(pane: number, column: PaneColumn): void {
  if (!state.panes[pane] || paneColumnOf(state.panes[pane]!) === column) return
  if (column === 'east' && eastPaneCount(state) >= MAX_EAST_PANES) return
  if (column === 'east' && mainPaneCount(state) <= 1 && paneColumnOf(state.panes[pane]!) === 'main') return
  if (column === 'east' && eastPaneCount(state) === 0) setEastWidth(null, true)
  patchPane(pane, { column })
  savePanes()
  if (column === 'east' && !state.browserOpen && !state.libraryOpen && !state.toolsOpen && state.artifact === null) {
    setBrowserOpen(true, true)
  }
}

/** Close a pane; the others take its room. The only pane cannot close. */
export function closePane(pane: number): void {
  if (state.panes.length <= 1 || !state.panes[pane]) return
  const panes = state.panes.filter((_, index) => index !== pane)
  if (!panes.some(entry => paneColumnOf(entry) === 'main')) panes[0] = { ...panes[0]!, column: 'main' }
  const focused = state.focused > pane || state.focused >= panes.length ? Math.max(0, state.focused - 1) : state.focused
  setState({ panes, views: pruneViews(panes), focused })
  savePanes()
}

// ── Sending ───────────────────────────────────────────────────────────

/** Send in a pane's chat, creating one first when the composer is on the new-chat screen. */
export async function send(pane: number, text: string, attachments: Attachment[] = [], options: { preserveDraft?: boolean } = {}): Promise<boolean> {
  try {
    const current = paneAt(state, pane)
    let chatId = current.chatId
    if (!chatId) {
      const chat = await call('chat.create', { cwd: state.defaultCwd })
      saveSelection(chat.id, { provider: current.provider, modelChoice: current.modelChoice, orchestrate: current.orchestrate, effortChoice: current.effortChoice })
      chatId = chat.id
    }
    await call('chat.send', { chatId, provider: current.provider, model: current.modelChoice[current.provider]?.id ?? null, effort: effortOf(state, pane), text, attachmentIds: attachments.map(each => each.id), ...(current.orchestrate ? { orchestrate: true } : {}) })
    // Transcript choices send their own text and leave unrelated composer text/files alone.
    if (!options.preserveDraft) updateDraft(current.chatId ?? `new:${current.key}`, { text: '', attachments: [], sending: false, error: null })
    const at = state.panes.findIndex(entry => entry.key === current.key && entry.chatId === current.chatId)
    if (!current.chatId && at >= 0) await openChat(chatId, at)
    return true
  } catch (error) {
    fail(error)
    return false
  }
}

/**
 * Have the host warm up the chosen provider for a pane's chat (or for the next new one), so the
 * message being typed does not wait on a cold start. Costs nothing to repeat.
 */
export function prepare(pane: number): void {
  const { chatId, provider, modelChoice } = paneAt(state, pane)
  if (!state.ready || (chatId && state.running.has(chatId))) return
  void call('chat.prepare', { chatId, cwd: state.defaultCwd, provider, model: modelChoice[provider]?.id ?? null }).catch(() => {})
}

/** Stop a pane's turn. Messages that were waiting on it come back to the composer. */
export function stop(pane: number): void {
  const chatId = chatIdOf(state, pane)
  if (!chatId) return
  void call('chat.stop', { chatId })
    .then((withdrawn) => { if (withdrawn) restore(pane, withdrawn, chatId) })
    .catch(fail)
}

/** Stop a pane's turn and send what was waiting on it straight away. */
export function sendNow(pane: number): void {
  const chatId = chatIdOf(state, pane)
  if (chatId) void call('chat.stop', { chatId, sendQueued: true }).catch(fail)
}

/** Take a waiting message back into the composer. */
export function editQueued(pane: number, id: string): void {
  const chatId = chatIdOf(state, pane)
  if (!chatId) return
  void call('chat.unqueue', { chatId, id }).then((text) => restore(pane, text, chatId)).catch(fail)
}

function restore(pane: number, message: string | MessageDraft, chatId: string): void {
  restoreDraft(chatId, message)
  if (state.panes[pane]?.chatId === chatId) patchPane(pane, { restored: { text: '', at: Date.now() } })
}

/** Answer a question a model asked in a pane's chat; the provider picked in its composer takes the reply. */
export async function answerQuestion(pane: number, itemId: string, answer: string): Promise<void> {
  const { chatId, provider, modelChoice } = paneAt(state, pane)
  if (!chatId) return
  try {
    await call('question.answer', { chatId, itemId, answer, provider, model: modelChoice[provider]?.id ?? null, effort: effortOf(state, pane) })
  } catch (error) {
    fail(error)
  }
}

// ── History ───────────────────────────────────────────────────────────

export function openHistory(pane: number = state.focused): void {
  setState({ history: { pane, target: pane } })
}

export function setHistoryTarget(target: number | 'new'): void {
  if (state.history) setState({ history: { ...state.history, target } })
}

export function closeHistory(): void {
  if (state.history) setState({ history: null })
}

let deletedTimer: ReturnType<typeof setTimeout> | undefined

/**
 * Delete a chat so it can be undone for CHAT_UNDO_MS: it leaves the list and its tabs at once, and
 * the host removes it for good when the time is up. Its drafts and model choice are kept until
 * then (the host's chatDeleted clears them), so Undo brings back the chat exactly as it was.
 */
export function deleteChat(chatId: string): void {
  const chat = state.chats.find((entry) => entry.id === chatId)
  if (!chat) return
  const shownIn = state.panes.filter((pane) => pane.chatId === chatId).map((pane) => pane.key)
  const deleted = { chat, shownIn, at: Date.now() }
  setState({ chats: state.chats.filter((entry) => entry.id !== chatId), deleted })
  // Closing a pane shifts the ones after it, so the panes are walked from the end.
  for (let index = state.panes.length - 1; index >= 0; index--) {
    if (state.panes[index]!.tabs.includes(chatId)) closeTab(chatId, index)
  }
  clearTimeout(deletedTimer)
  deletedTimer = setTimeout(() => { if (state.deleted === deleted) setState({ deleted: null }) }, CHAT_UNDO_MS)
  void call('chat.delete', { chatId, undoable: true }).catch((error) => {
    if (!state.chats.some((entry) => entry.id === chatId)) setState({ chats: sortChats([...state.chats, chat]) })
    if (state.deleted === deleted) setState({ deleted: null })
    fail(error)
  })
}

/** Bring back the chat last deleted, into the panes it was showing in. */
export async function undoDelete(): Promise<void> {
  const deleted = state.deleted
  if (!deleted) return
  clearTimeout(deletedTimer)
  setState({ deleted: null })
  try {
    const chat = await call('chat.restore', { chatId: deleted.chat.id })
    setState({ chats: sortChats([...state.chats.filter((entry) => entry.id !== chat.id), chat]) })
    const panes = deleted.shownIn.map((key) => state.panes.findIndex((pane) => pane.key === key)).filter((index) => index >= 0)
    // A pane that closed with the chat's last tab is gone; the chat comes back in the focused one.
    if (deleted.shownIn.length && !panes.length) panes.push(state.focused)
    for (const pane of panes) await openChat(chat.id, pane)
  } catch (error) {
    fail(error)
  }
}

export async function renameChat(chatId: string, title: string): Promise<void> {
  const chat = state.chats.find((entry) => entry.id === chatId)
  if (!chat || chat.title === title.trim()) return
  try {
    await call('chat.rename', { chatId, title })
  } catch (error) {
    fail(error)
  }
}

function syncPhoneSelection(pane: number): void {
  const selected = paneAt(state, pane)
  if (selected.chatId && state.phone?.chatId === selected.chatId) {
    void call('phone.selection', { chatId: selected.chatId, provider: selected.provider, model: selected.modelChoice[selected.provider]?.id ?? null, orchestrate: selected.orchestrate })
      .then(phone => setState({ phone })).catch(fail)
  }
}

export function setProvider(pane: number, provider: ProviderId): void {
  const current = paneAt(state, pane)
  patchPane(pane, { provider })
  saveSelection(current.chatId, { provider, modelChoice: current.modelChoice, orchestrate: current.orchestrate })
  syncPhoneSelection(pane)
}

/**
 * Show a worker's chat (Orchestrate mode) in a pane of its own beside `pane`, or in `pane` when
 * the card already holds four. A card from before this run names a chat the window has not
 * heard of, so the chat is known from the card and its parent.
 */
export async function openWorker(pane: number, item: Extract<Item, { type: 'worker' }>, parentId: string): Promise<void> {
  if (!state.workerChats[item.chatId]) {
    const parent = state.chats.find((chat) => chat.id === parentId)
    const chat: Chat = { id: item.chatId, title: `Worker: ${item.brief.slice(0, 60)}`, cwd: parent?.cwd ?? state.defaultCwd, lastProvider: item.provider, createdAt: item.startedAt, updatedAt: item.endedAt ?? item.startedAt, parentId }
    setState({ workerChats: { ...state.workerChats, [chat.id]: chat } })
  }
  // A message typed in the worker's chat goes to the worker's model, and is not orchestrated.
  if (!readPrefs().selections?.[item.chatId]) {
    saveSelection(item.chatId, { provider: item.provider, modelChoice: item.model === 'default' ? {} : { [item.provider]: { id: item.model, label: item.modelLabel } }, orchestrate: false })
  }
  const shown = state.panes.findIndex((entry) => entry.chatId === item.chatId)
  if (shown >= 0) { focusPane(shown); return }
  if (state.panes.length < MAX_PANES) {
    addPane(pane)
    await openChat(item.chatId, pane + 1)
  } else await openChat(item.chatId, pane)
}

/** Turn Orchestrate mode on or off for a pane's chat (or the next new one); it stays as set for that chat. */
export function setOrchestrate(pane: number, orchestrate: boolean): void {
  const current = paneAt(state, pane)
  patchPane(pane, { orchestrate })
  saveSelection(current.chatId, { provider: current.provider, modelChoice: current.modelChoice, orchestrate })
  syncPhoneSelection(pane)
}

/** Pick a provider's effort level, or null to go back to the model's default. Kept per chat, like the model. */
export function selectEffort(pane: number, provider: ProviderId, effort: string | null): void {
  const current = paneAt(state, pane)
  const effortChoice = { ...current.effortChoice }
  if (effort) effortChoice[provider] = effort
  else delete effortChoice[provider]
  patchPane(pane, { effortChoice })
  saveSelection(current.chatId, { provider: current.provider, modelChoice: current.modelChoice, orchestrate: current.orchestrate, effortChoice })
}

/** Pick a provider's model, or null to go back to that provider's default. Also selects the provider. */
export function selectModel(pane: number, provider: ProviderId, model: ModelInfo | null): void {
  const current = paneAt(state, pane)
  const modelChoice = { ...current.modelChoice }
  if (model) modelChoice[provider] = { id: model.id, label: model.label }
  else delete modelChoice[provider]
  patchPane(pane, { provider, modelChoice })
  saveSelection(current.chatId, { provider, modelChoice, orchestrate: current.orchestrate })
  syncPhoneSelection(pane)
}

const MODELS_REUSE_MS = 10 * 60_000
const modelLoads = new Map<ProviderId, Promise<void>>()
const modelLoadedAt = new Map<ProviderId, number>()

/** A billing change can replace the whole catalog, including a read already in flight. */
export function refreshModels(provider: ProviderId): void {
  modelLoads.delete(provider)
  modelLoadedAt.delete(provider)
  setState({ models: { ...state.models, [provider]: undefined } })
  void loadModels(provider)
}

/** Read a provider's models on first open and refresh after the host's cache window; an empty or failed read can be tried again. */
export function loadModels(provider: ProviderId): Promise<void> {
  const inflight = modelLoads.get(provider)
  if (inflight) return inflight
  const loadedAt = modelLoadedAt.get(provider)
  if (loadedAt !== undefined && Date.now() - loadedAt < MODELS_REUSE_MS) return Promise.resolve()
  const load = call('models.list', { provider }).then((models) => {
    if (modelLoads.get(provider) !== load) return
    if (models.length > 0) modelLoadedAt.set(provider, Date.now())
    else modelLoadedAt.delete(provider)
    setState({ models: { ...state.models, [provider]: models } })
    // Drops a remembered model the provider no longer offers; other chats drop theirs when shown.
    setState({ panes: state.panes.map((pane) => ({ ...pane, modelChoice: selectionFor(pane.chatId, state.models).modelChoice })) })
  }).catch(() => {
    if (modelLoads.get(provider) !== load) return
    if (!state.models[provider]) setState({ models: { ...state.models, [provider]: [] } })
  }).finally(() => {
    if (modelLoads.get(provider) === load) modelLoads.delete(provider)
  })
  modelLoads.set(provider, load)
  return load
}

/** Commit neighboring column sizes together so subscribers never see half a resize. */
export function setColumnWidths(widths: { browserWidth?: number | null; eastWidth?: number | null }, save = true): void {
  setState(widths)
  if (save) writePrefs(widths)
}

export function setBrowserWidth(browserWidth: number | null, save: boolean): void {
  setState({ browserWidth })
  if (save) writePrefs({ browserWidth })
}

export function setEastWidth(eastWidth: number | null, save: boolean): void {
  setState({ eastWidth })
  if (save) writePrefs({ eastWidth })
}

/**
 * One reading speed everywhere. Main keeps the browser's (it scrolls web pages), so a change made
 * here is passed on to it, and one made there (Alt+↑/↓ in a page) comes back through `fromBrowser`.
 */
export function setReadingSpeed(speed: number, fromBrowser = false): void {
  const readingSpeed = clampSpeed(speed)
  if (readingSpeed === state.readingSpeed) return
  setState({ readingSpeed })
  writePrefs({ readingSpeed })
  if (!fromBrowser) window.rocket.browser.send({ type: 'readingSpeed', speed: readingSpeed })
}

export function patchToolbar(patch: Partial<ToolbarPrefs>): void {
  const toolbar = { ...state.toolbar, ...patch }
  setState({ toolbar })
  writePrefs({ toolbar })
}

/** Clear custom section names back to Library and Browser. */
export function resetToolbar(): void {
  patchToolbar({ ...DEFAULT_TOOLBAR })
}

/** The side panel the toolbar shows as on: an artifact covers them all. */
export function sideShown(state: AppState): 'tools' | 'library' | 'browser' | null {
  if (state.artifact) return null
  if (state.toolsOpen) return 'tools'
  if (state.libraryOpen) return 'library'
  return state.browserOpen ? 'browser' : null
}

export function sidePanelOpen(state: AppState): boolean {
  return state.artifact !== null || state.toolsOpen || state.libraryOpen || state.browserOpen
}

function sidePanelCloseRebalance(patch: Partial<AppState>, wasOpen: boolean): Partial<AppState> {
  const next = { ...state, ...patch }
  const eastWidth = eastWidthOnSidePanelClose({
    hadSidePanel: wasOpen,
    sidePanelOpen: sidePanelOpen(next),
    hasEastColumn: hasEastColumn(next),
    eastWidth: state.eastWidth
  })
  return eastWidth === undefined ? {} : { eastWidth }
}

export function setBrowserOpen(browserOpen: boolean, persist = true): void {
  linkRequest++
  const wasPanel = sidePanelOpen(state)
  const others = browserOpen ? { libraryOpen: false, toolsOpen: false } : {}
  const patch = { browserOpen, ...others, artifact: null }
  const rebalance = sidePanelCloseRebalance(patch, wasPanel)
  setState({ ...patch, ...rebalance })
  if (persist) writePrefs({ ...patch, ...rebalance })
}

// ── Library ───────────────────────────────────────────────────────────

/** Show or hide the library beside the chat; it takes the side from the browser. */
export function setLibraryOpen(libraryOpen: boolean): void {
  linkRequest++
  const wasPanel = sidePanelOpen(state)
  const others = libraryOpen ? { browserOpen: false, toolsOpen: false } : {}
  const patch = { libraryOpen, ...others, artifact: null }
  const rebalance = sidePanelCloseRebalance(patch, wasPanel)
  setState({ ...patch, ...rebalance })
  writePrefs({ ...patch, ...rebalance })
  if (libraryOpen && !state.library.loaded) void loadLibrary()
}

// ── Tool usage ────────────────────────────────────────────────────────

/** Show or hide the tool-usage report beside the chat; it takes the side from the library and browser. */
export function setToolsOpen(toolsOpen: boolean): void {
  linkRequest++
  const wasPanel = sidePanelOpen(state)
  const others = toolsOpen ? { browserOpen: false, libraryOpen: false } : {}
  const patch = { toolsOpen, ...others, artifact: null }
  const rebalance = sidePanelCloseRebalance(patch, wasPanel)
  setState({ ...patch, ...rebalance })
  writePrefs({ ...patch, ...rebalance })
  if (toolsOpen) void loadTools()
}

/** Start a new chat in a pane and return its id (always real, never the draft placeholder). */
export async function beginNewChat(pane: number = state.focused): Promise<string> {
  const current = paneAt(state, pane)
  const priorDraftKey = current.chatId ? null : `new:${current.key}`
  const draft = priorDraftKey ? draftOf(priorDraftKey) : { text: '', attachments: [] as Attachment[] }
  const chat = await call('chat.create', { cwd: state.defaultCwd })
  setState({ chats: sortChats([...state.chats, chat]) })
  showChat(pane, chat.id, { turns: [], items: [], queued: [], hasOlder: false })
  if (draft.text || draft.attachments.length) updateDraft(chat.id, { text: draft.text, attachments: draft.attachments })
  if (priorDraftKey) updateDraft(priorDraftKey, { text: '', attachments: [] })
  return chat.id
}

/** Give a draft pane a real chat id as soon as it is opened, so scripts can name it before the first send. */
export async function allocateChatForPane(pane: number = state.focused): Promise<string> {
  const current = paneAt(state, pane)
  if (current.chatId) return current.chatId
  return beginNewChat(pane)
}

/** Read the ledger's digest from the host. Opening the panel and its Refresh button both call this. */
export async function loadTools(): Promise<void> {
  try {
    const [panel, settings] = await Promise.all([call('toolLedger.loadPanel', {}), call('toolSettings.get', {})])
    setState({ tools: { ...state.tools, panel, settings, loaded: true, error: null } })
  } catch (error) {
    setState({ tools: { ...state.tools, loaded: true, error: error instanceof Error ? error.message : 'The tool history could not be read. Close the panel and open it again.' } })
  }
}

export function setToolsScope(scope: ToolScope): void {
  setState({ tools: { ...state.tools, scope } })
}

/** Change which tools a scope offers. The panel shows the choice at once and the host keeps it. */
export async function setToolStates(scope: ToolScope, changes: Record<string, ToolState | null>): Promise<void> {
  const before = state.tools.settings
  setState({ tools: { ...state.tools, settings: applyToolChanges(before, scope, changes) } })
  try {
    setState({ tools: { ...state.tools, settings: await call('toolSettings.set', { scope, changes }) } })
  } catch (error) {
    setState({ tools: { ...state.tools, settings: before }, error: error instanceof Error ? error.message : 'The tool setting could not be saved. Try again.' })
  }
}

/** Clear the ledger and start a fresh period (the same reset as `npm run tools:telemetry -- --reset`). */
export async function resetTools(): Promise<void> {
  setState({ tools: { ...state.tools, resetting: true } })
  try {
    await call('toolLedger.reset', {})
  } finally {
    setState({ tools: { ...state.tools, resetting: false } })
  }
  await loadTools()
}

export function patchLibrary(patch: Partial<LibraryState>): void {
  setState({ library: { ...state.library, ...patch } })
  if (patch.view) writePrefs({ libraryView: patch.view })
}

/** Read the shelf from the host. Card pictures of files that changed are asked for again. */
export async function loadLibrary(): Promise<void> {
  try {
    const entries = await call('library.list', {})
    const kept = new Set(entries.map((entry) => `${entry.id}:${entry.size}`))
    const previous = new Map(state.library.entries.map((entry) => [entry.id, `${entry.id}:${entry.size}`]))
    const previews = Object.fromEntries(Object.entries(state.library.previews).filter(([id]) => previous.has(id) && kept.has(previous.get(id)!)))
    patchLibrary({ entries, previews, loaded: true, error: null })
  } catch (error) {
    patchLibrary({ loaded: true, error: error instanceof Error ? error.message : 'The library could not be read. Close it and open it again.' })
  }
}

let libraryTimer: ReturnType<typeof setTimeout> | null = null
/** Several files often arrive together at a turn's end; the shelf is read once for them. */
function scheduleLibraryLoad(): void {
  if (libraryTimer) clearTimeout(libraryTimer)
  libraryTimer = setTimeout(() => { libraryTimer = null; void loadLibrary() }, 250)
}

/** Ask for a card's picture once; the grid calls this as a card scrolls into view. */
export async function loadLibraryPreview(id: string): Promise<void> {
  if (id in state.library.previews) return
  patchLibrary({ previews: { ...state.library.previews, [id]: null } })
  let preview: LibraryPreview
  try {
    preview = await call('library.preview', { id })
  } catch {
    preview = { type: 'none' }
  }
  patchLibrary({ previews: { ...state.library.previews, [id]: preview } })
}

/** Remove a file from the library shelf; the file on disk and chat attachments stay. */
export async function deleteLibraryEntry(id: string): Promise<void> {
  await call('library.remove', { id })
  if (state.artifact?.kind === 'library' && state.artifact.entry.id === id) setState({ artifact: null })
  const previews = { ...state.library.previews }
  delete previews[id]
  patchLibrary({
    selected: state.library.selected === id ? null : state.library.selected,
    previews
  })
  await loadLibrary()
}

/** Open a library file in the side panel, over the library; closing it brings the library back. */
export async function openLibraryEntry(id: string): Promise<void> {
  const entry = state.library.entries.find((each) => each.id === id)
  if (!entry) throw new Error(`There is no library file "${id}". Its id may have changed; list the library again.`)
  const request = ++linkRequest
  patchLibrary({ selected: id })
  setState({ artifact: { kind: 'library', entry, view: null, error: null } })
  try {
    const view = await call('library.view', { id })
    if (request === linkRequest) setState({ artifact: { kind: 'library', entry, view, error: null } })
  } catch (error) {
    if (request === linkRequest) setState({ artifact: { kind: 'library', entry, view: null, error: error instanceof Error ? error.message : 'This file could not be shown. Open the library again.' } })
  }
}

/**
 * Fetch the output a page left out of a finished tool call (`outputLength`), when its step is
 * opened. The row re-renders with it; a call that has since gone keeps showing none.
 */
export async function loadOutput(chatId: string, itemId: string): Promise<void> {
  const item = items.get(itemId)
  if (item?.type !== 'tool' || !item.outputLength || item.output) return
  try {
    const output = await call('item.output', { chatId, itemId })
    const current = items.get(itemId)
    if (current?.type !== 'tool') return
    const { outputLength: _left, ...rest } = current
    items.set(itemId, { ...rest, output })
    notifyItem(itemId)
  } catch (error) {
    fail(error)
  }
}

/** Chats whose earlier turns are on their way, so a scroll that fires twice asks once. */
const loadingOlder = new Set<string>()

/**
 * Bring in the turns before the first one a shown chat has loaded, as its reader scrolls up.
 * They go in front of what is there; a chat that was closed or reopened meanwhile keeps its own.
 */
export async function loadOlder(chatId: string): Promise<void> {
  const view = state.views[chatId]
  const first = view?.turns[0]
  if (!view?.hasOlder || !first || loadingOlder.has(chatId)) return
  loadingOlder.add(chatId)
  try {
    const page = await call('chat.older', { chatId, before: first.id })
    const current = state.views[chatId]
    if (current?.turns[0]?.id !== first.id) return
    const turnItems: Record<string, string[]> = {}
    for (const item of page.items) {
      items.set(item.id, item)
      ;(turnItems[item.turnId] ??= []).push(item.id)
    }
    // The page's lists are whole; anything held for those turns was only what live events brought.
    patchView(chatId, { turns: [...page.turns, ...current.turns], turnItems: { ...current.turnItems, ...turnItems }, hasOlder: page.hasOlder })
  } catch (error) {
    fail(error)
  } finally {
    loadingOlder.delete(chatId)
  }
}

/** The current state without subscribing, for the dispatcher. */
export function peekState(): AppState {
  return state
}

/** Choose the folder a pane's chat works in, or the folder new chats start in. */
export async function chooseFolder(pane: number): Promise<void> {
  const chat = state.chats.find((entry) => entry.id === chatIdOf(state, pane))
  const picked = await window.rocket.pickFolder(chat?.cwd ?? state.defaultCwd)
  if (!picked) return
  writePrefs({ cwd: picked })
  setState({ defaultCwd: picked })
  if (chat) await call('chat.setCwd', { chatId: chat.id, cwd: picked }).catch(fail)
}

export async function refreshPhone(): Promise<void> {
  try { setState({ phone: await call('phone.status', {}) }) } catch { /* Host reconnect reloads status. */ }
}

export function showPhoneSetup(pane: number): void {
  setState({ phoneSetup: { pane, number: state.phone?.config?.phone ?? '', voiceUrl: state.phone?.config?.voiceUrl ?? 'https://voice.google.com/u/0/messages', busy: false, error: null } })
  void refreshPhone()
}

export function patchPhoneSetup(patch: Partial<NonNullable<AppState['phoneSetup']>>): void {
  if (state.phoneSetup) setState({ phoneSetup: { ...state.phoneSetup, ...patch } })
}

export function closePhoneSetup(): void { if (!state.phoneSetup?.busy) setState({ phoneSetup: null }) }

export async function enablePhone(): Promise<void> {
  const setup = state.phoneSetup
  if (!setup || setup.busy) return
  const pane = paneAt(state, setup.pane)
  patchPhoneSetup({ busy: true, error: null })
  try {
    const phone = await call('phone.enable', { phone: setup.number, voiceUrl: setup.voiceUrl,
      chatId: pane.chatId ?? '', provider: pane.provider, model: pane.modelChoice[pane.provider]?.id ?? null, orchestrate: pane.orchestrate })
    setState({ phone, phoneSetup: null })

  } catch (error) { patchPhoneSetup({ busy: false, error: error instanceof Error ? error.message : String(error) }) }
}

export async function disablePhone(): Promise<void> {
  try { setState({ phone: await call('phone.disable', {}), phoneSetup: null }) } catch (error) { fail(error) }
}

export function refreshUsage(provider: ProviderId, force = false): Promise<void> {
  return call('usage.read', { provider, force })
    .then((snapshot) => setState({ usage: { ...state.usage, [provider]: snapshot } }))
    .catch(() => {})
}

/** The panes as they were last time, keeping only chats that still exist; a profile from before panes becomes one pane. */
function savedPanes(saved: Prefs, chats: Chat[]): { panes: Pane[]; focused: number } {
  const exists = (id: string | null): id is string => id !== null && chats.some((chat) => chat.id === id)
  const entries = saved.panes ?? [{ chatId: saved.activeChatId ?? null, tabs: saved.tabs ?? [] }]
  nextPaneKey = Math.max(nextPaneKey, ...entries.map(entry => ('key' in entry && typeof entry.key === 'number' ? entry.key : 0) + 1))
  const panes = entries.slice(0, MAX_PANES).map((entry) => {
    const col = entry.column === 'east' ? 'east' : 'main'
    const pane = newPane(exists(entry.chatId) ? entry.chatId : null, entry.tabs.filter(exists), col)
    if ('key' in entry && typeof entry.key === 'number') pane.key = entry.key
    return pane
  })
  if (panes.length === 0) panes.push(newPane())
  if (!panes.some(entry => paneColumnOf(entry) === 'main')) panes[0] = { ...panes[0]!, column: 'main' }
  return { panes, focused: Math.min(Math.max(0, saved.focused ?? 0), panes.length - 1) }
}

async function load(): Promise<void> {
  void refreshPhone()
  try {
    const [chats, orchestrations] = await Promise.all([call('chats.list', {}), call('orchestrator.list', {})])
    setState({ orchestrations: Object.fromEntries(orchestrations.map(run => [run.chatId, run])) })
    const saved = readPrefs()
    setState({ ready: true, chats: sortChats(chats) })
    const { panes, focused } = savedPanes(saved, chats)
    items.clear()
    setState({ panes, focused, views: {} })
    savePanes()
    collectAttachments()
    await Promise.all(panes.map((pane, index) => (pane.chatId ? openChat(pane.chatId, index) : allocateChatForPane(index))))
  } catch (error) {
    setState({ ready: true })
    fail(error)
  }
  // The warm-up is asked for ahead of the usage readings, so a provider that can answer those
  // from the process being warmed does not start another for them.
  state.panes.forEach((_, index) => prepare(index))
  for (const provider of PROVIDERS) refreshUsage(provider.id)
}

export function start(): void {
  // The host owns message polling; retry status until first read, then refresh only while enabled.
  setInterval(() => {
    if (state.phone === null || state.phone.enabled) void refreshPhone()
  }, 4000)

  connectHost({
    events: applyEvents,
    // A restarted host has lost its live turns; read everything again from the store.
    reconnect: () => {
      modelLoads.clear()
      modelLoadedAt.clear()
      setState({ running: new Set(), models: {} })
      void load()
    }
  })
  void load()
  // Some readings start a provider's CLI, so none are taken for a window nobody is looking at.
  const refreshAll = (): void => {
    if (!document.hidden) for (const provider of PROVIDERS) refreshUsage(provider.id)
  }
  document.addEventListener('visibilitychange', refreshAll)
  // Something handed to a running app from the command line opens as a chat link would.
  window.rocket.onOpen(({ href, cwd }) => void openChatLink(href, cwd))
}

// A later click or pane close wins over an earlier file read that is still in flight.
let linkRequest = 0

export function closeArtifact(): void {
  linkRequest++
  const wasPanel = sidePanelOpen(state)
  const patch = { artifact: null }
  const rebalance = sidePanelCloseRebalance(patch, wasPanel)
  setState({ ...patch, ...rebalance })
  if (Object.keys(rebalance).length) writePrefs(rebalance)
}

/** Show what a turn of a pane's chat changed, beside the conversation. */
export async function openTurnChanges(pane: number, turnId: string): Promise<void> {
  const chatId = chatIdOf(state, pane)
  if (!chatId) return
  const request = ++linkRequest
  try {
    const patch = await call('turn.changes', { chatId, turnId })
    if (request !== linkRequest) return
    if (!patch) throw new Error('The changes of this turn are no longer available.')
    setState({ artifact: { kind: 'changes', chatId, turnId, patch } })
  } catch (error) {
    if (request === linkRequest) fail(error)
  }
}

/** Show an attached file beside the conversation, the way a link opens one. */
export async function openAttachment(attachment: FileAttachment): Promise<void> {
  const request = ++linkRequest
  setState({ artifact: { kind: 'attachment', attachment, preview: null, error: null } })
  try {
    const preview = await call('attachment.preview', { id: attachment.id })
    if (request === linkRequest) setState({ artifact: { kind: 'attachment', attachment, preview, error: null } })
  } catch (error) {
    if (request === linkRequest) setState({ artifact: { kind: 'attachment', attachment, preview: null, error: error instanceof Error ? error.message : 'This file could not be previewed. Attach it again.' } })
  }
}

/** Put a turn's files back as they were before it. The panel stays on the (now dimmed) diff. */
export async function undoTurn(chatId: string, turnId: string): Promise<void> {
  try {
    await call('turn.undo', { chatId, turnId })
    const view = state.artifact
    if (view?.kind === 'changes' && view.turnId === turnId) {
      setState({ artifact: { ...view, patch: { ...view.patch, undo: { offered: false, reason: 'Already undone.' } } } })
    }
  } catch (error) {
    fail(error)
  }
}

/** Open a link from a chat; without a folder of its own it resolves against the focused pane's. */
export async function openChatLink(href: string, cwd?: string): Promise<void> {
  const request = ++linkRequest
  const folder = cwd ?? cwdOf(state, state.focused)
  try {
    const target = await window.rocket.openChatLink(href, folder)
    if (request !== linkRequest) return
    if (target.kind === 'browser') {
      setState({ artifact: null, browserOpen: true, libraryOpen: false, toolsOpen: false })
      writePrefs({ browserOpen: true, libraryOpen: false, toolsOpen: false })
      window.rocket.browser.send({ type: 'newTab', url: target.url })
    } else {
      setState({ artifact: target })
      void call('library.add', { path: target.path, chatId: chatIdOf(state, state.focused) }).catch(() => {})
    }
  } catch (error) {
    if (request === linkRequest) fail(error)
  }
}

/** Refresh a visible progress file without navigating away from the user's current panel. */
async function refreshOrchestratorArtifact(path: string): Promise<void> {
  const current = state.artifact
  if (current?.kind === 'library' && current.entry.path === path) {
    try {
      const view = await call('library.view', { id: current.entry.id })
      if (state.artifact === current) setState({ artifact: { ...current, view } })
    } catch { /* Reopening retries a failed preview. */ }
    return
  }
  if (current?.kind !== 'artifact' || current.path !== path) return
  try {
    const target = await window.rocket.openChatLink(path, path.slice(0, path.lastIndexOf('/')))
    if (target.kind === 'artifact' && state.artifact === current) setState({ artifact: target })
  } catch { /* The next progress event or reopening retries the preview. */ }
}
