import type { UsageSnapshot, UsageWindow } from '../../shared/types.ts'
import { bindingWindow } from '../../shared/usage.ts'

// What the usage status line (UsageLine.tsx, docs/mockups/usage-status-line.html) shows for one
// provider, kept apart from React so it can be tested. The line shows the limit that decides how much
// of each provider is left (shared/usage.ts) as a bar; the card under the pointer gives every limit with its number and reset.

/** A reading older than this shows as out of date. The line re-reads every five minutes. */
export const STALE_MS = 10 * 60_000

export type UsageState =
  | { kind: 'reading' }
  | { kind: 'off'; reason: string }
  | { kind: 'ok' | 'stale'; top: UsageWindow; tone: UsageTone }

export type UsageTone = 'ok' | 'near' | 'full'

export function toneOf(percent: number): UsageTone {
  return percent >= 100 ? 'full' : percent >= 80 ? 'near' : 'ok'
}

export function usageState(snapshot: UsageSnapshot | undefined, now: number): UsageState {
  if (!snapshot) return { kind: 'reading' }
  const top = bindingWindow(snapshot.windows)
  if (!top) return { kind: 'off', reason: snapshot.unavailable ?? 'No usage reported.' }
  return { kind: now - snapshot.updatedAt > STALE_MS ? 'stale' : 'ok', top, tone: toneOf(top.percent) }
}

type Clock = { locale?: string; timeZone?: string }

function time(at: Date, clock: Clock): string {
  return at.toLocaleTimeString(clock.locale, { hour: 'numeric', minute: '2-digit', timeZone: clock.timeZone })
}

/** When a limit resets, as the line says it: a time within a day, a weekday within the week, else a date. */
export function resetShort(resetsAt: number | null, now: number, clock: Clock = {}): string {
  if (!resetsAt) return ''
  const at = new Date(resetsAt)
  const ahead = resetsAt - now
  if (ahead < 24 * 3600_000) return time(at, clock)
  if (ahead < 6 * 24 * 3600_000) return at.toLocaleDateString(clock.locale, { weekday: 'short', timeZone: clock.timeZone })
  return at.toLocaleDateString(clock.locale, { month: 'short', day: 'numeric', timeZone: clock.timeZone })
}

/** The same with the time of day added past a day out, for the card and a reached limit. */
export function resetLong(resetsAt: number | null, now: number, clock: Clock = {}): string {
  if (!resetsAt) return ''
  const ahead = resetsAt - now
  if (ahead < 24 * 3600_000) return resetShort(resetsAt, now, clock)
  return `${resetShort(resetsAt, now, clock)} ${time(new Date(resetsAt), clock)}`
}

/** How long ago a reading was taken, for the card's head. */
export function readAgo(updatedAt: number, now: number): string {
  const minutes = Math.floor((now - updatedAt) / 60_000)
  if (minutes < 1) return 'Read just now'
  if (minutes < 60) return `Read ${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  return `Read ${hours} h ago`
}

/** The whole reading as one sentence, for a screen reader and the tooltip. */
export function usageSentence(name: string, state: UsageState, now: number): string {
  if (state.kind === 'reading') return `${name} usage: reading`
  if (state.kind === 'off') return `${name} usage: ${state.reason}`
  const { top } = state
  const reset = resetLong(top.resetsAt, now)
  return `${name} usage: ${top.percent}% used (${top.label})${reset ? `, resets ${reset}` : ''}${state.kind === 'stale' ? ', out of date' : ''}`
}
