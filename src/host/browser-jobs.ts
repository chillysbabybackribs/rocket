import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { BrowserJobResources, browserResource, usesBrowserTab } from './browser-job-resources.ts'
import { fanOut } from './tools/browser.ts'
import {
  captureNetworkDelta, captureOptions, completedRequestIds, listRequests, navigationHeavyOp, tabForCapture, waitForNetworkQuiet, withNetworkArtifact
} from './browser-job-network.ts'
import type { NetworkCaptureOptions } from '../shared/browser-jobs.ts'
import { extractHtml } from './tools/research.ts'
import type { AgentTab, BrowserAgentOp } from '../shared/types.ts'
import type { CollectionJob, CollectionPlan } from '../shared/browser-jobs.ts'

const networkCaptureSchema = z.object({
  quietMs: z.number().int().min(0).max(5_000).default(500),
  maxWaitMs: z.number().int().min(100).max(30_000).default(8_000),
  includeStatic: z.boolean().default(false)
}).default({ quietMs: 500, maxWaitMs: 8_000, includeStatic: false })

const planSchema = z.object({
  cleanupTabs: z.boolean().default(true),
  concurrency: z.number().int().min(1).max(16).default(4),
  networkCapture: networkCaptureSchema,
  steps: z.array(z.object({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
    after: z.array(z.string()).default([]),
    operation: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('http'), url: z.url().refine(url => /^https?:/.test(url)), headers: z.record(z.string(), z.string()).optional() }),
      z.object({ kind: z.literal('browser'), op: z.record(z.string(), z.unknown()).refine(op => typeof op.op === 'string' && !/^ui|^(rest|forget)$/.test(op.op), 'Give a browser operation.') }),
      z.object({
        kind: z.literal('reads'),
        urls: z.array(z.url().refine(url => /^https?:/.test(url))).min(1).max(50),
        concurrency: z.number().int().min(1).max(16).default(4),
        focus: z.enum(['all', 'text', 'elements', 'network', 'a11y']).default('all'),
        max: z.number().int().min(100).max(200_000).optional()
      })
    ])
  })).min(1).max(500)
})

/** Jobs own artifacts, dependency bindings and temporary background tabs. */
export class BrowserJobs {
  private jobs = new Map<string, { job: CollectionJob; abort: AbortController }>()

  constructor(
    private root: string,
    private browser: (op: BrowserAgentOp) => Promise<unknown>,
    private resources: BrowserJobResources
  ) {}

  async start(input: unknown): Promise<CollectionJob> {
    const plan = planSchema.parse(input)
    for (const step of plan.steps) {
      const references = collectReferences(step.operation)
      step.after = [...new Set([...step.after, ...references])]
    }
    const ids = new Set(plan.steps.map(step => step.id))
    if (ids.size !== plan.steps.length) throw new Error('Step IDs must be unique.')
    const visited = new Set<string>()
    while (visited.size < ids.size) {
      const ready = plan.steps.filter(step => !visited.has(step.id) && step.after.every(id => visited.has(id)))
      if (!ready.length) throw new Error('Dependencies contain a cycle or an unknown step.')
      ready.forEach(step => visited.add(step.id))
    }
    const id = randomUUID()
    const directory = join(this.root, id)
    await mkdir(directory, { recursive: true })
    const job: CollectionJob = { id, directory, manifest: join(directory, 'manifest.json'), status: 'running', steps: plan.steps.map(step => ({ id: step.id, status: 'pending' })) }
    const abort = new AbortController()
    this.jobs.set(id, { job, abort })
    await writeFile(join(directory, 'plan.json'), JSON.stringify(plan, null, 2))
    await this.save(job)
    void this.run(job, plan, abort.signal).catch(async error => {
      for (const step of job.steps) if (step.status === 'pending' || step.status === 'running') { step.status = 'failed'; step.error = String(error) }
      job.status = abort.signal.aborted ? 'cancelled' : 'completed'
      await this.save(job).catch(() => {})
    })
    return structuredClone(job)
  }

  status(id: string): CollectionJob { return structuredClone(this.get(id).job) }
  cancel(id: string): CollectionJob {
    const entry = this.get(id)
    entry.abort.abort()
    return structuredClone(entry.job)
  }
  private get(id: string) {
    const entry = this.jobs.get(id)
    if (!entry) throw new Error('Unknown job. Completed manifests remain on disk after a host restart.')
    return entry
  }
  private async save(job: CollectionJob): Promise<void> {
    const temp = `${job.manifest}.tmp`
    await writeFile(temp, JSON.stringify(job, null, 2))
    await rename(temp, job.manifest)
  }
  private async run(job: CollectionJob, plan: CollectionPlan, signal: AbortSignal): Promise<void> {
    const running = new Map<string, Promise<void>>()
    const ownedTabs = new Set<string>()
    const workTabs = new Map<string, string>()
    try {
    while (job.steps.some(step => step.status === 'pending' || step.status === 'running')) {
      for (const step of plan.steps) {
        const result = job.steps.find(row => row.id === step.id)!
        if (result.status !== 'pending') continue
        const dependencies = (step.after ?? []).map(id => job.steps.find(row => row.id === id)!)
        if (signal.aborted || dependencies.some(dep => dep.status === 'failed' || dep.status === 'skipped')) {
          result.status = 'skipped'; result.error = signal.aborted ? 'Job cancelled.' : 'Dependency did not succeed.'
          continue
        }
        if (running.size >= (plan.concurrency ?? 4) || dependencies.some(dep => dep.status !== 'succeeded')) continue
        result.status = 'running'; result.startedAt = new Date().toISOString()
        const work = (async () => {
          try {
            const operation = await resolveBindings(step.operation, async id => {
              const source = job.steps.find(row => row.id === id)
              if (!source?.artifact || source.status !== 'succeeded') throw new Error(`No successful output for ${id}.`)
              return JSON.parse(await readFile(source.artifact, 'utf8')) as unknown
            }) as typeof step.operation
            const value = operation.kind === 'http'
              ? await this.http(operation.url, operation.headers, signal)
              : operation.kind === 'reads'
                ? await this.readBatch(operation.urls, operation.concurrency ?? 4, operation.focus ?? 'all', operation.max ?? null, signal, job)
                : await this.browserStep(operation.op, step.id, job.directory, signal, plan.networkCapture ?? {}, ownedTabs, workTabs)
            // Save all results before interpreting operation-level failure.
            result.artifact = join(job.directory, `${step.id}.json`)
            if (value && typeof value === 'object' && 'base64' in value && typeof value.base64 === 'string') {
              const binary = value as { base64: string; mimeType?: string }
              const file = join(job.directory, `${step.id}.${binary.mimeType === 'image/png' ? 'png' : binary.mimeType === 'image/jpeg' ? 'jpg' : binary.mimeType?.includes('html') ? 'html' : binary.mimeType?.includes('json') ? 'json-body' : binary.mimeType?.startsWith('text/') ? 'txt' : binary.mimeType === 'application/pdf' ? 'pdf' : 'bin'}`)
              await writeFile(file, Buffer.from(binary.base64, 'base64'))
              const { base64: _data, ...metadata } = value
              let extracted: string | undefined
              let extractionError: string | undefined
              if (step.operation.kind === 'http' && binary.mimeType?.includes('html')) {
                try {
                  const text = extractHtml(Buffer.from(binary.base64, 'base64').toString('utf8'), step.operation.url)
                  extracted = join(job.directory, `${step.id}.txt`)
                  await writeFile(extracted, text)
                } catch (error) { extractionError = String(error) }
              }
              await writeFile(result.artifact, JSON.stringify({ ...metadata, file, extracted, extractionError }, null, 2))
            } else {
              const payload = operation.kind === 'browser' ? value : (value ?? null)
              await writeFile(result.artifact, JSON.stringify(payload, null, 2))
            }
            if (value && typeof value === 'object' && 'problem' in value && value.problem) throw new Error(String(value.problem))
            if (step.operation.kind === 'http' && (value as { status: number }).status >= 400) throw new Error(`HTTP ${(value as { status: number }).status}; response saved.`)
            result.status = 'succeeded'
          } catch (error) { result.status = 'failed'; result.error = error instanceof Error ? error.message : String(error) }
          finally { result.finishedAt = new Date().toISOString(); running.delete(step.id) }
        })()
        running.set(step.id, work)
      }
      await this.save(job)
      if (running.size) await Promise.race(running.values())
    }
    } finally {
      await Promise.allSettled(running.values())
      if (plan.cleanupTabs !== false) for (const tab of ownedTabs) {
        await this.cleanupTab(tab, job)
      }
    }
    job.status = signal.aborted ? 'cancelled' : 'completed'
    await this.save(job)
  }
  private async browserStep(
    op: Record<string, unknown>, stepId: string, jobDir: string, signal: AbortSignal, network: NetworkCaptureOptions,
    ownedTabs: Set<string>, workTabs: Map<string, string>
  ): Promise<unknown> {
    const capture = captureOptions(network)
    const key = browserResource(op)
    const run = async () => {
      signal.throwIfAborted()
      const chat = typeof op.chat === 'string' ? op.chat : ''
      if (!op.tab) {
        let tab = workTabs.get(chat)
        const needsTab = usesBrowserTab(op)
        if (!tab && needsTab) {
          if (op.op === 'read' && !op.url) {
            const tabs = await this.browser({ op: 'tabs' }) as AgentTab[]
            tab = tabs.find(entry => entry.active)?.id
          }
          if (!tab) {
            signal.throwIfAborted()
            // Register the background tab before running anything that can fail or be cancelled.
            const opened = await this.browser({ op: 'open', chat: chat || null, url: null, background: true }) as { id: string }
            tab = opened.id
            ownedTabs.add(tab)
            workTabs.set(chat, tab)
          }
        }
        if (tab && (needsTab || op.op === 'close')) op = { ...op, tab }
        if (!tab && op.op === 'close') return null
      }
      const tab = op.op === 'open' ? null : tabForCapture(op, null)
      const beforeDone = tab && op.op !== 'close' ? completedRequestIds(await listRequests(this.browser, tab, signal)) : null
      signal.throwIfAborted()
      const value = await this.browser(op as BrowserAgentOp)
      const captureTab = tab ?? tabForCapture(op.op === 'open' ? { op: 'open' } : op, value)
      if (captureTab && op.op === 'open') {
        if (op.background === true) ownedTabs.add(captureTab)
        else workTabs.set(chat, captureTab)
      }
      if (tab && op.op === 'close') {
        ownedTabs.delete(tab)
        for (const [owner, workTab] of workTabs) if (workTab === tab) workTabs.delete(owner)
        return value
      }
      if (!captureTab || signal.aborted) return value
      if (navigationHeavyOp(op)) await waitForNetworkQuiet(this.browser, captureTab, signal, capture)
      const doneBefore = beforeDone ?? new Set<string>()
      const result = await captureNetworkDelta(this.browser, captureTab, doneBefore, join(jobDir, stepId, 'network'), signal, capture)
      return withNetworkArtifact(value, result)
    }
    return key === null ? run() : this.resources.run(key, run)
  }

  private browserOperation(op: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
    const key = browserResource(op)
    const run = async () => {
      signal.throwIfAborted()
      return this.browser(op as BrowserAgentOp)
    }
    return key === null ? run() : this.resources.run(key, run)
  }

  private async readBatch(
    urls: string[], concurrency: number, focus: 'all' | 'text' | 'elements' | 'network' | 'a11y', max: number | null,
    signal: AbortSignal, job: CollectionJob
  ): Promise<{ sections: Array<{ url: string; text?: string; error?: string }> }> {
    const sections = await fanOut(urls, concurrency, async (url) => {
      let tab: string | undefined
      try {
        const opened = await this.browserOperation({ op: 'open', chat: null, url: null, background: true }, signal) as { id: string }
        tab = opened.id
        const text = String(await this.browserOperation({
          op: 'read', chat: null, tab, url, focus, selector: null, max, query: null
        }, signal))
        return { url, text }
      } catch (error) {
        return { url, error: error instanceof Error ? error.message : String(error) }
      } finally {
        if (tab) await this.cleanupTab(tab, job)
      }
    })
    signal.throwIfAborted()
    return { sections }
  }

  private async cleanupTab(tab: string, job: CollectionJob): Promise<void> {
    try { await this.browserOperation({ op: 'close', tab }, new AbortController().signal) }
    catch (error) { (job.cleanupErrors ??= []).push(`${tab}: ${String(error)}`) }
  }

  private async http(url: string, headers: Record<string, string> | undefined, signal: AbortSignal): Promise<unknown> {
    const response = await fetch(url, { headers, signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) })
    const reader = response.body?.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      if (reader) while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        size += chunk.value.length
        if (size > 25 * 1024 * 1024) throw new Error('Response exceeds 25 MB.')
        chunks.push(chunk.value)
      }
    } finally { await reader?.cancel().catch(() => {}) }
    const bytes = Buffer.concat(chunks)
    return { url: response.url, status: response.status, headers: Object.fromEntries(response.headers), retrievedAt: new Date().toISOString(), mimeType: response.headers.get('content-type') ?? 'application/octet-stream', base64: bytes.toString('base64'), bytes: size }
  }
}

/** A binding is {$ref: "step-id", path: ["id"]}; references also establish dependencies. */
function collectReferences(value: unknown): string[] {
  if (!value || typeof value !== 'object') return []
  if ('$ref' in value) {
    const binding = z.object({ $ref: z.string(), path: z.array(z.union([z.string(), z.number().int().nonnegative()])).default([]) }).strict().parse(value)
    return [binding.$ref]
  }
  return Object.values(value).flatMap(collectReferences)
}
async function resolveBindings(value: unknown, output: (id: string) => Promise<unknown>): Promise<unknown> {
  if (!value || typeof value !== 'object') return value
  if ('$ref' in value) {
    const binding = value as { $ref: string; path?: Array<string | number> }
    let selected = await output(binding.$ref)
    for (const key of binding.path ?? []) {
      if (!selected || typeof selected !== 'object' || !Object.hasOwn(selected, key)) throw new Error(`Missing output path ${binding.$ref}.${(binding.path ?? []).join('.')}.`)
      selected = (selected as Record<string, unknown>)[key]
    }
    return selected
  }
  if (Array.isArray(value)) return Promise.all(value.map(item => resolveBindings(item, output)))
  return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, item]) => [key, await resolveBindings(item, output)])))
}
