import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MutableRefObject, type ReactNode } from 'react'
import { ArrowLeft, Check, ChevronDown, ChevronRight, Folder, History as HistoryIcon, PanelLeft, Pencil, Search, Trash2, Undo2, X } from 'lucide-react'
import type { Chat, ChatSummary, ProviderId, TranscriptSearchMatch } from '../../../shared/types.ts'
import { CHAT_UNDO_MS, PROVIDERS, providerLabel } from '../../../shared/types.ts'
import { act } from '../app-map.ts'
import { call } from '../host.ts'
import { usePane } from '../pane.ts'
import {
  MAX_PANES, closeHistory, deleteChat, dismissError, openHistory, peekState, renameChat, setHistoryTarget, undoDelete, useApp, type DeletedChat
} from '../store.ts'
import { ProviderGlyph } from './glyphs.tsx'
import { NativeOverlay } from './NativeOverlay.tsx'

// The chat history (docs/mockups/chat-history.html, option C): a search-first palette over the
// whole window, with the highlighted chat previewed beside the list. It belongs to the window and
// not to the pane it was opened from, so four panes or a browser beside the chat never shrink it;
// a pick opens in that pane, outlined behind the palette, or in another the user names. When the
// palette itself is narrow (a small window) the preview folds behind the list: → shows it, ← back.

/** Below this width the palette shows the list or the preview, not both. */
const NARROW = 700

const dayStart = (time: number): number => { const date = new Date(time); date.setHours(0, 0, 0, 0); return date.getTime() }
const daysAgo = (time: number, now: number): number => Math.round((dayStart(now) - dayStart(time)) / 86_400_000)
const clock = (time: number): string => new Date(time).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
const monthDay = (time: number): string => new Date(time).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
const weekday = (time: number): string => new Date(time).toLocaleDateString(undefined, { weekday: 'short' })

function short(time: number, now: number): string {
  const days = daysAgo(time, now)
  return days <= 0 ? clock(time) : days === 1 ? 'Yesterday' : days < 7 ? weekday(time) : monthDay(time)
}

function stamp(time: number, now: number): string {
  const days = daysAgo(time, now)
  return days <= 0 ? clock(time) : `${days === 1 ? 'Yesterday' : days < 7 ? weekday(time) : monthDay(time)}, ${clock(time)}`
}

function full(time: number): string {
  return new Date(time).toLocaleString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function ago(time: number, now: number): string {
  const minutes = Math.round((now - time) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  if (minutes < 1440) return `${Math.round(minutes / 60)} h ago`
  const days = Math.round(minutes / 1440)
  return `${days} day${days === 1 ? '' : 's'} ago`
}

function groupOf(time: number, now: number): string {
  const days = daysAgo(time, now)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days < 7) return 'Previous 7 days'
  const date = new Date(time)
  const today = new Date(now)
  if (date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth()) return 'Earlier this month'
  return date.toLocaleDateString(undefined, { month: 'long', year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric' })
}

function homeless(path: string): string {
  const home = window.rocket.homeDir
  return home && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path
}

function marked(text: string, words: string[]): ReactNode {
  if (!words.length) return text
  const pattern = new RegExp(`(${words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi')
  return text.split(pattern).map((part, index) => (index % 2 ? <mark key={index}>{part}</mark> : part))
}

/** Standalone history control (the live composer opens history from AddMenu instead). */
export function ChatHistoryButton() {
  const pane = usePane()
  const open = useApp((state) => state.history?.pane === pane)
  return (
    <div className="composer-history-wrap">
      <button
        type="button"
        className={`composer-history${open ? ' is-on' : ''}`}
        aria-label="Chats"
        title="Chat history"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? closeHistory() : openHistory(pane))}
      >
        <HistoryIcon size={16} aria-hidden />
      </button>
    </div>
  )
}

/** The palette, drawn once for the window (App) in the overlay that covers it, browser included. */
export function HistoryPalette() {
  const history = useApp((state) => state.history)
  const escape = useRef<() => boolean>(() => false)
  if (!history) return null
  return (
    <NativeOverlay slot="modal" onDismiss={closeHistory} onEscape={() => escape.current()}>
      <Palette from={history.pane} escape={escape} />
    </NativeOverlay>
  )
}

/** Undo for the chat last deleted, in the window while the palette is closed. */
export function DeletedNotice() {
  const deleted = useApp((state) => state.deleted)
  const open = useApp((state) => state.history !== null)
  return deleted && !open ? <UndoBar deleted={deleted} className="toast history-undo-toast" /> : null
}

function UndoBar({ deleted, className, onUndo }: { deleted: DeletedChat; className: string; onUndo?: () => void }) {
  return (
    <div className={className} role="status">
      <span className="history-undo-text">Deleted “{deleted.chat.title}”</span>
      <button type="button" className="history-btn" onClick={() => { void undoDelete(); onUndo?.() }}>
        <Undo2 size={13} aria-hidden />Undo<kbd>Ctrl Z</kbd>
      </button>
      <span key={deleted.at} className="history-undo-bar" style={{ animationDuration: `${CHAT_UNDO_MS}ms` }} />
    </div>
  )
}

type Menu = 'folders' | 'target' | null

function Palette({ from, escape }: { from: number; escape: MutableRefObject<() => boolean> }) {
  const chats = useApp((state) => state.chats)
  const panes = useApp((state) => state.panes)
  const running = useApp((state) => state.running)
  const deleted = useApp((state) => state.deleted)
  const error = useApp((state) => state.error)
  const models = useApp((state) => state.models)
  const target = useApp((state) => state.history?.target ?? from)
  const [q, setQ] = useState('')
  const [provider, setProvider] = useState<ProviderId | 'all'>('all')
  const [folder, setFolder] = useState<string>('all')
  const [cursorId, setCursorId] = useState<string | null>(null)
  const [detail, setDetail] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [menu, setMenu] = useState<Menu>(null)
  const [narrow, setNarrow] = useState(false)
  const [summaries, setSummaries] = useState<Record<string, ChatSummary | 'failed'>>({})
  const [transcriptMatches, setTranscriptMatches] = useState<TranscriptSearchMatch[] | null>(null)
  const [searchError, setSearchError] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const renameCancelled = useRef(false)
  const now = Date.now()

  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const inFolder = chats.filter((chat) => folder === 'all' || chat.cwd === folder)
  const metadataMatches = inFolder.filter((chat) => (provider === 'all' || chat.lastProvider === provider)
    && words.every((word) => `${chat.title} ${chat.cwd} ${chat.lastProvider ? providerLabel(chat.lastProvider) : ''}`.toLowerCase().includes(word)))
  const matchesByChat = new Map<string, TranscriptSearchMatch>()
  for (const match of transcriptMatches ?? []) {
    const chat = chats.find((entry) => entry.id === match.chatId)
    if (chat && (provider === 'all' || chat.lastProvider === provider) && !matchesByChat.has(chat.id)) matchesByChat.set(chat.id, match)
  }
  const metadataIds = new Set(metadataMatches.map((chat) => chat.id))
  const shown = q.trim() ? chats.filter((chat) => metadataIds.has(chat.id) || matchesByChat.has(chat.id)) : metadataMatches
  const index = Math.max(0, shown.findIndex((chat) => chat.id === cursorId))
  const current = shown[index] ?? null
  const summaryKey = current ? `${current.id}:${current.updatedAt}` : null
  const summary = summaryKey ? summaries[summaryKey] : undefined
  const transcriptMatch = current ? matchesByChat.get(current.id) : undefined
  const paneOf = (chatId: string): number => panes.findIndex((pane) => pane.chatId === chatId)

  useEffect(() => {
    const element = dialog.current
    if (element && !element.open) element.showModal()
    search.current?.focus()
    if (!element) return
    const observer = new ResizeObserver(() => setNarrow(element.clientWidth <= NARROW))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  // The preview's turns and last reply come from the host as the highlight settles on a chat.
  useEffect(() => {
    if (!current || !summaryKey || summaries[summaryKey]) return
    let live = true
    const timer = setTimeout(() => {
      call('chat.summary', { chatId: current.id })
        .then((value) => { if (live) setSummaries((was) => ({ ...was, [summaryKey]: value })) })
        .catch(() => { if (live) setSummaries((was) => ({ ...was, [summaryKey]: 'failed' })) })
    }, 60)
    return () => { live = false; clearTimeout(timer) }
  }, [summaryKey])

  useEffect(() => {
    const query = q.trim()
    if (!query) {
      setTranscriptMatches(null)
      setSearchError(false)
      return
    }
    let live = true
    setTranscriptMatches(null)
    setSearchError(false)
    const timer = setTimeout(() => {
      call('chat.search', { query, ...(folder === 'all' ? {} : { cwd: folder }), limit: 50 })
        .then((matches) => { if (live) setTranscriptMatches(matches) })
        .catch(() => { if (live) setSearchError(true) })
    }, 140)
    return () => { live = false; clearTimeout(timer) }
  }, [q, folder])

  useEffect(() => {
    list.current?.querySelector('.is-cursor')?.scrollIntoView({ block: 'nearest' })
  }, [current?.id])

  escape.current = () => {
    if (renaming) { renameCancelled.current = true; setRenaming(null); search.current?.focus(); return true }
    if (menu) { setMenu(null); return true }
    if (detail) { setDetail(false); return true }
    if (q) { setQ(''); return true }
    return false
  }

  const move = (by: number): void => {
    const next = shown[Math.max(0, Math.min(shown.length - 1, index + by))]
    if (next) setCursorId(next.id)
  }

  const open = async (chatId: string, beside = target === 'new'): Promise<void> => {
    closeHistory()
    // A chat already on screen is gone to where it is, never drawn twice.
    const shownAt = paneOf(chatId)
    if (shownAt >= 0) { await act('pane.focus', { pane: shownAt }); return }
    if (beside && peekState().panes.length < MAX_PANES) {
      const added = await act('pane.add', { after: from })
      if (added.ok) { await act('chat.open', { chatId, pane: peekState().focused }); return }
    }
    await act('chat.open', { chatId, pane: typeof target === 'number' ? target : from })
  }

  const remove = (chat: Chat): void => {
    const next = shown[index + 1] ?? shown[index - 1]
    setCursorId(next?.id ?? null)
    setDetail(false)
    deleteChat(chat.id)
    search.current?.focus()
  }

  const startRename = (chatId: string): void => {
    renameCancelled.current = false
    setCursorId(chatId)
    setRenaming(chatId)
  }
  const finishRename = (chatId: string, title: string): void => {
    if (renaming !== chatId) return
    setRenaming(null)
    if (!renameCancelled.current && title.trim()) void renameChat(chatId, title)
    search.current?.focus()
  }

  const onKeyDown = (event: ReactKeyboardEvent): void => {
    if (renaming) return
    const field = event.target instanceof HTMLInputElement ? event.target : null
    const editing = !!field?.value
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && deleted && !editing) {
      event.preventDefault()
      void undoDelete()
      return
    }
    switch (event.key) {
      case 'ArrowDown': case 'ArrowUp':
        event.preventDefault()
        move(event.key === 'ArrowDown' ? 1 : -1)
        break
      case 'PageDown': case 'PageUp':
        event.preventDefault()
        move(event.key === 'PageDown' ? 10 : -10)
        break
      case 'Enter':
        if (current) { event.preventDefault(); void open(current.id, event.ctrlKey || event.metaKey || target === 'new') }
        break
      case 'F2':
        if (current) { event.preventDefault(); startRename(current.id) }
        break
      case 'Delete':
        if (current && !editing) { event.preventDefault(); remove(current) }
        break
      case 'ArrowRight':
        if (narrow && !detail && current && (!field || field.selectionStart === field.value.length)) { event.preventDefault(); setDetail(true) }
        break
      case 'ArrowLeft':
        if (detail && (!field || field.selectionStart === 0)) { event.preventDefault(); setDetail(false) }
        break
      case '/':
        if (!field) { event.preventDefault(); search.current?.focus() }
        break
    }
  }

  const folders = [...inFolderCounts(chats)].sort((a, b) => b[1] - a[1])
  const counts = (id: ProviderId): number => inFolder.filter((chat) => chat.lastProvider === id).length
  const groups: Array<{ label: string; chats: Chat[] }> = []
  for (const chat of shown) {
    const label = groupOf(chat.updatedAt, now)
    if (groups.at(-1)?.label !== label) groups.push({ label, chats: [] })
    groups.at(-1)!.chats.push(chat)
  }
  const full4 = panes.length >= MAX_PANES
  const modelLabel = (id: ProviderId, model: string): string => models[id]?.find((entry) => entry.id === model)?.label ?? model
  const targetLabel = target === 'new' ? 'Opens in a new pane' : `Opens in pane ${target + 1}`

  return (
    <dialog
      ref={dialog}
      className={`history-palette${narrow ? ' is-narrow' : ''}${detail ? ' show-detail' : ''}`}
      aria-label="Chat history"
      onKeyDown={onKeyDown}
      onClick={(event) => {
        if (event.target === event.currentTarget) closeHistory()
        else if (menu && !(event.target as Element).closest('.history-menu-pop, [data-menu]')) setMenu(null)
      }}
    >
      <div className="history-search">
        <Search size={16} aria-hidden />
        <input
          ref={search}
          autoFocus
          type="text"
          value={q}
          placeholder="Search chats…"
          aria-label="Search chats"
          aria-controls="history-list"
          aria-activedescendant={current ? `history-${current.id}` : undefined}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => { setQ(event.target.value); setCursorId(null); setDetail(false) }}
        />
        <span className="history-count">{q.trim() && transcriptMatches === null && !searchError ? 'Searching…' : shown.length === chats.length ? chats.length : `${shown.length} of ${chats.length}`}</span>
        {panes.length > 1 && (
          <span className="history-menu-anchor">
            <button type="button" data-menu className="history-chip is-on" aria-haspopup="menu" aria-expanded={menu === 'target'} onClick={() => setMenu(menu === 'target' ? null : 'target')}>
              <PanelLeft size={12} aria-hidden />{targetLabel}<ChevronDown size={12} aria-hidden />
            </button>
            {menu === 'target' && (
              <div className="history-menu-pop is-right" role="menu" aria-label="Open in">
                {panes.map((pane, at) => (
                  <button key={pane.key} type="button" role="menuitemradio" aria-checked={target === at} onClick={() => { setHistoryTarget(at); setMenu(null) }}>
                    <span className="history-tick">{target === at && <Check size={13} />}</span>
                    <span className="history-menu-text"><b>Pane {at + 1}</b> · {chats.find((chat) => chat.id === pane.chatId)?.title ?? 'New chat'}</span>
                  </button>
                ))}
                {!full4 && (
                  <button type="button" role="menuitemradio" aria-checked={target === 'new'} onClick={() => { setHistoryTarget('new'); setMenu(null) }}>
                    <span className="history-tick">{target === 'new' && <Check size={13} />}</span>
                    <span className="history-menu-text"><b>New pane</b> · beside the others</span>
                  </button>
                )}
              </div>
            )}
          </span>
        )}
        <kbd>Esc</kbd>
      </div>

      <div className="history-filters">
        <button type="button" className={`history-chip${provider === 'all' ? ' is-on' : ''}`} aria-pressed={provider === 'all'} onClick={() => { setProvider('all'); setCursorId(null) }}>
          All <span className="history-n">{inFolder.length}</span>
        </button>
        {PROVIDERS.filter(({ id }) => counts(id) > 0 || provider === id).map(({ id, label }) => (
          <button key={id} type="button" className={`history-chip${provider === id ? ' is-on' : ''}`} aria-pressed={provider === id} onClick={() => { setProvider(id); setCursorId(null) }}>
            <ProviderGlyph provider={id} size={12} />{label} <span className="history-n">{counts(id)}</span>
          </button>
        ))}
        {folders.length > 1 && (
          <>
            <span className="history-sep" />
            <span className="history-menu-anchor">
              <button type="button" data-menu className={`history-chip${folder !== 'all' ? ' is-on' : ''}`} aria-haspopup="menu" aria-expanded={menu === 'folders'} onClick={() => setMenu(menu === 'folders' ? null : 'folders')}>
                <Folder size={12} aria-hidden />{folder === 'all' ? 'All folders' : homeless(folder)}<ChevronDown size={12} aria-hidden />
              </button>
              {menu === 'folders' && (
                <div className="history-menu-pop" role="menu" aria-label="Folders">
                  {[['all', chats.length] as const, ...folders].map(([path, count]) => (
                    <button key={path} type="button" role="menuitemradio" aria-checked={folder === path} onClick={() => { setFolder(path); setCursorId(null); setMenu(null) }}>
                      <span className="history-tick">{folder === path && <Check size={13} />}</span>
                      <span className="history-menu-text">{path === 'all' ? 'All folders' : homeless(path)}</span>
                      <span className="history-n">{count}</span>
                    </button>
                  ))}
                </div>
              )}
            </span>
          </>
        )}
      </div>

      <div className="history-body">
        <div className="history-list" id="history-list" ref={list} role="listbox" aria-label="Chats">
          {!shown.length && (
            <p className="history-empty">
              {searchError ? 'Transcript search failed. Try again.' : q.trim() && transcriptMatches === null ? 'Searching past messages…' : chats.length ? 'No chats or messages match. Try fewer words or another filter.' : 'Your chats will appear here.'}
            </p>
          )}
          {groups.map((group) => (
            <section key={group.label} aria-label={group.label}>
              <h2 className="history-group">{group.label}<span className="history-n">{group.chats.length}</span></h2>
              {group.chats.map((chat) => {
                const on = chat.id === current?.id
                return (
                  <div
                    key={chat.id}
                    id={`history-${chat.id}`}
                    role="option"
                    aria-selected={on}
                    className={`history-row${on ? ' is-cursor' : ''}`}
                    onMouseMove={() => { if (!on && !detail) setCursorId(chat.id) }}
                    onClick={() => void open(chat.id)}
                  >
                    <span className="history-row-glyph">{chat.lastProvider ? <ProviderGlyph provider={chat.lastProvider} size={13} /> : null}</span>
                    {running.has(chat.id) && <span className="live-dot" aria-label="Answering" />}
                    <span className="history-row-copy">
                      <span className="history-row-title">{marked(chat.title, words)}</span>
                      {matchesByChat.has(chat.id) && <span className="history-row-snippet">{matchesByChat.get(chat.id)!.snippet}</span>}
                    </span>
                    {paneOf(chat.id) >= 0 && <span className="history-row-open">open</span>}
                    <span className="history-row-when" title={full(chat.updatedAt)}>{short(chat.updatedAt, now)}</span>
                    <button type="button" className="history-row-more" aria-label={`Details: ${chat.title}`} tabIndex={-1}
                      onClick={(event) => { event.stopPropagation(); setCursorId(chat.id); setDetail(true) }}>
                      <ChevronRight size={14} aria-hidden />
                    </button>
                  </div>
                )
              })}
            </section>
          ))}
        </div>

        <div className="history-preview" aria-live="polite">
          {current ? (
            <>
              <button type="button" className="history-btn history-back" onClick={() => { setDetail(false); search.current?.focus() }}>
                <ArrowLeft size={13} aria-hidden />All chats
              </button>
              {renaming === current.id
                ? <RenameField chat={current} onDone={(title) => finishRename(current.id, title)} />
                : <h3 className="history-title">{current.title}</h3>}
              <dl className="history-meta">
                <dt>Folder</dt><dd title={current.cwd}><Folder size={12} aria-hidden /><span className="history-clip">{homeless(current.cwd)}</span></dd>
                <dt>Last model</dt>
                <dd>
                  {current.lastProvider ? <><ProviderGlyph provider={current.lastProvider} size={12} />{providerLabel(current.lastProvider)}</> : 'None yet'}
                  {current.lastProvider && summary && summary !== 'failed' && summary.lastModel && <> · {modelLabel(current.lastProvider, summary.lastModel)}</>}
                </dd>
                <dt>Turns</dt><dd>{summary === undefined ? '…' : summary === 'failed' ? 'Not available' : summary.turns}</dd>
                <dt>Started</dt><dd title={full(current.createdAt)}>{stamp(current.createdAt, now)}</dd>
                <dt>Last active</dt><dd title={full(current.updatedAt)}>{stamp(current.updatedAt, now)} · {ago(current.updatedAt, now)}</dd>
                {running.has(current.id) && <><dt>Status</dt><dd><span className="history-badge">Answering now</span></dd></>}
              </dl>
              <div className="history-reply">
                <h4>{transcriptMatch ? `Matching passage · ${transcriptMatch.role}` : 'Last reply'}</h4>
                <p>{transcriptMatch ? transcriptMatch.snippet : summary === undefined ? '…' : summary === 'failed' ? 'The last reply could not be read. Open the chat to see it.' : summary.lastReply ?? 'No reply yet.'}</p>
              </div>
              <div className="history-actions">
                <button type="button" className="history-btn is-primary" onClick={() => void open(current.id)}>
                  Open<kbd>↵</kbd>
                </button>
                <button type="button" className="history-btn" disabled={full4 && paneOf(current.id) < 0}
                  title={full4 ? 'Four panes is the most. Close one to open another.' : 'Open in a new pane beside the others (Ctrl+Enter)'}
                  onClick={() => void open(current.id, true)}>
                  <PanelLeft size={13} aria-hidden />{panes.length > 1 ? 'Open in new pane' : 'Open beside'}
                </button>
                <button type="button" className="history-btn" title="Rename (F2)" onClick={() => startRename(current.id)}>
                  <Pencil size={13} aria-hidden />Rename
                </button>
                <span className="history-grow" />
                <button type="button" className="history-btn is-danger" aria-label={`Delete chat: ${current.title}`} title="Delete (Del)" onClick={() => remove(current)}>
                  <Trash2 size={13} aria-hidden />Delete
                </button>
              </div>
            </>
          ) : (
            <p className="history-empty">Nothing selected.</p>
          )}
        </div>
      </div>

      {error ? (
        <div className="history-notice is-error" role="alert">
          <span className="history-undo-text">{error}</span>
          <button type="button" className="history-btn" aria-label="Dismiss" onClick={dismissError}><X size={13} /></button>
        </div>
      ) : deleted ? (
        // The bar goes as Undo is clicked, so the keyboard goes back to the search, not the page.
        <UndoBar deleted={deleted} className="history-notice" onUndo={() => search.current?.focus()} />
      ) : (
        <div className="history-foot">
          <span><kbd>↑</kbd><kbd>↓</kbd> move</span>
          <span><kbd>↵</kbd> open</span>
          {narrow ? <span><kbd>→</kbd> details</span> : <span><kbd>Ctrl</kbd><kbd>↵</kbd> new pane</span>}
          {!narrow && <span><kbd>F2</kbd> rename</span>}
          {!narrow && <span><kbd>Del</kbd> delete</span>}
          <span className="history-grow" />
          <span><kbd>Esc</kbd> close</span>
        </div>
      )}
    </dialog>
  )
}

function inFolderCounts(chats: Chat[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const chat of chats) counts.set(chat.cwd, (counts.get(chat.cwd) ?? 0) + 1)
  return counts
}

function RenameField({ chat, onDone }: { chat: Chat; onDone: (title: string) => void }) {
  const done = useRef(false)
  const finish = (title: string): void => {
    if (done.current) return
    done.current = true
    onDone(title)
  }
  return (
    <input
      className="history-rename"
      autoFocus
      defaultValue={chat.title}
      aria-label="Chat title"
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={(event) => {
        if (event.key === 'Enter') { event.preventDefault(); finish(event.currentTarget.value) }
      }}
      onBlur={(event) => finish(event.currentTarget.value)}
    />
  )
}
