import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ArrowLeft, ArrowRight, ChevronsDown, Home, Lock, RotateCw, Search, Settings2, X } from 'lucide-react'
import type { BrowserState, BrowserTab, Suggestion } from '../../../shared/types.ts'
import { onBrowserWheel, resetBrowserZoom, setBrowserZoomLevel } from '../browser-page-zoom.ts'
import { wheelZoomGesture } from '../../../shared/zoom.ts'
import { setReadingSpeed, useApp } from '../store.ts'
import { act } from '../app-map.ts'
import { BrowserTabs } from './BrowserTabs.tsx'
import { ReadingControl, type ReadingActions } from './ReadingControl.tsx'
import { AddressSlot, StripSlot } from './SidePanel.tsx'

// The UI's half of the embedded browser: the tab strip (shown in the side panel's strip), a toolbar, and an empty box whose
// position is reported to main, which lays the active tab's page (a native view) exactly over
// it. Nothing in the UI may be drawn across that box, because the native view always paints on
// top; the address field's dropdown is therefore drawn by main too, in a view above the page.

const send = window.rocket.browser.send
const EMPTY: BrowserState = { tabs: [], activeId: null, readingSpeed: 1, browserZoom: 1 }
const READING: ReadingActions = {
  flip: () => send({ type: 'reading', action: 'flip' }),
  toggle: () => send({ type: 'reading', action: 'toggle' }),
  stop: () => send({ type: 'reading', action: 'stop' }),
  setSpeed: (speed) => setReadingSpeed(speed)
}

/** How Safari shows an address at rest: the site's name alone, with a lock when it is secure. */
function atRest(url: string): { kind: 'secure' | 'insecure' | 'other'; label: string } {
  try {
    const { protocol, hostname } = new URL(url)
    if (protocol === 'https:' || protocol === 'http:') {
      return { kind: protocol === 'https:' ? 'secure' : 'insecure', label: hostname.replace(/^www\./, '') }
    }
  } catch {
    // Not an address the URL parser knows; show it as it is.
  }
  return { kind: 'other', label: url }
}

// The address field, after Safari's. At rest it shows the site's name in the middle; focused, it
// becomes the whole address, selected, ready to be typed over. A line along its bottom edge follows
// the page load. While typing, it fills in the best visited site after the caret, selected, as
// Chrome does: Enter opens it, typing on replaces it, Backspace or Escape takes it back.
function AddressField({ tab }: { tab: BrowserTab | null }) {
  const url = tab?.url ?? ''
  const [text, setText] = useState(url)
  const [editing, setEditing] = useState(false)
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const [selected, setSelected] = useState(-1)
  /** What the user typed, to return to when the selection leaves the dropdown. */
  const typed = useRef('')
  /** Set by focus, so the click that gave focus does not undo the select-all. */
  const justFocused = useRef(false)
  /** The filled-in address on show, or null. Only a keystroke that adds text asks for one. */
  const inline = useRef<string | null>(null)
  const completing = useRef(false)
  const field = useRef<HTMLFormElement>(null)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!editing) setText(url)
  }, [url, editing])
  // Another tab is another address, even mid-edit.
  useEffect(() => setText(url), [tab?.id])

  /**
   * Show `address` after what was typed, the added part selected, and its row highlighted. The
   * text is written at once (flushSync): rows arrive outside React's input events, and a render
   * left for later could land after the next keystroke and select the wrong letters. The field is
   * written directly too: when the state already holds this text React renders nothing, and it
   * would put the text back after the keystroke, moving the caret to the end.
   */
  const fillIn = (address: string): void => {
    const value = typed.current + address.slice(typed.current.length)
    inline.current = value
    flushSync(() => {
      setText(value)
      setSelected(0)
    })
    const field = input.current
    if (field) {
      if (field.value !== value) field.value = value
      field.setSelectionRange(typed.current.length, value.length)
    }
    send({ type: 'suggestSelect', index: 0 })
  }

  useEffect(() => window.rocket.browser.onSuggestions((list) => {
    setSuggestions(list.items)
    const field = input.current
    const current = list.typed === typed.current && field !== null && document.activeElement === field
    if (current && inline.current && field.value === inline.current) {
      // Already filled in as the user typed on; the new rows lead with it, or no longer offer it.
      if (list.inline) {
        setSelected(0)
        send({ type: 'suggestSelect', index: 0 })
      } else {
        inline.current = null
        setText(typed.current)
        setSelected(-1)
      }
    } else if (current && list.inline && completing.current && field.value === typed.current && field.selectionEnd === field.value.length) fillIn(list.inline)
    // Rows for older text, or a caret moved back into the text, leave the field as it is.
    else setSelected((index) => (index < list.items.length ? index : -1))
  }), [])
  useEffect(() => window.rocket.browser.onFocusAddress(() => {
    input.current?.focus()
    input.current?.select()
  }), [])

  const rest = atRest(url)
  return (
    <form
      ref={field}
      className={`address${editing ? ' is-editing' : ''}`}
      onSubmit={(event) => {
        event.preventDefault()
        send({ type: 'navigate', input: text })
        input.current?.blur()
      }}
    >
      <input
        ref={input}
        className="address-input"
        value={text}
        spellCheck={false}
        aria-label="Address"
        onFocus={(event) => {
          setEditing(true)
          justFocused.current = true
          event.target.select()
        }}
        onMouseUp={(event) => {
          if (justFocused.current) event.preventDefault()
          justFocused.current = false
        }}
        onBlur={() => {
          setEditing(false)
          setSelected(-1)
          inline.current = null
          send({ type: 'suggestHide' })
        }}
        onChange={(event) => {
          justFocused.current = false
          const value = event.target.value
          const shown = inline.current
          const atEnd = event.target.selectionEnd === value.length
          completing.current = atEnd && !(event.nativeEvent as InputEvent).inputType?.startsWith('delete')
          typed.current = value
          inline.current = null
          const box = field.current!.getBoundingClientRect()
          send({ type: 'suggest', text: value, anchor: { x: box.left, y: box.top, width: box.width, height: box.height } })
          // A letter that matches the next one filled in keeps the rest on show without waiting
          // for main's answer, so the field does not flicker with each keystroke.
          if (completing.current && shown && shown.length > value.length && shown.toLowerCase().startsWith(value.toLowerCase())) fillIn(shown)
          else {
            setText(value)
            setSelected(-1)
          }
        }}
        onKeyDown={(event) => {
          justFocused.current = false
          if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && suggestions.length) {
            // The selection walks the rows and passes through "none", which is the typed text.
            event.preventDefault()
            // A row picked by arrow stays picked when later rows (Google's) arrive.
            inline.current = null
            completing.current = false
            const places = suggestions.length + 1
            const next = (selected + 1 + (event.key === 'ArrowDown' ? 1 : places - 1)) % places - 1
            setSelected(next)
            setText(next < 0 ? typed.current : suggestions[next].value)
            send({ type: 'suggestSelect', index: next })
          } else if (event.key === 'Escape') {
            event.preventDefault()
            if (inline.current && text === inline.current) {
              // The first Escape takes back what was filled in, the next closes the dropdown.
              inline.current = null
              completing.current = false
              setText(typed.current)
              setSelected(-1)
              send({ type: 'suggestSelect', index: -1 })
            } else if (suggestions.length) send({ type: 'suggestHide' })
            else {
              setText(url)
              requestAnimationFrame(() => input.current?.select())
            }
          }
        }}
      />
      {!editing && (
        <div className="address-rest">
          {!url && <Search size={12} />}
          {rest.kind === 'secure' && <Lock size={11} strokeWidth={2.4} />}
          {rest.kind === 'insecure' && <span className="address-warning">Not Secure —</span>}
          <span className="address-label">{url ? rest.label : 'Search or enter website name'}</span>
        </div>
      )}
    </form>
  )
}

function isRocketHome(url: string | undefined): boolean {
  // BrowserPane.snapshot deliberately sends Home with an empty address.
  if (url === '') return true
  if (!url) return false
  try {
    const page = new URL(url)
    const home = new URL('newtab.html', window.location.href)
    return page.origin === home.origin && page.pathname === home.pathname
  } catch {
    return false
  }
}

function BrowserNav({ tab }: { tab: BrowserTab | null }) {
  const home = isRocketHome(tab?.url)
  return (
    <div className="browser-nav">
      <button type="button" className="icon-button" aria-label="Back" disabled={!tab?.canGoBack} onClick={() => send({ type: 'back' })}>
        <ArrowLeft size={15} />
      </button>
      <button type="button" className="icon-button" aria-label="Forward" disabled={!tab?.canGoForward} onClick={() => send({ type: 'forward' })}>
        <ArrowRight size={15} />
      </button>
      <button
        type="button"
        className="icon-button"
        aria-label={home ? 'Reload unavailable on Home' : tab?.loading ? 'Stop loading' : 'Reload'}
        title={home ? 'Home does not need to be refreshed' : undefined}
        disabled={!tab || home}
        onClick={() => send({ type: tab?.loading && !home ? 'stop' : 'reload' })}
      >
        {tab?.loading && !home ? <X size={15} /> : <RotateCw size={14} />}
      </button>
      <button type="button" className="icon-button" aria-label="Home" title="Home" onClick={() => void act('browser.home')}><Home size={15} /></button>
    </div>
  )
}

export function BrowserPanel() {
  const [state, setState] = useState(EMPTY)
  const stage = useRef<HTMLDivElement>(null)
  const active = state.tabs.find((tab) => tab.id === state.activeId) ?? null
  const splitMate = active?.splitId ? state.tabs.find((tab) => tab.id === active.splitId) : null
  const readingSpeed = useApp((app) => app.readingSpeed)

  useEffect(() => {
    // The app's preference is the speed; main's saved one may be older, from before a file was read.
    send({ type: 'readingSpeed', speed: readingSpeed })
    const off = window.rocket.browser.onState((next) => {
      setState(next)
      setReadingSpeed(next.readingSpeed, true)
      setBrowserZoomLevel(next.browserZoom)
    })
    const offPageWheel = window.rocket.browser.onPageWheel((wheel) => {
      onBrowserWheel(wheel.deltaY, wheel.deltaMode, wheel.x, wheel.y)
    })
    const offZoomReset = window.rocket.browser.onZoomReset(({ x, y }) => resetBrowserZoom(x, y))
    send({ type: 'sync' })
    return () => {
      off()
      offPageWheel()
      offZoomReset()
    }
  }, [])

  useEffect(() => {
    const side = stage.current?.closest<HTMLElement>('.side')
    const accent = state.appearance?.accent
    const theme = state.appearance?.theme
    if (!side || !accent || !theme) return
    const media = matchMedia('(prefers-color-scheme: light)')
    const apply = () => {
      side.dataset.browserTheme = theme === 'light' || (theme === 'system' && media.matches) ? 'light' : 'dark'
      side.style.setProperty('--browser-accent', accent)
    }
    apply()
    media.addEventListener('change', apply)
    return () => { media.removeEventListener('change', apply); delete side.dataset.browserTheme; side.style.removeProperty('--browser-accent') }
  }, [state.appearance?.accent, state.appearance?.theme])

  // Alt or Ctrl + wheel over the address row, tab strip or toolbar zooms the page (the native view covers the stage).
  useEffect(() => {
    const root = stage.current?.closest('.side')
    if (!root) return
    const listener = (event: Event): void => {
      if (!(event instanceof WheelEvent)) return
      if (!wheelZoomGesture(event)) return
      const box = stage.current?.getBoundingClientRect()
      if (!box) return
      event.preventDefault()
      onBrowserWheel(event.deltaY, event.deltaMode, event.clientX - box.left, event.clientY - box.top)
    }
    root.addEventListener('wheel', listener, { passive: false })
    return () => root.removeEventListener('wheel', listener)
  }, [])

  // Native views need x/y as well as size. ResizeObserver misses horizontal moves when only
  // siblings (east chat, dividers) change, so shell layout changes re-report after paint too.
  const shellLayout = useApp((state) => [
    state.browserOpen,
    state.libraryOpen,
    state.toolsOpen,
    state.artifact !== null,
    state.browserWidth,
    state.eastWidth,
    state.panes.map((pane) => pane.column ?? 'main').join(',')
  ].join('\0'))

  useEffect(() => {
    const element = stage.current
    if (!element) return
    const report = (): void => {
      const box = element.getBoundingClientRect()
      if (!(box.width >= 2) || !(box.height >= 2)) return
      send({ type: 'setBounds', bounds: { x: box.left, y: box.top, width: box.width, height: box.height } })
    }
    const afterLayout = (): void => {
      report()
      requestAnimationFrame(report)
    }
    const observer = new ResizeObserver(afterLayout)
    observer.observe(element)
    window.addEventListener('resize', afterLayout)
    afterLayout()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', afterLayout)
      send({ type: 'setBounds', bounds: null })
      send({ type: 'chromeFocus', focused: false })
    }
  }, [])

  useEffect(() => {
    const element = stage.current
    if (!element) return
    const report = (): void => {
      const box = element.getBoundingClientRect()
      if (!(box.width >= 2) || !(box.height >= 2)) return
      send({ type: 'setBounds', bounds: { x: box.left, y: box.top, width: box.width, height: box.height } })
    }
    const id = requestAnimationFrame(() => requestAnimationFrame(report))
    return () => cancelAnimationFrame(id)
  }, [shellLayout])

  return (
    <section
      className="browser"
      aria-label="Browser"
      onFocus={() => send({ type: 'chromeFocus', focused: true })}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) send({ type: 'chromeFocus', focused: false })
      }}
    >
      <AddressSlot>
        <div className="browser-address-row">
          <div className="browser-address-cluster">
            <BrowserNav tab={active} />
            <AddressField tab={active} />
          </div>
          <div className="browser-keys">
            <button type="button" className="icon-button" aria-label="Customize browser" title="Customize browser" onClick={() => void act('browser.customize')}><Settings2 size={16} /></button>
            <button
              type="button"
              className={`icon-button${active?.reading ? ' is-on' : ''}`}
              aria-label="Read hands-free"
              aria-pressed={!!active?.reading}
              title="Read hands-free (Alt+S)"
              disabled={!active?.url}
              onClick={READING.flip}
            >
              <ChevronsDown size={16} />
            </button>
          </div>
        </div>
      </AddressSlot>
      <StripSlot><BrowserTabs tabs={state.tabs} activeId={state.activeId} /></StripSlot>
      {active?.reading && (
        <div className="browser-bar is-reading">
          {/* At rest the control is the toolbar's key; while reading it opens into its pill here. */}
          <div className="browser-tools">
            <ReadingControl reading={active.reading} speed={readingSpeed} actions={READING} />
          </div>
        </div>
      )}
      <div className={`browser-stage${splitMate ? ' is-split' : ''}`} ref={stage}>
        {splitMate && <div className="browser-split-gap" aria-hidden="true" />}
      </div>
    </section>
  )
}
