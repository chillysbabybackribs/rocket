import type { Chat, Item, ModelInfo, ProviderId, Turn, UsageSnapshot } from '../shared/types.ts'
import { PROVIDERS, providerLabel } from '../shared/types.ts'
import { preferredModels, workerUsageBlocked, WORKER_PREFERENCES } from '../shared/orchestrate.ts'
import { messageOf, oneLine } from './json.ts'

// Orchestrate mode (README.md, Orchestrate mode). A message sent with Orchestrate on is an
// ordinary turn by the model the user picked, told ahead of the message that it orchestrates.
// Through the `delegate` tool it hands assignments to workers: each is a turn in a hidden chat of
// its own (the chat's `parentId` keeps it out of the history), by a model chosen per assignment,
// the preferred cheap ones first. The orchestrator collects their final messages, checks them and
// answers. Everything ends with that turn: there are no later rounds, unlike orchestrator.ts.

type WorkerItem = Extract<Item, { type: 'worker' }>

export type DelegationHub = {
  createChat(cwd: string, title: string, parentId: string | null): Chat
  send(chatId: string, provider: ProviderId, model: string | null, text: string): string
  stop(chatId: string): Promise<void>
  turnItems(chatId: string, turnId: string): Item[]
  working(): Array<{ chatId: string; provider: ProviderId }>
  addItem(chatId: string, make: (turnId: string) => Item): string | null
  updateItem(chatId: string, item: Item): void
  models(provider: ProviderId): Promise<ModelInfo[]>
  usage(provider: ProviderId): Promise<UsageSnapshot>
}

export type Assignment = { brief: string; provider?: ProviderId; model?: string; reason?: string }

type Worker = { item: WorkerItem; workerTurnId: string | null; report: string; collected: boolean }
type Run = { chatId: string; turnId: string; provider: ProviderId; cwd: string; workers: Worker[] }

export type WorkerOutcome = 'kept' | 'redone' | 'unused'

/** One worker's row for the journal when its orchestrating turn ends. */
export type OrchestrateWorkerRecord = {
  orchestratorChatId: string
  orchestratorTurnId: string
  workerId: string
  workerChatId: string
  provider: ProviderId
  model: string
  modelLabel: string
  brief: string
  status: WorkerItem['status']
  outcome: WorkerOutcome | null
  outcomeNote: string | null
  edited: string[]
  startedAt: number
  endedAt: number | null
}

/** Most of a worker's final message the orchestrator is given back; the rest is in the worker's chat. */
const REPORT_CHARS = 16_000
const COLLECT_MAX_S = 25

export class Delegation {
  /** Orchestrating chat → its turn in flight. */
  private readonly runs = new Map<string, Run>()
  /** Worker chat → its card, kept until the worker's turn ends even if the orchestrator's ended first. */
  private readonly workers = new Map<string, { chatId: string; worker: Worker }>()
  private readonly listeners = new Set<() => void>()

  constructor(
    private readonly hub: DelegationHub,
    private readonly chat: (chatId: string) => Chat | null,
    private readonly now: () => number = Date.now,
    private readonly onOrchestratorEnded: ((records: OrchestrateWorkerRecord[]) => void) | null = null
  ) {}

  /** An orchestrating turn is starting: what it is told ahead of the user's message. */
  async begin(chatId: string, turnId: string, provider: ProviderId): Promise<string> {
    const chat = this.chat(chatId)
    if (!chat) return ''
    this.runs.set(chatId, { chatId, turnId, provider, cwd: chat.cwd, workers: [] })
    return orchestrateBlock(await this.offer(provider))
  }

  /** The rules ahead of a worker's assignment, while that assignment is its chat's turn; null for any other chat or turn. */
  workerContext(chatId: string): string | null {
    const owned = this.workers.get(chatId)
    return owned && owned.worker.item.status === 'running' ? WORKER_RULES : null
  }

  /** Whether the chat's turn in flight is orchestrating. */
  orchestrating(chatId: string): boolean {
    return this.runs.has(chatId)
  }

  /** Each provider's preferred workers, other models and usage, read live. */
  private async offer(orchestrator: ProviderId): Promise<ProviderOffer[]> {
    return await Promise.all(PROVIDERS.map(async ({ id }) => {
      const [models, usage] = await Promise.all([
        this.hub.models(id).catch(() => [] as ModelInfo[]),
        this.hub.usage(id).catch(() => null)
      ])
      const preferred = preferredModels(id, models)
      return { provider: id, models, preferred, usage, blocked: this.blocked(id, orchestrator, usage, null, preferred) }
    }))
  }

  /** Why a provider cannot take a worker right now, or null. */
  private blocked(
    provider: ProviderId,
    orchestrator: ProviderId,
    usage?: UsageSnapshot | null,
    model: ModelInfo | null = null,
    preferred: readonly ModelInfo[] = []
  ): string | null {
    // Antigravity's tool connection is shared by all its chats; a second one running makes calls ambiguous.
    if (provider === 'antigravity' && (orchestrator === 'antigravity' || this.hub.working().some((turn) => turn.provider === 'antigravity'))) {
      return 'Antigravity is already answering another chat, and its tools cannot tell two chats apart.'
    }
    const full = workerUsageBlocked(provider, usage, model, preferred)
    if (full) return `${providerLabel(provider)} is at its ${full.label} usage limit${full.resetsAt ? ` until ${new Date(full.resetsAt).toISOString()}` : ''}.`
    return null
  }

  /** Start workers on assignments. Each is started or refused on its own; the result says which. */
  async start(chatId: string, assignments: Assignment[]): Promise<Array<{ worker: string; provider: ProviderId; model: string } | { brief: string; error: string }>> {
    const run = this.runs.get(chatId)
    if (!run) throw new Error('Delegation is only available in a message the user sent with Orchestrate on.')
    if (!assignments.length) throw new Error('Give at least one assignment with a brief.')
    const results: Array<{ worker: string; provider: ProviderId; model: string } | { brief: string; error: string }> = []
    for (const assignment of assignments) {
      try {
        const worker = await this.startOne(run, assignment)
        results.push({ worker: worker.item.id, provider: worker.item.provider, model: worker.item.model })
      } catch (error) {
        results.push({ brief: oneLine(assignment.brief, 80), error: messageOf(error) })
      }
    }
    return results
  }

  private async startOne(run: Run, assignment: Assignment): Promise<Worker> {
    const brief = assignment.brief.trim()
    if (!brief) throw new Error('Give the worker a brief: the objective, what to read, what to return and where to stop.')
    const reason = assignment.reason?.trim() || null
    const busy = (provider: ProviderId): boolean => run.workers.some((worker) => worker.item.provider === provider && worker.item.status === 'running')
    let provider = assignment.provider
    if (!provider) {
      // The first preferred provider that is free and offers its preferred model.
      for (const preference of WORKER_PREFERENCES) {
        if (busy(preference.provider)) continue
        const [models, usage] = await Promise.all([this.hub.models(preference.provider).catch(() => []), this.hub.usage(preference.provider).catch(() => null)])
        const pick = preferredModels(preference.provider, models)
        if (this.blocked(preference.provider, run.provider, usage, null, pick)) continue
        if (pick.length) { provider = preference.provider; break }
      }
      if (!provider) throw new Error('Every preferred worker is busy or unavailable. Collect a finished worker first, or name a provider and give a reason.')
    }
    if (busy(provider)) throw new Error(`${providerLabel(provider)} already has a worker running for this message. Collect it first, or choose another provider.`)
    const [models, usage] = await Promise.all([this.hub.models(provider).catch(() => [] as ModelInfo[]), this.hub.usage(provider).catch(() => null)])
    const preferred = preferredModels(provider, models)
    let model: ModelInfo | null = preferred[0] ?? null
    if (assignment.model?.trim()) {
      const wanted = assignment.model.trim().toLowerCase()
      const pool = provider === 'antigravity' ? [...preferred, ...models] : models
      model = pool.find((each) => each.id.toLowerCase() === wanted) ?? pool.find((each) => each.label.toLowerCase() === wanted) ?? null
      if (!model) throw new Error(`${providerLabel(provider)} does not offer "${assignment.model}". It offers: ${models.slice(0, 20).map((each) => each.id).join(', ') || 'no models it could list'}.`)
    }
    const kept = model !== null && preferred.some((each) => each.id === model!.id)
    if (!kept && !reason) throw new Error(`${model ? model.label : `${providerLabel(provider)}'s default model`} is not a preferred worker. Give a reason for choosing it, or leave the model out to use the preferred one.`)
    const why = this.blocked(provider, run.provider, usage, model, preferred)
    if (why) throw new Error(`${why} Choose another provider.`)

    const chat = this.hub.createChat(run.cwd, `Worker: ${oneLine(brief, 60)}`, run.chatId)
    const item: WorkerItem = {
      type: 'worker', id: `${run.turnId}:worker:${run.workers.length + 1}`, turnId: run.turnId, chatId: chat.id,
      provider, model: model?.id ?? 'default', modelLabel: model?.label ?? 'Default model', brief,
      reason: kept ? null : reason, status: 'running', error: null, edited: [], outcome: null, outcomeNote: null,
      startedAt: this.now(), endedAt: null
    }
    const worker: Worker = { item, workerTurnId: null, report: '', collected: false }
    run.workers.push(worker)
    this.workers.set(chat.id, { chatId: run.chatId, worker })
    this.hub.addItem(run.chatId, () => item)
    try {
      worker.workerTurnId = this.hub.send(chat.id, provider, model?.id ?? null, brief)
    } catch (error) {
      this.settle(run.chatId, worker, { status: 'failed', error: messageOf(error) })
    }
    return worker
  }

  /**
   * Wait up to `seconds` (at most 25, so no CLI's tool-call timeout is reached) for a worker to
   * finish, then return every finished worker not returned before, and the ones still running.
   */
  async collect(chatId: string, seconds = 20): Promise<{ finished: unknown[]; running: unknown[] }> {
    const run = this.runs.get(chatId)
    if (!run) throw new Error('Delegation is only available in a message the user sent with Orchestrate on.')
    const ready = (): boolean => run.workers.some((worker) => worker.item.status !== 'running' && !worker.collected) || !run.workers.some((worker) => worker.item.status === 'running')
    if (!ready()) {
      await new Promise<void>((resolve) => {
        const done = (): void => { clearTimeout(timer); this.listeners.delete(check); resolve() }
        const check = (): void => { if (ready() || !this.runs.has(chatId)) done() }
        const timer = setTimeout(done, Math.min(COLLECT_MAX_S, Math.max(1, seconds)) * 1000)
        this.listeners.add(check)
      })
    }
    const finished = run.workers.filter((worker) => worker.item.status !== 'running' && !worker.collected)
    for (const worker of finished) worker.collected = true
    return {
      finished: finished.map(({ item, report }) => ({
        worker: item.id, provider: item.provider, model: item.model, status: item.status, error: item.error, edited: item.edited,
        seconds: Math.round(((item.endedAt ?? this.now()) - item.startedAt) / 1000), report
      })),
      running: run.workers.filter((worker) => worker.item.status === 'running').map(({ item }) => ({
        worker: item.id, provider: item.provider, model: item.model, seconds: Math.round((this.now() - item.startedAt) / 1000)
      }))
    }
  }

  /** Record whether the orchestrator kept, redid or ignored a worker's report. */
  review(chatId: string, workerId: string, outcome: WorkerOutcome, note?: string): { worker: string; outcome: WorkerOutcome; note: string | null } {
    const run = this.runs.get(chatId)
    if (!run) throw new Error('Delegation is only available in a message the user sent with Orchestrate on.')
    const worker = run.workers.find((entry) => entry.item.id === workerId)
    if (!worker) throw new Error('No worker has that id in this message.')
    const outcomeNote = note?.trim() || null
    this.settle(chatId, worker, { outcome, outcomeNote })
    return { worker: workerId, outcome, note: outcomeNote }
  }

  /** Stop one worker, or all of this message's workers. */
  async stop(chatId: string, workerId?: string): Promise<number> {
    const run = this.runs.get(chatId)
    if (!run) return 0
    const chosen = run.workers.filter((worker) => worker.item.status === 'running' && (!workerId || worker.item.id === workerId))
    if (workerId && !chosen.length) throw new Error('No running worker has that id in this message.')
    await Promise.all(chosen.map((worker) => this.hub.stop(worker.item.chatId)))
    return chosen.length
  }

  /** A turn ended: a worker's settles its card; the orchestrator's stops whatever it left running. */
  turnEnded(turn: Turn): void {
    const owned = this.workers.get(turn.chatId)
    if (owned && owned.worker.workerTurnId === turn.id) {
      const items = this.hub.turnItems(turn.chatId, turn.id)
      const reply = items.findLast((item) => item.type === 'assistant' && item.text.trim())
      const text = reply?.type === 'assistant' ? reply.text.trim() : ''
      owned.worker.report = text.length > REPORT_CHARS ? `${text.slice(0, REPORT_CHARS)}\n\n[Cut at ${REPORT_CHARS} characters; the rest is in the worker's chat.]` : text
      const edited = [...new Set(items.flatMap((item) => (item.type === 'tool' && item.kind === 'edit' && item.status !== 'failed' ? [item.label] : [])))]
      const status = turn.status === 'completed' ? 'done' : turn.status === 'interrupted' ? 'stopped' : 'failed'
      this.settle(owned.chatId, owned.worker, { status, error: turn.status === 'failed' ? turn.error ?? 'The worker\'s turn failed.' : null, edited })
      if (status === 'done' && !text) owned.worker.report = '[The worker finished without a final message.]'
      this.workers.delete(turn.chatId)
    }
    const run = this.runs.get(turn.chatId)
    if (run && run.turnId === turn.id && turn.status !== 'running') {
      if (run.workers.length) {
        this.onOrchestratorEnded?.(run.workers.map(({ item }) => ({
          orchestratorChatId: run.chatId, orchestratorTurnId: run.turnId, workerId: item.id, workerChatId: item.chatId,
          provider: item.provider, model: item.model, modelLabel: item.modelLabel, brief: item.brief, status: item.status,
          outcome: item.outcome, outcomeNote: item.outcomeNote, edited: item.edited, startedAt: item.startedAt, endedAt: item.endedAt
        })))
      }
      this.runs.delete(turn.chatId)
      // A worker never outlives the message that started it.
      for (const worker of run.workers) if (worker.item.status === 'running') void this.hub.stop(worker.item.chatId).catch(() => {})
    }
    for (const listener of [...this.listeners]) listener()
  }

  private settle(chatId: string, worker: Worker, change: Partial<WorkerItem>): void {
    const ended = change.status !== undefined || change.error !== undefined || change.edited !== undefined
    worker.item = { ...worker.item, ...change, ...(ended ? { endedAt: this.now() } : {}) }
    this.hub.updateItem(chatId, worker.item)
  }
}

type ProviderOffer = { provider: ProviderId; models: ModelInfo[]; preferred: ModelInfo[]; usage: UsageSnapshot | null; blocked: string | null }

function usageLine(usage: UsageSnapshot | null): string {
  if (!usage?.windows.length) return 'usage unknown'
  return usage.windows.map((window) => `${window.label} ${Math.round(window.percent)}% used`).join(', ')
}

/** What an orchestrating turn is told ahead of the user's message. */
export function orchestrateBlock(offers: ProviderOffer[]): string {
  const preferred = WORKER_PREFERENCES.map((preference) => {
    const offer = offers.find((each) => each.provider === preference.provider)
    if (!offer?.preferred.length) return `- ${preference.provider}: ${preference.name} is not in its live model list, so skip it.`
    const [first, ...higher] = offer.preferred
    const models = `${first!.id} (${first!.label}, the default)${higher.length ? `; ${higher.map((model) => `${model.id} (${model.label})`).join(', ')} only when the assignment needs more reasoning` : ''}`
    const scarce = preference.provider === 'claude' ? ' Uses the user\'s Claude usage, which is scarce: prefer the others when they fit.' : ''
    return `- ${preference.provider}: ${models}. ${usageLine(offer.usage)}.${offer.blocked ? ` Unavailable: ${offer.blocked}` : ''}${scarce}`
  })
  const others = offers.map((offer) => {
    const rest = offer.models.filter((model) => !offer.preferred.some((each) => each.id === model.id))
    if (!rest.length) return null
    const ids = rest.slice(0, 12).map((model) => model.id).join(', ')
    return `- ${offer.provider}: ${ids}${rest.length > 12 ? `, and ${rest.length - 12} more` : ''}. ${usageLine(offer.usage)}.${offer.blocked ? ` Unavailable: ${offer.blocked}` : ''}`
  }).filter(Boolean)
  return [
    '<orchestrate>',
    'The user sent this message with Orchestrate on, so you are the orchestrator. Plan the work, hand focused assignments to cheaper worker models with the delegate tool, check what they return, and write the answer yourself. This turn ends with your answer; there are no later rounds.',
    'Workers to use first, one per provider at a time:',
    ...preferred,
    'Other models, only when an assignment needs one (give the reason):',
    ...(others.length ? others : ['- none listed']),
    'How to delegate:',
    '- Delegate what a short brief can fully describe: reading and summarising files, searching, research, running tests, clear edits. Keep judgement, design choices and the final review yourself. Answer a simple question directly, with no workers.',
    '- Each brief stands alone. Workers see the folder but not this chat. Give the objective, the files or sources, what to return, and where to stop.',
    '- Workers that edit get separate files. Work that depends on other work waits: collect the first result before starting what needs it.',
    '- delegate start returns at once; delegate collect waits up to 25 seconds for results. Call it again while workers run.',
    '- Check what comes back before relying on it: read the diff or the cited source. A finished worker is not proof its work is right. Redo or fix what is wrong.',
    '- Before your final answer, call delegate review for each worker you started: outcome kept (you used its work), redone (you redid it or sent another worker), or unused (you did not need what it returned). A short note is optional.',
    '- End with the answer and one line per worker: what it did and whether you kept its work.',
    '</orchestrate>'
  ].join('\n')
}

/**
 * Ahead of a worker's assignment, like the app's other context, so its chat shows the brief as
 * the message it was given.
 */
export const WORKER_RULES = [
  '<rocket-worker>',
  'You are a worker for another model that is orchestrating the user\'s request in Rocket. The message below is your assignment. Do only that, then end your turn. Your final message is your report, and it is all the orchestrator reads: what you did, what you found (with file:line or the URLs you opened), what you changed, and what is still uncertain.',
  'Do not hand work to other models, do not ask the user questions, and do not restart or close Rocket. Touch only the files the assignment allows.',
  '</rocket-worker>'
].join('\n')
