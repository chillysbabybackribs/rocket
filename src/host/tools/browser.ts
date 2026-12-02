import type { AgentTab, BrowserAgentOp, ProviderId, ReadFocus } from '../../shared/types.ts'
import { isSearchUrl, webReadProblem } from '../../shared/web-evidence.ts'
import { VERIFICATION_REQUIRED, verificationRead } from '../../shared/browser-verification.ts'
import { researchTools } from './research.ts'
import { messageOf, recordOf, stringOf } from '../json.ts'
import { failureResult, textResult, type Tool } from './registry.ts'

// The browser tools: `browser_read` turns a page into text a model can act on. Pages live in
// Electron's main process, so everything here ends as requests to main (shared/types.ts,
// BrowserAgentOp).
//
// Which tabs exist is not a tool: it rides at the head of the user's message (`browserContext`),
// so a model starts a turn already knowing what is open.

// shortcut: one cap for every origin, no per-origin limit; add one if a site starts refusing side-by-side reads.
const FAN_OUT = 4

/** `run` over every item, at most `limit` at once, results in the items' order. */
export async function fanOut<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++
      results[index] = await run(items[index]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

/** The way to main's browser. */
export type BrowserLink = { request: (op: BrowserAgentOp) => Promise<unknown> }

const FOCUSES: ReadFocus[] = ['all', 'text', 'elements', 'network', 'a11y']

const READ_DESCRIPTION = `Read a page in Rocket's built-in browser, where the user is signed in. Returns title/hash/route header, text with links, image alt text and image URLs, controls with refs (e12), recent requests. For public articles and PDFs prefer web_read; use this for logged-in sites and pages that need JavaScript.
Pass tab (e.g. t3) to read an open tab—omit url when already loaded or a url reloads the page. Pass url to navigate. Default tab is yours; Rocket switches the view. Stale refs: read again.
If BROWSER_VERIFICATION_REQUIRED is returned, keep and show that tab for the user to verify. Pause actions on that site. After the user confirms, read the same tab without a URL to continue. Do not solve challenges automatically.
If the header says BLOCKING with a JavaScript alert/confirm/prompt, the page is frozen until you answer: call browser_read again on that tab with answerDialog true (Ok) or false (Cancel).
For a picture, use browser_save with the image URL from this reading (or a download link target) to save the actual file into Rocket's Library.`

const SAVE_DESCRIPTION = `Save a file—especially an image—from Rocket's built-in browser into the chat's downloads and Library. Use browser_read first so the URL or target is current and the user's signed-in browser session is preserved. Pass exactly one of url (an absolute URL or one relative to the selected tab) or target (a browser_read ref such as e12, CSS selector, or text=… that starts a download). The result includes the saved local path and state; if it is still progressing or blocked, report that and try another source. This downloads the file; it does not merely return a link.`

/**
 * `cwdOf` gives a chat's working folder. `onOpen` hears pages whose content was read
 * successfully, so navigation alone does not become citation evidence.
 */
export function browserTools(
  link: BrowserLink, resultsDir: string, cwdOf: (chatId: string | null) => string | null = () => null, onOpen: (chatId: string | null, url: string) => void = () => {}
): Tool[] {
  const request = async (op: BrowserAgentOp, chatId: string | null): Promise<unknown> => {
    const result = await link.request(op)
    if (op.op === 'read') {
      const text = String(result)
      if (verificationRead(text)) return text
      const problem = webReadProblem(text)
      if (problem) throw new Error(problem)
      const actual = text.match(/^(https?:\/\/\S+)\s+·\s+tab /m)?.[1] || op.url
      if (actual && !isSearchUrl(actual) && text.trim() && op.focus !== 'network' && op.focus !== 'elements') onOpen(chatId, actual)
    } else if (op.op === 'fetch' && result && typeof result === 'object') {
      const fetched = result as { status?: number; body?: unknown }
      if (fetched.status && fetched.status >= 200 && fetched.status < 300 && typeof fetched.body === 'string'
        && !webReadProblem(fetched.body) && !isSearchUrl(op.url)) onOpen(chatId, op.url)
    }
    return result
  }
  return [
    ...researchTools(link, resultsDir, cwdOf, onOpen),
    {
      name: 'browser_read',
      description: READ_DESCRIPTION,
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Navigate here (omit when reading tab as-is).' },
          urls: { type: 'array', items: { type: 'string' }, description: 'Read several pages side by side, each in a background tab closed after; one section each.' },
          tab: { type: 'string', description: 'Tab id (default: your tab).' },
          focus: { type: 'string', enum: FOCUSES, description: 'all (default): a glance at the text, controls, data requests; text: all of the text; elements: every control and link; a11y; network.' },
          selector: { type: 'string', description: 'Scope: CSS, ref, or text=…' },
          query: { type: 'string', description: 'Line filter: text or /regex/flags.' },
          max: { type: 'number', description: 'Stop at this many chars/elements/lines (default: everything).' },
          answerDialog: { type: 'boolean', description: 'Answer an open JS alert/confirm/prompt on this tab: true = Ok/accept, false = Cancel/dismiss. Omit to only report a blocking dialog.' }
        },
        additionalProperties: false
      },
      run: async (args, context) => {
        const read = (tab: string | null, url: string | null): Promise<string> => request({
          op: 'read',
          chat: context.chatId,
          tab,
          url,
          focus: FOCUSES.find((focus) => focus === args.focus) ?? 'all',
          selector: stringOf(args.selector) || null,
          query: stringOf(args.query) || null,
          max: typeof args.max === 'number' && args.max > 0 ? Math.round(args.max) : null,
          answerDialog: typeof args.answerDialog === 'boolean' ? args.answerDialog : null
        }, context.chatId).then(String)
        const urls = Array.isArray(args.urls) ? args.urls.map(stringOf).filter(Boolean) : []
        if (urls.length) {
          const sections = await fanOut(urls, FAN_OUT, async (url) => {
            const opened = await link.request({ op: 'open', chat: context.chatId, url: null, background: true }) as { id: string }
            let keep = false
            try {
              const text = await read(opened.id, url)
              keep = verificationRead(text)
              return text
            } catch (error) {
              return `# Unreadable: ${url}\n${messageOf(error)}`
            } finally {
              if (!keep) await link.request({ op: 'close', chat: context.chatId, tab: opened.id }).catch(() => {})
            }
          })
          const text = sections.join('\n\n---\n\n')
          return sections.some(verificationRead) ? failureResult(VERIFICATION_REQUIRED, text, 'operation') : textResult(text)
        }
        try {
          const text = await read(stringOf(args.tab) || null, stringOf(args.url) || null)
          return verificationRead(text) ? failureResult(VERIFICATION_REQUIRED, text, 'operation') : textResult(text)
        } catch (error) {
          const message = messageOf(error)
          return failureResult('PAGE_UNREADABLE', message.includes('web_read') ? message : `${message} Use web_read or another primary source.`, 'operation')
        }
      }
    },
    {
      name: 'browser_save',
      description: SAVE_DESCRIPTION,
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Image/file URL from browser_read, absolute or relative to the selected tab.' },
          target: { type: 'string', description: 'browser_read ref, CSS selector, or text=… target that starts a download.' },
          tab: { type: 'string', description: 'Tab id containing the URL or download target.' },
          saveTo: { type: 'string', description: 'Absolute folder or file path; omit to use Rocket downloads.' },
          timeout: { type: 'number', description: 'How long to wait for completion in milliseconds (default 60000).' }
        },
        additionalProperties: false
      },
      run: async (args, context) => {
        const url = stringOf(args.url).trim() || null
        const target = stringOf(args.target).trim() || null
        if ((url === null) === (target === null)) return failureResult('DOWNLOAD_TARGET_REQUIRED', 'Pass exactly one of url or target. Read the page first if you do not have the image URL.', 'validation')
        const timeout = typeof args.timeout === 'number' && Number.isFinite(args.timeout)
          ? Math.min(180_000, Math.max(1_000, Math.round(args.timeout)))
          : 60_000
        try {
          const saved = recordOf(await link.request({
            op: 'download',
            chat: context.chatId,
            tab: stringOf(args.tab) || null,
            url,
            target,
            saveTo: stringOf(args.saveTo).trim() || null,
            timeout
          }))
          const state = stringOf(saved.state)
          const path = stringOf(saved.path)
          if (state !== 'completed' || !path) {
            return failureResult('DOWNLOAD_INCOMPLETE', `The browser download did not finish (state: ${state || 'unknown'}). Check the URL or target in browser_read and try another source.`, 'operation')
          }
          const name = stringOf(saved.name) || path.split('/').pop() || 'download'
          const mime = stringOf(saved.mime) || 'unknown type'
          const size = typeof saved.size === 'number' ? saved.size : 0
          return textResult(`Saved ${name} (${mime}, ${size} bytes) at ${path}\nSource: ${stringOf(saved.url) || url || 'browser target'}`)
        } catch (error) {
          return failureResult('DOWNLOAD_FAILED', `${messageOf(error)} Check the URL or target in browser_read and try another source.`, 'operation')
        }
      }
    }
  ]
}

/** A fresh tab snapshot on every turn; absent context must never imply an old tab is current. */
export function browserContext(link: BrowserLink): (chatId: string, provider: ProviderId, fresh: boolean) => Promise<string> {
  const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text)
  return async (_chatId, _provider, _fresh) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const tabs = await Promise.race([
      link.request({ op: 'tabs' }).catch(() => null) as Promise<AgentTab[] | null>,
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 400) })
    ]).finally(() => clearTimeout(timer))
    if (tabs === null) return '<browser>Current browser state could not be read. Do not infer the current page from earlier tab snapshots. Query the browser before relying on a page.</browser>'
    if (!tabs.length) return '<browser>No browser tabs are open at the start of this turn. Earlier tab snapshots are no longer current.</browser>'
    // Keep the selected tab even when it falls beyond the abbreviated list.
    const open = [...tabs.filter(tab => tab.active), ...tabs.filter(tab => !tab.active)].slice(0, 12)
    const lines = open.map((tab) => {
      const dialog = tab.dialog ? `  [JS dialog: ${clip(tab.dialog, 80)}]` : ''
      return `${tab.active ? '*' : '-'} ${tab.id}  ${clip(tab.title || '(untitled)', 60)}  ${tab.url || '(no URL)'}${tab.loading ? ' [loading]' : ''}${dialog}`
    }).join('\n')
    const omitted = tabs.length - open.length
    return `<browser>\nBrowser snapshot at the start of this turn, replacing earlier snapshots. * marks the selected browser tab; it is only visible to the user when the browser panel is open (see agent-environment). ${tabs.some(tab => tab.active) ? '' : 'No tab is selected. '}Selection can change during your work. When a task depends on the current page, inspect that page before choosing an approach, and use its explicit tab ID for actions.\n${lines}${omitted ? `\n${omitted} other tabs omitted; query tabs for the complete list.` : ''}\n</browser>`
  }
}
