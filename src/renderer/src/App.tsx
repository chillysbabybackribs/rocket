import { PhoneSetup } from './components/PhoneSetup.tsx'
import { ChatHeader } from './components/ChatHeader.tsx'
import './phone.css'
import { addDraftFiles, ATTACHMENT_DRAG_TYPE, updateDraft } from './drafts.ts'
import './images.css'
import './library.css'
import './tools.css'
import './history.css'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Images, X } from 'lucide-react'
import { act } from './app-map.ts'
import { PaneContext, usePane, usePaneChatId, usePaneView } from './pane.ts'
import {
  dismissError, paneAt, paneColumnOf,
  setBrowserOpen, setColumnWidths, sidePanelOpen, useApp
} from './store.ts'
import { columnLayout, resizeColumns, COLUMN_GAP, type ColumnLayout } from './column-layout.ts'
import { bindShellShortcuts } from './shell-shortcuts.ts'
import { AttachmentNotice, copyTo } from './components/AttachmentMenu.tsx'
import { SidePanel } from './components/SidePanel.tsx'
import { WindowBar } from './components/WindowControls.tsx'
import { Clock } from './components/Clock.tsx'
import { UsageLine } from './components/UsageLine.tsx'
import { Composer } from './components/Composer.tsx'
import { Launch } from './components/Launch.tsx'
import { Transcript } from './components/Transcript.tsx'
import { DeletedNotice, HistoryPalette } from './components/History.tsx'
function greeting(): string {
  const hour = new Date().getHours()
  if (hour < 5) return 'Still up?'
  if (hour < 12) return 'Good morning'
  if (hour < 18) return 'Good afternoon'
  return 'Good evening'
}

function ColumnDivider({ layout, index }: { layout: ColumnLayout; index: number }) {
  const cleanup = useRef<(() => void) | null>(null)
  useEffect(() => () => cleanup.current?.(), [])
  const save = (widths: number[], persist = true): void => {
    const browser = layout.columns.indexOf('browser')
    const east = layout.columns.indexOf('east')
    setColumnWidths({
      ...(browser >= 0 ? { browserWidth: widths[browser]! } : {}),
      ...(east >= 0 ? { eastWidth: widths[east]! } : {})
    }, persist)
  }
  const reset = (): void => setColumnWidths({ browserWidth: null, eastWidth: null })
  return <div className="app-divider" role="separator" aria-orientation="vertical"
    aria-label={`Resize ${layout.columns[index]} and ${layout.columns[index + 1]} panes`}
    aria-valuemin={Math.round(layout.minimums[index]!)}
    aria-valuemax={Math.round(layout.widths[index]! + layout.widths[index + 1]! - layout.minimums[index + 1]!)}
    aria-valuenow={Math.round(layout.widths[index]!)}
    title="Drag to resize · Double-click to balance columns" tabIndex={0}
    onDoubleClick={reset}
    onKeyDown={event => {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        save(resizeColumns(layout, index, (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 50 : 20)))
      } else if (event.key === 'Home' || event.key === 'Enter') {
        event.preventDefault()
        reset()
      }
    }}
    onPointerDown={event => {
      if (event.button !== 0) return
      cleanup.current?.()
      event.preventDefault()
      const handle = event.currentTarget
      const start = event.clientX
      handle.setPointerCapture(event.pointerId)
      handle.classList.add('is-dragging')
      document.body.classList.add('is-resizing')
      let last: number[] | null = null
      const move = (moved: PointerEvent): void => {
        last = resizeColumns(layout, index, moved.clientX - start)
        save(last, false)
      }
      const end = (): void => {
        handle.removeEventListener('pointermove', move)
        handle.removeEventListener('pointerup', end)
        handle.removeEventListener('pointercancel', end)
        handle.removeEventListener('lostpointercapture', end)
        window.removeEventListener('blur', end)
        handle.classList.remove('is-dragging')
        document.body.classList.remove('is-resizing')
        if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId)
        cleanup.current = null
        if (last) save(last)
      }
      cleanup.current = end
      handle.addEventListener('pointermove', move)
      handle.addEventListener('pointerup', end)
      handle.addEventListener('pointercancel', end)
      handle.addEventListener('lostpointercapture', end)
      window.addEventListener('blur', end)
    }} />
}

function ChatPane() {
  const pane = usePane()
  const chatId = usePaneChatId()
  const paneKey = useApp(state => paneAt(state, pane).key)
  const draftKey = chatId ?? `new:${paneKey}`
  const [dropping, setDropping] = useState<false | 'copy' | 'files'>(false)
  const chat = useApp((state) => state.chats.find((entry) => entry.id === chatId) ?? (chatId ? state.workerChats[chatId] : undefined) ?? null)
  const hasTurns = usePaneView((view) => view.turns.length > 0)
  const focused = useApp((state) => state.focused === pane)
  // Outlined behind the chat history while a pick there would open in this pane.
  const historyTarget = useApp((state) => state.panes.length > 1 && state.history?.target === pane)
  const empty = !chat || !hasTurns
  const focus = (): void => { void act('pane.focus', { pane }) }

  let body: React.ReactNode
  if (empty) {
    body = (
      <div className="welcome">
        <h1 className="welcome-title">{greeting()}</h1>
        <Composer key={chatId ?? 'new'} placeholder="How can I help you today?" />
      </div>
    )
  } else {
    const composer = (
      <div className="composer-dock">
        <Composer key={chatId ?? 'new'} placeholder="Reply…" />
      </div>
    )
    body = <><Transcript />{composer}</>
  }
  return (
    <section data-pane-index={usePane()} className={`pane${empty ? ' is-empty' : ''}${focused ? ' is-focused' : ''}${historyTarget ? ' is-history-target' : ''}`} aria-label={chat?.title ?? 'New chat'} onPointerDownCapture={focus} onFocusCapture={focus}
      onDragOver={event => {
        if (event.dataTransfer.types.includes('Files') || event.dataTransfer.types.includes(ATTACHMENT_DRAG_TYPE)) {
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
          setDropping(event.dataTransfer.types.includes(ATTACHMENT_DRAG_TYPE) ? 'copy' : 'files')
        }
      }}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false) }}
      onDrop={event => {
        if (!event.dataTransfer.types.includes('Files') && !event.dataTransfer.types.includes(ATTACHMENT_DRAG_TYPE)) return
        event.preventDefault()
        setDropping(false)
        focus()
        const existing = event.dataTransfer.getData(ATTACHMENT_DRAG_TYPE)
        if (existing) {
          try { copyTo(JSON.parse(existing), draftKey, chat?.title ?? 'the new chat') } catch { updateDraft(draftKey, { error: 'This attachment could not be added. Choose the file again.' }) }
        } else addDraftFiles(draftKey, Array.from(event.dataTransfer.files))
      }}>
      <Launch />
      <ChatHeader />
      {body}
      {dropping && (
        <div className="image-drop-target">
          <Images size={30} />
          <strong>{dropping === 'copy' ? `Copy to ${chat?.title ?? 'this new chat'}` : 'Add files to this chat'}</strong>
          <span>{dropping === 'copy' ? 'Adds the attachment to this chat’s draft' : chat?.title ?? 'New chat'}</span>
          <small>{dropping === 'copy' ? 'Release to copy · nothing is sent' : 'Release to attach · send when you’re ready'}</small>
        </div>
      )}
    </section>
  )
}

function ChatCard({ column, paneIndices }: { column: 'main' | 'east'; paneIndices: number[] }) {
  const panes = useApp((state) => state.panes)
  return (
    <main className={`chat chat-${column} panes-${paneIndices.length}`}>
      {paneIndices.map((index) => (
        <PaneContext.Provider key={panes[index]!.key} value={index}>
          <ChatPane />
        </PaneContext.Provider>
      ))}
    </main>
  )
}

export function App() {
  const appRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const preventNavigation = (event: DragEvent): void => {
      if (event.dataTransfer?.types.includes('Files') || event.dataTransfer?.types.includes(ATTACHMENT_DRAG_TYPE)) event.preventDefault()
    }
    window.addEventListener('dragover', preventNavigation)
    window.addEventListener('drop', preventNavigation)
    const unbindShortcuts = bindShellShortcuts()
    const unbindAgentFollow = window.rocket.browser.onAgentFollow(() => setBrowserOpen(true, false))
    return () => {
      window.removeEventListener('dragover', preventNavigation)
      window.removeEventListener('drop', preventNavigation)
      unbindShortcuts()
      unbindAgentFollow()
    }
  }, [])
  const artifact = useApp((state) => state.artifact)
  const browserOpen = useApp((state) => state.browserOpen)
  const libraryOpen = useApp((state) => state.libraryOpen)
  const toolsOpen = useApp((state) => state.toolsOpen)
  const browserWidth = useApp((state) => state.browserWidth)
  const eastWidth = useApp((state) => state.eastWidth)
  const error = useApp((state) => state.error)
  const paneLayout = useApp((state) => state.panes.map((pane, index) => `${index}:${paneColumnOf(pane)}`).join('|'))
  const mainIndices = useMemo(() => {
    const indices: number[] = []
    for (const part of paneLayout.split('|')) {
      if (!part) continue
      const [raw, col] = part.split(':')
      if (col === 'main') indices.push(Number(raw))
    }
    return indices
  }, [paneLayout])
  const eastIndices = useMemo(() => {
    const indices: number[] = []
    for (const part of paneLayout.split('|')) {
      if (!part) continue
      const [raw, col] = part.split(':')
      if (col === 'east') indices.push(Number(raw))
    }
    return indices
  }, [paneLayout])
  const eastOpen = eastIndices.length > 0
  const panelOpen = useApp(sidePanelOpen)
  const [availableWidth, setAvailableWidth] = useState(0)
  useLayoutEffect(() => {
    const root = appRef.current!
    const measure = (): void => {
      const css = getComputedStyle(root)
      setAvailableWidth(root.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    return () => observer.disconnect()
  }, [])
  const layout = columnLayout({ width: availableWidth, mainCount: mainIndices.length,
    eastCount: eastIndices.length, panel: panelOpen, browserWidth, eastWidth })
  // Whole pixels, so 1px lines and icons inside the columns land on pixels instead of blurring.
  const widths = layout.widths.map(Math.round)
  widths[0] = widths[0]! + Math.round(layout.widths.reduce((a, b) => a + b, 0)) - widths.reduce((a, b) => a + b, 0)
  const style = { gridTemplateColumns: widths.map(width => `${width}px`).join(` ${COLUMN_GAP}px `) }

  return (
    <div ref={appRef} className={`app${toolsOpen && !artifact ? ' has-tools' : libraryOpen && !artifact ? ' has-library' : ''}${browserOpen || artifact ? ' has-browser' : ''}${eastOpen ? ' has-east' : ''}`} style={style}>
      <WindowBar />
      <ChatCard column="main" paneIndices={mainIndices} />
      {panelOpen && <ColumnDivider key={`main-${eastOpen}`} layout={layout} index={0} />}
      {panelOpen && <SidePanel />}
      {eastOpen && <ColumnDivider key={`east-${panelOpen}`} layout={layout} index={panelOpen ? 1 : 0} />}
      {eastOpen && <ChatCard column="east" paneIndices={eastIndices} />}
      <Clock />
      <UsageLine />
      <AttachmentNotice />
      <HistoryPalette />
      <PhoneSetup />
      <DeletedNotice />
      {error && (
        <div className="toast" role="alert">
          <span>{error}</span>
          <button type="button" className="icon-button" aria-label="Dismiss" onClick={dismissError}>
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  )
}
