import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { BrowserAgentOp, MainAgentOp, ProviderId } from '../shared/types.ts'
import { PROVIDERS } from '../shared/types.ts'
import { isAction, isPlace } from '../shared/app-map.ts'
import { describeWhere, whereForChat } from './tools/ui-map.ts'
import type { UiWhere } from '../shared/types.ts'

/** Loopback control API for scripts and agents (not MCP). */
export type ControlHandlers = {
  phone?: (method: 'status' | 'enable' | 'disable', params: Record<string, unknown>) => unknown
  chatCreate: (cwd: string) => Promise<{ id: string; cwd: string }>
  chatSend: (params: { chatId: string; provider: ProviderId; model: string | null; text: string; orchestrate?: boolean; effort?: string | null }) => Promise<null>
  chatsList: () => Promise<Array<{ id: string; title: string; cwd: string }>>
  uiMap: (op: Extract<MainAgentOp, { op: 'uiMap' }>) => Promise<unknown>
  /** A picture of Rocket's window, saved as PNG files; only their paths come back. */
  uiShot?: () => Promise<unknown>
  /** Full window snapshot metadata and saved PNG paths (UI checks and diagnostics). */
  uiSnapshot?: () => Promise<unknown>
  browser: (op: BrowserAgentOp) => Promise<unknown>
  browserJobs?: (action: string, params: Record<string, unknown>) => Promise<unknown>
}

const BODY_LIMIT = 1_000_000

export class ControlChannel {
  private server: Server | null = null
  private port = 0
  private secret = ''

  constructor(
    private readonly stateFile: string,
    private readonly handlers: ControlHandlers
  ) {}

  async start(): Promise<void> {
    let saved: { port?: unknown; secret?: unknown } = {}
    try {
      saved = JSON.parse(readFileSync(this.stateFile, 'utf8')) as typeof saved
    } catch {
      // First run.
    }
    this.secret = typeof saved.secret === 'string' && saved.secret ? saved.secret : randomBytes(24).toString('base64url')
    const wanted = typeof saved.port === 'number' ? saved.port : 0
    this.port = await this.listen(wanted).catch(() => this.listen(0))
    try {
      writeFileSync(this.stateFile, JSON.stringify({ port: this.port, secret: this.secret }), { mode: 0o600 })
    } catch {
      // Next run gets a new port.
    }
  }

  stop(): void {
    this.server?.close()
    this.server?.closeAllConnections()
    this.server = null
  }

  private listen(port: number): Promise<number> {
    return new Promise((resolve, reject) => {
      const server = createServer((request, response) => { void this.handle(request, response) })
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => {
        const address = server.address()
        if (!address || typeof address === 'string') {
          server.close()
          reject(new Error('Could not bind the control channel'))
          return
        }
        this.server = server
        resolve(address.port)
      })
    })
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const prefix = `/control/${this.secret}`
    if (request.method !== 'POST' || !request.url?.startsWith(prefix)) {
      send(response, 404, { ok: false, error: 'Not found' })
      return
    }
    let body = ''
    try {
      for await (const chunk of request) {
        body += chunk
        if (body.length > BODY_LIMIT) throw new Error('Body too large')
      }
      const parsed = JSON.parse(body) as { method?: unknown; params?: unknown }
      const result = await this.dispatch(String(parsed.method ?? ''), parsed.params && typeof parsed.params === 'object' ? parsed.params as Record<string, unknown> : {})
      send(response, 200, { ok: true, result })
    } catch (error) {
      send(response, 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }

  private async dispatch(method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case 'phone.status':
      case 'phone.enable':
      case 'phone.disable':
        if (!this.handlers.phone) throw new Error('Remote control is unavailable. Restart Rocket after updating it.')
        return this.handlers.phone(method.split('.')[1] as 'status' | 'enable' | 'disable', params)
      case 'chat.create': {
        const cwd = typeof params.cwd === 'string' && params.cwd.trim() ? params.cwd.trim() : process.cwd()
        return this.handlers.chatCreate(cwd)
      }
      case 'chat.send': {
        const chatId = String(params.chatId ?? '').trim()
        const provider = String(params.provider ?? '') as ProviderId
        const text = String(params.text ?? '')
        if (!chatId) throw new Error('Give chatId.')
        if (!text.trim()) throw new Error('Give text.')
        if (!PROVIDERS.some((entry) => entry.id === provider)) throw new Error(`Unknown provider "${provider}". Use ${PROVIDERS.map((entry) => entry.id).join(', ')}.`)
        const model = params.model === null || params.model === undefined ? null : String(params.model)
        const orchestrate = params.orchestrate === true || params.orchestrate === 'true'
        const effort = typeof params.effort === 'string' && params.effort.trim() ? params.effort.trim() : null
        await this.handlers.chatSend({ chatId, provider, model, text, orchestrate, effort })
        return null
      }
      case 'chats.list':
        return this.handlers.chatsList()
      case 'ui.where': {
        const where = await this.handlers.uiMap({ op: 'uiMap', call: 'where' }) as UiWhere
        const chatId = typeof params.chatId === 'string' ? params.chatId
          : typeof params.chat === 'string' ? params.chat : null
        return { where: whereForChat(where, chatId), line: describeWhere(whereForChat(where, chatId)) }
      }
      case 'ui.go': {
        const place = String(params.place ?? '')
        if (!isPlace(place)) throw new Error(`Unknown place "${place}". Places: chat, browser, tools, library.`)
        const { place: _p, ...rest } = params
        return this.handlers.uiMap({ op: 'uiMap', call: 'go', place, params: rest })
      }
      case 'ui.act': {
        const action = String(params.action ?? '')
        if (!isAction(action)) throw new Error(`Unknown action "${action}".`)
        const { action: _a, ...rest } = params
        return this.handlers.uiMap({ op: 'uiMap', call: 'act', action, params: rest })
      }
      case 'ui.shot':
        if (!this.handlers.uiShot) throw new Error('Window pictures are unavailable. Restart Rocket after updating it.')
        return this.handlers.uiShot()
      case 'ui.snapshot':
        if (!this.handlers.uiSnapshot) throw new Error('Window snapshots are unavailable. Restart Rocket after updating it.')
        return this.handlers.uiSnapshot()
      case 'browser.jobs.start':
      case 'browser.jobs.status':
      case 'browser.jobs.cancel': {
        if (!this.handlers.browserJobs) throw new Error('Collection jobs are unavailable.')
        return this.handlers.browserJobs(method.split('.').at(-1)!, params)
      }
      case 'browser.op': {
        const op = params.op
        if (!op || typeof op !== 'object' || typeof (op as { op?: unknown }).op !== 'string' || /^ui/.test((op as { op: string }).op)) throw new Error('Give op, a browser operation such as {"op":"tabs"}.')
        return this.handlers.browser(op as BrowserAgentOp)
      }
      default:
        throw new Error(`Unknown method "${method}". Use chat.create, chat.send, chats.list, ui.where, ui.go, ui.act, ui.shot, browser.op.`)
    }
  }
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json' })
  response.end(`${JSON.stringify(body)}\n`)
}
