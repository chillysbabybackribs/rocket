import { useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { PROVIDERS, providerLabel, type ProviderId, type UsageSnapshot } from '../../../shared/types.ts'
import { paneAt, refreshUsage, useApp } from '../store.ts'
import { readAgo, resetLong, resetShort, toneOf, usageSentence, usageState, type UsageState } from '../usage-line.ts'
import { ProviderGlyph } from './glyphs.tsx'
import { NativeOverlay } from './NativeOverlay.tsx'

// Subscription usage as a status line on the window's backdrop, centered in the bottom margin
// (docs/mockups/usage-status-line.html), where resizing cards and splitting panes never move it.
// It speaks the CLIs' language: one square bar per provider for the limit that binds it (a full model group does not
// count while another group has room), reset time only from 80%. The numbers are in the card that
// opens upward from a provider on hover or focus, laid out as Claude Code's /usage.

/** How often the line re-reads every provider; the host reuses a reading younger than a minute. */
const REFRESH_MS = 5 * 60_000

type Mode = 'full' | 'compact' | 'tightest'

// shortcut: fixed window widths pick the mode, from the line's measured width with four providers;
// measure the line itself if providers or labels grow.
function modeFor(width: number): Mode {
  return width >= 1180 ? 'full' : width >= 760 ? 'compact' : 'tightest'
}

function Item({ id, state, picked, mode, now, onShow, onHide }: {
  id: ProviderId
  state: UsageState
  picked: boolean
  mode: Mode
  now: number
  onShow: (id: ProviderId, element: HTMLElement) => void
  onHide: () => void
}) {
  const name = providerLabel(id)
  const tone = state.kind === 'ok' || state.kind === 'stale' ? state.tone : null
  const percent = state.kind === 'ok' || state.kind === 'stale' ? state.top.percent : 0
  const resetsAt = state.kind === 'ok' || state.kind === 'stale' ? state.top.resetsAt : null
  const classes = ['usage-item', `is-${state.kind}`, tone && tone !== 'ok' ? `is-${tone}` : '', picked ? 'is-picked' : ''].filter(Boolean).join(' ')
  return (
    <button
      type="button"
      className={classes}
      aria-label={usageSentence(name, state, now)}
      onMouseEnter={(event) => onShow(id, event.currentTarget)}
      onMouseLeave={onHide}
      onFocus={(event) => onShow(id, event.currentTarget)}
      onBlur={onHide}
      onClick={() => refreshUsage(id, true)}
    >
      <span className="usage-name">{name}</span>
      {state.kind === 'off'
        ? <span className="usage-off">Unavailable</span>
        : <span className="usage-bar" aria-hidden><b style={{ width: `${state.kind === 'reading' ? 0 : Math.max(percent, 2)}%` }} /></span>}
      {tone === 'full' && <span className="usage-reached">Limit reached</span>}
      {mode === 'full' && tone && tone !== 'ok' && resetsAt && (
        <span className="usage-note">resets {tone === 'full' ? resetLong(resetsAt, now) : resetShort(resetsAt, now)}</span>
      )}
    </button>
  )
}

type Anchor = { left: number; top: number }

function Card({ id, usage, at, now, keepOpen, hide }: {
  id: ProviderId
  usage: UsageSnapshot | undefined
  at: Anchor
  now: number
  keepOpen: () => void
  hide: () => void
}) {
  const [refreshing, setRefreshing] = useState(false)
  const name = providerLabel(id)
  const refresh = async (): Promise<void> => {
    if (refreshing) return
    setRefreshing(true)
    try {
      await refreshUsage(id, true)
    } finally {
      setRefreshing(false)
    }
  }
  const detail = [usage?.plan, usage?.account].filter(Boolean).join(' · ')
  return (
    <NativeOverlay slot="flyout" focus={false} onDismiss={hide} place={(size) => cardPlace(at, size)}>
      <div className="flyout usage-card" role="group" aria-label={`${name} usage`}
        onMouseEnter={keepOpen} onMouseLeave={hide} onFocus={keepOpen} onBlur={hide}>
        <div className="usage-card-head">
          <ProviderGlyph provider={id} size={16} />
          <span className="usage-card-name">{name}</span>
          {usage && <span className="usage-card-age">{readAgo(usage.updatedAt, now)}</span>}
          <button
            type="button"
            className={`usage-card-refresh${refreshing ? ' is-refreshing' : ''}`}
            aria-label={`Refresh ${name} usage`}
            aria-disabled={refreshing}
            title={refreshing ? 'Refreshing usage…' : 'Refresh usage'}
            onClick={refresh}
          >
            <RefreshCw size={14} aria-hidden />
          </button>
        </div>
        {!usage && <p className="usage-card-note">Reading usage…</p>}
        {usage?.windows.map((window) => (
          <div className={`usage-limit is-${toneOf(window.percent)}`} key={window.label}>
            <div className="usage-limit-name">{window.label}</div>
            <div className="usage-limit-row">
              <span className="usage-limit-bar"><b style={{ width: `${Math.max(window.percent, 1)}%` }} /></span>
              <span className="usage-limit-used">{window.percent}% <em>used</em></span>
            </div>
            {window.resetsAt && <div className="usage-limit-reset">Resets {resetLong(window.resetsAt, now)}</div>}
          </div>
        ))}
        {usage && usage.windows.length === 0 && <p className="usage-card-note">{usage.unavailable ?? 'No usage reported.'}</p>}
        {usage?.note && <p className="usage-card-note">{usage.note}</p>}
        {detail && <p className="usage-card-note">{detail}</p>}
      </div>
    </NativeOverlay>
  )
}

function cardPlace(anchor: Anchor, size: { width: number; height: number }): { x: number; y: number; width: number; height: number } {
  // Above the provider, starting at its left edge, kept inside the window.
  const x = Math.max(8, Math.min(anchor.left, window.innerWidth - 8 - size.width))
  const y = Math.max(8, anchor.top - 6 - size.height)
  return { x, y, ...size }
}

export function UsageLine() {
  const usage = useApp((state) => state.usage)
  const picked = useApp((state) => paneAt(state, state.focused).provider)
  const [now, setNow] = useState(() => Date.now())
  const [width, setWidth] = useState(() => window.innerWidth)
  const [hovered, setHovered] = useState<{ id: ProviderId; at: Anchor } | null>(null)
  const closeTimer = useRef<number | null>(null)

  useEffect(() => {
    // A minute's tick keeps "out of date" and reset times true; the slower one keeps readings fresh.
    const tick = window.setInterval(() => setNow(Date.now()), 60_000)
    const read = window.setInterval(() => {
      if (document.visibilityState === 'visible') for (const { id } of PROVIDERS) refreshUsage(id)
    }, REFRESH_MS)
    const resize = (): void => setWidth(window.innerWidth)
    window.addEventListener('resize', resize)
    return () => {
      window.clearInterval(tick)
      window.clearInterval(read)
      window.removeEventListener('resize', resize)
      if (closeTimer.current) window.clearTimeout(closeTimer.current)
    }
  }, [])

  const keepOpen = (): void => {
    if (closeTimer.current) window.clearTimeout(closeTimer.current)
  }
  const show = (id: ProviderId, element: HTMLElement): void => {
    keepOpen()
    const box = element.getBoundingClientRect()
    setNow(Date.now())
    setHovered({ id, at: { left: box.left, top: box.top } })
    refreshUsage(id)
  }
  // Leaving waits a little before closing, so the pointer can cross to the card.
  const hide = (): void => {
    keepOpen()
    closeTimer.current = window.setTimeout(() => setHovered(null), 240)
  }

  const mode = modeFor(width)
  const states = PROVIDERS.map(({ id }) => ({ id, state: usageState(usage[id], now) }))
  const percentOf = (state: UsageState): number => (state.kind === 'ok' || state.kind === 'stale' ? state.top.percent : -1)
  const shown = mode === 'tightest' ? [states.reduce((a, b) => (percentOf(b.state) > percentOf(a.state) ? b : a))] : states

  return (
    <div className={`usage-line is-${mode}`} role="group" aria-label="Subscription usage">
      {shown.map(({ id, state }) => (
        <span className="usage-slot" key={id}>
          <Item id={id} state={state} picked={id === picked} mode={mode} now={now} onShow={show} onHide={hide} />
        </span>
      ))}
      {mode === 'tightest' && <span className="usage-more">+{states.length - 1}</span>}
      {hovered && <Card key={hovered.id} id={hovered.id} usage={usage[hovered.id]} at={hovered.at} now={now} keepOpen={keepOpen} hide={hide} />}
    </div>
  )
}
