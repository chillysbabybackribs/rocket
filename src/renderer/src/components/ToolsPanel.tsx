import { useEffect, useMemo, useState } from 'react'
import { AlertCircle, ChevronRight, Copy, Minus, RefreshCw, RotateCcw, SlidersHorizontal } from 'lucide-react'
import { PROVIDERS, type ProviderId, type ToolUsagePanel } from '../../../shared/types.ts'
import { approxTokens, findings, type Finding } from '../../../shared/tool-findings.ts'
import {
  canDefer, chosenState, effectiveState, isLocked, isOverridden, promptCost, type ToolScope, type ToolSettings, type ToolSize, type ToolState
} from '../../../shared/tool-settings.ts'
import { call } from '../host.ts'
import { PlaceTab } from './SidePanel.tsx'
import { loadTools, resetTools, setToolsScope, setToolStates, useApp } from '../store.ts'

// The tool-usage report beside the chat (docs/mockups/tool-telemetry.html, docs/mockups/tool-controls.html,
// option A): what Rocket's tools cost in every turn, what they did since the last reset, and a control
// per tool to keep it On, Defer it (name only until a model looks it up) or turn it Off. The settings
// are for every provider, and a provider can override a tool for itself (shared/tool-settings.ts).
// Usage comes from the host's ledger digest; only Rocket's own MCP tools are counted.

type Digest = NonNullable<ToolUsagePanel['digest']>

type Row = { name: string; calls: number; failures: number; failRate: number | null; bytes: number }
type SortKey = 'name' | 'calls' | 'failures' | 'bytes'

const kib = (bytes: number): string => `${(Math.round(bytes / 1024 * 10) / 10).toFixed(1)} KiB`
const tokens = (bytes: number): string => approxTokens(bytes / 1024).toLocaleString()
const PROVIDER_LABEL = Object.fromEntries(PROVIDERS.map(({ id, label }) => [id, label])) as Record<ProviderId, string>
const scopeLabel = (scope: ToolScope): string => scope === 'all' ? 'all providers' : PROVIDER_LABEL[scope]

function since(epoch: number): string {
  if (!epoch) return 'all retained history'
  return `since ${new Date(epoch).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`
}

/** Every registered tool, called or not, so a tool nobody used still shows its cost. */
function rowsOf(panel: ToolUsagePanel, digest: Digest): Row[] {
  const rows = new Map<string, Row>()
  for (const tool of panel.registeredTools ?? []) rows.set(tool.name, { name: tool.name, calls: 0, failures: 0, failRate: null, bytes: tool.definitionBytes })
  for (const tool of digest.tools) {
    const known = rows.get(tool.name)
    if (known) rows.set(tool.name, { ...known, calls: tool.calls, failures: tool.failures, failRate: tool.failRate })
  }
  return [...rows.values()]
}

function sorted(rows: Row[], key: SortKey, down: boolean): Row[] {
  const sign = down ? -1 : 1
  return [...rows].sort((a, b) => {
    if (key === 'name') return sign * a.name.localeCompare(b.name)
    return a[key] === b[key] ? a.name.localeCompare(b.name) : sign * (a[key] < b[key] ? -1 : 1)
  })
}

export function ToolsPanel() {
  const tools = useApp((state) => state.tools)
  useEffect(() => { void loadTools() }, [])
  const panel = tools.panel
  const digest = panel?.digest

  return (
    <aside className="tools-panel" aria-label="Tool usage">
      <PlaceTab id="tools" />
      <header className="tools-head">
        <span className="tools-since">{digest ? since(digest.periodSince) : ''}</span>
        <span className="tools-spacer" />
        <CopyReport disabled={!digest} />
        <ResetButton disabled={!digest} />
        <button type="button" className="icon-button" aria-label="Refresh" title="Refresh" onClick={() => void loadTools()}><RefreshCw size={14} /></button>
      </header>
      <div className="tools-scroll side-stage">
        {tools.error ? <p className="tools-empty" role="alert">{tools.error}</p>
          : !tools.loaded ? <p className="tools-empty">Reading the tool history…</p>
          : !panel || !digest ? <p className="tools-empty">{panel?.message ?? 'The tool history is not available. Restart Rocket and open this again.'}</p>
          : <Report panel={panel} digest={digest} settings={tools.settings} scope={tools.scope} />}
      </div>
    </aside>
  )
}

function Report({ panel, digest, settings, scope }: { panel: ToolUsagePanel; digest: Digest; settings: ToolSettings; scope: ToolScope }) {
  const rows = useMemo(() => rowsOf(panel, digest), [panel, digest])
  const sizes: ToolSize[] = useMemo(() => rows.map((row) => ({ name: row.name, definitionBytes: row.bytes })), [rows])
  const notes = useMemo(() => findings(panel).filter((note) => note.kind !== 'unused'), [panel])
  const failed = digest.tools.reduce((sum, tool) => sum + tool.failures, 0)
  const completed = digest.tools.reduce((sum, tool) => sum + tool.successes + tool.failures, 0)

  return (
    <>
      <SentStrip settings={settings} scope={scope} sizes={sizes} />
      <OutputSummary digest={digest} />
      <Section title="All tools" note={`${digest.totalCalls.toLocaleString()} calls · ${failed.toLocaleString()} failed${completed ? ` (${Math.round(failed / completed * 100)}% of completed)` : ''}`}>
        <BulkLinks rows={rows} settings={settings} scope={scope} />
      </Section>
      <ScopeTabs settings={settings} scope={scope} />
      <Banner rows={rows} settings={settings} scope={scope} />
      <ToolTable rows={rows} settings={settings} scope={scope} />
      <p className="tools-foot">Changes reach a provider when it next starts a session; a chat that is already running keeps the tools it began with. Always-on tools are the ones a model needs before it can ask for anything else. Sizes are each tool’s whole definition, description and argument schema, at about four bytes a token.</p>
      {notes.length > 0 && (
        <>
          <Section title="What to look at" note="biggest first" />
          <div className="tools-finds">{notes.map((note, index) => <FindingRow key={index} finding={note} />)}</div>
        </>
      )}
      {digest.failures.length > 0 && (
        <>
          <Section title="Why calls fail" note="grouped by error, click to see examples" />
          {digest.failures.map((group) => <FailureRow key={`${group.tool}:${group.code}:${group.message}`} group={group} />)}
        </>
      )}
    </>
  )
}

/** What goes out ahead of every turn, for the scope on show and for each provider. */
function SentStrip({ settings, scope, sizes }: { settings: ToolSettings; scope: ToolScope; sizes: ToolSize[] }) {
  const cost = promptCost(settings, scope, sizes)
  const all = sizes.reduce((sum, tool) => sum + tool.definitionBytes, 0)
  const onBytes = sizes.filter((tool) => (scope === 'all' ? chosenState(settings, 'all', tool.name) : effectiveState(settings, scope, tool.name)) === 'on').reduce((sum, tool) => sum + tool.definitionBytes, 0)
  const saved = all - cost.bytes
  const deferredBytes = cost.bytes - onBytes
  return (
    <section className="tools-sent" aria-label="Configured tool definitions">
      <div className="tools-sent-top">
        <div>
          <div className="tools-stat-k">Configured tool definitions{scope === 'all' ? '' : ` · ${PROVIDER_LABEL[scope]}`}</div>
          <div className="tools-stat-v">{cost.on + cost.defer}<small>of {sizes.length} tools</small></div>
          <div className="tools-stat-h">{cost.on} on · {cost.defer} deferred · {cost.off} off</div>
        </div>
        <div>
          <div className="tools-stat-k">Estimated schema size</div>
          <div className="tools-stat-v">≈ {tokens(cost.bytes)}<small>tokens</small></div>
          <div className="tools-stat-h">not measured context or billed tokens</div>
        </div>
        <div className="tools-saved">
          <div className="tools-stat-k">Estimated reduction</div>
          <div className="tools-stat-v is-good">{saved > 50 ? `−${tokens(saved)}` : '0'}<small>tokens</small></div>
          <div className="tools-stat-h">{saved > 50 && all ? `${Math.round(saved / all * 100)}% smaller definitions` : 'nothing changed yet'}</div>
        </div>
      </div>
      <div className="tools-meter" aria-hidden>
        <i className="is-on" style={{ width: `${all ? onBytes / all * 100 : 0}%` }} />
        <i className="is-def" style={{ width: `${cost.defer ? Math.max(1.2, deferredBytes / all * 100) : 0}%` }} />
      </div>
      <div className="tools-legend">
        <span><i className="is-on" />On · full definition</span>
        <span><i className="is-def" />Deferred · estimated overhead</span>
        <span><i className="is-off" />Off · not sent</span>
      </div>
      <div className="tools-provs">
        {PROVIDERS.map(({ id, label }) => {
          const own = promptCost(settings, id, sizes)
          const custom = Object.keys(settings.providers[id] ?? {}).length
          const deferredAway = !canDefer(id) && Object.values(settings.all).some((state) => state === 'defer')
          return (
            <button type="button" key={id} className={`tools-prov${scope === id ? ' is-on' : ''}`} aria-pressed={scope === id} onClick={() => setToolsScope(scope === id ? 'all' : id)}>
              <span className="tools-prov-n">{label}{custom > 0 && <em>{custom} custom</em>}</span>
              <span className="tools-prov-t">≈ {tokens(own.bytes)}<small>tokens</small></span>
              <span className={`tools-prov-d${deferredAway ? ' is-warn' : ''}`}>{canDefer(id) ? 'can defer tools' : deferredAway ? 'can’t defer yet, deferred tools count as on' : 'can’t defer yet · on or off only'}</span>
            </button>
          )
        })}
      </div>
    </section>
  )
}

function ScopeTabs({ settings, scope }: { settings: ToolSettings; scope: ToolScope }) {
  const scopes: Array<{ id: ToolScope; label: string }> = [{ id: 'all', label: 'All providers' }, ...PROVIDERS.map(({ id, label }) => ({ id, label }))]
  return (
    <div className="tools-scopes" role="tablist" aria-label="Whose tools these are">
      {scopes.map(({ id, label }) => {
        const custom = id === 'all' ? 0 : Object.keys(settings.providers[id] ?? {}).length
        return (
          <button key={id} type="button" role="tab" aria-selected={scope === id} className={scope === id ? 'is-on' : ''} onClick={() => setToolsScope(id)}>
            {label}{custom > 0 && <i title={`${custom} tools differ from the setting for all providers`} />}
          </button>
        )
      })}
    </div>
  )
}

const unusedOn = (rows: Row[], settings: ToolSettings, scope: ToolScope): Row[] =>
  rows.filter((row) => row.calls === 0 && !isLocked(row.name) && (scope === 'all' ? chosenState(settings, 'all', row.name) : effectiveState(settings, scope, row.name)) === 'on')

function BulkLinks({ rows, settings, scope }: { rows: Row[]; settings: ToolSettings; scope: ToolScope }) {
  const deferrable = scope === 'all' || canDefer(scope)
  const names = rows.map((row) => row.name).filter((name) => !isLocked(name))
  return (
    <span className="tools-links">
      <button type="button" onClick={() => void setToolStates(scope, Object.fromEntries(names.map((name) => [name, scope === 'all' ? 'on' : null])))}>{scope === 'all' ? 'All on' : 'Follow all providers'}</button>
      {deferrable && <button type="button" disabled={!unusedOn(rows, settings, scope).length} onClick={() => void setToolStates(scope, Object.fromEntries(unusedOn(rows, settings, scope).map((row) => [row.name, 'defer'])))}>Defer unused</button>}
    </span>
  )
}

function Banner({ rows, settings, scope }: { rows: Row[]; settings: ToolSettings; scope: ToolScope }) {
  if (scope !== 'all' && !canDefer(scope)) return null
  const unused = unusedOn(rows, settings, scope)
  const bytes = unused.reduce((sum, row) => sum + row.bytes, 0)
  if (!unused.length) return rows.some((row) => row.calls === 0) ? <div className="tools-banner is-done"><b>Nothing left to trim.</b><span>Every tool that was never called is deferred or off.</span></div> : null
  return (
    <div className="tools-banner">
      <div>
        <b>{unused.length} {unused.length === 1 ? 'tool was' : 'tools were'} not called in this period.</b>
        <span>Deferring {unused.length === 1 ? 'it' : 'them'} may reduce loaded definitions by about {tokens(Math.max(0, bytes - unused.length * 60))} tokens{scope === 'all' ? ' on Claude and Antigravity' : ''}. {unused.length === 1 ? 'It should stay' : 'They should stay'} findable if a model needs {unused.length === 1 ? 'it' : 'one'}.</span>
      </div>
      <button type="button" className="tools-btn is-primary" onClick={() => void setToolStates(scope, Object.fromEntries(unused.map((row) => [row.name, 'defer'])))}>Defer {unused.length}</button>
    </div>
  )
}

const COLUMNS: Array<{ key: SortKey; label: string; right?: boolean }> = [
  { key: 'name', label: 'Tool' },
  { key: 'calls', label: 'Calls', right: true },
  { key: 'failures', label: 'Failed', right: true },
  { key: 'bytes', label: 'Cost', right: true }
]

function ToolTable({ rows, settings, scope }: { rows: Row[]; settings: ToolSettings; scope: ToolScope }) {
  const [sort, setSort] = useState<{ key: SortKey; down: boolean }>({ key: 'bytes', down: true })
  const shown = useMemo(() => sorted(rows, sort.key, sort.down), [rows, sort])
  const choose = (key: SortKey): void => setSort((was) => was.key === key ? { key, down: !was.down } : { key, down: key !== 'name' })
  return (
    <div className="tools-table" role="table" aria-label="Every tool">
      <div className="tools-row is-head" role="row">
        {COLUMNS.map((column) => (
          <button key={column.key} type="button" role="columnheader" className={column.right ? 'is-right' : ''}
            aria-sort={sort.key === column.key ? (sort.down ? 'descending' : 'ascending') : 'none'} onClick={() => choose(column.key)}>
            {column.label}{sort.key === column.key ? (sort.down ? ' ↓' : ' ↑') : ''}
          </button>
        ))}
        <span className="is-right" role="columnheader">Sent to {scope === 'all' ? 'models' : PROVIDER_LABEL[scope]}</span>
      </div>
      {shown.map((row) => <ToolRow key={row.name} row={row} settings={settings} scope={scope} />)}
    </div>
  )
}

function ToolRow({ row, settings, scope }: { row: Row; settings: ToolSettings; scope: ToolScope }) {
  const locked = isLocked(row.name)
  const state: ToolState = scope === 'all' ? chosenState(settings, 'all', row.name) : effectiveState(settings, scope, row.name)
  const rate = row.failRate !== null && row.failures ? Math.round(row.failRate * 100) : null
  const differing = scope === 'all' ? PROVIDERS.filter(({ id }) => isOverridden(settings, id, row.name)).map(({ label }) => label) : []
  const own = scope !== 'all' && isOverridden(settings, scope, row.name)
  const set = (next: ToolState): void => void setToolStates(scope, { [row.name]: next })
  return (
    <div className={`tools-row${state === 'off' ? ' is-off' : ''}`} role="row">
      <span className="tools-name" role="cell">
        <code>{row.name}</code>
        <span className="tools-tags">
          {locked && <b className="tools-tag is-lock">always on</b>}
          {!row.calls && !locked && <b className="tools-tag">no calls this period</b>}
          {state === 'defer' && row.calls >= 20 && <b className="tools-tag is-warn">deferred, called {row.calls}× · keep on?</b>}
          {differing.length > 0 && <b className="tools-tag is-custom" title={`Different for ${differing.join(', ')}`}>custom for {differing.length === 1 ? differing[0] : `${differing.length} providers`}</b>}
          {own && <b className="tools-tag is-custom">custom here</b>}
        </span>
      </span>
      <span className="is-right" role="cell">{row.calls}</span>
      <span className="is-right" role="cell">{rate === null ? '—' : <b className={`tools-pill${(row.failRate ?? 0) >= 0.1 ? ' is-bad' : ''}`}>{rate}%</b>}</span>
      <span className="is-right is-dim" role="cell">{kib(row.bytes)}</span>
      <span className="tools-ctl" role="cell">
        {own && <button type="button" className="tools-undo" aria-label={`Use the all-providers setting for ${row.name}`} title="Use the all-providers setting" onClick={() => void setToolStates(scope, { [row.name]: null })}><RotateCcw size={12} /></button>}
        <span className="tools-tri" role="group" aria-label={`${row.name} for ${scopeLabel(scope)}`}>
          {(['on', 'defer', 'off'] as const).map((choice) => {
            const blocked = locked ? choice !== 'on' : choice === 'defer' && scope !== 'all' && !canDefer(scope)
            return (
              <button key={choice} type="button" data-state={choice} className={state === choice ? 'is-on' : ''} aria-pressed={state === choice} disabled={blocked}
                title={locked ? 'A model needs this tool first, so it stays on.' : blocked ? `${PROVIDER_LABEL[scope as ProviderId]} can’t defer tools yet, so this tool is on or off.` : undefined}
                onClick={() => set(choice)}>{choice === 'on' ? 'On' : choice === 'defer' ? 'Defer' : 'Off'}</button>
            )
          })}
        </span>
      </span>
    </div>
  )
}

function Section({ title, note, children }: { title: string; note: string; children?: React.ReactNode }) {
  return <div className="tools-section"><h3>{title}</h3><span>{note}</span><span className="tools-spacer" />{children}</div>
}

function FindingRow({ finding }: { finding: Finding }) {
  const Icon = finding.tone === 'bad' ? AlertCircle : finding.tone === 'warn' ? SlidersHorizontal : Minus
  return (
    <div className="tools-find">
      <span className={`tools-find-icon is-${finding.tone}`}><Icon size={13} strokeWidth={2.2} /></span>
      <div>
        <div className="tools-find-title">{finding.tools.map((name, index) => <span key={name}>{index > 0 && ', '}<code>{name}</code></span>)} {finding.title}</div>
        <div className="tools-find-detail">{finding.detail}</div>
      </div>
    </div>
  )
}

function FailureRow({ group }: { group: NonNullable<Digest['failures']>[number] }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={`tools-fail${open ? ' is-open' : ''}`}>
      <button type="button" className="tools-fail-main" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span><code>{group.tool}</code><span className="tools-fail-msg">{group.message || group.code}</span></span>
        <b className="tools-pill is-bad">{group.count}×</b>
        <ChevronRight size={14} className="tools-chev" />
      </button>
      {open && (
        <div className="tools-fail-why">
          <div className="tools-fail-code">Error code <code>{group.code}</code></div>
          {group.recovery && <>
            <p>{group.recovery.linkedSuccess} linked successes · {group.recovery.sameInputSuccess} same-input successes · {group.recovery.repeatedFailure} repeated failures · {group.recovery.unknown} unknown</p>
            <p>Linked successes were explicitly reviewed. Same-input results are the next matching call in the same turn, within ten minutes; they do not prove the task recovered. Unknown does not mean abandoned.</p>
          </>}
          {group.examples.length ? group.examples.map((example, index) => <pre key={index}>{example}</pre>) : <p>No example was kept for this error.</p>}
        </div>
      )}
    </div>
  )
}

function OutputSummary({ digest }: { digest: Digest }) {
  const measured = digest.tools.reduce((sum, tool) => sum + (tool.output?.measuredCalls ?? 0), 0)
  const completed = digest.tools.reduce((sum, tool) => sum + tool.successes + tool.failures, 0)
  const bytes = digest.tools.reduce((sum, tool) => sum + (tool.output?.textBytes ?? 0), 0)
  const images = digest.tools.reduce((sum, tool) => sum + (tool.output?.imageCount ?? 0), 0)
  const largest = [...digest.tools].filter(tool => tool.output?.measuredCalls).sort((a, b) => b.output!.textBytes - a.output!.textBytes).slice(0, 5)
  return <section aria-label="Returned content">
    <Section title="Returned content" note={`${measured} of ${completed} completed calls measured`} />
    <p className="tools-foot">Rocket tools only · {measured ? `${kib(bytes)} text · ${images} images` : 'No output measurements yet'}. Measured before transcript clipping, after any tool-side shortening. These are bytes, not billed tokens. Older calls have no measurements. Usage totals cover all providers; the tabs above change settings.</p>
    <div className="tools-finds">{largest.map(tool => {
      const output = tool.output!
      return <div className="tools-find" key={tool.name}>
        <span className="tools-find-icon is-mute"><Minus size={13} /></span>
        <div>
          <div className="tools-find-title"><code>{tool.name}</code> · {kib(output.textBytes)} returned</div>
          <div className="tools-find-detail">{output.measuredCalls} measured calls · average {kib(output.textBytes / output.measuredCalls)} · largest {kib(output.maxTextBytes)} · {output.imageCount} images · average {(output.durationMs / output.measuredCalls / 1000).toFixed(1)}s</div>
        </div>
      </div>
    })}</div>
  </section>
}

function CopyReport({ disabled }: { disabled: boolean }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(await call('toolLedger.reportMarkdown', {}))
      setState('copied')
    } catch {
      setState('failed')
    }
    setTimeout(() => setState('idle'), 1800)
  }
  return (
    <button type="button" className="tools-btn" disabled={disabled} onClick={() => void copy()}>
      <Copy size={13} />{state === 'copied' ? 'Copied' : state === 'failed' ? 'Could not copy' : 'Copy as markdown'}
    </button>
  )
}

/** Clearing the history asks twice, in place, because it cannot be undone. */
function ResetButton({ disabled }: { disabled: boolean }) {
  const resetting = useApp((state) => state.tools.resetting)
  const [sure, setSure] = useState(false)
  useEffect(() => {
    if (!sure) return
    const timer = setTimeout(() => setSure(false), 4000)
    return () => clearTimeout(timer)
  }, [sure])
  if (sure) {
    return (
      <span className="tools-confirm">
        <button type="button" className="tools-btn is-danger" disabled={resetting} onClick={() => { setSure(false); void resetTools() }}>Clear history</button>
        <button type="button" className="tools-btn" onClick={() => setSure(false)}>Cancel</button>
      </span>
    )
  }
  return <button type="button" className="tools-btn" disabled={disabled || resetting} onClick={() => setSure(true)}>Reset…</button>
}
