import { useEffect, useId, useRef, useState } from 'react'
import { Layers, ZoomIn } from 'lucide-react'
import type { ImageRegion, ImageSection } from '../../../shared/presentation.ts'
import { call } from '../host.ts'
import { usePaneChatId } from '../pane.ts'
import { ChatMarkdown } from './ChatMarkdown.tsx'
import '../image-explore.css'

/** Match the approved mockup's camera, keeping the image edges inside the viewport. */
export function imageCamera(region?: ImageRegion) {
  if (!region) return { scale: 1, x: 0, y: 0 }
  const scale = Math.max(1, Math.min(2.8, 82 / Math.max(region.width, region.height)))
  const offset = (center: number) => Math.min(0, Math.max(1 - scale, .5 - center / 100 * scale)) * 100
  return { scale, x: offset(region.x + region.width / 2), y: offset(region.y + region.height / 2) }
}

export function ImageExplore({ section, marks }: { section: ImageSection; marks?: Record<string, boolean> }) {
  const [selected, setSelected] = useState(-1)
  const [picture, setPicture] = useState<{ path: string; src?: string; error?: string }>({ path: '' })
  const chatId = usePaneChatId()
  const id = useId()
  const options = useRef<Array<HTMLButtonElement | null>>([])
  useEffect(() => {
    let active = true
    setSelected(-1)
    void (async () => {
      try {
        const entry = await call('library.add', { path: section.image.path, chatId })
        if (!entry || entry.kind !== 'image') throw new Error('The image is unavailable. Restore the original file to view its layers.')
        const view = await call('library.view', { id: entry.id })
        if (view.type !== 'image') throw new Error(view.type === 'none' ? view.reason : 'This file cannot be shown as an image.')
        if (active) setPicture({ path: section.image.path, src: view.src })
      } catch (error) {
        if (active) setPicture({ path: section.image.path, error: error instanceof Error ? error.message : 'The image could not be loaded.' })
      }
    })()
    return () => { active = false }
  }, [section.image.path, chatId])
  const entry = section.entries[selected]
  const camera = imageCamera(entry?.region)
  const region = entry?.region
  const ready = picture.path === section.image.path && !!picture.src && !picture.error
  return <section className="expressive-section image-explore" aria-label={section.title} onKeyDown={event => {
    if (event.key === 'Escape') { setSelected(-1); options.current[section.entries.length]?.focus() }
  }}>
    <h3>{section.title}<small>Zoom into a layer</small></h3>
    <div className="image-explore-layout">
      <div id={id} className={`image-lens${entry ? ' is-zoomed' : ''}`}>
        {ready ? <>
          <img className="image-size" src={picture.src} alt="" aria-hidden />
          <div className="image-camera" style={{ left: `${camera.x}%`, top: `${camera.y}%`, width: `${camera.scale * 100}%`, height: `${camera.scale * 100}%` }}>
          <img src={picture.src} alt={section.image.alt} onError={() => setPicture({ path: section.image.path, error: 'The image could not be decoded. Check the original file.' })} />
          <div className="image-spot" aria-hidden style={region ? { left: `${region.x}%`, top: `${region.y}%`, width: `${region.width}%`, height: `${region.height}%`, borderRadius: 10, borderWidth: 2 * camera.scale } : undefined} />
          {section.entries.map((item, i) => <button key={i} type="button" className="image-hotspot" aria-label={`Zoom to ${item.title}`} tabIndex={entry ? -1 : 0} aria-hidden={entry ? true : undefined} style={{ left: `${item.region.x + item.region.width / 2}%`, top: `${item.region.y + item.region.height / 2}%` }} onClick={() => { setSelected(i); options.current[i]?.focus() }}>{i + 1}</button>)}
        </div></> : <p role="status" className="image-load-state">{picture.path === section.image.path && picture.error ? picture.error : 'Loading image…'}</p>}
        {ready && <span className="image-zoom-tag" role="status"><ZoomIn size={12} />{entry ? `${entry.title} · ${camera.scale.toFixed(1)}×` : 'Whole window'}</span>}
      </div>
      <div className="image-layer-options" role="group" aria-label={`${section.title} layers`}>
        {section.entries.map((item, i) => <button key={i} ref={el => { options.current[i] = el }} type="button" aria-pressed={selected === i} aria-controls={id} onClick={() => setSelected(i)}><strong><span>{i + 1}</span>{item.title}</strong><small>{item.summary}</small></button>)}
        <button type="button" ref={el => { options.current[section.entries.length] = el }} aria-pressed={!entry} aria-controls={id} onClick={() => setSelected(-1)}><strong><Layers size={14} />Whole window</strong></button>
      </div>
    </div>
    {entry && <div className="expressive-detail prose" role="region" aria-label={`${entry.title} details`}><ChatMarkdown text={entry.detail} marks={marks} /></div>}
  </section>
}
