import type { RouteAction } from '../shared/types.ts'
import type { BrowserReadiness } from './browser-readiness.ts'

export type LoggedRequest = {
  id: string
  /** The protocol's own id, for fetching the body. */
  cdpId: string
  method: string
  url: string
  kind: string
  status: number | null
  mime: string
  size: number | null
  /** The rest of what the protocol said about it, for `request`. */
  detail: {
    requestHeaders: Record<string, string>
    postData: string | null
    hasPostData: boolean
    initiator: string | null
    statusText: string | null
    responseHeaders: Record<string, string> | null
    remote: string | null
    protocol: string | null
    fromCache: boolean
    failure: string | null
    startedAt: number
    finishedAt: number | null
  }
}

export type ConsoleEntry = { seq: number; level: string; text: string; source: string; line: number; frame: string | null; at: number }
export type SocketFrame = { seq: number; dir: 'sent' | 'received'; url: string; opcode: number; data: string; at: number }
export type ProtocolEvent = { seq: number; method: string; params: unknown; session: string | null }
export type Route = { pattern: string; match: RegExp; action: RouteAction; hits: number }

export type Attached = {
  /** The isolated world the page library lives in; null until made, and after a navigation. */
  world: number | null
  requests: LoggedRequest[]
  requestSeq: number
  /** The log's count when the page now showing began to load: later requests are this page's. */
  pageStart: number
  /** Whether the document now showing has been parsed; false from the start of a navigation. */
  readiness: BrowserReadiness
  /** Whether the page is kept running at full speed while hidden, as it is while a turn works in it. */
  awake: boolean
  /** Agent tab: request log position at script start (legacy delta bookkeeping). */
  scriptMark: number | null
  /** Agent tab: compact elements digest at script start (legacy delta bookkeeping). */
  readSnapshot: string | null
  urlAtMark: string | null
  spaHookInstalled: boolean
  console: ConsoleEntry[]
  consoleSeq: number
  routes: Route[]
  sockets: Map<string, string>
  socketFrames: SocketFrame[]
  socketSeq: number
  /** Protocol events a model asked to keep (`cdpEvents` listen), newest last. */
  listen: string[]
  events: ProtocolEvent[]
  eventSeq: number
  /** Raw headers from the ExtraInfo events, by protocol request id. */
  extra: Map<string, { requestHeaders?: Record<string, string>; responseHeaders?: Record<string, string> }>
  /** A file chooser the page opened while one was being waited for. */
  chooser: number | null
  /** What a drag carried, when Chromium handed it to the protocol instead of the OS. */
  drag: unknown
}
