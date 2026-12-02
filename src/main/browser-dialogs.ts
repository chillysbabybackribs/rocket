import type { WebContents } from 'electron'

export type BrowserDialogPolicy = {
  accept: boolean
  promptText: string | null
  /** When true, the next dialogs are answered immediately (browser smoke, scripted runs). */
  autoAnswer: boolean
}

type DialogLine = { type: string; message: string; accept: boolean }

export type BrowserDialogState = {
  policy: BrowserDialogPolicy
  /** A JavaScript dialog that is open and blocking this page. */
  pending: { type: string; message: string } | null
  /** Dialogs answered since the last browser_read on this tab. */
  sinceRead: DialogLine[]
  /** Full history for the `dialogs` browser op. */
  log: string[]
}

const states = new WeakMap<WebContents, BrowserDialogState>()
const wired = new WeakSet<WebContents>()

export function browserDialogState(contents: WebContents): BrowserDialogState {
  let state = states.get(contents)
  if (!state) {
    state = {
      policy: { accept: true, promptText: null, autoAnswer: false },
      pending: null,
      sinceRead: [],
      log: []
    }
    states.set(contents, state)
  }
  return state
}

export function pendingDialogSummary(contents: WebContents): string | null {
  const pending = browserDialogState(contents).pending
  if (!pending) return null
  return `${pending.type}: ${pending.message}`
}

export function formatDialogsForRead(lines: DialogLine[]): string {
  return lines.map((dialog) =>
    `\n(The page raised a ${dialog.type} dialog, which was ${dialog.accept ? 'accepted' : 'dismissed'}. ${dialog.type}: ${dialog.message})`
  ).join('')
}

export function formatBlockingDialog(pending: { type: string; message: string }): string {
  return `\n(BLOCKING: JavaScript ${pending.type} dialog — "${pending.message}". `
    + 'The page is frozen until it is answered. '
    + 'Call browser_read again on this tab with answerDialog true (Ok) or false (Cancel), then read normally.)'
}

export async function answerPendingDialog(contents: WebContents, accept: boolean, promptText: string | null = null): Promise<boolean> {
  const state = browserDialogState(contents)
  const pending = state.pending
  if (!pending) return false
  // Keep the dialog visible to callers when the protocol rejects the answer.
  await contents.debugger.sendCommand('Page.handleJavaScriptDialog', {
    accept,
    ...((promptText ?? state.policy.promptText) === null ? {} : { promptText: promptText ?? state.policy.promptText })
  })
  state.sinceRead.push({ ...pending, accept })
  state.log.push(`${pending.type}: ${pending.message} (${accept ? 'accepted' : 'dismissed'})`)
  if (state.pending === pending) state.pending = null
  return true
}

export function onJavascriptDialogOpening(contents: WebContents, params: Record<string, unknown>): void {
  const state = browserDialogState(contents)
  const type = String(params.type)
  const message = String(params.message)
  state.pending = { type, message }
  if (state.policy.autoAnswer) void answerPendingDialog(contents, state.policy.accept, state.policy.promptText).catch((error) => {
    state.log.push(`Dialog answer failed: ${String(error)}`)
  })
}

export function onJavascriptDialogClosed(contents: WebContents): void {
  // Electron 44's native message box is owned by the window, even for a background tab.
  // CDP resolves Chromium's callback but does not abort Electron's native box. Its own
  // cancellation listener aborts the boxes for this WebContents without answering again.
  // See electron v44.9.3 lib/browser/api/web-contents.ts (-cancel-dialogs).
  browserDialogState(contents).pending = null
  // Opening and closing can arrive before Electron has constructed its native box.
  // Let that event finish before aborting it; never cancel a newer pending dialog.
  setImmediate(() => {
    if (!contents.isDestroyed() && !browserDialogState(contents).pending) contents.emit('-cancel-dialogs')
  })
}

/** CDP listener: track blocking dialogs; only auto-answer when policy.autoAnswer is set. */
export function wireBrowserDialogs(contents: WebContents): void {
  if (wired.has(contents) || contents.isDestroyed()) return
  wired.add(contents)
  contents.debugger.on('message', (_event, method, params) => {
    if (method === 'Page.javascriptDialogOpening') onJavascriptDialogOpening(contents, params as Record<string, unknown>)
    if (method === 'Page.javascriptDialogClosed') onJavascriptDialogClosed(contents)
  })
  contents.once('destroyed', () => { wired.delete(contents) })
}

/** Return control to the model when its action opens a modal and cannot finish yet. */
export async function untilBrowserDialog<T>(contents: WebContents, action: () => Promise<T>): Promise<T | string> {
  const state = browserDialogState(contents)
  if (state.pending) return formatBlockingDialog(state.pending)
  let notify!: (note: string) => void
  const opened = new Promise<string>(resolve => { notify = resolve })
  const listener = (_event: unknown, method: string): void => {
    if (method === 'Page.javascriptDialogOpening' && state.pending && !state.policy.autoAnswer) notify(formatBlockingDialog(state.pending))
  }
  contents.debugger.on('message', listener)
  try {
    return await Promise.race([action(), opened])
  } finally {
    contents.debugger.removeListener('message', listener)
  }
}
