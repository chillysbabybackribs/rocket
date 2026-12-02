import { useEffect, useRef, useState } from 'react'
import { Check, History, MessageSquare, MessageSquarePlus, Network, Paperclip, Plus } from 'lucide-react'
import { NativeOverlay, anchoredOverlay } from './NativeOverlay.tsx'
import { CAPTURE_ITEMS, useCapture } from './Capture.tsx'
import { usePane } from '../pane.ts'
import { act } from '../app-map.ts'
import { MAX_EAST_PANES, MAX_PANES, eastPaneCount, openHistory, paneAt, paneColumnOf, useApp } from '../store.ts'
import { providerLabel } from '../../../shared/types.ts'
import { preferredModels, WORKER_PREFERENCES } from '../../../shared/orchestrate.ts'

// The chat header's + (docs/mockups/composer-declutter.html, variant A): attach files, capture the
// screen, pick the mode, or add a chat beside this one. These used to be buttons on the box;
// behind one they leave the box to the message. Paste and drag-and-drop still attach without it.

/**
 * What Orchestrate means for this chat (README.md, Orchestrate mode): the model in the picker plans
 * each message and hands assignments to the preferred cheap workers, named as the live model lists
 * have them. It stays as set for the chat.
 */
function useWorkers(): string {
  const models = useApp((state) => state.models)
  return WORKER_PREFERENCES.map((preference) => {
    const listed = models[preference.provider]
    const model = listed ? preferredModels(preference.provider, listed)[0] : undefined
    return listed && !model ? null : `${providerLabel(preference.provider)} · ${model?.label ?? preference.name}`
  }).filter(Boolean).join(', ')
}

export function AddMenu({ draftKey, title, disabled, onAttach }: { draftKey: string; title: string; disabled: boolean; onAttach: () => void }) {
  const pane = usePane()
  const full = useApp((state) => state.panes.length >= MAX_PANES)
  const eastFull = useApp((state) => eastPaneCount(state) >= MAX_EAST_PANES)
  const column = useApp((state) => paneColumnOf(paneAt(state, pane)))
  const onlyMain = useApp((state) => state.panes.filter((entry) => paneColumnOf(entry) === 'main').length <= 1)
  const orchestrating = useApp((state) => paneAt(state, pane).orchestrate)
  const workers = useWorkers()
  const button = useRef<HTMLButtonElement>(null)
  const first = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const capture = useCapture(draftKey, title)
  useEffect(() => { if (open) first.current?.focus({ preventScroll: true }) }, [open])
  const close = (): void => { setOpen(false); button.current?.focus({ preventScroll: true }) }
  const run = (action: () => void): void => { setOpen(false); action() }

  return (
    <>
      <button ref={button} type="button" className="composer-add" aria-label="Add" title="Attach files, capture the screen, open chat history, pick Solo or Orchestrate, or add a chat beside this one"
        aria-haspopup="menu" aria-expanded={open} disabled={disabled || capture.busy} onClick={() => setOpen(!open)}>
        <Plus size={17} strokeWidth={1.75} />
      </button>
      {open && (
        <NativeOverlay anchor={button.current} place={size => anchoredOverlay(button.current, size, false)} onDismiss={() => setOpen(false)}>
          <div className="attachment-menu add-menu" role="menu" aria-label="Add"
            onKeyDown={(event) => {
              if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); close(); return }
              if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
              event.preventDefault()
              const all = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=menuitem], [role=menuitemradio]')].filter(item => !item.disabled)
              const index = all.indexOf(event.currentTarget.ownerDocument.activeElement as HTMLButtonElement)
              all.at(event.key === 'ArrowDown' ? (index + 1) % all.length : index <= 0 ? -1 : index - 1)?.focus()
            }}>
            <button ref={first} type="button" role="menuitem" className="attachment-menu-item capture-item" onClick={() => run(onAttach)}>
              <Paperclip size={15} /><span><span>Attach files…</span><small>Images, PDFs or text files</small></span>
            </button>
            <div className="attachment-menu-sep" />
            <div className="attachment-menu-label">Capture into the draft</div>
            {CAPTURE_ITEMS.map(([kind, Icon, label, detail]) => (
              <button key={kind} type="button" role="menuitem" className="attachment-menu-item capture-item" onClick={() => run(() => capture.start(kind))}>
                <Icon size={15} /><span><span>{label}</span><small>{detail}</small></span>
              </button>
            ))}
            <div className="attachment-menu-sep" />
            <div className="attachment-menu-label">Mode</div>
            <button type="button" role="menuitemradio" aria-checked={!orchestrating} className="attachment-menu-item capture-item"
              onClick={() => run(() => { if (orchestrating) void act('composer.orchestrate', { on: false, pane }) })}>
              <MessageSquare size={15} /><span><span>Solo</span><small>The picked model answers alone</small></span>
              {!orchestrating && <Check size={14} className="add-menu-check" />}
            </button>
            <button type="button" role="menuitemradio" aria-checked={orchestrating} className="attachment-menu-item capture-item"
              title={`The picked model plans and hands work to ${workers || 'the preferred workers'}`}
              onClick={() => run(() => { if (!orchestrating) void act('composer.orchestrate', { on: true, pane }) })}>
              <Network size={15} /><span><span>Orchestrate</span><small>Hands work to cheaper models</small></span>
              {orchestrating && <Check size={14} className="add-menu-check" />}
            </button>
            <div className="attachment-menu-sep" />
            <button type="button" role="menuitem" className="attachment-menu-item capture-item" onClick={() => run(() => openHistory(pane))}>
              <History size={15} /><span><span>Chat history</span><small>Search and open past chats</small></span>
            </button>
            <button type="button" role="menuitem" className="attachment-menu-item" disabled={full} title={full ? 'Four chats is the most for now; close one first.' : undefined}
              onClick={() => run(() => void act('pane.add', { after: pane }))}>
              <MessageSquarePlus size={15} />Add a chat beside this one
            </button>
            <button type="button" role="menuitem" className="attachment-menu-item" disabled={full || eastFull} title={eastFull ? 'Two east chats is the most for now.' : full ? 'Four chats is the most for now; close one first.' : undefined}
              onClick={() => run(() => void act('pane.add', { after: pane, column: 'east' }))}>
              <MessageSquarePlus size={15} />Add a chat right of browser
            </button>
            {column === 'main' && (
              <button type="button" role="menuitem" className="attachment-menu-item" disabled={eastFull || onlyMain} title={onlyMain ? 'Keep at least one chat in the main column.' : eastFull ? 'The east column is full.' : undefined}
                onClick={() => run(() => void act('pane.move', { pane, column: 'east' }))}>
                <MessageSquarePlus size={15} />Move this chat right of browser
              </button>
            )}
            {column === 'east' && (
              <button type="button" role="menuitem" className="attachment-menu-item"
                onClick={() => run(() => void act('pane.move', { pane, column: 'main' }))}>
                <MessageSquarePlus size={15} />Move this chat to the main column
              </button>
            )}
          </div>
        </NativeOverlay>
      )}
      {capture.overlays}
    </>
  )
}
