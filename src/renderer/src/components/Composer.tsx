import { addDraftFiles, draftOf, updateDraft, useDraft } from '../drafts.ts'
import { Attachments } from './Attachments.tsx'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { ArrowUp, Network, Square } from 'lucide-react'
import { PROVIDERS, providerLabel } from '../../../shared/types.ts'
import { usePane, usePaneChatId, usePaneView } from '../pane.ts'
import { act } from '../app-map.ts'
import { cwdOf, paneAt, prepare, send, setProvider, stop, useApp } from '../store.ts'
import { ModelPicker } from './ModelPicker.tsx'
import { EffortPicker } from './EffortPicker.tsx'
import { Tabs } from './Tabs.tsx'
import { attachComposerZoom } from '../composer-zoom.ts'

const MAX_HEIGHT = 260

/**
 * Solo or Orchestrate is picked in the + menu (AddMenu.tsx). While Orchestrate is on, this chip
 * says so in the toolbar, beside the box's indigo edge, and turns it off when clicked.
 */
function OrchestrateChip() {
  const pane = usePane()
  const on = useApp((state) => paneAt(state, pane).orchestrate)
  if (!on) return null
  return (
    <button type="button" className="composer-orchestrating" aria-label="Turn Orchestrate off" title="Orchestrating: the picked model plans and hands work to cheaper models. Click to go back to Solo."
      onClick={() => void act('composer.orchestrate', { on: false, pane })}>
      <Network size={12} />
      <span>Orchestrate</span>
    </button>
  )
}

export function Composer({ placeholder }: { placeholder: string }) {
  const pane = usePane()
  const chatId = usePaneChatId()
  const paneKey = useApp((state) => paneAt(state, pane).key)
  const focused = useApp((state) => state.focused === pane)
  const busy = useApp((state) => chatId ? state.running.has(chatId) || ['running', 'draining'].includes(state.orchestrations[chatId]?.status ?? '') : false)
  const cwd = useApp((state) => cwdOf(state, pane))
  const ready = useApp((state) => state.ready)
  const provider = useApp((state) => paneAt(state, pane).provider)
  const model = useApp((state) => { const current = paneAt(state, pane); return current.modelChoice[current.provider]?.id ?? null })
  const answering = usePaneView((view) => view.turns.findLast((turn) => turn.status === 'running')?.provider ?? null)
  const restored = useApp((state) => paneAt(state, pane).restored)
  const orchestrating = useApp((state) => paneAt(state, pane).orchestrate)
  const draftKey = chatId ?? `new:${paneKey}`
  const draft = useDraft(draftKey)
  const { text, attachments } = draft
  const setText = (text: string): void => updateDraft(draftKey, { text })
  const entry = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  // While a turn runs, a message joins it when the provider picked is the one answering and can
  // take it; otherwise it waits for the turn to end. The host decides; this is what the box says.
  const steers = !attachments.length && busy && answering === provider && PROVIDERS.some((entry) => entry.id === provider && entry.steers)
  const waitsFor = busy && !steers && answering ? providerLabel(answering) : null

  // A waiting message taken back lands in front of whatever is being typed.
  useEffect(() => {
    if (!restored) return
    input.current?.focus()
  }, [restored])

  const fit = (): void => {
    const element = input.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, MAX_HEIGHT)}px`
  }

  useLayoutEffect(fit, [text])

  // Defer ResizeObserver reflows to the next animation frame so mutating height never triggers a
  // same-frame ResizeObserver loop, and keep the observer across keystrokes.
  useEffect(() => {
    const element = input.current
    if (!element) return
    let frame = 0
    const observer = new ResizeObserver(() => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        fit()
      })
    })
    observer.observe(element)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [])

  useEffect(() => {
    const scroller = entry.current
    const content = input.current
    if (!scroller || !content) return
    return attachComposerZoom(scroller, content, () => false)
  }, [])

  // On a new chat in the pane the keyboard goes to its composer, but only in the focused pane:
  // four composers must not fight over it. A pane merely clicked keeps the caret where it was.
  useEffect(() => { if (focused) input.current?.focus() }, [chatId])

  // Whatever would answer the next message starts warming up as soon as it is known, and again
  // once a turn ends.
  useEffect(() => {
    if (ready && !busy) prepare(pane)
  }, [ready, busy, pane, chatId, provider, model, cwd])


  // Ctrl/⌘ + 1–4 picks the provider for the next message from anywhere in the window, in the
  // focused pane.
  useEffect(() => {
    if (!focused) return
    const onKey = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
      const choice = PROVIDERS[Number(event.key) - 1]
      if (!choice) return
      event.preventDefault()
      setProvider(pane, choice.id)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [focused, pane])

  const canSend = Boolean(text.trim() || attachments.length) && !draft.pending && !draft.sending
  const submit = async (): Promise<void> => {
    if (!canSend || draftOf(draftKey).sending) return
    updateDraft(draftKey, { sending: true, error: null })
    await send(pane, text.trim(), attachments)
    updateDraft(draftKey, { sending: false })
  }

  return (
    <div className={`composer-group${orchestrating ? ' is-orchestrating' : ''}`}>
      <div className="composer-tabs-row">
        <Tabs />
      </div>
      <div className="composer">
        <Attachments attachments={attachments} fresh={draft.fresh} onRemove={id => { if (!draft.sending) updateDraft(draftKey, { attachments: attachments.filter(each => each.id !== id) }) }} />
        <div className="composer-entry" ref={entry}>
        <textarea
          ref={input}
          className="composer-input"
          rows={1}
          value={text}
          disabled={draft.sending}
          onPaste={event => {
            const files = Array.from(event.clipboardData.items).filter(item => item.kind === 'file').map(item => item.getAsFile()).filter((file): file is File => file !== null)
            if (!files.length) return
            event.preventDefault()
            const pasted = event.clipboardData.getData('text/plain')
            if (pasted) {
              const element = event.currentTarget
              setText(text.slice(0, element.selectionStart) + pasted + text.slice(element.selectionEnd))
            }
            addDraftFiles(draftKey, files)
          }}
          placeholder={steers ? 'Add to this turn…' : waitsFor ? `Message to send when ${waitsFor} finishes…` : placeholder}
          aria-label="Message"
          onChange={(event) => {
            // The first keystroke of a message: a provider retired for idleness is back by the send.
            if (!text) prepare(pane)
            setText(event.target.value)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              void submit()
            } else if (event.key === 'Escape' && busy && !event.nativeEvent.isComposing) {
              event.preventDefault()
              stop(pane)
            }
          }}
        />
        {/* Send becomes Stop in the same round button, centred on the message's right side
            (docs/mockups/composer-final.html, concept 02). */}
        <button
          type="button"
          className={`composer-go${busy ? ' is-stop' : ''}`}
          aria-label={busy ? 'Stop' : 'Send'}
          title={busy ? 'Stop (Esc)' : 'Send (Enter)'}
          disabled={!busy && !canSend}
          onClick={() => { if (busy) stop(pane); else void submit() }}
        >
          {busy ? <Square size={13} fill="currentColor" strokeWidth={0} /> : <ArrowUp size={18} strokeWidth={2.2} />}
        </button>
        </div>
        {draft.pending > 0 && <div className="composer-hint" role="status">Preparing {draft.pending} image{draft.pending === 1 ? '' : 's'}…</div>}
        {draft.error && <div className="composer-hint image-error" role="alert">{draft.error}</div>}
        <div className="composer-bar">
          <div className="composer-bar-left">
            {!busy && <OrchestrateChip />}
          </div>
          <div className="composer-right">
            <ModelPicker onClose={() => input.current?.focus()} />
            <EffortPicker onClose={() => input.current?.focus()} />
          </div>
        </div>
      </div>
    </div>
  )
}
