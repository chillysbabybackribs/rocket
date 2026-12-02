#!/usr/bin/env node
/**
 * Deeper live browser checks beyond browser-smoke: playbooks, jobs, CDP, real-site reads.
 * Writes JSON under .artifacts/browser-deep/<stamp>/.
 *
 *   npm run browser:deep -- [--keep-tab]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { call } from './control.mjs'
import { buildOp, readMany } from './browser.mjs'

const root = resolve(import.meta.dirname, '..')
const fixtureUrl = pathToFileURL(join(root, 'scripts/fixtures/browser-smoke.html')).href
const MDN = 'https://developer.mozilla.org'
const MDN_STATUS = `${MDN}/en-US/docs/Web/HTTP/Reference/Status`
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const outDir = join(root, '.artifacts', 'browser-deep', stamp)
const keepTab = process.argv.includes('--keep-tab')

/** @typedef {{ name: string, ok: boolean, detail?: string, optional?: boolean }} Row */
/** @type {Row[]} */
const rows = []

async function browserOp(verb, positional = [], flags = {}) {
  return call('browser.op', { op: buildOp(verb, positional, flags) })
}

async function jobCall(action, params) {
  return call(`browser.jobs.${action}`, params)
}

function record(name, ok, detail = '', optional = false) {
  rows.push({ name, ok, detail: detail.slice(0, 2000), optional })
  const tag = ok ? 'ok' : optional ? 'skip' : 'FAIL'
  process.stdout.write(`${tag.padEnd(5)} ${name}${detail && !ok ? `: ${detail.split('\n')[0]}` : ''}\n`)
}

async function check(name, fn, { optional = false } = {}) {
  try {
    const detail = await fn()
    record(name, true, typeof detail === 'string' ? detail : '')
    return true
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    record(name, optional, message, optional)
    return optional
  }
}

async function waitJob(id, { maxMs = 120_000 } = {}) {
  const start = Date.now()
  let manifest = null
  while (Date.now() - start < maxMs) {
    manifest = await jobCall('status', { id })
    if (manifest.status === 'completed' || manifest.status === 'failed' || manifest.status === 'cancelled') {
      return manifest
    }
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error(`job ${id} timed out (${manifest?.status ?? 'unknown'})`)
}

async function openAgentTab(url = null, { background = true } = {}) {
  const tab = await browserOp('open', url ? [url] : [], { background })
  return tab.id
}

async function closeTab(tab) {
  if (!tab) return
  await browserOp('close', [], { tab }).catch(() => {})
}

async function runPlaybooks() {
  process.stdout.write('── playbooks ──\n')

  await check('playbook public-machine-sources', async () => {
    const plan = JSON.parse(readFileSync(join(root, 'playbooks/public-machine-sources.plan.json'), 'utf8'))
    const started = await jobCall('start', { plan })
    const done = await waitJob(started.id)
    if (done.status !== 'completed') throw new Error(done.status)
    const robots = done.steps.find((s) => s.id === 'robots')
    if (robots?.status !== 'succeeded') throw new Error(JSON.stringify(robots))
    return started.id
  })

  await check('playbook parallel-glance', async () => {
    const plan = JSON.parse(readFileSync(join(root, 'playbooks/parallel-glance.plan.json'), 'utf8'))
    const started = await jobCall('start', { plan })
    const done = await waitJob(started.id, { maxMs: 90_000 })
    if (done.status !== 'completed') throw new Error(done.status)
    return `${done.steps[0]?.artifact ? 'artifact' : 'ok'}`
  })

  await check('playbook spa-tab-walk', async () => {
    let raw = readFileSync(join(root, 'playbooks/spa-tab-walk.plan.json'), 'utf8')
    const tab = await openAgentTab('https://example.com/', { background: true })
    raw = raw.replaceAll('TAB_ID', tab)
    const plan = JSON.parse(raw)
    const started = await jobCall('start', { plan: { ...plan, cleanupTabs: true } })
    const done = await waitJob(started.id)
    if (done.status !== 'completed') throw new Error(`${done.status} ${JSON.stringify(done.steps?.map((s) => [s.id, s.status]))}`)
    await closeTab(tab)
    return started.id
  })
}

async function runJobs(tab) {
  process.stdout.write('\n── jobs & capture ──\n')

  await check('job $ref open→goto', async () => {
    const plan = {
      concurrency: 1,
      cleanupTabs: true,
      steps: [
        { id: 'open', operation: { kind: 'browser', op: { op: 'open', background: true } } },
        {
          id: 'land',
          after: ['open'],
          operation: {
            kind: 'browser',
            op: { op: 'goto', tab: { $ref: 'open', path: ['id'] }, url: MDN_STATUS }
          }
        },
        {
          id: 'snap',
          after: ['land'],
          operation: {
            kind: 'browser',
            op: { op: 'screenshot', tab: { $ref: 'open', path: ['id'] }, png: true }
          }
        }
      ]
    }
    const started = await jobCall('start', { plan })
    const done = await waitJob(started.id)
    if (done.status !== 'completed') throw new Error(done.status)
    const snap = done.steps.find((s) => s.id === 'snap')
    if (!snap?.artifact) throw new Error('no screenshot artifact')
    return started.id
  })

  await check('job networkCapture + filtered net', async () => {
    const plan = {
      concurrency: 1,
      cleanupTabs: true,
      networkCapture: { quietMs: 400, maxWaitMs: 10_000, includeStatic: false },
      steps: [
        {
          id: 'nav',
          operation: { kind: 'browser', op: { op: 'goto', url: MDN_STATUS } }
        },
        {
          id: 'net',
          after: ['nav'],
          operation: { kind: 'browser', op: { op: 'requests', match: 'mozilla' } }
        }
      ]
    }
    const started = await jobCall('start', { plan })
    const done = await waitJob(started.id)
    if (done.status !== 'completed') throw new Error(done.status)
    return `${done.steps.length} steps`
  })

  await check('concurrent http jobs', async () => {
    const plan = { concurrency: 4, steps: [{ id: 'a', operation: { kind: 'http', url: `${MDN}/robots.txt` } }] }
    const [j1, j2] = await Promise.all([jobCall('start', { plan }), jobCall('start', { plan })])
    const [d1, d2] = await Promise.all([waitJob(j1.id), waitJob(j2.id)])
    if (d1.status !== 'completed' || d2.status !== 'completed') throw new Error(`${d1.status}/${d2.status}`)
    return `${j1.id.slice(0, 8)}, ${j2.id.slice(0, 8)}`
  })
}

async function runMdn(tab) {
  process.stdout.write('\n── MDN / real site ──\n')
  await browserOp('goto', [MDN_STATUS], { tab })
  await browserOp('wait', [], { tab, expr: 'document.readyState==="complete"', timeout: 15_000 })

  await check('read selector main', async () => {
    const out = await browserOp('read', [], { tab, focus: 'text', selector: 'main', max: 1200 })
    if (!/HTTP response status codes|Status codes/i.test(out)) throw new Error('main text missing')
    return `${out.length} chars`
  })

  await check('read query /404/', async () => {
    const out = await browserOp('read', [], { tab, focus: 'text', query: '/404/', max: 2000 })
    if (!/404/.test(out)) throw new Error('query filter missed 404 section')
    return 'matched'
  })

  await check('wait expr + selector', async () => {
    await browserOp('wait', ['h1'], { tab, timeout: 8000 })
    return 'h1 present'
  })

  await check('net match filter', async () => {
    await browserOp('reload', [], { tab })
    await browserOp('wait', [], { tab, timeout: 10_000, expr: 'document.readyState==="complete"' })
    const reqs = await browserOp('net', ['Status'], { tab })
    if (!Array.isArray(reqs) || reqs.length === 0) throw new Error('no matches')
    return `${reqs.length} req(s)`
  })

  await check('shot element h1', async () => {
    const shot = await browserOp('shot', [], { tab, element: 'h1', png: true })
    if (!shot.file && !shot.base64) throw new Error('no shot')
    return shot.file ?? 'inline'
  })

  await check('shot som on page', async () => {
    const shot = await browserOp('shot', [], { tab, som: true })
    if (!(shot.markers > 5)) throw new Error(`markers=${shot.markers}`)
    return `${shot.markers} badges`
  })

  await check('history after in-page nav', async () => {
    const before = await browserOp('info', [], { tab })
    await browserOp('click', ['text=404'], { tab }).catch(async () => {
      await browserOp('click', ['a[href*="404"]'], { tab })
    })
    await browserOp('wait', [], { tab, timeout: 8000, expr: 'location.pathname.includes("404")' })
    await browserOp('back', [], { tab })
    await browserOp('wait', [], { tab, timeout: 8000, expr: '!location.pathname.includes("404") || location.pathname.includes("Status")' })
    const after = await browserOp('info', [], { tab })
    return `${before.url.slice(-20)} → nav → ${after.url.slice(-24)}`
  }, { optional: true })
}

async function runCdp(tab, fixtureTab) {
  process.stdout.write('\n── CDP & sessions ──\n')

  await check('CDP Page.getNavigationHistory', async () => {
    const res = await browserOp('cdp', ['Page.getNavigationHistory'], { tab })
    const entries = res?.entries ?? res?.currentIndex
    if (entries === undefined && !Array.isArray(res?.entries)) throw new Error(JSON.stringify(res).slice(0, 120))
    return `index ${res.currentIndex ?? '?'}`
  })

  await check('CDP DOM.getDocument', async () => {
    const res = await browserOp('cdp', ['DOM.getDocument', '{"depth":1}'], { tab })
    if (!res?.root?.nodeId && !res?.root?.backendNodeId) throw new Error('no root')
    return `nodeId ${res.root.nodeId ?? res.root.backendNodeId}`
  })

  await check('CDP Target.getTargets', async () => {
    const res = await browserOp('cdp', ['Target.getTargets'], { tab })
    const targets = res?.targetInfos ?? res
    if (!Array.isArray(targets) && !Array.isArray(res?.targetInfos)) throw new Error(JSON.stringify(res).slice(0, 120))
    return `${(res.targetInfos ?? targets).length} target(s)`
  })

  await check('frame eval via frame id', async () => {
    await browserOp('goto', [fixtureUrl], { tab: fixtureTab })
    let inner = null
    for (let i = 0; i < 40; i++) {
      const frames = await browserOp('frames', [], { tab: fixtureTab })
      inner = frames.find((f) => /browser-smoke-frame/i.test(String(f.url)))
      if (inner) break
      await new Promise((r) => setTimeout(r, 100))
    }
    if (!inner?.id) throw new Error('no iframe')
    const text = await browserOp('eval', ['document.body.innerText.slice(0, 40)'], { tab: fixtureTab, frame: inner.id })
    if (!String(text).includes('Inside frame')) throw new Error(String(text))
    return inner.id
  })

  await check('parallel CDP tab + info other tab', async () => {
    const other = await openAgentTab('about:blank')
    const [hist, info] = await Promise.all([
      browserOp('cdp', ['Page.getLayoutMetrics'], { tab }),
      browserOp('info', [], { tab: other })
    ])
    await closeTab(other)
    if (!hist?.cssLayoutViewport && !hist?.layoutViewport) throw new Error('layout metrics missing')
    if (!info.id) throw new Error('info failed')
    return 'overlap ok'
  })
}

async function runInteraction(fixtureTab) {
  process.stdout.write('\n── interaction & network ──\n')

  await check('fetch POST httpbin', async () => {
    const res = await browserOp('fetch', ['https://httpbin.org/post'], {
      method: 'POST',
      header: ['Content-Type: application/json'],
      body: '{"deep":true}'
    })
    if (res.status !== 200) throw new Error(`status ${res.status}`)
    if (!/deep/.test(String(res.body))) throw new Error('body missing json echo')
    return `status ${res.status}`
  }, { optional: true })

  await check('route synthetic response', async () => {
    const pattern = '*://smoke-deep.local/deep-test*'
    await browserOp('route', [pattern, '{"status":200,"body":"deep-route-ok","contentType":"text/plain"}'], { tab: fixtureTab })
    await browserOp('goto', ['https://smoke-deep.local/deep-test'], { tab: fixtureTab })
    const body = await browserOp('eval', ['document.body.innerText'], { tab: fixtureTab })
    await browserOp('route', [pattern], { tab: fixtureTab })
    if (!String(body).includes('deep-route-ok')) throw new Error(String(body))
    return 'routed'
  })

  await check('console after eval log', async () => {
    await browserOp('goto', [fixtureUrl], { tab: fixtureTab })
    await browserOp('console', [], { tab: fixtureTab, clear: true })
    await browserOp('eval', ['console.log("deep-smoke", 42)'], { tab: fixtureTab })
    await new Promise((r) => setTimeout(r, 200))
    const log = await browserOp('console', [], { tab: fixtureTab })
    const blob = JSON.stringify(log)
    if (!/deep-smoke/.test(blob)) throw new Error(blob.slice(0, 200))
    return 'logged'
  })

  await check('har since sequence', async () => {
    await browserOp('reload', [], { tab: fixtureTab })
    const har1 = await browserOp('har', [], { tab: fixtureTab })
    const since = har1.seq ?? har1.lastSeq ?? 0
    await browserOp('eval', ['location.reload()'], { tab: fixtureTab })
    await browserOp('wait', [], { tab: fixtureTab, timeout: 8000, expr: 'document.readyState==="complete"' })
    const har2 = await browserOp('har', [], { tab: fixtureTab, since })
    const n = har2.entries?.length ?? har2.newEntries ?? 0
    if (n === 0 && !(har2.entries?.length > 0)) throw new Error(JSON.stringify(har2).slice(0, 120))
    return `since ${since}`
  }, { optional: true })

  await check('activate background tab', async () => {
    const bg = await openAgentTab(fixtureUrl, { background: true })
    await browserOp('activate', [], { tab: bg })
    const tabs = await browserOp('tabs')
    const row = tabs.find((t) => t.id === bg)
    if (!row?.active) throw new Error(JSON.stringify(row))
    await browserOp('activate', [], { tab: fixtureTab }).catch(() => {})
    await closeTab(bg)
    return bg
  })

  await check('readMany five urls', async () => {
    const urls = [
      `${MDN}/en-US/docs/Web/HTTP/Methods`,
      `${MDN}/en-US/docs/Web/HTTP/Headers`,
      `${MDN}/en-US/docs/Web/HTTP/Caching`,
      `${MDN}/en-US/docs/Web/HTTP/Cookies`,
      `${MDN}/en-US/docs/Web/HTTP/Overview`
    ]
    const out = await readMany(urls, { focus: 'text', max: 80 }, 3)
    if (!out.includes('Methods') || !out.includes('Overview')) throw new Error('missing sections')
    return '5 urls'
  })
}

async function main() {
  mkdirSync(outDir, { recursive: true })
  let tab = null
  let fixtureTab = null
  try {
    tab = await openAgentTab(MDN_STATUS)
    fixtureTab = await openAgentTab(fixtureUrl)
    process.stdout.write(`MDN tab ${tab} · fixture ${fixtureTab}\n\n`)

    await runPlaybooks()
    await runJobs(tab)
    await runMdn(tab)
    await runCdp(tab, fixtureTab)
    await runInteraction(fixtureTab)
  } finally {
    if (!keepTab) {
      await closeTab(tab)
      await closeTab(fixtureTab)
    }
  }

  const failed = rows.filter((r) => !r.ok && !r.optional)
  const skipped = rows.filter((r) => !r.ok && r.optional)
  const passed = rows.filter((r) => r.ok)
  const summary = {
    at: new Date().toISOString(),
    outDir,
    passed: passed.length,
    failed: failed.length,
    optionalSkipped: skipped.length,
    rows
  }
  const reportPath = join(outDir, 'report.json')
  writeFileSync(reportPath, `${JSON.stringify(summary, null, 2)}\n`)
  process.stdout.write(`\nReport: ${reportPath}\n`)
  process.stdout.write(`Passed ${passed.length}, failed ${failed.length}, optional skipped ${skipped.length}\n`)
  if (failed.length) process.exitCode = 1
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
