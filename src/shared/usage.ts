import type { UsageWindow } from './types.ts'

const fullest = (windows: UsageWindow[]): UsageWindow | null =>
  windows.reduce<UsageWindow | null>((top, window) => (!top || window.percent > top.percent ? window : top), null)

/** The limit that decides how much of a provider is left: its fullest account-wide limit, or, where
    limits are per model group, the group with the most room, whichever is fuller. A full group
    (Cursor's API pool, Antigravity's Claude & GPT) does not block a provider another group can serve. */
export function bindingWindow(windows: UsageWindow[]): UsageWindow | null {
  const scopes = [...new Set(windows.flatMap((window) => (window.scope ? [window.scope] : [])))]
  const groups = scopes.map((scope) => fullest(windows.filter((window) => window.scope === scope))!)
  const roomiest = groups.reduce<UsageWindow | null>((best, window) => (!best || window.percent < best.percent ? window : best), null)
  return fullest([fullest(windows.filter((window) => !window.scope)), roomiest].filter((window) => window !== null))
}
