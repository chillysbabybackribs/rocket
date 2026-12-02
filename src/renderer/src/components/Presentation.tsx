import { useContext, useId, useRef, useState } from 'react'
import { ArrowUpRight, Check, ChevronRight } from 'lucide-react'
import type { AnswerPresentation, TaskPresentation } from '../../../shared/presentation.ts'
import { presentationText } from '../../../shared/presentation.ts'
import type { Turn, TurnSources } from '../../../shared/types.ts'
import { citationMarks } from '../../../shared/sources.ts'
import { ShownChatContext, usePane, usePaneChatId } from '../pane.ts'
import { send } from '../store.ts'
import { ChatMarkdown } from './ChatMarkdown.tsx'
import '../presentation.css'
import { ImageExplore } from './ImageExplore.tsx'

/** The milestones are reported facts, not a percentage guessed from the number of tool calls. */
export function TaskPresentationView({ view, turn }: { view: TaskPresentation; turn: Turn }) {
  const marks = citationMarks(turn.sources)
  const running = turn.status === 'running'
  const [expanded, setExpanded] = useState(false)
  const status = running ? 'Running' : turn.status === 'completed' ? 'Turn finished' : turn.status === 'failed' ? 'Failed' : 'Stopped'
  const body = <>
    <h2 className="expressive-headline">{view.headline}</h2>
    {view.phases.length > 0 && <ol className="expressive-phases" aria-label="Reported task phases">
      {view.phases.map((phase, i) => <li key={i} className={`is-${phase.status}`} aria-current={phase.status === 'doing' ? 'step' : undefined}>
        <span className="phase-line" /><span>{phase.status === 'done' && <Check size={12} />}{phase.text}</span>
        <small>{phase.status === 'done' ? 'Done' : phase.status === 'doing' ? running ? 'In progress' : 'Last active' : 'Pending'}</small>
      </li>)}
    </ol>}
    {view.metrics.length > 0 && <div className="expressive-metrics">{view.metrics.map((metric, i) => <div key={i}><strong>{metric.value}</strong><span>{metric.label}</span></div>)}</div>}
    <div className="expressive-updates">{view.updates.map((update, i) => <details key={`${i}:${update.title}`} open={i === 0 ? true : undefined}>
      <summary><span className="update-number">{i + 1}</span><span>{update.title}</span><ChevronRight size={14} /></summary>
      <div className="prose"><ChatMarkdown text={update.detail} marks={marks} /></div>
    </details>)}</div>
  </>
  return <section className={`expressive-task is-${turn.status}`} data-provider={turn.provider} aria-label="Task progress">
    <div className="expressive-task-top"><span className={`turn-orb is-${turn.status}`} aria-hidden /><b>Task</b><span className="expressive-status">{status}</span>
      {!running && <button type="button" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>{expanded ? 'Hide details' : 'Review task'}<ChevronRight size={13} /></button>}
    </div>
    {running || expanded ? body : <p className="expressive-task-summary">{view.headline}</p>}
  </section>
}

function ExploreSection({ section, marks }: { section: AnswerPresentation['sections'][number]; marks?: Record<string, boolean> }) {
  const [selected, setSelected] = useState(0)
  const region = useId()
  const at = Math.min(selected, section.entries.length - 1)
  const entry = section.entries[at]
  if (!entry) return null
  return <section className={`expressive-section is-${section.layout}`}>
    <h3>{section.title}<small>Select a {section.layout === 'route' ? 'step' : 'milestone'}</small></h3>
    <div className="expressive-entries" role="group" aria-label={section.title}>
      {section.entries.map((entry, i) => <button key={i} type="button" aria-pressed={i === at} aria-controls={region} onClick={() => setSelected(i)}>
        <span className="entry-number">{i + 1}</span><strong>{entry.title}</strong><span>{entry.summary}</span>
      </button>)}
    </div>
    <div id={region} role="region" aria-label={`${entry.title} details`} className="expressive-detail prose"><ChatMarkdown text={entry.detail} marks={marks} /></div>
  </section>
}

export function AnswerPresentationView({ view, sources }: { view: AnswerPresentation; sources: TurnSources | null }) {
  const [plain, setPlain] = useState(false)
  const chatId = usePaneChatId()
  const readOnly = useContext(ShownChatContext) !== undefined
  const marks = citationMarks(sources)
  const pane = usePane()
  const sendingRef = useRef(false)
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState(false)
  const choose = async (text: string): Promise<void> => {
    if (sendingRef.current) return
    sendingRef.current = true
    setSending(true)
    try {
      setSent(await send(pane, text, [], { preserveDraft: true }))
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }
  return <section className="expressive-answer" aria-label="Interactive answer">
    <div className="expressive-answer-mode"><button type="button" aria-pressed={plain} onClick={() => setPlain(!plain)}>{plain ? 'Interactive view' : 'View as text'}</button></div>
    {plain ? <div className="prose"><ChatMarkdown text={presentationText(view)} marks={marks} /></div> : <>
      <h2 className="expressive-headline">{view.headline}</h2>
      <div className="expressive-intro prose"><ChatMarkdown text={view.summary} marks={marks} /></div>
      {view.sections.map((section, i) => section.layout === 'image' ? <ImageExplore key={`${i}:${section.title}:${section.image.path}`} section={section} marks={marks} /> : <ExploreSection key={`${i}:${section.title}`} section={section} marks={marks} />)}
      {!readOnly && chatId && view.followups.length > 0 && <div className="expressive-followups" aria-label="Suggested follow-ups">
        {view.followups.map(text => <button type="button" key={text} disabled={sending} onClick={() => void choose(text)}>{text}<ArrowUpRight size={14} /></button>)}
        {sent && <small role="status">Sent to chat.</small>}
      </div>}
    </>}
  </section>
}
