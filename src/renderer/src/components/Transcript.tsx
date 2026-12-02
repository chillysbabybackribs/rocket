import { Activity, ItemRow, LiveStream, SourcesContext, ShotFrame, tallyOf, tallyWords, useLingering, UserMessage, type ToolItem } from './TranscriptItems.tsx'
import { useKeptChanges } from '../kept-changes.ts'
import { TaskPresentationView } from './Presentation.tsx'
import { forwardRef, Fragment, memo, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode, type Ref, type RefObject } from 'react'
import { Image as ImageIcon, Check, ChevronDown, ChevronRight, ChevronUp, FileDiff, RotateCw, Undo2 } from 'lucide-react'
import { PROVIDERS, providerLabel, type Item, type ProviderId, type Turn } from '../../../shared/types.ts'
import { ShownChatContext, usePane, usePaneChatId, usePaneView } from '../pane.ts'
import { editQueued, loadOlder, openTurnChanges, peekItem, send, sendNow, setProvider, undoTurn, useApp, useItem, useItemsValue } from '../store.ts'
import { screenshotPaths } from '../../../shared/screenshots.ts'
import { Bar, Counts } from './ChangesView.tsx'
import { attachZoom } from '../transcript-zoom.ts'
import { useSecondTicker } from '../second-ticker.ts'
import { ProviderGlyph } from './glyphs.tsx'
import { describeStep } from '../../../shared/fill.ts'
import { stickToBottom } from '../transcript-scroll.ts'
import { EDGE_TOLERANCE, followBottom, isAtBottom, isFollowingLatest, scrollToBottomSoon, scrollToTaskView, snapTaskViewSoon } from '../transcript-scroll.ts'

/** Keep transcript scroll from jumping when a control in the composer takes focus. */
function keepScroll(event: MouseEvent): void {
  event.preventDefault()
}

/** Tool calls, thinking and replies in a running turn, in order; not pictures or trailing notices. */
function workIds(ids: string[]): string[] {
  return ids.filter((id) => {
    const item = peekItem(id)
    if (!item) return false
    if (item.type === 'notice' || item.type === 'question') return false
    if (item.type === 'image' || item.type === 'worker') return false
    return !(item.type === 'presentation' && item.view.kind === 'answer')
  })
}


/** Pin a scroll box to its bottom while `active`, until the reader scrolls up. */
function useStickScroll(box: RefObject<HTMLElement | null>, inner: RefObject<HTMLElement | null>, active: boolean): void {
  useLayoutEffect(() => {
    if (!active) return
    const element = box.current
    const content = inner.current
    if (!element || !content) return
    const stick = stickToBottom(element)
    const onWheel = (event: WheelEvent): void => { if (event.deltaY < 0) stick.release() }
    stick.snap()
    const observer = new ResizeObserver(stick.snap)
    observer.observe(content)
    observer.observe(element)
    element.addEventListener('scroll', stick.onScroll, { passive: true })
    element.addEventListener('wheel', onWheel, { passive: true })
    return () => {
      observer.disconnect()
      element.removeEventListener('scroll', stick.onScroll)
      element.removeEventListener('wheel', onWheel)
    }
  }, [active, box, inner])
}

function TurnBody({ fill, running, children }: { fill: boolean; running: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  useStickScroll(box, inner, fill && running)
  if (!fill) return <>{children}</>
  return <div ref={box} className={`turn-body${running ? ' is-running' : ''}`}><div ref={inner} className="turn-body-inner">{children}</div></div>
}

function duration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

/** The .shimmer animation's length in styles.css. */
const SHIMMER_MS = 1_400

/**
 * Shimmering text, its sweep timed from the page's clock rather than from when it mounted. The
 * head's label remounts as the turn starts (it moves into a button once there is thinking to
 * open), and without this each remount would throw the sweep back to its start.
 */
function Shimmer({ children }: { children: ReactNode }) {
  const [delay] = useState(() => -(performance.now() % SHIMMER_MS))
  return <span className="shimmer" style={{ animationDelay: `${delay}ms` }}>{children}</span>
}

/** Keep the latest screenshots available for inspection throughout the running turn. */
const SHOTS_SHOWN = 3
const isTool = (item: Item | undefined): item is ToolItem => item?.type === 'tool'

/** Screenshot paths from a turn's tool items, one slot per distinct capture. */
function useTurnShotKeys(ids: string[]): string[] {
  const shotKeys = useItemsValue(ids, (items) => {
    const seen = new Set<string>()
    return items.filter(isTool).filter((item) => item.status === 'done').flatMap((item) => screenshotPaths(item).flatMap((path, index) => {
      if (seen.has(path)) return []
      seen.add(path)
      return [`${item.id}:${index}`]
    })).join(' ')
  })
  return shotKeys ? shotKeys.split(' ') : []
}

const TurnShotsToggle = forwardRef<HTMLButtonElement, { count: number; open: boolean; revealId: string; onToggle: () => void; className?: string }>(function TurnShotsToggle({ count, open, revealId, onToggle, className }, ref) {
  return (
    <button ref={ref} type="button" className={`turn-shots-toggle${className ? ` ${className}` : ''}`} aria-label={`${open ? 'Hide' : 'Show'} ${count} screenshot${count === 1 ? '' : 's'}`} aria-expanded={open} aria-controls={revealId} onClick={onToggle}>
      <ImageIcon size={14} /><span>{count}</span><ChevronDown size={12} />
    </button>
  )
})

/** Follow new captures until the reader browses back through the turn's screenshots. */
function TurnShots({ ids, running, open, onOpenChange, revealId, hideToggle, toggleRef }: {
  ids: string[]
  running: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  revealId?: string
  hideToggle?: boolean
  toggleRef?: RefObject<HTMLButtonElement | null>
}) {
  const shots = useTurnShotKeys(ids)
  const [position, setPosition] = useState<number | null>(null)
  const [localOpen, setLocalOpen] = useState(false)
  const localRevealId = useId()
  const reveal = useRef<HTMLDivElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const panelId = revealId ?? localRevealId
  const expanded = open ?? localOpen
  const setExpanded = onOpenChange ?? setLocalOpen
  const panelOpen = running || expanded
  const selected = position === null ? shots.length - 1 : Math.min(position, shots.length - 1)
  const start = Math.max(0, Math.min(selected - 1, shots.length - SHOTS_SHOWN))
  const move = (index: number) => setPosition(index >= shots.length - 1 ? null : Math.max(0, index))
  // A focused thumbnail must not disappear into an inert, collapsed region on completion.
  useLayoutEffect(() => {
    if (!panelOpen && reveal.current?.contains(document.activeElement)) (toggleRef ?? toggle).current?.focus({ preventScroll: true })
  }, [panelOpen, toggleRef])
  if (!shots.length) return null
  return (
    <div className={`turn-shots${panelOpen ? ' is-open' : ''}`} role="region" aria-label="Screenshots">
      {!running && !hideToggle && <TurnShotsToggle ref={toggle} count={shots.length} open={expanded} revealId={panelId} onToggle={() => setExpanded(!expanded)} />}
      <div id={panelId} ref={reveal} className="turn-shots-reveal" inert={!panelOpen} aria-hidden={!panelOpen}>
        <div className="turn-shots-content" onKeyDown={(event) => {
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault()
            event.stopPropagation()
            move(selected + (event.key === 'ArrowLeft' ? -1 : 1))
          }
        }}>
          <div className="turn-shots-window">
            <div className="turn-shots-track" style={{ transform: `translateX(calc(${start} * ((-100% - 16px) / 3)))` }}>
              {shots.map((key, index) => {
                const split = key.lastIndexOf(':')
                return <div key={key} className="turn-shots-slide" role="group" aria-label={`${index + 1} of ${shots.length}`} inert={index < start || index >= start + SHOTS_SHOWN}>
                  <ShotFrame id={key.slice(0, split)} index={Number(key.slice(split + 1))} className="turn-shot" />
                </div>
              })}
            </div>
          </div>
          <div className="turn-shots-dots" role="group" aria-label="Choose a screenshot">
            {shots.map((key, index) => <button key={key} type="button" className="turn-shots-dot" aria-label={`Show screenshot ${index + 1} of ${shots.length}`} aria-pressed={index === selected} onClick={() => move(index)}><span /></button>)}
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * The line every response starts with, and its only summary: the provider's glyph in white, in a
 * turning ring while the turn works; what it is doing as a bold white lead word and lighter words
 * after it, and the clock on the right. Finished, the tally stays in the middle ("Worked · 4 files read").
 * It opens the turn's steps.
 */
function TurnHead({ turn, status, ids, open, onToggle }: { turn: Turn; status: string | null; ids: string[]; open: boolean; onToggle: () => void }) {
  const running = turn.status === 'running'
  const now = useSecondTicker(running)
  // "tools|thought": what the head says once the turn is over, and whether there are steps to open.
  const [tally, thought] = useItemsValue(ids, (items) => `${tallyWords(tallyOf(items.filter(isTool)))}|${items.some((item) => item?.type === 'reasoning' && item.text.trim()) ? 1 : ''}`).split('|')
  const openable = Boolean(tally || thought)
  const [lead, ...rest] = (running
    ? status ?? 'Thinking'
    : turn.status === 'interrupted' ? 'Stopped' : turn.status === 'failed' ? 'Failed' : tally ? 'Worked' : thought ? 'Thought' : 'Answered').split(' ')
  const took = turn.endedAt !== null ? duration(turn.endedAt - turn.startedAt) : ''
  const sub = running ? rest.join(' ') : tally
  const clock = running ? duration(now - turn.startedAt) : took
  const words = (
    // Update in place so frequent tool changes never hide the status.
    <span className="turn-status">
      <span className="turn-lead">{running ? <Shimmer>{lead}</Shimmer> : lead}</span>
      {/* A real space, so the line reads and copies as words. */}
      {sub && <> <span className="turn-sub">{sub}</span></>}
    </span>
  )
  const line = (
    <>
      <span className={`turn-who is-${turn.status}`} role="img" aria-label={providerLabel(turn.provider)}><ProviderGlyph provider={turn.provider} size={18} monochrome /></span>
      {words}
      {(clock || openable) && (
        <span className="turn-head-end">
          {clock && <span className="turn-head-time">{clock}</span>}
          {openable && <ChevronRight size={12} className={`tool-chevron${open ? ' is-open' : ''}`} />}
        </span>
      )}
    </>
  )
  return (
    <div className={`turn-head${running ? ' is-running' : ''}`} data-provider={turn.provider} role={running ? 'status' : undefined}>
      {openable ? <button type="button" className="turn-head-toggle" aria-expanded={open} onClick={onToggle}>{line}</button> : line}
    </div>
  )
}

/**
 * What a running turn is doing, in words: the newest step that says something, read from the
 * model's own items by the same rules for every provider (describeStep).
 */
function liveStep(ids: string[]): string | null {
  for (let index = ids.length - 1; index >= 0; index--) {
    const item = peekItem(ids[index]!)
    const said = item && describeStep(item, '')
    if (said) return said
  }
  return null
}

/**
 * A turn's response keeps one shape however long it works, each part replacing the last in its
 * place rather than piling up: a summary of the steps so far, then the model's latest words, and,
 * while it runs, the thinking and tool call under way. Notices and questions keep to the end.
 */
function stageOf(ids: string[], running: boolean): { reply: string | null; steps: string[]; live: string[]; notices: string[]; before: string[]; after: string[] } {
  const trailing = (id: string): boolean => {
    const type = peekItem(id)?.type
    return type === 'notice' || type === 'question'
  }
  // Pictures are part of the answer, not its steps: they stand before or after the reply, as made.
  // So are an orchestrating turn's workers, which should never fold away into the steps.
  const picture = (id: string): boolean => { const item = peekItem(id); return item?.type === 'image' || item?.type === 'worker' || (item?.type === 'presentation' && item.view.kind === 'answer') }
  const notices = ids.filter(trailing)
  const work = ids.filter((id) => !trailing(id) && !picture(id))
  const at = work.findLastIndex((id) => peekItem(id)?.type === 'assistant')
  const reply = at === -1 ? null : work[at]
  const pictures = ids.filter(picture)
  const before = reply === null ? pictures : pictures.filter((id) => ids.indexOf(id) < ids.indexOf(reply))
  const after = pictures.filter((id) => !before.includes(id))
  if (!running) return { reply, steps: work.filter((id) => id !== reply), live: [], notices, before, after }
  return { reply, steps: at === -1 ? [] : work.slice(0, at), live: work.slice(at + 1), notices, before, after }
}

/**
 * What the turn changed in the folder, in one line like the summary of its steps: the count, the
 * added and removed lines, and a bar of their balance. It opens the diff beside the chat.
 */
function ChangesLine({ turn }: { turn: Turn }) {
  const pane = usePane()
  const open = useApp((state) => state.artifact?.kind === 'changes' && state.artifact.turnId === turn.id)
  const { changes } = turn
  if (!changes || changes.files === 0) return null
  return (
    <button type="button" className={`changes-line${open ? ' is-open' : ''}${changes.undone ? ' is-undone' : ''}`} aria-pressed={open} onClick={() => void openTurnChanges(pane, turn.id)}>
      <FileDiff size={12} className="changes-icon" />
      <span>Changed {changes.files} {changes.files === 1 ? 'file' : 'files'}</span>
      <Counts added={changes.added} removed={changes.removed} />
      <Bar added={changes.added} removed={changes.removed} />
      {changes.undone && <span className="undone-tag">undone</span>}
    </button>
  )
}

type TurnShotsControl = { count: number; open: boolean; revealId: string; onToggle: () => void; toggleRef?: RefObject<HTMLButtonElement | null> }

/**
 * What the turn changed, with undo and screenshots on the same line as the diff summary.
 * Undo asks once in place; it is not offered while the chat is answering.
 */
function ChangesCard({ turn, last, shots }: { turn: Turn; last: boolean; shots?: TurnShotsControl }) {
  const chatId = usePaneChatId()
  const readOnly = useContext(ShownChatContext) !== undefined
  const busy = useApp((state) => (chatId ? state.running.has(chatId) : false))
  const [asking, setAsking] = useState(false)
  const [undoing, setUndoing] = useState(false)
  const kept = useKeptChanges(turn.id)
  const [expandedReason, setExpandedReason] = useState<string | null>(null)
  const { changes } = turn
  // The latest turn with edits stays open until another message arrives; older turns fold away.
  const needsDecision = false
  const reason = changes?.undone ? 'undone' : kept ? 'kept' : !last ? 'older' : null
  // Linger only when the reader expanded a settled turn; Keep / Undo fold away immediately.
  const userExpanded = expandedReason === reason
  const panelVisible = useLingering(userExpanded, 650)
  if (!changes || changes.files === 0) return null
  const files = `${changes.files} ${changes.files === 1 ? 'file' : 'files'}`
  const showPanel = needsDecision || panelVisible
  if (!showPanel && reason !== null) {
    return (
      <button type="button" className="changes-compact" aria-expanded={false} onClick={() => setExpandedReason(reason)}>
        {changes.undone ? <Undo2 size={11} /> : kept ? <Check size={11} /> : <FileDiff size={11} />}
        <span>{changes.undone ? 'Changes undone' : kept ? 'Changes kept' : 'Changed'} · {files}</span>
        <span className="changes-compact-link">{kept || changes.undone ? 'View' : 'Review'}</span>
        <ChevronRight size={11} />
      </button>
    )
  }
  const actions = !readOnly && !changes.undone && (
    <div className="changes-inline-actions" role="group" aria-label="File change actions">
      {asking && chatId && !busy
        ? (
          <span className="changes-confirm" role="alertdialog" aria-label="Undo these changes">
            <span className="changes-confirm-label">Undo {files}?</span>
            <button type="button" className="changes-link" disabled={undoing} onMouseDown={keepScroll} onClick={() => setAsking(false)}>Cancel</button>
            <button type="button" className="changes-link is-undo is-confirm is-wide" disabled={undoing} aria-label={undoing ? 'Undoing changes' : 'Confirm undo'} onMouseDown={keepScroll} onClick={async () => { setUndoing(true); await undoTurn(chatId, turn.id); setUndoing(false); setAsking(false) }}>
              <Undo2 size={11} aria-hidden />{undoing ? 'Undoing…' : 'Undo'}
            </button>
          </span>
        )
        : !busy && chatId && (
          <button type="button" className="changes-link is-undo" aria-label="Undo changes" title="Undo changes" onMouseDown={keepScroll} onClick={() => setAsking(true)}><Undo2 size={13} aria-hidden /></button>
        )}
    </div>
  )
  return (
    <div className={`changes-row${changes.undone ? ' is-undone' : ''}`}>
      <div className="changes-main">
        <ChangesLine turn={turn} />
        {actions}
        {shots && shots.count > 0 && (
          <TurnShotsToggle ref={shots.toggleRef} count={shots.count} open={shots.open} revealId={shots.revealId} onToggle={shots.onToggle} className="is-inline" />
        )}
        <span className="changes-row-spacer" aria-hidden />
        {!needsDecision && reason !== null && (
          <button type="button" className="changes-collapse" aria-expanded={true} disabled={undoing} onClick={() => { setAsking(false); setExpandedReason(null) }}>
            <ChevronUp size={11} />Hide
          </button>
        )}
      </div>
    </div>
  )
}

/** Under a failed last turn: the same message again, with the same provider or another one. */
function RetryRow({ turn, userId }: { turn: Turn; userId: string | undefined }) {
  const pane = usePane()
  const chatId = usePaneChatId()
  const readOnly = useContext(ShownChatContext) !== undefined
  const busy = useApp((state) => (chatId ? state.running.has(chatId) : false))
  const user = userId ? peekItem(userId) : undefined
  if (readOnly || busy || user?.type !== 'user') return null
  const retry = (provider: ProviderId): void => {
    setProvider(pane, provider)
    void send(pane, user.text, user.attachments ?? [])
  }
  return (
    <div className="retry-row">
      <button type="button" className="gp-button is-tint" data-provider={turn.provider} onClick={() => retry(turn.provider)}><RotateCw size={13} />Try again</button>
      {PROVIDERS.filter((provider) => provider.id !== turn.provider).map((provider) => (
        <button type="button" key={provider.id} className="gp-button is-tint" data-provider={provider.id} onClick={() => retry(provider.id)}>Try with {provider.label}</button>
      ))}
    </div>
  )
}

/**
 * A turn's items cut where the user sent words into it while it ran: each part keeps the usual
 * shape, and only the last can still be live.
 */
function partsOf(ids: string[]): Array<{ steer: string | null; ids: string[] }> {
  const parts: Array<{ steer: string | null; ids: string[] }> = [{ steer: null, ids: [] }]
  for (const id of ids) {
    const item = peekItem(id)
    if (item?.type === 'user' && item.steer) parts.push({ steer: id, ids: [] })
    else parts.at(-1)!.ids.push(id)
  }
  return parts
}

/** One part of a turn's response: the summary of its steps, its latest words, and, if live, the work under way. */
function Stage({ ids, running, open }: { ids: string[]; running: boolean; open: boolean }) {
  const { reply, steps, live, before, after } = stageOf(ids, running)
  const liveAt = live.length ? ids.indexOf(live[0]!) : Infinity
  if (running && !open) {
    const work = workIds(ids)
    return (
      <>
        {before.map((id) => <ItemRow key={id} id={id} />)}
        <LiveStream ids={work} />
        {after.filter((id) => ids.indexOf(id) < liveAt).map((id) => <ItemRow key={id} id={id} />)}
        {after.filter((id) => ids.indexOf(id) > liveAt).map((id) => <ItemRow key={id} id={id} />)}
      </>
    )
  }
  // One keyed list, so a picture that moves from after the reply to before it (when the final
  // reply arrives) is moved rather than mounted again. Pictures after the reply keep their place
  // around the work under way, in the order they came.
  const rows = [
    steps.length > 0 && <Activity key="steps" ids={steps} live={false} open={open} />,
    ...before.map((id) => <ItemRow key={id} id={id} />),
    reply && <ItemRow key={reply} id={reply} />,
    ...after.filter((id) => ids.indexOf(id) < liveAt).map((id) => <ItemRow key={id} id={id} />),
    live.length > 0 && <Activity key={`live:${live[0]}`} ids={live} live open={open} />,
    ...after.filter((id) => ids.indexOf(id) > liveAt).map((id) => <ItemRow key={id} id={id} />)
  ]
  return <>{rows}</>
}

const TurnBlock = memo(function TurnBlock({ turn, ids, fill, last, rootRef }: { turn: Turn; ids: string[]; fill: boolean; last: boolean; rootRef?: Ref<HTMLElement> }) {
  const task = useItem(`${turn.id}:presentation:task`)
  const taskView = task?.type === 'presentation' && task.view.kind === 'task' ? task.view : null
  const [userId, ...rest] = ids.filter((id) => id !== `${turn.id}:presentation:task`)
  const running = turn.status === 'running'
  const parts = partsOf(rest)
  const [stepsOpen, setStepsOpen] = useState(false)
  const shotsRevealId = useId()
  const [shotsOpen, setShotsOpen] = useState(false)
  const shotKeys = useTurnShotKeys(rest)
  const shotsToggleRef = useRef<HTMLButtonElement>(null)
  const fileChanges = Boolean(turn.changes?.files)
  const inlineShots = !running && fileChanges && shotKeys.length
    ? { count: shotKeys.length, open: shotsOpen, revealId: shotsRevealId, onToggle: () => setShotsOpen(!shotsOpen), toggleRef: shotsToggleRef }
    : undefined
  const usageLimit = turn.status === 'failed' && /(?:session|usage|rate) limit|quota/i.test(turn.error ?? '')
  return (
    <article ref={rootRef} className={`turn${fill ? ' is-fill' : ''}${running ? ' is-working' : ''}${usageLimit ? ' is-usage-limit' : ''}`}>
      {userId && <ItemRow id={userId} />}
      <div className="answer" data-provider={turn.provider}>
        <SourcesContext.Provider value={turn.sources}>
        <div className="turn-lane">
          <TurnHead turn={turn} status={running ? turn.activity ?? liveStep(rest) : null} ids={rest} open={stepsOpen} onToggle={() => setStepsOpen(!stepsOpen)} />
        </div>
        <TurnBody fill={fill} running={running}>
          {taskView && <TaskPresentationView view={taskView} turn={turn} />}
          {parts.map((part, index) => (
            <Fragment key={part.steer ?? 'first'}>
              {part.steer && (
                <div className="steer">
                  <ItemRow id={part.steer} />
                  <div className="steer-tag">Added during the turn</div>
                </div>
              )}
              <Stage ids={part.ids} running={running && index === parts.length - 1} open={stepsOpen} />
            </Fragment>
          ))}
          {!running && <ChangesCard turn={turn} last={last} shots={inlineShots} />}
          {parts.flatMap((part) => stageOf(part.ids, false).notices).map((id) => <ItemRow key={id} id={id} />)}
          {turn.status === 'interrupted' && <p className="notice is-info">Stopped</p>}
          {turn.status === 'failed' && <p className="notice is-error">{turn.error ?? 'This turn failed.'}</p>}
          {turn.status === 'failed' && last && <RetryRow turn={turn} userId={userId} />}
        </TurnBody>
        <div className="turn-screenshot-space">
          <TurnShots ids={rest} running={running} open={shotsOpen} onOpenChange={setShotsOpen} revealId={shotsRevealId} hideToggle={Boolean(inlineShots)} toggleRef={shotsToggleRef} />
        </div>
        </SourcesContext.Provider>
      </div>
    </article>
  )
})

const NO_ITEMS: string[] = []

/**
 * Messages waiting for the turn in flight to end, under it: dashed until they are sent, with a
 * way to send them now (stopping the turn) or take them back into the composer. Words sent into
 * the turn wait here too, until its model reads them and they join the turn at that point.
 */
function Waiting() {
  const pane = usePane()
  const queued = usePaneView((view) => view.queued)
  const answering = usePaneView((view) => view.turns.findLast((turn) => turn.status === 'running')?.provider ?? null)
  if (!queued.length) return null
  return (
    <>
      {queued.map((entry) => (
        <div key={entry.id} className="steer is-waiting">
          <UserMessage text={entry.text} attachments={entry.attachments} />
          {entry.taking ? (
            <div className="steer-status"><span>{providerLabel(entry.provider)} reads this at its next step</span></div>
          ) : (
            <div className="steer-status">
              <span>Sends when {answering ? providerLabel(answering) : 'the turn'} finishes</span>
              <span aria-hidden>·</span>
              <button type="button" onClick={() => sendNow(pane)}>Send now</button>
              <button type="button" onClick={() => editQueued(pane, entry.id)}>Edit</button>
            </div>
          )}
        </div>
      ))}
    </>
  )
}

/** Per chat, the turn last sent while the app has been open: the one laid out to fill the view. */
const sentTurns = new Map<string, string>()

/** How near the top, in screens, the reader gets before the turns above are fetched. */
const OLDER_MARGIN = 1.5

const SCROLL_IDLE_MS = 140
/** Jump buttons hide again after this long without a manual scroll. */
const JUMP_HIDE_MS = 2_500

export function Transcript() {
  const turns = usePaneView((view) => view.turns)
  const turnItems = usePaneView((view) => view.turnItems)
  const hasOlder = usePaneView((view) => view.hasOlder)
  const chatId = usePaneChatId()
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const lastTurn = useRef<HTMLElement>(null)
  const pinned = useRef(true)
  // How far the reader is from the bottom, so turns put in above them leave them where they were.
  const fromBottom = useRef(0)
  const [jumpDown, setJumpDown] = useState(false)
  const scrollIdle = useRef<number | null>(null)
  const hideJump = useRef<number | null>(null)
  const programmatic = useRef(false)
  const manualScroll = useRef(false)
  // The turn just sent in this chat. It is made as tall as the view, so that scrolled to the
  // bottom its message sits at the top with the whole view beneath it free for the response.
  const [sentId, setSentId] = useState<string | null>(null)
  const firstId = turns[0]?.id ?? null
  const lastId = turns.at(-1)?.id ?? null
  const seen = useRef({ chatId, firstId, lastId })
  // A long chat opens with its newest turns; the ones above come as the reader nears the top.
  const older = useRef({ chatId, hasOlder })
  older.current = { chatId, hasOlder }
  const nearTop = (): void => {
    const element = scroller.current
    const { chatId, hasOlder } = older.current
    if (element && chatId && hasOlder && element.scrollTop < element.clientHeight * OLDER_MARGIN) void loadOlder(chatId)
  }

  // Stay at the bottom while the user is there; leave them alone once they scroll up.
  useEffect(() => {
    const element = scroller.current
    if (!element) return
    const measure = (): void => {
      const style = content.current ? getComputedStyle(content.current) : null
      const padding = style ? parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) : 0
      // The view's height in screen pixels and the padding in the content's own: the CSS divides
      // the first by the transcript's zoom (transcript-zoom.ts) before taking the second away.
      element.style.setProperty('--turn-view', `${element.clientHeight}px`)
      element.style.setProperty('--turn-pad', `${padding}px`)
    }
    measure()
    const refreshJump = (): void => {
      setJumpDown(manualScroll.current && !isFollowingLatest(element, lastTurn.current, EDGE_TOLERANCE))
    }
    const armJumpHide = (): void => {
      if (hideJump.current) window.clearTimeout(hideJump.current)
      hideJump.current = window.setTimeout(() => {
        hideJump.current = null
        manualScroll.current = false
        setJumpDown(false)
      }, JUMP_HIDE_MS)
    }
    const onScroll = (): void => {
      pinned.current = isFollowingLatest(element, lastTurn.current, EDGE_TOLERANCE)
      fromBottom.current = element.scrollHeight - element.scrollTop
      nearTop()
      if (!programmatic.current) {
        manualScroll.current = true
        refreshJump()
        armJumpHide()
      }
      if (scrollIdle.current) window.clearTimeout(scrollIdle.current)
      scrollIdle.current = window.setTimeout(() => {
        scrollIdle.current = null
        if (manualScroll.current) refreshJump()
      }, SCROLL_IDLE_MS)
    }
    element.addEventListener('scroll', onScroll, { passive: true })
    let resizeFrame = 0
    const observer = new ResizeObserver(() => {
      if (resizeFrame) return
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = 0
        measure()
        if (pinned.current) {
          if (isAtBottom(element, EDGE_TOLERANCE)) element.scrollTop = element.scrollHeight - element.clientHeight
          else scrollToTaskView(element, lastTurn.current)
        }
        // Turns drawn for the first time take their real height without a scroll event, which
        // would leave the distance kept for anchoring stale.
        fromBottom.current = element.scrollHeight - element.scrollTop
      })
    })
    observer.observe(element)
    if (content.current) observer.observe(content.current)
    const detach = content.current
      ? attachZoom(element, content.current, () => pinned.current, () => scrollToTaskView(element, lastTurn.current))
      : null
    return () => {
      if (resizeFrame) cancelAnimationFrame(resizeFrame)
      if (scrollIdle.current) window.clearTimeout(scrollIdle.current)
      if (hideJump.current) window.clearTimeout(hideJump.current)
      element.removeEventListener('scroll', onScroll)
      observer.disconnect()
      detach?.()
    }
  }, [])

  useLayoutEffect(() => {
    const before = seen.current
    seen.current = { chatId, firstId, lastId }
    const element = scroller.current
    // Earlier turns put in above: the reader stays on what they were reading.
    if (element && before.chatId === chatId && before.lastId === lastId && before.firstId !== firstId) {
      element.scrollTop = element.scrollHeight - fromBottom.current
      nearTop()
      return
    }
    // A turn added to the end of the chat on screen was just sent, and one still running was sent
    // not long ago. The chat remembers it, so the layout is the same on coming back from another tab.
    const last = turns.at(-1)
    const sent = before.chatId === chatId && before.lastId !== lastId
    if (before.chatId !== chatId && chatId && last?.status !== 'running') sentTurns.delete(chatId)
    if (chatId && last && (sent || last.status === 'running')) sentTurns.set(chatId, last.id)
    else if (chatId && last?.status !== 'running') sentTurns.delete(chatId)
    setSentId((chatId && sentTurns.get(chatId)) || null)
  }, [chatId, firstId, lastId])

  // A new turn at the end: pin its user message under the padding once the fill layout exists.
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element || !chatId || !lastId) return
    pinned.current = true
    manualScroll.current = false
    setJumpDown(false)
    programmatic.current = true
    snapTaskViewSoon(element, lastTurn.current)
    fromBottom.current = element.scrollHeight - element.scrollTop
    const unlock = window.setTimeout(() => { programmatic.current = false }, 400)
    return () => window.clearTimeout(unlock)
  }, [chatId, lastId])

  useLayoutEffect(() => {
    const element = scroller.current
    if (!element || !chatId) return
    pinned.current = true
    programmatic.current = true
    const anchor = lastTurn.current
    const stopFollow = followBottom(element, anchor, () => pinned.current)
    nearTop()
    const unlock = window.setTimeout(() => { programmatic.current = false }, 400)
    return () => {
      stopFollow()
      window.clearTimeout(unlock)
    }
  }, [chatId, lastId, sentId])

  const jumpToLatest = (): void => {
    const element = scroller.current
    if (!element) return
    programmatic.current = true
    pinned.current = true
    manualScroll.current = false
    scrollToBottomSoon(element, lastTurn.current)
    setJumpDown(false)
    if (hideJump.current) {
      window.clearTimeout(hideJump.current)
      hideJump.current = null
    }
    window.setTimeout(() => { programmatic.current = false }, 400)
  }

  return (
    <div className="transcript-shell">
      {jumpDown && (
        <button type="button" className="transcript-jump is-bottom" aria-label="Scroll to latest" onClick={jumpToLatest}>
          <ChevronDown size={16} aria-hidden />
        </button>
      )}
      <div className="transcript" ref={scroller}>
        <div className="transcript-inner" ref={content}>
          {turns.map((turn, index) => (
            <TurnBlock
              key={turn.id}
              turn={turn}
              ids={turnItems[turn.id] ?? NO_ITEMS}
              fill={index === turns.length - 1}
              last={index === turns.length - 1}
              rootRef={index === turns.length - 1 ? lastTurn : undefined}
            />
          ))}
          <Waiting />
        </div>
      </div>
    </div>
  )
}
