import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { type Bounds, type ProviderId } from '../../../shared/types.ts'
import { usePane } from '../pane.ts'
import { act } from '../app-map.ts'
import { effortOf, loadModels, modelOf, paneAt, useApp } from '../store.ts'
import { strongestEffort } from '../../../shared/effort.ts'
import { NativeOverlay } from './NativeOverlay.tsx'

// The effort rail indexes only the levels the provider reports; double-click or Backspace clears the override.
export function effortLabel(id: string): string {
  return id === 'xhigh' ? 'XHigh' : `${id.charAt(0).toUpperCase()}${id.slice(1)}`
}

const RAIL = 88
const NOTES: Record<ProviderId, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  cursor: 'Cursor',
  antigravity: 'Antigravity'
}

function tipPlace(rail: HTMLElement | null, tip: HTMLElement | null, index: number, notch: number, size: { width: number; height: number }): Bounds {
  const rect = rail?.getBoundingClientRect()
  if (!rect) return { x: 8, y: 8, ...size }
  const anchorX = rect.left + 8 + Math.max(0, index) * notch + (index < 0 ? (rect.width - 16) / 2 : 0)
  const x = Math.round(Math.min(Math.max(anchorX - size.width / 2, 0), window.innerWidth - size.width))
  const y = Math.round(Math.max(0, rect.top - size.height - 4))
  const tipWidth = size.width - 16
  const arrow = Math.min(Math.max(tipWidth / 2 + (anchorX - (x + size.width / 2)), 14), Math.max(14, tipWidth - 14))
  tip?.style.setProperty('--arrow', `${arrow}px`)
  return { x, y, ...size }
}

export function EffortPicker(_props: { onClose?: () => void }) {
  const pane = usePane()
  const provider = useApp(state => paneAt(state, pane).provider)
  const model = useApp(state => modelOf(state, pane))
  const effort = useApp(state => effortOf(state, pane))
  const explicit = useApp(state => {
    const chosen = paneAt(state, pane).effortChoice[provider]
    return chosen && modelOf(state, pane)?.efforts?.some((level) => level.id === chosen) ? chosen : null
  })
  const railRef = useRef<HTMLDivElement>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const draggingRef = useRef(false)
  const hideTimer = useRef<number>(0)
  const hoverTimer = useRef<number>(0)
  const [dragging, setDragging] = useState(false)
  const [keyed, setKeyed] = useState(false)
  const [tipShown, setTipShown] = useState(false)

  useEffect(() => { void loadModels(provider) }, [provider])
  useEffect(() => {
    window.clearTimeout(hideTimer.current)
    window.clearTimeout(hoverTimer.current)
    setTipShown(false)
    setDragging(false)
    draggingRef.current = false
  }, [provider, model?.id])
  useEffect(() => () => {
    window.clearTimeout(hideTimer.current)
    window.clearTimeout(hoverTimer.current)
  }, [])

  const levels = model?.efforts ?? []
  if (levels.length < 2 || !model) return null

  const selected = effort ?? strongestEffort(model) ?? model.defaultEffort ?? null
  const index = selected ? levels.findIndex(level => level.id === selected) : -1
  const notch = (RAIL - 16) / (levels.length - 1)
  const isDefault = explicit === null
  const isUnknown = index < 0
  const level = index >= 0 ? levels[index] : null
  const automatic = strongestEffort(model)
  const valuetext = index < 0 ? `${NOTES[provider]} default` : `${effortLabel(levels[index]!.id)}${isDefault ? ' (Rocket default)' : ''}`
  const note = level?.description || (level ? '' : `${NOTES[provider]} picks the level. Drag or click a notch to choose one.`)

  const showTip = (): void => {
    window.clearTimeout(hideTimer.current)
    setTipShown(true)
  }
  const hideTip = (now = false): void => {
    window.clearTimeout(hideTimer.current)
    if (now) setTipShown(false)
    else hideTimer.current = window.setTimeout(() => setTipShown(false), 700)
  }
  const pick = (next: string): void => {
    void act('composer.effort', { level: next, pane })
  }
  const pickAt = (clientX: number): void => {
    const rect = railRef.current?.getBoundingClientRect()
    if (!rect) return
    const at = Math.min(levels.length - 1, Math.max(0, Math.round((clientX - rect.left - 8) / notch)))
    const wanted = levels[at]!.id
    if (effort !== wanted) pick(wanted)
    showTip()
  }
  const endDrag = (): void => {
    if (!draggingRef.current) return
    draggingRef.current = false
    setDragging(false)
    if (!railRef.current?.matches(':hover')) hideTip()
  }

  const railStyle = {
    '--n': levels.length,
    '--i': Math.max(0, index),
    '--notch': `${notch}px`
  } as CSSProperties

  return <>
    <span className="fx-sep" aria-hidden="true" />
    <div
      ref={railRef}
      className={`composer-effort fx-effort${isDefault && !isUnknown ? ' is-default' : ''}${isUnknown ? ' is-unknown' : ''}${dragging ? ' is-dragging' : ''}${keyed ? ' is-keyed' : ''}`}
      style={railStyle}
      role="slider"
      tabIndex={0}
      aria-label="Effort"
      aria-valuemin={0}
      aria-valuemax={levels.length - 1}
      aria-valuenow={Math.max(0, index)}
      aria-valuetext={valuetext}
      onPointerDown={event => {
        if (event.button !== 0) return
        draggingRef.current = true
        setDragging(true)
        setKeyed(false)
        event.currentTarget.setPointerCapture(event.pointerId)
        pickAt(event.clientX)
      }}
      onPointerMove={event => { if (draggingRef.current) pickAt(event.clientX) }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onPointerEnter={() => {
        window.clearTimeout(hoverTimer.current)
        hoverTimer.current = window.setTimeout(showTip, 220)
      }}
      onPointerLeave={() => {
        window.clearTimeout(hoverTimer.current)
        if (!draggingRef.current) hideTip()
      }}
      onDoubleClick={() => {
        pick('default')
        showTip()
      }}
      onKeyDown={event => {
        setKeyed(true)
        let next: number | null = null
        if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next = Math.min(levels.length - 1, index + 1)
        else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') next = Math.max(0, index < 0 ? 0 : index - 1)
        else if (event.key === 'Home') next = 0
        else if (event.key === 'End') next = levels.length - 1
        else if (event.key === 'Backspace' || event.key === 'Delete') {
          event.preventDefault()
          pick('default')
          showTip()
          hideTip()
          return
        }
        if (next === null) return
        event.preventDefault()
        pick(levels[next]!.id)
        showTip()
        hideTip()
      }}
      onBlur={() => { if (!railRef.current?.matches(':hover')) hideTip(true) }}
    >
      <span className="fx-groove" />
      <span className="fx-fill" />
      <span className="fx-notches">
        {levels.map((entry, n) => (
          <i key={entry.id} className={`${n <= index && !isDefault ? 'is-on' : ''}${entry.id === model.defaultEffort ? ' is-default' : ''}`.trim()} />
        ))}
      </span>
      <span className="fx-thumb" />
    </div>
    {tipShown && <NativeOverlay slot="flyout" focus={false} anchor={railRef.current} onDismiss={() => hideTip(true)} place={size => tipPlace(railRef.current, tipRef.current, index, notch, size)}>
      <div ref={tipRef} className="flyout fx-tip is-shown" role="status" aria-label={`${model.label} effort`}>
        <div className="fx-tip-head">
          <span className="fx-tip-level">{level ? effortLabel(level.id) : 'Default'}</span>
          {level && level.id === model.defaultEffort && <span className="fx-tip-chip">Provider default</span>}
        </div>
        {note && <div className="fx-tip-note">{note}</div>}
        <div className="fx-tip-steps">
          {levels.map((entry, n) => (
            <i key={entry.id} className={`${n <= index ? 'is-on' : ''}${entry.id === model.defaultEffort ? ' is-default' : ''}`.trim()} />
          ))}
        </div>
        {!isDefault && <div className="fx-tip-hint">Double-click for Rocket default{automatic ? ` · ${effortLabel(automatic)}` : ''}</div>}
      </div>
    </NativeOverlay>}
  </>
}
