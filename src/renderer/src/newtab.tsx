import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Pencil, Plus, X } from 'lucide-react'
import { ACCENTS, BACKGROUNDS, DEFAULT_APPEARANCE, type BrowserAppearance, type NewTabApi } from '../../shared/browser-appearance.ts'
import { msToNextMinute } from './clock.ts'
import './newtab.css'

const api = (window as unknown as { rocketNewTab: NewTabApi }).rocketNewTab

const hostOf = (url: string): string => {
  try { return new URL(url).hostname.replace(/^www\./i, '') } catch { return url }
}

const defaultPosOf = (index: number) => ({
  x: 28,
  y: 140 + index * 84
})

// A native <select> popup opens in the wrong place inside the home page's view, so the
// menu is drawn in the page, directly under its button.
const THEMES: [BrowserAppearance['theme'], string][] = [['dark', 'Dark'], ['light', 'Light'], ['system', 'System']]

function ThemeMenu({ value, onChange }: { value: BrowserAppearance['theme']; onChange: (theme: BrowserAppearance['theme']) => void }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (event: MouseEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])
  return (
    <div className="menu" ref={box} onKeyDown={event => { if (event.key === 'Escape') setOpen(false) }}>
      <button type="button" aria-label="Appearance" aria-haspopup="listbox" aria-expanded={open} data-value={value} onClick={() => setOpen(!open)}>{THEMES.find(([id]) => id === value)?.[1]}<span aria-hidden>▾</span></button>
      {open && <ul role="listbox" aria-label="Appearance">{THEMES.map(([id, label]) => <li key={id} role="option" aria-selected={id === value} tabIndex={0} onClick={() => { onChange(id); setOpen(false) }} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onChange(id); setOpen(false) } }}>{label}</li>)}</ul>}
    </div>
  )
}

function ShortcutTile({ name, url }: { name: string; url: string }) {
  const [icon, setIcon] = useState<string | null>(null)
  const letter = (name[0] || hostOf(url)[0] || '?').toUpperCase()
  useEffect(() => {
    let active = true
    setIcon(null)
    api.favicon(url).then(data => { if (active && data) setIcon(data) }).catch(() => {})
    return () => { active = false }
  }, [url])
  return (
    <b aria-hidden>
      {icon ? <img src={icon} alt="" width={32} height={32} decoding="async" /> : letter}
    </b>
  )
}

function Clock() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    // The display has no seconds, so wake only when its minute changes.
    let timer: ReturnType<typeof setTimeout>
    const tick = (): void => {
      const date = new Date()
      setNow(date)
      timer = setTimeout(tick, msToNextMinute(date))
    }
    tick()
    return () => clearTimeout(timer)
  }, [])
  return <div className="home-clock"><time className="clock" dateTime={now.toISOString()}>{now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s?[AP]M/i, '')}</time><div className="date">{now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}</div></div>
}

function NewTab() {
  const [prefs, setPrefs] = useState<BrowserAppearance>(DEFAULT_APPEARANCE)
  const current = useRef(prefs)
  const [ready, setReady] = useState(false)
  const [open, setOpen] = useState(location.hash === '#customize')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [adding, setAdding] = useState(false)
  const [widgetsOpen, setWidgetsOpen] = useState(false)
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [systemLight, setSystemLight] = useState(matchMedia('(prefers-color-scheme: light)').matches)
  const upload = useRef<HTMLInputElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const customize = useRef<HTMLButtonElement>(null)
  const queue = useRef(Promise.resolve())
  const pending = useRef(0)
  const apply = (value: BrowserAppearance) => { current.current = value; setPrefs(value) }

  const [drag, setDrag] = useState<{ index: number; x: number; y: number } | null>(null)
  const dragRef = useRef<{
    index: number
    startX: number
    startY: number
    originX: number
    originY: number
    hasMoved: boolean
  } | null>(null)
  const justDragged = useRef(false)

  const onPointerDown = (index: number, currentX: number, currentY: number, event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    dragRef.current = {
      index,
      startX: event.clientX,
      startY: event.clientY,
      originX: currentX,
      originY: currentY,
      hasMoved: false
    }
  }

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const cur = dragRef.current
    if (!cur) return
    const dx = event.clientX - cur.startX
    const dy = event.clientY - cur.startY
    if (!cur.hasMoved && Math.hypot(dx, dy) > 4) {
      cur.hasMoved = true
      justDragged.current = true
      try { event.currentTarget.setPointerCapture(event.pointerId) } catch {}
    }
    if (cur.hasMoved) {
      const maxX = Math.max(8, window.innerWidth - 84)
      const maxY = Math.max(8, window.innerHeight - 84)
      const nextX = Math.max(8, Math.min(maxX, Math.round(cur.originX + dx)))
      const nextY = Math.max(8, Math.min(maxY, Math.round(cur.originY + dy)))
      setDrag({ index: cur.index, x: nextX, y: nextY })
    }
  }

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const cur = dragRef.current
    if (!cur) return
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId)
      }
    } catch {}
    if (cur.hasMoved) {
      const dx = event.clientX - cur.startX
      const dy = event.clientY - cur.startY
      const maxX = Math.max(8, window.innerWidth - 84)
      const maxY = Math.max(8, window.innerHeight - 84)
      const finalX = Math.max(8, Math.min(maxX, Math.round(cur.originX + dx)))
      const finalY = Math.max(8, Math.min(maxY, Math.round(cur.originY + dy)))
      const nextLinks = prefs.links.map((link, idx) =>
        idx === cur.index ? { ...link, x: finalX, y: finalY } : link
      )
      save({ links: nextLinks })
      setTimeout(() => { justDragged.current = false }, 100)
    } else {
      justDragged.current = false
    }
    dragRef.current = null
    setDrag(null)
  }

  useEffect(() => {
    let mounted = true
    api.get().then(value => { if (mounted) { apply(value); setReady(true) } }).catch(() => setError('Settings could not load. Reload this tab to try again.'))
    const off = api.onChange(value => { if (!pending.current) apply(value) })
    const media = matchMedia('(prefers-color-scheme: light)')
    const changed = () => setSystemLight(media.matches)
    media.addEventListener('change', changed)
    return () => { mounted = false; off(); media.removeEventListener('change', changed) }
  }, [])

  useEffect(() => {
    if (open) close.current?.focus()
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setOpen(false); setAdding(false); setWidgetsOpen(false); customize.current?.focus() }
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [open])

  // Serialize writes so an image upload and quick color changes cannot save out of order.
  const save = (patch: Partial<BrowserAppearance>) => {
    const next = { ...current.current, ...patch }
    apply(next)
    pending.current++
    setSaving(true)
    setError('')
    queue.current = queue.current.then(async () => {
      try {
        const saved = await api.save(patch)
        if (pending.current === 1) {
          const preserved = {
            ...saved,
            links: saved.links.map((link, i) => ({
              ...link,
              x: next.links[i]?.x ?? link.x,
              y: next.links[i]?.y ?? link.y
            }))
          }
          apply(preserved)
        }
      }
      catch { setError('Your changes could not be saved. Try again, or reload to restore saved settings.') }
      finally { pending.current--; if (!pending.current) setSaving(false) }
    })
  }
  const light = prefs.theme === 'light' || (prefs.theme === 'system' && systemLight)
  const background = prefs.image ? `linear-gradient(#0003,#0003),url("${prefs.image}") center / cover` : BACKGROUNDS[prefs.background][1]

  // The saved Home appearance arrives asynchronously. Do not paint the default indigo Dusk
  // background while it loads; it can look like the browser accent flashing across the page.
  return <main className={`newtab${light ? ' light' : ''}`} style={{ '--accent': prefs.accent, background: ready ? background : '#141518' } as React.CSSProperties}>
    <section className="home" aria-label="Home">
      {prefs.clock && <Clock />}
      {prefs.note && <section className="quick-note" aria-label="Quick note"><div className="heading"><h2>Quick note</h2><button aria-label="Remove quick note widget" disabled={!ready} onClick={() => save({ note: false })}><X size={14}/></button></div><textarea aria-label="Quick note" placeholder="Something to come back to…" maxLength={10000} disabled={!ready} value={prefs.noteText} onChange={event => save({ noteText: event.target.value })}/></section>}
      {prefs.shortcuts && <div className="shortcut-dock" aria-label="Website shortcuts">
        <div className="shortcuts" role="list">
          {prefs.links.map((link, i) => {
            const label = link.name || hostOf(link.url)
            const def = defaultPosOf(i)
            const isDragging = drag?.index === i
            const liveX = isDragging ? drag.x : (link.x ?? def.x)
            const liveY = isDragging ? drag.y : (link.y ?? def.y)
            return (
              <div
                className={`shortcut${isDragging ? ' dragging' : ''}`}
                role="listitem"
                key={`${i}-${link.url}`}
                style={{ left: `${liveX}px`, top: `${liveY}px` }}
                onPointerDown={event => onPointerDown(i, liveX, liveY, event)}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
              >
                <a
                  href={link.url}
                  title={label}
                  aria-label={label}
                  draggable={false}
                  onDragStart={event => event.preventDefault()}
                  onClick={event => {
                    if (justDragged.current) {
                      event.preventDefault()
                      event.stopPropagation()
                    }
                  }}
                >
                  <ShortcutTile name={link.name} url={link.url} />
                  {link.name ? <span>{link.name}</span> : null}
                </a>
              </div>
            )
          })}
          {prefs.links.length < 8 && <button
            type="button"
            className="add-shortcut"
            style={{ left: '28px', top: `${140 + prefs.links.length * 84}px` }}
            disabled={!ready}
            onClick={() => setAdding(!adding)}
          >
            <b><Plus size={22} strokeWidth={1.75}/></b>
            <span>Add shortcut</span>
          </button>}
        </div>
      </div>}
      {adding && <form className="add-form" onSubmit={event => {
        event.preventDefault()
        try {
          const target = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`)
          if (!/^https?:$/.test(target.protocol) || !target.hostname.includes('.')) throw new Error()
          save({ links: [...prefs.links, { name: name.trim(), url: target.href }] }); setAdding(false); setName(''); setUrl('')
        } catch { setError('Enter a valid website address, such as https://example.com.') }
      }}><label>Name<input autoFocus maxLength={32} placeholder="Optional" value={name} onChange={event => setName(event.target.value)} /></label><label>Website<input required value={url} placeholder="https://example.com" onChange={event => setUrl(event.target.value)} /></label><button type="submit">Add</button><button type="button" onClick={() => setAdding(false)}>Cancel</button></form>}
    </section>
    {widgetsOpen && <aside className="drawer widget-picker" aria-label="Add widget"><div className="heading"><h2>Add widget</h2><button autoFocus aria-label="Close widgets" onClick={() => setWidgetsOpen(false)}><X size={16}/></button></div><p>A few useful things. Only what you need.</p>{([{ key: 'clock', label: 'Clock & date' }, { key: 'shortcuts', label: 'Website shortcuts' }, { key: 'note', label: 'Quick note' }] as const).map(widget => <button className="widget-choice" key={widget.key} disabled={!ready || prefs[widget.key]} onClick={() => { save({ [widget.key]: true }); setWidgetsOpen(false) }}>{widget.label}{prefs[widget.key] ? ' · Added' : ''}</button>)}</aside>}
    {open && <aside className="drawer" aria-label="Customize browser"><div className="heading"><h2>Customize browser</h2><button ref={close} aria-label="Close customization" onClick={() => { setOpen(false); customize.current?.focus() }}><X size={16}/></button></div><p>Make your browser feel like yours.</p>
      <fieldset disabled={!ready}><legend>Home background</legend><div className="presets">{BACKGROUNDS.map(([title, bg], index) => <button key={title} className="preset" style={{ background: bg }} title={title} aria-label={title} aria-pressed={!prefs.image && prefs.background === index} onClick={() => save({ background: index, image: null })}/>)}</div>
      <input ref={upload} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={async event => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (!file) return
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 5_000_000) { setError('Choose a PNG, JPEG, or WebP image smaller than 5 MB.'); return }
        try {
          const data = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsDataURL(file) })
          const image = new Image(); image.src = data; await image.decode()
          save({ image: data })
        } catch { setError('This image could not be opened. Choose another PNG, JPEG, or WebP file.') }
      }}/><button className="wide" onClick={() => upload.current?.click()}>Upload your own image</button><p className="hint">PNG, JPEG, or WebP · Up to 5 MB</p>
      <h3>Browser accent</h3><div className="swatches">{ACCENTS.map(([title, color]) => <button key={color} className="swatch" style={{ background: color }} aria-label={`${title} accent`} aria-pressed={prefs.accent === color} title={title} onClick={() => save({ accent: color })}/>)}</div>
      <div className="row">Appearance<ThemeMenu value={prefs.theme} onChange={theme => save({ theme })}/></div><label className="row">Show shortcuts<input type="checkbox" checked={prefs.shortcuts} onChange={event => save({ shortcuts: event.target.checked })}/></label>
      <label className="row">Show clock & date<input type="checkbox" checked={prefs.clock} onChange={event => save({ clock: event.target.checked })}/></label>
      <label className="row">Show quick note<input type="checkbox" checked={prefs.note} onChange={event => save({ note: event.target.checked })}/></label>
      <div className="footer"><span role="status">{saving ? 'Saving…' : error ? 'Changes need attention' : ready ? 'Changes saved automatically' : 'Loading settings…'}</span><button onClick={() => save({ background: 0, image: null, accent: DEFAULT_APPEARANCE.accent, theme: 'dark', shortcuts: true })}>Reset</button></div></fieldset></aside>}
    {error && <div className="error" role="alert">{error}</div>}
    <div className="home-actions"><button aria-expanded={widgetsOpen} onClick={() => { setWidgetsOpen(!widgetsOpen); setOpen(false); setAdding(false) }}><Plus size={14}/> Add widget</button><button ref={customize} aria-label="Customize browser" aria-expanded={open} onClick={() => { setOpen(!open); setWidgetsOpen(false); setAdding(false) }}><Pencil size={14}/> Customize</button></div>
  </main>
}

createRoot(document.getElementById('root')!).render(<NewTab />)
