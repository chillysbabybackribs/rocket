import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { CollectionJob } from '../../src/shared/browser-jobs.ts'
import type { AgentTab } from '../../src/shared/types.ts'
import { test, expect, section } from './app'

test('collection jobs clean up implicit work tabs and preserve existing tabs', async ({ rocket }) => {
  const channel = JSON.parse(await readFile(join(rocket.profile, 'control-channel.json'), 'utf8'))
  async function control<T>(method: string, params: Record<string, unknown>): Promise<T> {
    const response = await fetch(`http://127.0.0.1:${channel.port}/control/${channel.secret}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method, params })
    })
    const body = await response.json()
    if (!body.ok) throw new Error(body.error)
    return body.result
  }
  const tabs = () => control<AgentTab[]>('browser.op', { op: { op: 'tabs' } })
  const step = (id: string, op: Record<string, unknown>, after: string[] = []) => ({
    id, after, operation: { kind: 'browser', op }
  })
  async function run(steps: ReturnType<typeof step>[], cleanupTabs = true) {
    const started = await control<CollectionJob>('browser.jobs.start', {
      plan: { steps, cleanupTabs, networkCapture: { quietMs: 0, maxWaitMs: 500 } }
    })
    const status = () => control<CollectionJob>('browser.jobs.status', { id: started.id })
    await expect.poll(async () => (await status()).status).toBe('completed')
    return status()
  }

  await (await section(rocket.page, 'Browser')).click()
  const before = await tabs()
  const active = before.find(tab => tab.active)!
  const url = rocket.origin + '/spa'
  const done = await run([
    step('nav', { op: 'goto', url }),
    step('same', { op: 'info' }, ['nav']),
    step('existing', { op: 'info', tab: active.id })
  ])
  expect(done.cleanupErrors).toBeUndefined()
  expect(done.steps.map(result => result.status)).toEqual(['succeeded', 'succeeded', 'succeeded'])
  const nav = JSON.parse(await readFile(done.steps[0]!.artifact!, 'utf8'))
  const same = JSON.parse(await readFile(done.steps[1]!.artifact!, 'utf8'))
  expect(nav.url).toBe(url)
  expect(same.id).toBe(nav.id)
  expect(nav.id).not.toBe(active.id)
  expect((await tabs()).map(tab => tab.id)).toEqual(before.map(tab => tab.id))
  expect((await tabs()).find(tab => tab.active)?.id).toBe(active.id)

  const retained = await run([step('nav', { op: 'goto', url })], false)
  expect(retained.steps[0]!.status).toBe('succeeded')
  const kept = (await tabs()).find(tab => tab.url === url)!
  expect(kept.id).not.toBe(nav.id)
  await control('browser.op', { op: { op: 'close', tab: kept.id } })
  await rocket.capture('collection-tabs-cleaned-up')
})
