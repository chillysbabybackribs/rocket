import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BrowserAgentOp } from '../shared/types.ts'
import type { NetworkCaptureOptions } from '../shared/browser-jobs.ts'

export type NetworkRequestRow = {
  id: string
  method: string
  url: string
  kind: string
  status: number | null
  mime: string
  size: number | null
}

export type NetworkCaptureEntry = NetworkRequestRow & {
  path?: string
  bodyError?: string
  skipped?: string
}

export type NetworkCaptureResult = {
  entries: NetworkCaptureEntry[]
  filtered: number
}

const MAX_BODY_BYTES = 5 * 1024 * 1024
const DEFAULT_QUIET_MS = 500
const DEFAULT_MAX_WAIT_MS = 8_000
const POLL_MS = 100

const STATIC_PATH = /\/_next\/static\/(chunks|media|css)\//i
const FONT_PATH = /\.(woff2?|ttf|otf|eot)(\?|$)/i
const SVG_PATH = /\.svg(\?|$)/i
const TRACKER_URL = /(?:googletagmanager\.com|google-analytics\.com|\/ccm\/collect|\/rmkt\/collect|\/rp\?|facebook\.com\/tr|connect\.facebook\.net|doubleclick\.net|analytics\.google\.com)/i

export function captureOptions(options?: NetworkCaptureOptions): Required<NetworkCaptureOptions> {
  return {
    quietMs: options?.quietMs ?? DEFAULT_QUIET_MS,
    maxWaitMs: options?.maxWaitMs ?? DEFAULT_MAX_WAIT_MS,
    includeStatic: options?.includeStatic ?? false
  }
}

/** Tab explicit on the op, or the id returned by `open`. */
export function tabForCapture(op: Record<string, unknown>, result: unknown): string | null {
  if (typeof op.tab === 'string') return op.tab
  if (op.op === 'open' && result && typeof result === 'object' && 'id' in result && typeof (result as { id: unknown }).id === 'string') {
    return (result as { id: string }).id
  }
  return null
}

/** Browser ops that usually load additional requests after the op returns. */
export function navigationHeavyOp(op: Record<string, unknown>): boolean {
  const name = String(op.op ?? '')
  if (name === 'goto' || name === 'follow') return true
  if (name === 'read' && typeof op.url === 'string' && op.url.trim()) return true
  if (name === 'open' && typeof op.url === 'string' && op.url.trim()) return true
  return false
}

export function shouldCaptureRequest(row: NetworkRequestRow, options: Required<NetworkCaptureOptions>): boolean {
  if (options.includeStatic) return true
  const mime = row.mime.toLowerCase()
  const url = row.url
  if (mime.startsWith('font/') || FONT_PATH.test(url)) return false
  if (mime.startsWith('image/') || SVG_PATH.test(url)) return false
  if (mime === 'text/css' || url.includes('/_next/static/css/')) return false
  if (STATIC_PATH.test(url)) return false
  if (TRACKER_URL.test(url)) return false
  if (mime === 'application/javascript' || row.kind === 'Script') {
    if (url.includes('/ingest') || url.endsWith('.json') || url.includes('/api/')) return true
    return false
  }
  return true
}

export async function listRequests(
  browser: (op: BrowserAgentOp) => Promise<unknown>,
  tab: string,
  signal: AbortSignal
): Promise<NetworkRequestRow[]> {
  signal.throwIfAborted()
  const rows = await browser({ op: 'requests', chat: null, tab, match: null })
  if (!Array.isArray(rows)) return []
  return rows.filter((row): row is NetworkRequestRow =>
    row && typeof row === 'object' && typeof (row as NetworkRequestRow).id === 'string')
}

/** Requests that already finished before a browser step begins. In-flight ones may complete during the step. */
export function completedRequestIds(rows: NetworkRequestRow[]): Set<string> {
  return new Set(rows.filter(row => row.status !== null).map(row => row.id))
}

function inFlightCount(rows: NetworkRequestRow[]): number {
  return rows.filter(row => row.status === null).length
}

export async function waitForNetworkQuiet(
  browser: (op: BrowserAgentOp) => Promise<unknown>,
  tab: string,
  signal: AbortSignal,
  options: Required<NetworkCaptureOptions>
): Promise<void> {
  const deadline = Date.now() + options.maxWaitMs
  let quietSince = 0
  while (Date.now() < deadline) {
    signal.throwIfAborted()
    const rows = await listRequests(browser, tab, signal)
    if (inFlightCount(rows) === 0) {
      if (!quietSince) quietSince = Date.now()
      if (Date.now() - quietSince >= options.quietMs) return
    } else quietSince = 0
    await sleep(POLL_MS, signal)
  }
}

export async function captureNetworkDelta(
  browser: (op: BrowserAgentOp) => Promise<unknown>,
  tab: string,
  beforeDone: Set<string>,
  networkDir: string,
  signal: AbortSignal,
  options: Required<NetworkCaptureOptions>
): Promise<NetworkCaptureResult> {
  await mkdir(networkDir, { recursive: true })
  const after = await listRequests(browser, tab, signal)
  const entries: NetworkCaptureEntry[] = []
  let filtered = 0
  for (const row of after) {
    if (row.status === null || beforeDone.has(row.id)) continue
    if (!shouldCaptureRequest(row, options)) { filtered++; continue }
    const entry: NetworkCaptureEntry = { ...row }
    if (row.size !== null && row.size > MAX_BODY_BYTES) {
      entry.skipped = `Response larger than ${MAX_BODY_BYTES} bytes.`
      entries.push(entry)
      continue
    }
    try {
      signal.throwIfAborted()
      const body = await fetchBodyWithRetry(browser, tab, row.id, signal)
      const ext = extensionFor(row.mime, body)
      const path = join(networkDir, `${row.id}${ext}`)
      if (body && typeof body === 'object' && 'base64' in body && typeof (body as { base64: string }).base64 === 'string') {
        await writeFile(path, Buffer.from((body as { base64: string }).base64, 'base64'))
      } else if (typeof body === 'string') {
        await writeFile(path, body, 'utf8')
      } else {
        await writeFile(path, JSON.stringify(body ?? null, null, 2), 'utf8')
      }
      entry.path = path
    } catch (error) {
      entry.bodyError = error instanceof Error ? error.message : String(error)
    }
    entries.push(entry)
  }
  return { entries, filtered }
}

async function fetchBodyWithRetry(
  browser: (op: BrowserAgentOp) => Promise<unknown>,
  tab: string,
  request: string,
  signal: AbortSignal
): Promise<unknown> {
  try {
    return await browser({ op: 'body', chat: null, tab, request })
  } catch (first) {
    const message = first instanceof Error ? first.message : String(first)
    if (!/resource with given identifier|No data found/i.test(message)) throw first
    await sleep(200, signal)
    return await browser({ op: 'body', chat: null, tab, request })
  }
}

function extensionFor(mime: string, body: unknown): string {
  if (mime.includes('json')) return '.json'
  if (mime.includes('html')) return '.html'
  if (mime.includes('javascript')) return '.js'
  if (mime.includes('xml')) return '.xml'
  if (mime.includes('pdf')) return '.pdf'
  if (mime.startsWith('text/')) return '.txt'
  if (body && typeof body === 'object' && 'base64' in body) return '.bin'
  return '.txt'
}

export function withNetworkArtifact(value: unknown, capture: NetworkCaptureResult): unknown {
  if (!capture.entries.length && !capture.filtered) return value
  const network = capture.entries
  const networkFiltered = capture.filtered || undefined
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return { ...(value as Record<string, unknown>), network, ...(networkFiltered ? { networkFiltered } : {}) }
  }
  return { value, network, ...(networkFiltered ? { networkFiltered } : {}) }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason ?? new Error('Job cancelled.')) }, { once: true })
  })
}
