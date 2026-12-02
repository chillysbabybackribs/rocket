import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrowserJobResources } from './browser-job-resources.ts'
import { BrowserJobs } from './browser-jobs.ts'

const locks = () => new BrowserJobResources()

async function finished(jobs: BrowserJobs, id: string) {
  for (let i = 0; i < 500; i++) {
    const job = jobs.status(id)
    if (job.status !== 'running') return job
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error('Job did not finish.')
}

test('every intermediate result is saved, failures skip dependents, independent work survives', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'collection-'))
  try {
    let active = 0, peak = 0
    const jobs = new BrowserJobs(dir, async op => {
      if (op.op === 'open') return { id: 'work-tab' }
      if (op.op === 'close') return null
      active++; peak = Math.max(peak, active)
      await new Promise(resolve => setTimeout(resolve, 5)); active--
      if (op.op === 'requests' && 'tab' in op) return []
      if (op.op === 'screenshot') return { base64: Buffer.from('image bytes').toString('base64'), mimeType: 'image/png' }
      if (op.op === 'goto') return { problem: 'Navigation failed.' }
      return 'complete\nnetwork evidence'
    }, locks())
    const started = await jobs.start({ steps: [
      { id: 'shot', operation: { kind: 'browser', op: { op: 'screenshot' } } },
      { id: 'bad', operation: { kind: 'browser', op: { op: 'goto' } } },
      { id: 'skip', after: ['bad'], operation: { kind: 'browser', op: { op: 'info' } } },
      { id: 'net', operation: { kind: 'browser', op: { op: 'fetch', url: 'https://example.com/' } } }
    ] })
    const done = await finished(jobs, started.id)
    assert.deepEqual(done.steps.map(step => step.status), ['succeeded', 'failed', 'skipped', 'succeeded'])
    assert.equal(peak, 1)
    const shot = JSON.parse(await readFile(done.steps[0]!.artifact!, 'utf8'))
    assert.equal(await readFile(shot.file, 'utf8'), 'image bytes')
    assert.equal(JSON.parse(await readFile(done.steps[3]!.artifact!, 'utf8')), 'complete\nnetwork evidence')
    assert.equal(JSON.parse(await readFile(done.manifest, 'utf8')).status, 'completed')
    await assert.rejects(jobs.start({ steps: [{ id: 'cycle', after: ['cycle'], operation: { kind: 'http', url: 'https://example.com' } }] }), /cycle/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('cancellation waits for active browser work and prevents queued browser calls', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'collection-'))
  try {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let calls = 0
    const closed: string[] = []
    const jobs = new BrowserJobs(dir, async op => {
      if (op.op === 'open') return { id: 'work-tab' }
      if (op.op === 'close') { closed.push(op.tab!); return null }
      if (op.op === 'requests') return []
      calls++
      await gate
      return 'saved'
    }, locks())
    const started = await jobs.start({ steps: ['a', 'b'].map(id => ({ id, operation: { kind: 'browser', op: { op: 'info' } } })) })
    while (!calls) await new Promise(resolve => setTimeout(resolve, 1))
    jobs.cancel(started.id)
    release()
    const done = await finished(jobs, started.id)
    assert.equal(done.status, 'cancelled')
    assert.equal(calls, 1)
    assert.equal(done.steps[0]!.status, 'succeeded')
    assert.deepEqual(closed, ['work-tab'])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('bindings infer dependencies and temporary tabs close even after downstream failure', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'collection-'))
  try {
    const closed: string[] = []
    const jobs = new BrowserJobs(dir, async op => {
      if (op.op === 'requests' && 'tab' in op) return []
      if (op.op === 'open') return { id: 'owned-tab' }
      if (op.op === 'close') { closed.push(op.tab!); return null }
      assert.equal('tab' in op && op.tab, 'owned-tab')
      throw new Error('capture failed')
    }, locks())
    const job = await jobs.start({ steps: [
      { id: 'capture', operation: { kind: 'browser', op: { op: 'screenshot', tab: { $ref: 'open', path: ['id'] } } } },
      { id: 'open', operation: { kind: 'browser', op: { op: 'open', background: true } } }
    ] })
    const done = await finished(jobs, job.id)
    assert.deepEqual(done.steps.map(step => step.status), ['failed', 'succeeded'])
    assert.deepEqual(closed, ['owned-tab'])
    await assert.rejects(jobs.start({ steps: [{ id: 'bad', operation: { kind: 'browser', op: { op: 'info', tab: { $ref: 'missing' } } } }] }), /unknown step/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('network capture omits static assets and counts them as filtered', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'collection-'))
  try {
    let seenRequests = 0
    const jobs = new BrowserJobs(dir, async op => {
      if (op.op === 'requests' && 'tab' in op) {
        seenRequests++
        if (seenRequests === 1) return []
        return [
          { id: 'r1', method: 'GET', url: 'https://example.com/', kind: 'Document', status: 200, mime: 'text/html', size: 100 },
          { id: 'r2', method: 'GET', url: 'https://example.com/_next/static/chunks/a.js', kind: 'Script', status: 200, mime: 'application/javascript', size: 100 }
        ]
      }
      if (op.op === 'body') return '<html/>'
      if (op.op === 'goto') return { url: 'https://example.com/', title: 'X' }
      throw new Error(String(op.op))
    }, locks())
    const started = await jobs.start({
      networkCapture: { quietMs: 0, maxWaitMs: 100 },
      steps: [{ id: 'page', operation: { kind: 'browser', op: { op: 'goto', tab: 't1', url: 'https://example.com/' } } }]
    })
    const done = await finished(jobs, started.id)
    const saved = JSON.parse(await readFile(done.steps[0]!.artifact!, 'utf8')) as { network: unknown[]; networkFiltered: number }
    assert.equal(saved.network.length, 1)
    assert.equal(saved.networkFiltered, 1)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('browser steps persist new network responses under the step directory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'collection-'))
  try {
    const seen: string[] = []
    let polls = 0
    const jobs = new BrowserJobs(dir, async op => {
      if (op.op === 'requests') {
        seen.push(`requests:${op.tab}`)
        polls++
        return polls <= 1
          ? [{ id: 'r1', method: 'GET', url: 'https://example.com/a', kind: 'Fetch', status: null, mime: '', size: null }]
          : [{ id: 'r1', method: 'GET', url: 'https://example.com/a', kind: 'Fetch', status: 200, mime: 'application/json', size: 13 }]
      }
      if (op.op === 'body') {
        seen.push(`body:${op.request}`)
        return '{"ok":true}'
      }
      if (op.op === 'goto') return { url: 'https://example.com/a', title: 'A' }
      throw new Error(`unexpected ${op.op}`)
    }, locks())
    const started = await jobs.start({
      networkCapture: { quietMs: 0, maxWaitMs: 500 },
      steps: [{ id: 'page', operation: { kind: 'browser', op: { op: 'goto', tab: 't1', url: 'https://example.com/a' } } }]
    })
    const done = await finished(jobs, started.id)
    assert.equal(done.steps[0]!.status, 'succeeded')
    const saved = JSON.parse(await readFile(done.steps[0]!.artifact!, 'utf8')) as { url: string; network: Array<{ id: string; path: string }> }
    assert.equal(saved.url, 'https://example.com/a')
    assert.equal(saved.network.length, 1)
    assert.equal(await readFile(saved.network[0]!.path, 'utf8'), '{"ok":true}')
    assert.ok(seen[0] === 'requests:t1' && seen.at(-1) === 'body:r1' && seen.filter(s => s === 'requests:t1').length >= 2)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('reads opens background tabs, reads each url, and closes them', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'collection-'))
  try {
    const closed: string[] = []
    let opened = 0
    const jobs = new BrowserJobs(dir, async op => {
      if (op.op === 'open') return { id: `bg-${opened++}` }
      if (op.op === 'close') { closed.push(op.tab!); return null }
      if (op.op === 'read') return `# ${op.url}\nbody`
      throw new Error(String(op.op))
    }, locks())
    const done = await finished(jobs, (await jobs.start({
      steps: [{ id: 'bundle', operation: { kind: 'reads', urls: ['https://a.test/', 'https://b.test/'], concurrency: 2, max: 500 } }]
    })).id)
    const saved = JSON.parse(await readFile(done.steps[0]!.artifact!, 'utf8')) as { sections: Array<{ url: string; text?: string }> }
    assert.equal(saved.sections.length, 2)
    assert.match(saved.sections[0]!.text!, /https:\/\/a\.test/)
    assert.deepEqual(closed, ['bg-0', 'bg-1'])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('cancelling a batch read still closes its open tabs before the job finishes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'collection-'))
  try {
    let startedRead!: () => void
    let releaseRead!: () => void
    const reading = new Promise<void>(resolve => { startedRead = resolve })
    const release = new Promise<void>(resolve => { releaseRead = resolve })
    const closed: string[] = []
    const jobs = new BrowserJobs(dir, async op => {
      if (op.op === 'open') return { id: 'batch-tab' }
      if (op.op === 'close') { closed.push(op.tab!); return null }
      if (op.op === 'read') { startedRead(); await release; return 'content' }
      throw new Error(String(op.op))
    }, locks())
    const job = await jobs.start({
      steps: [{ id: 'bundle', operation: { kind: 'reads', urls: ['https://a.test/', 'https://b.test/'], concurrency: 1 } }]
    })
    await reading
    jobs.cancel(job.id)
    releaseRead()
    assert.equal((await finished(jobs, job.id)).status, 'cancelled')
    assert.deepEqual(closed, ['batch-tab'])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('independent tabs overlap and same-tab operations across jobs cannot overlap', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'collection-'))
  try {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const entered: string[] = []
    const jobs = new BrowserJobs(dir, async op => {
      const tab = 'tab' in op ? op.tab! : ''
      if (op.op === 'requests' && 'tab' in op) return []
      if (op.op === 'info') {
        entered.push(tab)
        if (entered.length <= 2) await gate
      }
      return tab
    }, locks())
    const operation = (tab: string) => ({ kind: 'browser', op: { op: 'info', tab } })
    const first = await jobs.start({ steps: [{ id: 'a', operation: operation('t1') }, { id: 'b', operation: operation('t2') }] })
    const second = await jobs.start({ steps: [{ id: 'same', operation: operation('t1') }] })
    for (let i = 0; entered.length < 2 && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 5))
    try { assert.deepEqual(entered, ['t1', 't2']) } finally { release() }
    await finished(jobs, first.id)
    await finished(jobs, second.id)
    assert.deepEqual(entered, ['t1', 't2', 't1'])
  } finally { await rm(dir, { recursive: true, force: true }) }
})
