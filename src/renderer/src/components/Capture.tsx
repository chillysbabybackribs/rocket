import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { AppWindow, Eraser, Globe, Monitor, Paintbrush, SquareDashed, Trash2, X } from 'lucide-react'
import { MAX_IMAGE_BYTES, type CaptureRequest, type CaptureResult, type CaptureSource } from '../../../shared/types.ts'
import { addDraftFiles, draftOf, updateDraft } from '../drafts.ts'
import { NativeOverlay } from './NativeOverlay.tsx'
import { showNotice } from './AttachmentMenu.tsx'

// Screen capture (docs/mockups/screen-capture.html), started from the composer's + menu: capture
// the browser page, Rocket, any other window, the screen, or a region, review it, draw on it, and
// add it to the draft the menu belongs to. Main does the capturing (src/main/capture.ts); nothing
// here talks to a provider, and nothing is sent. The destination is fixed when a capture starts,
// so clicking another pane while it is under way cannot redirect it.

const COLORS = [['Red', '#ff3b30'], ['Yellow', '#ffd60a'], ['Blue', '#0a84ff'], ['White', '#ffffff']] as const
const PEN = 4
const ERASER = 18
const MAX_SIDE = 8000
const MAX_PIXELS = 32_000_000

type Target = { key: string; title: string }
type Shot = { result: CaptureResult; request: CaptureRequest }

/** Two frames, so a menu or dialog that was just closed is gone from the screen before a capture. */
const settle = (extra = 0): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, extra))))
const messageOf = (error: unknown): string => (error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : 'The capture failed. Try again.')

/** What the composer's + menu offers to capture, in its order. */
export type CaptureKind = 'page' | 'rocket' | 'apps' | 'screen' | 'region'
export const CAPTURE_ITEMS: Array<[CaptureKind, typeof Globe, string, string]> = [
  ['page', Globe, 'Browser page', 'What is visible in the current tab'],
  ['rocket', AppWindow, 'Rocket window', 'Chats, browser and panels as they are'],
  ['apps', AppWindow, 'Another app\'s window…', 'Terminal, Firefox, Files or anything open'],
  ['screen', Monitor, 'Entire screen', 'The screen the pointer is on'],
  ['region', SquareDashed, 'Select a region…', 'Drag over anything on screen']
]

/**
 * A capture into one draft: `start` runs it from a menu item, and `overlays` (the window picker
 * and the review) must be rendered by whoever holds it.
 */
export function useCapture(draftKey: string, title: string): { start: (kind: CaptureKind) => void; busy: boolean; overlays: ReactNode } {
  const target = useRef<Target>({ key: draftKey, title })
  const [picker, setPicker] = useState<CaptureSource[] | 'loading' | null>(null)
  const [shot, setShot] = useState<Shot | null>(null)
  const [busy, setBusy] = useState(false)

  const take = async (request: CaptureRequest): Promise<void> => {
    setBusy(true)
    try {
      await settle(request.kind === 'source' ? 120 : 0)
      const result = await window.rocket.capture.take(request)
      if (result) setShot({ result, request })
    } catch (error) {
      showNotice(messageOf(error))
    } finally {
      setBusy(false)
    }
  }
  const openPicker = async (): Promise<void> => {
    setPicker('loading')
    try { setPicker(await window.rocket.capture.sources()) } catch (error) { setPicker(null); showNotice(messageOf(error)) }
  }
  const add = async (file: File): Promise<void> => {
    const { key, title: to } = target.current
    setShot(null)
    const added = await addDraftFiles(key, [file])
    if (!added.length) return
    const ids = new Set(added.map((each) => each.id))
    updateDraft(key, { fresh: added[0]!.id })
    setTimeout(() => { if (draftOf(key).fresh === added[0]!.id) updateDraft(key, { fresh: null }) }, 1600)
    showNotice(`Added ${file.name} to ${to}${to.endsWith('…') ? '' : '.'} Nothing was sent.`, () => updateDraft(key, { attachments: draftOf(key).attachments.filter((each) => !ids.has(each.id)) }))
  }
  const start = (kind: CaptureKind): void => {
    target.current = { key: draftKey, title }
    if (kind === 'apps') void openPicker()
    else void take({ kind } as CaptureRequest)
  }

  const overlays = (
    <>
      {picker && <NativeOverlay slot="modal" onDismiss={() => setPicker(null)}><SourcePicker sources={picker} onCancel={() => setPicker(null)} onPick={(id) => { setPicker(null); void take({ kind: 'source', id }) }} /></NativeOverlay>}
      {shot && <NativeOverlay slot="modal" onDismiss={() => setShot(null)}><Review shot={shot.result} to={target.current.title} onCancel={() => setShot(null)} onAdd={(file) => void add(file)}
        onRetake={() => { const request = shot.request; setShot(null); if (request.kind === 'source') void openPicker(); else void take(request) }} /></NativeOverlay>}
    </>
  )
  return { start, busy, overlays }
}

function useModal(onCancel: () => void) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  return { ref: dialog, onCancel: (event: Event | React.SyntheticEvent) => { event.preventDefault(); onCancel() } }
}

function SourcePicker({ sources, onPick, onCancel }: { sources: CaptureSource[] | 'loading'; onPick: (id: string) => void; onCancel: () => void }) {
  const modal = useModal(onCancel)
  return (
    <dialog ref={modal.ref} className="capture-dialog capture-picker" aria-label="Capture a window or screen" onCancel={modal.onCancel}>
      <div className="capture-head"><b>Capture a window or screen</b><button type="button" className="icon-button" aria-label="Cancel" onClick={onCancel}><X size={16} /></button></div>
      {sources === 'loading' ? <p className="capture-empty">Looking for windows…</p>
        : !sources.length ? <p className="capture-empty">No windows could be found to capture. Use Select a region instead.</p>
        : <div className="capture-grid">
            {sources.map((source) => (
              <button key={source.id} type="button" className="capture-source" aria-label={`Capture ${source.name}`} onClick={() => onPick(source.id)}>
                <span className="capture-thumb"><img src={source.thumbnail} alt="" /></span>
                <span className="capture-label">
                  {source.icon ? <img src={source.icon} alt="" /> : source.kind === 'screen' ? <Monitor size={14} /> : <AppWindow size={14} />}
                  <span>{source.own ? 'Rocket' : source.name}</span>
                </span>
              </button>
            ))}
          </div>}
      <div className="capture-foot"><span>Pick one to capture it as it is now.</span><button type="button" className="gp-button" onClick={onCancel}>Cancel</button></div>
    </dialog>
  )
}

/**
 * The capture at its own resolution with a paint layer the same size on top. Strokes are drawn in
 * image pixels, so the drawing is as sharp as the capture; the eraser removes paint only.
 */
function Review({ shot, to, onRetake, onCancel, onAdd }: { shot: CaptureResult; to: string; onRetake: () => void; onCancel: () => void; onAdd: (file: File) => void }) {
  const modal = useModal(onCancel)
  // The window's CSP allows data: images, not blob: ones.
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    const reader = new FileReader()
    reader.onload = () => setSrc(String(reader.result))
    reader.readAsDataURL(new Blob([shot.png as BlobPart], { type: 'image/png' }))
    return () => reader.abort()
  }, [shot])
  const image = useRef<HTMLImageElement>(null)
  const paint = useRef<HTMLCanvasElement>(null)
  const last = useRef<[number, number] | null>(null)
  const [tool, setTool] = useState<'pen' | 'eraser'>('pen')
  const [color, setColor] = useState<string>(COLORS[0][1])
  const [name, setName] = useState(shot.name)
  const [saving, setSaving] = useState(false)

  const point = (event: ReactPointerEvent<HTMLCanvasElement>): [number, number] => {
    const rect = event.currentTarget.getBoundingClientRect()
    return [(event.clientX - rect.left) * (shot.width / rect.width), (event.clientY - rect.top) * (shot.height / rect.height)]
  }
  const stroke = (from: [number, number], to: [number, number], canvas: HTMLCanvasElement): void => {
    const context = canvas.getContext('2d')!
    const scale = shot.width / canvas.getBoundingClientRect().width
    context.globalCompositeOperation = tool === 'eraser' ? 'destination-out' : 'source-over'
    context.strokeStyle = color
    context.lineWidth = (tool === 'eraser' ? ERASER : PEN) * scale
    context.lineCap = 'round'
    context.lineJoin = 'round'
    context.beginPath()
    context.moveTo(...from)
    context.lineTo(...to)
    context.stroke()
  }

  const save = async (): Promise<void> => {
    if (!image.current || !paint.current) return
    setSaving(true)
    try {
      let { width, height } = shot
      const shrink = Math.min(1, MAX_SIDE / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height)))
      width = Math.round(width * shrink)
      height = Math.round(height * shrink)
      const out = document.createElement('canvas')
      out.width = width
      out.height = height
      const context = out.getContext('2d')!
      context.drawImage(image.current, 0, 0, width, height)
      context.drawImage(paint.current, 0, 0, width, height)
      const encode = (type: string, quality?: number) => new Promise<Blob>((resolve, reject) => out.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The capture could not be saved. Try again.'))), type, quality))
      // PNG keeps screenshot text crisp; a busy full screen over the image limit is sent as JPEG instead.
      let blob = await encode('image/png')
      if (blob.size > MAX_IMAGE_BYTES) blob = await encode('image/jpeg', 0.92)
      if (blob.size > MAX_IMAGE_BYTES) blob = await encode('image/jpeg', 0.8)
      const base = (name.trim() || shot.name).replace(/\.(png|jpe?g)$/i, '')
      onAdd(new File([blob], `${base}.${blob.type === 'image/png' ? 'png' : 'jpg'}`, { type: blob.type }))
    } catch (error) {
      showNotice(messageOf(error))
      setSaving(false)
    }
  }

  return (
    <dialog ref={modal.ref} className="capture-dialog capture-review" aria-label="Review capture" onCancel={modal.onCancel}>
      <div className="capture-head"><b>Review capture</b><button type="button" className="icon-button" aria-label="Cancel" onClick={onCancel}><X size={16} /></button></div>
      <div className="capture-paint" role="toolbar" aria-label="Draw on the capture">
        <button type="button" className="capture-tool" aria-pressed={tool === 'pen'} onClick={() => setTool('pen')}><Paintbrush size={14} />Pen</button>
        {COLORS.map(([label, value]) => (
          <button key={value} type="button" className="capture-swatch" style={{ background: value }} aria-label={label} aria-pressed={tool === 'pen' && color === value}
            onClick={() => { setColor(value); setTool('pen') }} />
        ))}
        <span className="capture-sep" />
        <button type="button" className="capture-tool" aria-pressed={tool === 'eraser'} onClick={() => setTool('eraser')}><Eraser size={14} />Eraser</button>
        <button type="button" className="capture-tool" onClick={() => paint.current?.getContext('2d')!.clearRect(0, 0, shot.width, shot.height)}><Trash2 size={14} />Clear</button>
        <span className="capture-grow" /><span className="capture-hint">Draw over what matters</span>
      </div>
      <div className="capture-frame">
        <div className="capture-canvas">
          {src ? <img ref={image} src={src} alt={`Capture: ${shot.from}`} draggable={false} /> : <span className="capture-empty">Loading the capture…</span>}
          {src && <canvas ref={paint} width={shot.width} height={shot.height} className={tool === 'eraser' ? 'is-erasing' : ''} aria-label="Drawing layer"
            onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); last.current = point(event); stroke(last.current, last.current, event.currentTarget) }}
            onPointerMove={(event) => { if (!last.current) return; const next = point(event); stroke(last.current, next, event.currentTarget); last.current = next }}
            onPointerUp={() => { last.current = null }} onPointerCancel={() => { last.current = null }} />}
        </div>
      </div>
      <div className="capture-fields">
        <label htmlFor="capture-name">Name</label><input id="capture-name" value={name} onChange={(event) => setName(event.target.value)} />
        <span>Size</span><span className="capture-value">{shot.width} × {shot.height} px · source pixels</span>
        <span>From</span><span className="capture-value" title={shot.from}>{shot.from}</span>
      </div>
      <div className="capture-actions">
        <span className="capture-to">Adds to: {to} (this chat's draft)</span>
        <span className="capture-buttons">
          <button type="button" className="gp-button" onClick={onRetake}>Retake</button>
          <button type="button" className="gp-button" onClick={onCancel}>Cancel</button>
          <button type="button" className="gp-button is-primary" disabled={saving || !src} onClick={() => void save()} autoFocus>Add to draft</button>
        </span>
      </div>
    </dialog>
  )
}
