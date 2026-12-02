/** Coordinate job operations across tabs; unknown/session-wide work gets exclusive access. */
export class BrowserJobResources {
  private active = new Set<string>()
  private pending: Array<{ key: string; run: () => void }> = []

  run<T>(key: string, action: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      this.pending.push({ key, run: () => {
        this.active.add(key)
        void action().then(resolve, reject).finally(() => { this.active.delete(key); this.drain() })
      } })
      this.drain()
    })
  }
  private drain(): void {
    const blocked = new Set<string>()
    for (let i = 0; i < this.pending.length;) {
      const item = this.pending[i]!
      if (item.key === '*') {
        if (!this.active.size && !blocked.size) { this.pending.splice(i, 1); item.run() }
        return // Do not starve an exclusive operation with later arrivals.
      }
      if (this.active.has('*') || this.active.has(item.key) || blocked.has(item.key)) {
        blocked.add(item.key); i++
      } else { this.pending.splice(i, 1); item.run() }
    }
  }
}

const TAB_OPERATIONS = new Set(['info', 'goto', 'follow', 'read', 'eval', 'click', 'pointer', 'frames', 'upload', 'console', 'dialogs', 'route', 'websockets', 'request', 'history', 'pdf', 'fill', 'type', 'press', 'wait', 'requests', 'body', 'screenshot', 'har', 'cdpEvents'])
const UNLOCKED = new Set(['tabs'])
const OTHER_TAB_OPERATIONS = new Set(['activate', 'cdp', 'delta', 'download', 'mark', 'waitSpa'])

/** These operations can allocate a work tab when the caller omits the tab ID. */
export function usesBrowserTab(op: Record<string, unknown>): boolean {
  const name = String(op.op ?? '')
  return TAB_OPERATIONS.has(name) || OTHER_TAB_OPERATIONS.has(name)
}

/** Tab key, exclusive `*`, or null when the op does not need coordination. */
export function browserResource(op: Record<string, unknown>): string | null {
  const name = String(op.op ?? '')
  if (UNLOCKED.has(name)) return null
  // Answering a modal must pass the action waiting for that answer, including raw eval.
  if (name === 'read' && !op.url && typeof op.answerDialog === 'boolean') return null
  if (name === 'dialogs' && typeof op.accept === 'boolean') return null
  if (typeof op.tab === 'string' && TAB_OPERATIONS.has(name)) return `tab:${op.tab}`
  // Raw CDP and ops without a tab can affect the whole browser session.
  return '*'
}
