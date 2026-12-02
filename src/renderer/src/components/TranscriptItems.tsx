import { AnswerPresentationView } from './Presentation.tsx'
import { Attachments, useImagePreview, useMenuRequest } from './Attachments.tsx'
import { AttachmentMenu } from './AttachmentMenu.tsx'
import { call } from '../host.ts'
import { createContext, memo, useContext, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChatMarkdown } from './ChatMarkdown.tsx'
import { AlertCircle, Check, ChevronRight } from 'lucide-react'
import { citationMarks } from '../../../shared/sources.ts'
import { commandIntent, describeStep } from '../../../shared/fill.ts'
import { providerLabel, type Item, type MessageDraft, type ToolKind, type TurnSources } from '../../../shared/types.ts'
import { splitBlocks } from '../markdown-blocks.ts'
import { ShownChatContext, usePane, usePaneChatId } from '../pane.ts'
import { answerQuestion, loadOutput, openWorker, peekItem, useItem, useItemsValue } from '../store.ts'
import { useSecondTicker } from '../second-ticker.ts'

/**
 * While a turn works, its stream shares one transparent viewport. Once it finishes,
 * release the viewport so the full answer flows with the transcript.
 */

/** One row in the running stream: thinking text or model words (the head line carries tool calls). */
const StreamRow = memo(function StreamRow({ id, streamReply }: { id: string; streamReply: boolean }) {
  const item = useItem(id)
  if (!item) return null
  if (item.type === 'reasoning') return item.text.trim() ? <div className="stream-thought">{item.text}</div> : null
  if (item.type === 'assistant') return item.text.trim() ? <Prose text={item.text} streaming={streamReply && item.streaming} /> : null
  return null
})

/** Keep the latest progress text in place; the head line carries the current tool call. */
function LiveStream({ ids }: { ids: string[] }) {
  const words = useItemsValue(ids, (items) => {
    const row = items.findLast((item) => (item?.type === 'assistant' || item?.type === 'reasoning') && item.text.trim())
    return row?.id ?? ''
  })
  return words ? <StreamRow id={words} streamReply /> : null
}

/** The turn's sources record, for the marks on the links of its replies; null while it runs. */
const SourcesContext = createContext<TurnSources | null>(null)

/** Markdown is the expensive part of a row; text that has not changed parses once and never again. */
const Block = memo(function Block({ text, settled, marks }: { text: string; settled: boolean; marks?: Record<string, boolean> }) {
  return <ChatMarkdown text={text} settled={settled} marks={marks} />
})

/**
 * A reply still arriving is parsed block by block, so each batch of text re-parses only the
 * block it lands in (markdown-blocks.ts), and falls a frame behind rather than queueing when
 * even that is slow. Once settled it is parsed whole.
 */
const Prose = memo(function Prose({ text, streaming }: { text: string; streaming: boolean }) {
  const arriving = useDeferredValue(text)
  const blocks = streaming ? splitBlocks(arriving) : [text]
  const sources = useContext(SourcesContext)
  const marks = useMemo(() => citationMarks(sources), [sources])
  return (
    <div className="prose">
      {/* While it streams, only the last block can still change. */}
      {blocks.map((block, index) => <Block key={index} text={block} settled={!streaming || index < blocks.length - 1} marks={marks} />)}
    </div>
  )
})

export type ToolItem = Extract<Item, { type: 'tool' }>

const DONE_VERBS: Record<ToolKind, string> = { command: 'Ran', edit: 'Edited', read: 'Read', search: 'Searched', web: 'Browsed', mcp: 'Used', other: 'Used' }

/** What a step did, in one word: the word the head line used while it ran, then the past tense. */
function verbOf(item: ToolItem): string {
  if (item.status === 'running') return describeStep(item, '')?.split(' ')[0] ?? 'Running'
  const intent = item.kind === 'command' ? commandIntent(item.label) : null
  return intent?.kind === 'read' ? 'Read' : intent?.kind === 'search' ? 'Searched' : DONE_VERBS[item.kind]
}

/** A step's tick in the trail and node in the steps: short for a look, taller for a command, tallest for an edit. */
function tickOf(item: ToolItem): 'failed' | 'edit' | 'command' | 'read' {
  if (item.status === 'failed') return 'failed'
  if (item.kind === 'edit') return 'edit'
  return item.kind === 'command' && !commandIntent(item.label) ? 'command' : 'read'
}

/** An image a step looked at or saved (the `index`th it printed), fetched once (`item.image`). */
function useScreenshot(itemId: string, index: number, attempt: number): { path: string; src: string } | null | undefined {
  const chatId = usePaneChatId()
  const [shot, setShot] = useState<{ path: string; src: string } | null>()
  useEffect(() => {
    if (!chatId) return
    let alive = true
    setShot(undefined)
    void call('item.image', { chatId, itemId, index }).then((value) => { if (alive) setShot(value) }, () => { if (alive) setShot(null) })
    return () => { alive = false }
  }, [chatId, itemId, index, attempt])
  return shot
}

/** Screenshot tiles open the original in the app-wide image modal. */
export function ShotFrame({ id, index, className }: { id: string; index: number; className: string }) {
  const [attempt, setAttempt] = useState(0)
  const shot = useScreenshot(id, index, attempt)
  const preview = useImagePreview({ name: shot?.path.split(/[\\/]/).at(-1) ?? 'Screenshot', src: shot?.src ?? '' })
  if (!shot) return <button type="button" className={`${className} shot-placeholder`} disabled={shot === undefined} onClick={() => setAttempt((value) => value + 1)}>{shot === undefined ? 'Loading screenshot…' : 'Screenshot unavailable · Retry'}</button>
  return (
    <>
      <span role="button" tabIndex={0} className={className} title={shot.path} aria-label="Open the screenshot"
        onClick={(event) => { event.stopPropagation(); void preview.open() }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            event.stopPropagation()
            void preview.open()
          }
        }}>
        <img src={shot.src} alt="" draggable={false} />
      </span>
      {preview.dialog}
    </>
  )
}

/** One line for a tool call in the opened steps: what it did in a word, what it did it to, and a screenshot if it took one. */
function ToolLine({ item }: { item: ToolItem }) {
  return (
    <>
      <span className="tool-verb">{verbOf(item)}</span>
      <span className="tool-label">{item.label}</span>
      {item.status === 'failed' && <span className="tool-failed">failed</span>}
    </>
  )
}

/**
 * A step in an opened summary: a tool line that opens its output, the reasoning text, or what
 * the model said along the way before its final reply.
 */
const Step = memo(function Step({ id }: { id: string }) {
  const item = useItem(id)
  const chatId = usePaneChatId()
  const [open, setOpen] = useState(false)
  if (!item) return null
  if (item.type === 'reasoning') return item.text.trim() ? <div className="reasoning-text">{item.text}</div> : null
  if (item.type === 'assistant') return item.text.trim() ? <Prose text={item.text} streaming={false} /> : null
  if (item.type !== 'tool') return null
  // A finished call's output comes when the step is first opened (`outputLength`).
  const expandable = item.output.trim().length > 0 || (item.outputLength ?? 0) > 0
  const toggle = (): void => {
    if (!open && chatId) void loadOutput(chatId, item.id)
    setOpen(!open)
  }
  return (
    <>
      <button type="button" className={`tool-line is-${tickOf(item)}${item.status === 'running' ? ' is-live' : ''}`} disabled={!expandable} aria-expanded={expandable ? open : undefined} onClick={toggle}>
        <ToolLine item={item} />
        {expandable && <ChevronRight size={12} className={`tool-chevron${open ? ' is-open' : ''}`} />}
      </button>
      {open && expandable && <pre className="tool-output">{item.output}</pre>}
    </>
  )
})

type Tally = { read: number; search: number; command: number; edit: number; tool: number }

/**
 * What a run of tool calls came to, counted the same way for every provider: a shell command that
 * only reads or searches files counts as that (commandIntent), not as a command.
 */
export function tallyOf(tools: ToolItem[]): Tally {
  const read = new Set<string>()
  const edited = new Set<string>()
  const tally: Tally = { read: 0, search: 0, command: 0, edit: 0, tool: 0 }
  for (const tool of tools) {
    if (tool.kind === 'read') read.add(tool.label)
    else if (tool.kind === 'edit') edited.add(tool.label)
    else if (tool.kind === 'search' || tool.kind === 'web') tally.search++
    else if (tool.kind === 'mcp' || tool.kind === 'other') tally.tool++
    else {
      const intent = commandIntent(tool.label)
      if (intent?.kind === 'read') intent.files.forEach((file) => read.add(file))
      else if (intent?.kind === 'search') tally.search++
      else tally.command++
    }
  }
  return { ...tally, read: read.size, edit: edited.size }
}

const COUNTERS: ReadonlyArray<[keyof Tally, string, string]> = [
  ['read', 'file read', 'files read'],
  ['search', 'search', 'searches'],
  ['command', 'command', 'commands'],
  ['edit', 'file edited', 'files edited'],
  ['tool', 'tool used', 'tools used']
]

export function tallyWords(tally: Tally): string {
  return COUNTERS.filter(([key]) => tally[key] > 0).map(([key, one, many]) => `${tally[key]} ${tally[key] === 1 ? one : many}`).join(' · ')
}

/** Whether a run holds any reasoning text to show. */
function hasThought(ids: string[]): boolean {
  return ids.some((id) => {
    const item = peekItem(id)
    return item?.type === 'reasoning' && item.text.trim().length > 0
  })
}

/** How long the live thinking takes to fold away; the same figure is in `.thought-live`. */
const RETRACT_MS = 220

/** True while `on`, and for `ms` after it ends, so what it showed can animate out before unmounting. */
export function useLingering(on: boolean, ms: number): boolean {
  const [held, setHeld] = useState(on)
  useEffect(() => {
    if (on) {
      setHeld(true)
      return
    }
    const timer = setTimeout(() => setHeld(false), ms)
    return () => clearTimeout(timer)
  }, [on, ms])
  return on || held
}

/**
 * The model's thinking as it arrives, shown whole: the window grows with the text, since each
 * thought replaces the one before it rather than adding to the page. It opens with the first
 * text and folds away when the work it belongs to is over: the reply starts, or the turn ends.
 */
function LiveThought({ id, open }: { id: string; open: boolean }) {
  const item = useItem(id)
  const box = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState(0)
  // A new thought starts empty; the last one stays up until it has something to say.
  const shown = useRef('')
  const text = item?.type === 'reasoning' ? item.text.trim() : ''
  if (text) shown.current = text
  const visible = open && shown.current !== ''
  // The height is set from the text so that it can animate; a reflow when the column changes
  // width is followed too.
  useLayoutEffect(() => {
    const inner = box.current?.firstElementChild
    if (!visible || !inner) return
    const fit = (): void => setHeight(inner.getBoundingClientRect().height)
    fit()
    let frame = 0
    const observer = new ResizeObserver(() => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        fit()
      })
    })
    observer.observe(inner)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [visible])
  return (
    <div ref={box} className={`thought-live${visible ? ' is-open' : ''}`} aria-hidden={!visible} style={{ height: visible ? height : 0 }}>
      <div>{shown.current}</div>
    </div>
  )
}

/**
 * The work of a turn between its replies. The turn's head line is its summary and opens it; open,
 * every step shows in order. While it is live and closed, only the thinking as it arrives shows.
 */
const Activity = memo(function Activity({ ids, live, open }: { ids: string[]; live: boolean; open: boolean }) {
  const lingering = useLingering(live, RETRACT_MS)
  const steps = ids.map(peekItem)
  const thought = lingering && !open ? steps.findLast((step) => step?.type === 'reasoning') : undefined
  const body = open && (steps.some((step) => step?.type === 'tool') || hasThought(ids)) && <div className="activity-steps">{ids.map((id) => <Step key={id} id={id} />)}</div>
  if (!thought && !body) return null
  return (
    <div className="activity">
      {body}
      {thought && <LiveThought key="thought" id={thought.id} open={live} />}
    </div>
  )
})

type QuestionItem = Extract<Item, { type: 'question' }>

/**
 * A question the model asked, with its answers as buttons. The model's own pick is marked, so
 * taking its word is one click; "Something else" opens a line for an answer in the user's words.
 * It never holds anything up: unanswered, it stays as it is, and the chat goes on around it. Once
 * answered it shows the choice and nothing to click.
 */
function QuestionCard({ item }: { item: QuestionItem }) {
  const pane = usePane()
  // A transcript shown outside the panes (an eval run) is read-only: an answer would go to a pane's chat.
  const readOnly = useContext(ShownChatContext) !== undefined
  const [other, setOther] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (other !== null) input.current?.focus()
  }, [other])
  const answer = async (text: string): Promise<void> => {
    if (sending || !text.trim()) return
    setSending(true)
    await answerQuestion(pane, item.id, text.trim())
    setSending(false)
  }
  if (item.answer !== null || readOnly) {
    return (
      <div className="question is-answered">
        <div className="question-text">{item.text}</div>
        <div className="question-answer">{item.answer !== null ? <><Check size={13} /><span>{item.answer}</span></> : <span>Not answered</span>}</div>
      </div>
    )
  }
  return (
    <div className="question" role="group" aria-label="Question from the model">
      <div className="question-text">{item.text}</div>
      <div className="question-options">
        {item.options.map((option, index) => (
          <button
            type="button"
            key={option.label}
            className={`question-option${index === item.recommended ? ' is-recommended' : ''}`}
            disabled={sending}
            onClick={() => void answer(option.label)}
          >
            <span className="question-option-label">
              {option.label}
              {index === item.recommended && <span className="question-pick">Suggested</span>}
            </span>
            <span className="question-option-detail">{option.detail}</span>
          </button>
        ))}
      </div>
      {other === null
        ? <button type="button" className="question-other" disabled={sending} onClick={() => setOther('')}>Something else…</button>
        : (
          <input
            ref={input}
            className="question-input"
            value={other}
            placeholder="Your answer, then Enter"
            aria-label="Your answer"
            disabled={sending}
            onChange={(event) => setOther(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) void answer(other)
              if (event.key === 'Escape') setOther(null)
            }}
          />
        )}
    </div>
  )
}

type WorkerItem = Extract<Item, { type: 'worker' }>

const WORKER_STATE: Record<WorkerItem['status'], string> = { running: 'Working', done: 'Done', failed: 'Failed', stopped: 'Stopped' }
const WORKER_OUTCOME: Record<NonNullable<WorkerItem['outcome']>, string> = { kept: 'Kept', redone: 'Redone', unused: 'Unused' }

/**
 * A worker an orchestrating turn started (Orchestrate mode): who, on what brief, how it is going
 * and what it touched. "Open" shows the worker's own chat in a pane beside this one. A worker
 * outside the preferred ones carries the orchestrator's reason for it.
 */
function WorkerCard({ item }: { item: WorkerItem }) {
  const pane = usePane()
  const chatId = usePaneChatId()
  const readOnly = useContext(ShownChatContext) !== undefined
  const running = item.status === 'running'
  const now = useSecondTicker(running)
  const elapsed = duration((item.endedAt ?? now) - item.startedAt)
  return (
    <div className={`worker-card is-${item.status}`} role="group" aria-label={`Worker: ${providerLabel(item.provider)} · ${item.modelLabel}`}>
      <div className="worker-top">
        <span className="worker-who">{providerLabel(item.provider)}<small>{item.modelLabel}</small></span>
        <span className="worker-state">{WORKER_STATE[item.status]} · {elapsed}</span>
      </div>
      <div className="worker-brief">{item.brief}</div>
      {item.reason && <div className="worker-reason">{item.reason}</div>}
      {item.outcome && <div className="worker-outcome">{WORKER_OUTCOME[item.outcome]}{item.outcomeNote ? `: ${item.outcomeNote}` : ''}</div>}
      {item.error && <div className="worker-error">{item.error}</div>}
      <div className="worker-foot">
        <span>{item.edited.length ? `${item.edited.length} file${item.edited.length === 1 ? '' : 's'} edited` : running ? '' : 'No files edited'}</span>
        {!readOnly && chatId && <button type="button" className="worker-open" onClick={() => void openWorker(pane, item, chatId)}>Open</button>}
      </div>
    </div>
  )
}

type ImageItem = Extract<Item, { type: 'image' }>

/** The placeholder's dots, 32 by 20, each delayed by its distance from the centre so a wave spreads out. */
const DOT_DELAYS = Array.from({ length: 32 * 20 }, (_, index) => {
  const col = index % 32
  const row = Math.floor(index / 32)
  return `${(Math.hypot((col - 15.5) / 1.6, row - 9.5) * 0.09).toFixed(2)}s`
})

/** The prompt a picture was made from, two lines until the reader asks for the rest. */
function Caption({ text }: { text: string }) {
  const box = useRef<HTMLElement>(null)
  const [open, setOpen] = useState(false)
  const [long, setLong] = useState(false)
  useLayoutEffect(() => {
    const element = box.current
    if (!element || open) return
    const measure = (): void => setLong(element.scrollHeight > element.clientHeight + 1)
    measure()
    let frame = 0
    const observer = new ResizeObserver(() => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        measure()
      })
    })
    observer.observe(element)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [text, open])
  if (!text) return null
  return (
    <>
      <figcaption ref={box} className={`gen-caption${open ? ' is-open' : ''}`}>{text}</figcaption>
      {(long || open) && <button type="button" className="gen-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Less' : 'More'}</button>}
    </>
  )
}

/** A finished picture from Rocket's own copy: click for full size, right-click for the attachment menu. */
function MadeImage({ image, caption, arriving }: { image: NonNullable<ImageItem['image']>; caption: string; arriving: boolean }) {
  const [src, setSrc] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const preview = useImagePreview(image)
  const menu = useMenuRequest()
  useEffect(() => {
    let alive = true
    void call('attachment.read', { id: image.id }).then((value) => { if (alive) setSrc(value) }, (reason: Error) => { if (alive) setError(reason.message) })
    return () => { alive = false }
  }, [image.id])
  if (error) return <div className="gen-failed" role="alert"><AlertCircle size={13} /><span>{error}</span></div>
  return (
    <div className="gen-made" {...menu.handlers}>
      <button type="button" className="gen-frame gen-image" aria-label={`Open ${image.name} full size`} onClick={() => void preview.open()}>
        {src
          ? <img className={arriving ? 'is-arriving' : undefined} src={src} alt={caption || image.name} width={image.width} height={image.height} draggable={false} />
          : <span className="gen-loading" style={{ aspectRatio: `${image.width} / ${image.height}` }} />}
      </button>
      <AttachmentMenu attachment={image} onPreview={() => void preview.open()} className="is-generated" request={menu.request} />
      {preview.dialog}
    </div>
  )
}

/**
 * A picture a model made, where it was made in the reply (docs/mockups/generated-images.html):
 * a field of rippling dots while it comes, with no frame or words over it, then the picture coming into
 * focus, or a sentence saying why there is none. The prompt it was made from is the caption.
 */
function GeneratedImage({ item }: { item: ImageItem }) {
  // Only a picture seen arriving animates in; one already made when the chat opened just shows.
  const [sawWaiting] = useState(item.status === 'generating')
  return (
    <figure className="gen">
      {item.status === 'generating' && (
        <div className="gen-frame gen-pending" role="status" aria-label="Generating image">
          <div className="gen-field" aria-hidden>{DOT_DELAYS.map((delay, index) => <i key={index} style={{ animationDelay: delay }} />)}</div>
        </div>
      )}
      {item.status === 'failed' && (
        <div className="gen-failed" role="alert"><AlertCircle size={13} /><span>{item.error ?? 'The image could not be made. Ask for it again.'}</span></div>
      )}
      {item.status === 'done' && item.image && <MadeImage image={item.image} caption={item.caption} arriving={sawWaiting} />}
      <Caption text={item.caption} />
    </figure>
  )
}

export function UserMessage({ text, attachments }: MessageDraft) {
  const prompt = text.trim() ? <div className="user-bubble"><ChatMarkdown text={text} /></div> : null
  if (!attachments?.length) return prompt
  return <div className="user-message"><Attachments attachments={attachments} />{prompt}</div>
}

const ItemRow = memo(function ItemRow({ id }: { id: string }) {
  const item = useItem(id)
  const sources = useContext(SourcesContext)
  if (!item) return null
  switch (item.type) {
    case 'user':
      return <UserMessage text={item.text} attachments={item.attachments} />
    case 'presentation':
      return item.view.kind === 'answer' ? <AnswerPresentationView view={item.view} sources={sources} /> : null
    case 'assistant':
      return item.text.trim() ? <Prose text={item.text} streaming={item.streaming} /> : null
    case 'notice':
      return <p className={`notice is-${item.tone}`}>{item.text}</p>
    case 'question':
      return <QuestionCard item={item} />
    case 'image':
      return <GeneratedImage item={item} />
    case 'worker':
      return <WorkerCard item={item} />
    default:
      return null
  }
})


export { Activity, ItemRow, LiveStream, SourcesContext }

function duration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}
