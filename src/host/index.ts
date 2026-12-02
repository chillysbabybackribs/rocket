import { PhoneBridge } from './phone.ts'
import { downloadPhoneImage, readPhone, sendPhone } from './phone-voice.ts'
import { BrowserJobs } from './browser-jobs.ts'
import { browserTabLocks, withBrowserLock } from './browser-coordinator.ts'
import { collectionTool } from './tools/collection.ts'
import { AttachmentStore, validateAttachments } from './attachments.ts'
import { homedir, tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { screenshotPaths } from '../shared/screenshots.ts'
import type {
  MainAgentOp, BrowserAgentOp, BrowserAgentReply, BrowserDownload, BrowserAgentRequest,
  Attachment, HostApi, HostEvent, HostMethod, HostRequestMessage, HostToRenderer, ProviderId, UsageSnapshot, UiSnapshot
} from '../shared/types.ts'
import { CHAT_UNDO_MS, MAX_MESSAGE_IMAGES, PROVIDERS, providerLabel } from '../shared/types.ts'
import { FillRunner } from './fill.ts'
import { ImageRunner } from './image.ts'
import { Orchestrator } from './orchestrator.ts'
import { orchestratorTools } from './tools/orchestrator.ts'
import { Delegation } from './delegate.ts'
import { delegateTools } from './tools/delegate.ts'
import { Library } from './library.ts'
import { describeTiming, Hub } from './hub.ts'
import { messageOf, oneLine } from './json.ts'
import { Journal } from './journal.ts'
import { stopAllProcessGroups } from './process-tree.ts'
import { AntigravityAdapter } from './providers/antigravity.ts'
import { ClaudeAdapter } from './providers/claude.ts'
import { CodexAdapter } from './providers/codex.ts'
import { CursorAdapter } from './providers/cursor.ts'
import type { ProviderAdapter } from './providers/provider.ts'
import { Store } from './store.ts'
import { answerMessage } from './tools/ask.ts'
import { agentEnvironmentContext } from './agent-situation.ts'
import { browserContext, browserTools } from './tools/browser.ts'
import { ToolChannel } from './tools/channel.ts'
import { ControlChannel } from './control-channel.ts'
import { imageTools } from './tools/image.ts'
import { ToolRegistry } from './tools/registry.ts'
import { chatHistoryTools } from './tools/chat-history.ts'
import { selfCheckTools } from './tools/self-check.ts'
import { askWhere, describeWhere } from './tools/ui-map.ts'
import { redactText, ToolLedger } from './tool-ledger.ts'
import { loadToolLedgerCallDetail, setToolLedgerReview } from './tool-ledger-panel.ts'
import { loadToolTelemetryPanel, resetToolTelemetry, formatToolTelemetryMarkdown } from './tool-telemetry.ts'
import { pruneToolResults, removeToolResultsForChat } from './tool-results.ts'
import { ToolSettingsStore } from './tool-settings.ts'
import { ClaudeKeyStore } from './claude-key.ts'
import { OpenAIKeyStore } from './openai-key.ts'
import { ProviderAccess, providerAccessFile } from './provider-access.ts'
import type { ReviewLifecycle } from './tool-ledger.ts'
import { Teamwork } from './teamwork.ts'
import { ChatTrash } from './trash.ts'
import { workspaceContext } from './workspace.ts'
import { behaviorContext } from './behavior.ts'
import { UiTestAdapter, uiTestProfile } from './ui-test.ts'
import type { TurnTiming } from './hub.ts'
import type { MainToHostFill } from '../shared/fill.ts'

// The agent host: a utility process forked by Electron's main process. Everything that talks to
// a provider or to the transcript store lives here, so none of it can stall the window or the
// browser. Main hands this process one end of a MessageChannel whose other end is in the
// renderer; the two then talk directly, without main relaying a single token.

// Electron's utility-process port; typed structurally so this file also loads under plain Node.
type Port = {
  on: (event: 'message', listener: (event: { data: unknown; ports: Port[] }) => void) => void
  postMessage: (message: unknown) => void
  start?: () => void
  close?: () => void
}
const parentPort = (process as unknown as { parentPort?: Port }).parentPort

const EVENT_FLUSH_MS = 16

const testProfile = uiTestProfile()
const dataDir = process.env.ROCKET_DATA_DIR || join(homedir(), '.config', 'rocket')
const store = new Store(join(dataDir, 'rocket.db'))
const claudeKey = new ClaudeKeyStore(dataDir)
const openaiKey = new OpenAIKeyStore(dataDir)
// The billing choice per provider; adapters get a key only while API mode is chosen.
const providerAccess = new ProviderAccess(providerAccessFile(dataDir), { claude: claudeKey, codex: openaiKey })
const attachments = new AttachmentStore(store, join(dataDir, 'attachments'))
// The journal records always, since a crash is worth keeping; the tools and nudges that surface it are opt-in.
const journal = new Journal(join(dataDir, 'journal.jsonl'))
const selfCheck = process.env.ROCKET_SELF_CHECK === '1'

let rendererPort: Port | null = null
let queued: HostEvent[] = []
let flushTimer: NodeJS.Timeout | null = null
let lastFlush = 0

/**
 * Queue an event for the renderer. Consecutive deltas to one item merge into one. After a quiet
 * spell the queue goes out at once, so the first token of a reply does not wait out a frame;
 * within a stream it goes out once per frame.
 */
function emit(event: HostEvent): void {
  const last = queued.at(-1)
  if (event.type === 'delta' && last?.type === 'delta' && last.itemId === event.itemId && last.chatId === event.chatId) {
    last.delta += event.delta
  } else {
    queued.push(event.type === 'delta' ? { ...event } : event)
  }
  flushTimer ??= setTimeout(flush, Math.max(0, EVENT_FLUSH_MS - (performance.now() - lastFlush)))
}

function flush(): void {
  flushTimer = null
  lastFlush = performance.now()
  if (!queued.length || !rendererPort) {
    // With no window attached, state is in the store; a window that opens later reads it there.
    queued = []
    return
  }
  const events = queued
  queued = []
  post({ kind: 'events', events })
}

function post(message: HostToRenderer): void {
  try {
    rendererPort?.postMessage(message)
  } catch {
    // The renderer went away; main will hand over a new port when it is back.
  }
}

// Longer than anything main waits for on a page, so main's own, clearer error arrives first.
const BROWSER_TIMEOUT_MS = 150_000
let browserSeq = 0
const browserPending = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>()

/** Ask main to do something in the browser, which lives there. */
function askBrowser(op: MainAgentOp, timeoutMs = BROWSER_TIMEOUT_MS): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (!parentPort) return reject(new Error('The browser is only available inside the app'))
    const id = ++browserSeq
    const timer = setTimeout(() => {
      browserPending.delete(id)
      reject(new Error('The browser did not answer in time'))
    }, timeoutMs)
    browserPending.set(id, { resolve, reject, timer })
    parentPort.postMessage({ type: 'browser', id, op } satisfies BrowserAgentRequest)
  })
}

function onBrowserReply(reply: BrowserAgentReply): void {
  const pending = browserPending.get(reply.id)
  if (!pending) return
  browserPending.delete(reply.id)
  clearTimeout(pending.timer)
  if (reply.ok) pending.resolve(reply.result)
  else pending.reject(new Error(reply.error))
}

// The library's shelf: attachments, downloads, plans and opened files (see README.md).
const library = new Library(store, attachments, join(dataDir, 'library-previews'), {
  hidden: (chatId) => { const chat = store.chat(chatId); return chat !== null && (fills.owns(chat.cwd) || images.owns(chat.cwd)) },
  changed: () => emit({ type: 'library' }),
  downloads: async (chat, since) => await askBrowser({ op: 'downloads', chat, since }) as BrowserDownload[]
})
void library.backfill().catch((error) => journal.add('host', 'warn', 'library', `The library could not add earlier plans: ${messageOf(error)}`))

// The tools are served before any provider starts, so every session is born knowing them.
let orchestration: Orchestrator | undefined
let ledger: ToolLedger | undefined
try {
  const build = createHash('sha256').update(readFileSync(import.meta.filename)).digest('hex')
  ledger = new ToolLedger(join(dataDir, 'tool-calls.db'), build, context => {
    const turn = context.chatId ? store.runningTurn(context.chatId, context.provider) : undefined
    return { model: turn?.model ?? null, turnId: turn?.id ?? null }
  })
} catch (error) { journal.add('host', 'warn', 'ledger-unavailable', messageOf(error)) }
const turnTiming = new Map<string, TurnTiming>()
const rawBrowser = (op: BrowserAgentOp, timeoutMs = BROWSER_TIMEOUT_MS) => askBrowser(op, timeoutMs)
const browserRequest = (op: BrowserAgentOp, timeoutMs = BROWSER_TIMEOUT_MS) => withBrowserLock(op, () => rawBrowser(op, timeoutMs))
// Jobs take the lock themselves; nested calls must not re-enter withBrowserLock on the same tab.
const browserJobs = new BrowserJobs(join(dataDir, 'browser-results', 'jobs'), op => rawBrowser(op), browserTabLocks)
const toolResultsDir = join(dataDir, 'tool-results')
const toolRegistry = new ToolRegistry((name, message, { provider, chatId }) => journal.add(`tool:${name}`, 'warn', 'tool-error', redactText(message).slice(0, 500), { provider, chatId }), ledger, toolResultsDir)
  .add(...browserTools({ request: browserRequest }, join(dataDir, 'browser-results'), (chatId) => (chatId ? store.chat(chatId)?.cwd ?? null : null), (chatId, url) => hub.noteOpened(chatId, url)))
  .add(collectionTool(browserJobs))
  .add(...chatHistoryTools(store))
  .add(...imageTools(() => images))
  .add(...orchestratorTools(() => {
    if (!orchestration) throw new Error('The orchestrator is still starting.')
    return orchestration
  }))
  .add(...delegateTools(() => delegation))
  .add(...(selfCheck ? selfCheckTools(journal, (chatId) => (chatId ? store.chat(chatId)?.cwd ?? null : null)) : []))
try {
  writeFileSync(join(dataDir, 'tool-manifest.json'), JSON.stringify(toolRegistry.list().map(tool => ({
    name: tool.name, descriptionBytes: Buffer.byteLength(tool.description), definitionBytes: Buffer.byteLength(JSON.stringify({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })), version: tool.version ?? 1
  }))), { mode: 0o600 })
} catch { /* Report-only manifest; ignore when the profile is not writable. */ }
const toolSettings = new ToolSettingsStore(join(dataDir, 'tool-settings.json'), () => toolRegistry.list().map((tool) => tool.name))
try {
  const pruned = pruneToolResults(toolResultsDir)
  if (pruned.files) journal.add('host', 'info', 'tool-results', `Removed ${pruned.files} saved result file${pruned.files === 1 ? '' : 's'} older than 30 days.`)
} catch { /* Best effort at startup. */ }
const tools = new ToolChannel(
  toolRegistry,
  join(dataDir, 'tool-channel.json'),
  (provider) => hub.runningChat(provider),
  () => toolSettings.current(),
  (provider) => hub.runningCount(provider)
)
await tools.start()

const onUsage = (snapshot: UsageSnapshot): void => hub.noteUsage(snapshot)
const adapters: Record<ProviderId, ProviderAdapter> = testProfile ? {
  codex: new UiTestAdapter('codex', testProfile, () => providerAccess.mode('codex') === 'api'),
  claude: new UiTestAdapter('claude', testProfile),
  cursor: new UiTestAdapter('cursor', testProfile),
  antigravity: new UiTestAdapter('antigravity', testProfile)
} : {
  codex: new CodexAdapter(onUsage, tools, () => providerAccess.credential('codex'), dataDir),
  claude: new ClaudeAdapter(onUsage, tools, () => providerAccess.credential('claude')),
  cursor: new CursorAdapter(tools),
  antigravity: new AntigravityAdapter(tools)
}
/** Events go to the renderer; the ones that end a chat's use of the browser go to main as well. */
const browserActiveChats = new Set<string>()
function onEvent(event: HostEvent): void {
  // A fill's chat goes nowhere near the window: its steps go to main for the chip beside the page.
  // A picture's chat (generate_image) is as hidden, and says nothing at all.
  const hidden = fills.observe(event) || images.observe(event)
  if (!hidden) emit(event)
  if (event.type === 'turn') {
    try { phone.observe(event.turn, event.turn.status === 'running' ? [] : hub.turnItems(event.turn.chatId, event.turn.id)) }
    catch (error) { journal.add('host', 'warn', 'phone', messageOf(error)) }
  }
  if (event.type === 'turn' && event.turn.status === 'running') {
    if (!browserActiveChats.has(event.turn.chatId)) {
      browserActiveChats.add(event.turn.chatId)
      void askBrowser({ op: 'engage', chat: event.turn.chatId }).catch(() => {})
    }
  } else if (event.type === 'turn') {
    browserActiveChats.delete(event.turn.chatId)
    void askBrowser({ op: 'rest', chat: event.turn.chatId }).catch(() => {})
    try { orchestration?.turnEnded(event.turn) } catch (error) { journal.add('host', 'warn', 'orchestrator', messageOf(error)) }
    try { delegation.turnEnded(event.turn) } catch (error) { journal.add('host', 'warn', 'delegate', messageOf(error)) }
    const { id } = event.turn
    const ended = event.turn
    void teamwork.turnEnded(ended).then((files) => library.turnEnded(ended, files))
      .catch((error) => journal.add('host', 'warn', 'library', messageOf(error), { turnId: id }))
    turnTiming.delete(event.turn.chatId)
  } else if (event.type === 'chatDeleted') {
    browserActiveChats.delete(event.chatId)
    void askBrowser({ op: 'forget', chat: event.chatId }).catch(() => {})
    removeToolResultsForChat(toolResultsDir, event.chatId)
    teamwork.forget(event.chatId)
    // A worker's chat goes with the chat whose message started it.
    for (const child of store.listChats().filter((chat) => chat.parentId === event.chatId)) void hub.deleteChat(child.id).catch(() => {})
  }
}
// ROCKET_AUTO_COMMIT=0 leaves committing to the user; models are still told about each other.
const teamwork: Teamwork = new Teamwork(store, () => hub.working(), {
  commit: !testProfile && process.env.ROCKET_AUTO_COMMIT !== '0',
  // Straight to the window: through onEvent, an ended turn would end again.
  changed: (turn) => emit({ type: 'turn', turn }),
  warn: (message, details) => journal.add('host', 'warn', 'commit', message, details)
})
const browserTabs = browserContext({ request: askBrowser })
const workspace = workspaceContext(store)
const hub: Hub = new Hub(
  store, adapters, onEvent,
  (timing) => {
    console.log(`[host] ${describeTiming(timing)}`)
    turnTiming.set(timing.chatId, timing)
    journal.noteTiming(timing)
  },
  async (chatId, provider, fresh, turn) => {
    const parts = [
      selfCheck ? journal.nudge(chatId) : null,
      phone.context(chatId),
      ...await Promise.all([
        behaviorContext(dataDir).catch((error) => {
          journal.add('host', 'warn', 'behavior', messageOf(error))
          return '<rocket-behavior>The shared behavioral summary could not be read this turn. Do not assume an older version is current.</rocket-behavior>'
        }),
        turn.orchestrate ? delegation.begin(chatId, turn.id, provider) : null,
        delegation.workerContext(chatId),
        workspace(chatId, provider, fresh),
        teamwork.context(chatId, provider, fresh),
        browserTabs(chatId, provider, fresh),
        // The window may be closed or still loading.
        // A worker's chat is never the pane on the new-chat screen, even on its first turn.
        askWhere(askBrowser, chatId, store.chatSummary(chatId).turns <= 1 && !delegation.workerContext(chatId)).then(
          (where) => agentEnvironmentContext(describeWhere(where), fresh),
          () => agentEnvironmentContext(null, fresh)
        )
      ])
    ]
    return parts.filter(Boolean).join('\n\n') || null
  },
  ids => attachments.resolve(ids),
  // A picture a model made joins the library as soon as Rocket has its copy.
  async (source, caption) => {
    const image = await attachments.keepGenerated(source, caption)
    emit({ type: 'library' })
    return image
  }
)

// Orchestrate mode: a message's workers, each a turn in a hidden chat of its own (delegate.ts).
const delegation: Delegation = new Delegation(hub, (chatId) => store.chat(chatId), Date.now, (records) => {
  for (const record of records) {
    const verdict = record.outcome ?? 'not reviewed'
    journal.add('turn', 'info', 'orchestrate-worker',
      `${providerLabel(record.provider)} ${record.modelLabel} ${record.status}: ${verdict}${record.outcomeNote ? ` — ${record.outcomeNote}` : ''}`,
      record)
  }
})

// Fill with Rocket: one hidden turn per fill, its chat and folder deleted when it ends (fill.ts).
const fills: FillRunner = new FillRunner(
  store, hub, join(dataDir, 'fill'),
  (message) => parentPort?.postMessage(message),
  undefined,
  (message) => journal.add('host', 'warn', 'fill', message)
)
void fills.recover().catch((error) => journal.add('host', 'warn', 'fill', `Fills left by the last exit could not be cleared: ${messageOf(error)}`))
  .then(() => fills.announce())

// generate_image: one hidden Codex turn per picture, for every provider (image.ts).
const images: ImageRunner = new ImageRunner(
  store, hub, join(dataDir, 'image-chats'), join(dataDir, 'generated-images'),
  (id) => attachments.resolve([id])[0]!.path,
  (message) => journal.add('host', 'warn', 'image', message)
)
void images.recover().catch((error) => journal.add('host', 'warn', 'image', `Pictures left by the last exit could not be cleared: ${messageOf(error)}`))

orchestration = new Orchestrator(join(dataDir, 'orchestrator.json'), store, hub, run => emit({ type: 'orchestrator', run }))
if (orchestration.stateError) journal.add('host', 'warn', 'orchestrator', orchestration.stateError)
orchestration.startMonitoring()

// A chat deleted from the history is held a little past the window's Undo, so a late click still lands.
const trash = new ChatTrash((chatId) => hub.deleteChat(chatId), CHAT_UNDO_MS + 2_000, (message) => journal.add('host', 'warn', 'history', message))

const phone = new PhoneBridge(join(dataDir, 'phone.json'), {
  read: config => readPhone(op => browserRequest(op, 20_000), config.voiceUrl, config.phone, testProfile ? process.env.ROCKET_UI_TEST_ORIGIN : undefined),
  exists: chatId => store.chat(chatId) !== null && !trash.has(chatId),
  reply: (config, outgoing, active) => sendPhone(op => browserRequest(op, 20_000), config.voiceUrl, config.phone, outgoing, active, testProfile ? process.env.ROCKET_UI_TEST_ORIGIN : undefined),
  folder: chatId => store.chat(chatId)?.cwd ?? null,
  busy: chatId => hub.isRunning(chatId) || hub.queued(chatId).length > 0,
  send: async (chatId, config, message) => {
    if (trash.has(chatId)) throw new Error('The connected chat was deleted. Restore it or choose another chat before enabling remote control again.')
    // Pictures are fetched before the turn starts, so a failed download is told to the model in
    // words rather than pausing the bridge; nothing has been sent yet.
    const notes: string[] = []
    const images: Attachment[] = []
    const wanted = message.images ?? []
    for (const id of wanted.slice(0, MAX_MESSAGE_IMAGES)) {
      const folder = await mkdtemp(join(tmpdir(), 'rocket-phone-'))
      try {
        const path = await downloadPhoneImage(op => browserRequest(op, 90_000), config.voiceUrl, id, folder, testProfile ? process.env.ROCKET_UI_TEST_ORIGIN : undefined)
        images.push(await attachments.keepPhoneImage(path))
      } catch (error) {
        notes.push(`[Your phone sent a picture Rocket could not download: ${messageOf(error)}]`)
      } finally { await rm(folder, { recursive: true, force: true }) }
    }
    const text = [message.text, ...notes].filter(Boolean).join('\n\n')
    hub.send(chatId, config.provider, config.model, text, null, images, config.orchestrate === true)
  },
  report: message => journal.add('host', 'warn', 'phone', message)
})

const handlers: { [M in HostMethod]: (params: HostApi[M][0]) => HostApi[M][1] | Promise<HostApi[M][1]> } = {
  'phone.status': () => phone.status(),
  'phone.selection': value => phone.selection(value),
  'phone.enable': config => phone.enable(config),
  'phone.disable': () => phone.disable(),
  'attachment.import': ({ name, bytes, thumbnail }) => attachments.import(name, bytes, thumbnail),
  'attachment.importFile': ({ name, bytes }) => attachments.importFile(name, bytes),
  'attachment.read': ({ id, thumbnail }) => attachments.read(id, thumbnail),
  'attachment.preview': ({ id }) => attachments.preview(id),
  'attachment.export': async ({ id, path }) => { await attachments.export(id, path); return null },
  'attachment.locate': ({ id }) => attachments.resolve([id])[0].path,
  'attachment.collect': async ({ keepIds }) => { await attachments.collect(keepIds); return null },
  'chats.list': () => hub.listChats().filter((chat) => !chat.parentId && !fills.owns(chat.cwd) && !images.owns(chat.cwd) && !trash.has(chat.id)),
  'chat.create': ({ cwd }) => hub.createChat(cwd),
  'chat.open': ({ chatId }) => {
    // What is queued goes out ahead of the snapshot, which already holds it; sent after, it would be applied twice.
    flush()
    if (trash.has(chatId)) throw new Error('That chat was deleted. Undo the delete to open it again.')
    return hub.openChat(chatId)
  },
  'chat.older': ({ chatId, before }) => hub.olderTurns(chatId, before),
  'item.output': ({ chatId, itemId }) => hub.itemOutput(chatId, itemId),
  'item.image': async ({ chatId, itemId, index }) => {
    const named = screenshotPaths(hub.toolItem(chatId, itemId))[index ?? 0]
    if (!named) return null
    const path = resolve(store.chat(chatId)?.cwd ?? homedir(), named)
    // shortcut: the whole file is sent and the view scales it down; add a thumbnail if screenshots grow past a few MB.
    const bytes = await readFile(path).catch(() => null)
    if (!bytes || bytes.length > 12_000_000) return null
    const type = /\.png$/i.test(path) ? 'png' : /\.webp$/i.test(path) ? 'webp' : 'jpeg'
    return { path, src: `data:image/${type};base64,${bytes.toString('base64')}` }
  },
  'chat.setCwd': ({ chatId, cwd }) => hub.setCwd(chatId, cwd),
  'chat.rename': ({ chatId, title }) => {
    if (trash.has(chatId)) throw new Error('That chat was deleted. Undo the delete to rename it.')
    return hub.renameChat(chatId, title)
  },
  'chat.summary': ({ chatId }) => hub.chatSummary(chatId),
  'chat.search': ({ query, cwd, limit }) => store.searchTranscript({ query, cwd, uniqueChats: true, limit: Math.max(1, Math.min(50, Math.floor(limit ?? 30))) }),
  'chat.delete': async ({ chatId, undoable }) => {
    if (phone.status().chatId === chatId) phone.disable()
    orchestration?.stop(chatId)
    if (!undoable) {
      trash.restore(chatId)
      await hub.deleteChat(chatId)
      return null
    }
    // The turn stops now, and what was waiting is dropped; only the transcript waits out the undo.
    hub.withdraw(chatId)
    await hub.stop(chatId)
    trash.put(chatId)
    return null
  },
  'chat.restore': ({ chatId }) => {
    if (!trash.restore(chatId)) throw new Error('That chat is already deleted for good.')
    const chat = store.chat(chatId)
    if (!chat) throw new Error('That chat no longer exists.')
    emit({ type: 'chat', chat })
    return chat
  },
  'chat.send': async ({ chatId, provider, model, text, attachmentIds = [], orchestrate = false, effort = null }) => {
    const attached = attachments.resolve(attachmentIds).map(({ path: _path, textPath: _text, ...attachment }) => attachment)
    validateAttachments(attached)
    orchestration?.userMessage(chatId, text)
    await hub.post(chatId, provider, model, text, attached, orchestrate === true, effort)
    fills.noteSent(provider, model)
    if (attached.length) emit({ type: 'library' })
    return null
  },
  'chat.stop': async ({ chatId, sendQueued }) => {
    orchestration?.stop(chatId)
    const withdrawn = sendQueued ? null : hub.withdraw(chatId)
    await hub.stop(chatId)
    return withdrawn
  },
  'chat.unqueue': ({ chatId, id }) => hub.unqueue(chatId, id),
  'turn.changes': async ({ chatId, turnId }) => {
    const kept = store.turn(turnId)?.chatId === chatId ? store.turnPatch(turnId) : undefined
    if (!kept) return null
    return { patch: kept.patch, truncated: kept.truncated, undo: await teamwork.undoable(turnId) }
  },
  'turn.undo': ({ chatId, turnId }) => {
    if (store.turn(turnId)?.chatId !== chatId) throw new Error('That turn is not in this chat.')
    return teamwork.undo(turnId)
  },
  'question.answer': ({ chatId, itemId, answer, provider, model, effort = null }) => {
    const text = answer.trim()
    if (!text) throw new Error('Pick an option or type an answer first')
    const question = hub.answerQuestion(chatId, itemId, text)
    const message = answerMessage(question, text)
    try {
      hub.enqueue(chatId, provider, model, message, [], false, effort)
    } catch (error) {
      hub.answerQuestion(chatId, itemId, null)
      throw error
    }
    return null
  },
  'chat.prepare': ({ chatId, cwd, provider, model }) => { void hub.prepare(chatId, provider, model, cwd); return null },
  'usage.read': ({ provider, force }) => hub.usage(provider, force),
  'models.list': ({ provider }) => hub.models(provider),
  'orchestrator.list': () => orchestration?.list() ?? [],
  'journal.report': ({ message, stack }) => {
    journal.add('renderer', 'error', 'crash', oneLine(String(message), 300), { stack: String(stack ?? '').split('\n').slice(0, 6).join('\n') })
    return null
  },
  'library.list': () => library.list(),
  'library.preview': ({ id }) => library.preview(id),
  'library.view': ({ id }) => library.view(id),
  'library.add': ({ path, chatId }) => library.add(path, 'opened', chatId),
  'library.remove': ({ id }: { id: string }) => { library.remove(id); return null },
  'toolLedger.loadPanel': () => loadToolTelemetryPanel(ledger, toolRegistry.list(), dataDir),
  'toolSettings.get': () => toolSettings.current(),
  'toolSettings.set': ({ scope, changes }) => {
    if (scope !== 'all' && !PROVIDERS.some((provider) => provider.id === scope)) throw new Error(`Unknown scope "${scope}". Use "all" or a provider.`)
    return toolSettings.set(scope, changes)
  },
  'claudeKey.status': () => ({ configured: claudeKey.get() !== null }),
  'claudeKey.reveal': () => {
    const apiKey = claudeKey.get()
    if (!apiKey) throw new Error('No Claude API key is saved to reveal.')
    return { apiKey }
  },
  'claudeKey.set': ({ apiKey }) => {
    if (hub.runningCount('claude')) throw new Error('Finish the current Claude turn before changing its credentials.')
    claudeKey.set(apiKey)
    hub.resetProvider('claude')
    if (adapters.claude instanceof ClaudeAdapter) adapters.claude.resetAuthentication()
    return { configured: true }
  },
  'claudeKey.remove': () => {
    if (hub.runningCount('claude')) throw new Error('Finish the current Claude turn before changing its credentials.')
    providerAccess.forgetKey('claude')
    claudeKey.remove()
    hub.resetProvider('claude')
    if (adapters.claude instanceof ClaudeAdapter) adapters.claude.resetAuthentication()
    return { configured: false }
  },
  'openaiKey.status': () => ({ configured: openaiKey.get() !== null }),
  'openaiKey.reveal': () => {
    const apiKey = openaiKey.get()
    if (!apiKey) throw new Error('No OpenAI API key is saved to reveal.')
    return { apiKey }
  },
  'openaiKey.set': ({ apiKey }) => {
    if (hub.runningCount('codex')) throw new Error('Finish the current Codex turn before changing its credentials.')
    openaiKey.set(apiKey)
    hub.resetProvider('codex')
    if (adapters.codex instanceof CodexAdapter) adapters.codex.resetAuthentication()
    return { configured: true }
  },
  'openaiKey.remove': () => {
    if (hub.runningCount('codex')) throw new Error('Finish the current Codex turn before changing its credentials.')
    providerAccess.forgetKey('codex')
    openaiKey.remove()
    hub.resetProvider('codex')
    if (adapters.codex instanceof CodexAdapter) adapters.codex.resetAuthentication()
    return { configured: false }
  },
  'providerAccess.status': () => providerAccess.status(),
  'providerAccess.set': ({ provider, mode }) => {
    if (hub.runningCount(provider)) throw new Error(`Finish the current ${provider === 'codex' ? 'Codex' : 'Claude'} turn before changing its billing.`)
    providerAccess.set(provider, mode)
    hub.resetProvider(provider)
    if (provider === 'claude' && adapters.claude instanceof ClaudeAdapter) adapters.claude.resetAuthentication()
    if (provider === 'codex' && adapters.codex instanceof CodexAdapter) adapters.codex.resetAuthentication()
    return providerAccess.status()
  },
  'toolLedger.reset': () => resetToolTelemetry(dataDir, ledger),
  'toolLedger.reportMarkdown': () => formatToolTelemetryMarkdown(loadToolTelemetryPanel(ledger, toolRegistry.list(), dataDir)),
  'toolLedger.callDetail': ({ callId }: { callId: string }) => loadToolLedgerCallDetail(ledger, callId),
  'toolLedger.setReview': (params: {
    callId: string; lifecycle?: ReviewLifecycle; retryCallId?: string | null; linkRetry?: boolean
    causeCode?: string | null; causeNote?: string | null; proposedFix?: string | null
  }) => {
    if (!ledger) throw new Error('Tool-call ledger is unavailable.')
    const review = setToolLedgerReview(ledger, params)
    return { path: ledger.path, review }
  }
}

const control = new ControlChannel(join(dataDir, 'control-channel.json'), {
  phone: (method, params) => method === 'status' ? phone.status() : method === 'disable' ? phone.disable() : phone.enable(params as import('../shared/types.ts').PhoneConfig),
  chatCreate: async (cwd) => {
    const chat = hub.createChat(cwd)
    emit({ type: 'chat', chat })
    return { id: chat.id, cwd: chat.cwd, title: chat.title }
  },
  chatSend: async (params) => { await handlers['chat.send'](params); return null },
  chatsList: async () => {
    const chats = await handlers['chats.list']({})
    return chats.map((chat) => ({ id: chat.id, title: chat.title, cwd: chat.cwd }))
  },
  uiMap: (op) => askBrowser(op, 30_000),
  uiShot: async () => {
    const shot = await askBrowser({ op: 'uiSnapshot' }, 30_000) as UiSnapshot
    return { capture: shot.capture, images: shot.images.map(({ label, path }) => ({ label, path })), warnings: shot.warnings }
  },
  uiSnapshot: async () => askBrowser({ op: 'uiSnapshot' }, 30_000) as Promise<UiSnapshot>,
  browser: (op) => browserRequest(op, 120_000),
  browserJobs: async (action, params) => action === 'start' ? browserJobs.start(params.plan) : action === 'cancel' ? browserJobs.cancel(String(params.id)) : browserJobs.status(String(params.id))
})
await control.start()

async function handleRequest(message: HostRequestMessage): Promise<void> {
  try {
    const handler = handlers[message.method] as ((params: unknown) => unknown) | undefined
    if (!handler) throw new Error(`Unknown request: ${message.method}`)
    post({ kind: 'response', id: message.id, ok: true, result: await handler(message.params) })
  } catch (error) {
    post({ kind: 'response', id: message.id, ok: false, error: messageOf(error) })
  }
}

function attachRenderer(port: Port): void {
  rendererPort?.close?.()
  rendererPort = port
  port.on('message', (event) => {
    const message = event.data as HostRequestMessage
    if (message?.kind === 'request') void handleRequest(message)
  })
  port.start?.()
}

let exiting = false
async function shutdown(): Promise<void> {
  if (exiting) return
  exiting = true
  phone.shutdown()
  orchestration?.shutdown()
  await trash.flush()
  await fills.shutdown()
  await images.shutdown()
  await Promise.race([hub.shutdown(), new Promise((resolve) => setTimeout(resolve, 1_500))])
  stopAllProcessGroups()
  tools.stop()
  control.stop()
  ledger?.close()
  store.close()
  process.exit(0)
}

parentPort?.on('message', (event) => {
  const message = event.data as { type?: string }
  if (message?.type === 'browserReply') onBrowserReply(message as BrowserAgentReply)
  else if (message?.type === 'fillStart' || message?.type === 'fillStop') {
    void fills.handle(message as MainToHostFill).catch((error) => journal.add('host', 'warn', 'fill', messageOf(error)))
  }
  else if (message?.type === 'connect' && event.ports[0]) attachRenderer(event.ports[0])
  else if (message?.type === 'shutdown') void shutdown()
})
phone.start()

process.on('SIGTERM', () => { void shutdown() })
process.on('SIGINT', () => { void shutdown() })
// A provider child must never outlive the host, whatever took the host down.
process.on('exit', () => stopAllProcessGroups())
process.on('uncaughtException', (error) => {
  console.error('[host] uncaught:', error)
  journal.add('host', 'error', 'crash', `Uncaught exception: ${messageOf(error)}`, { stack: error.stack?.split('\n').slice(0, 6).join('\n') })
})
process.on('unhandledRejection', (error) => {
  console.error('[host] unhandled rejection:', error)
  journal.add('host', 'error', 'crash', `Unhandled rejection: ${messageOf(error)}`, { stack: error instanceof Error ? error.stack?.split('\n').slice(0, 6).join('\n') : undefined })
})
