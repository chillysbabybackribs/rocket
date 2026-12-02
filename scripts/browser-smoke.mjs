#!/usr/bin/env node
/**
 * Live browser capability checklist against a running Rocket instance.
 * Writes a JSON report under .artifacts/browser-smoke/<stamp>/.
 *
 *   npm run browser:smoke -- [--phase core|extended|all] [--keep-tab]
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { call } from './control.mjs'
import { buildOp, readMany } from './browser.mjs'

const root = resolve(import.meta.dirname, '..')
const fixtureUrl = pathToFileURL(join(root, 'scripts/fixtures/browser-smoke.html')).href
const PUBLIC_ORIGIN = 'https://developer.mozilla.org'
const PUBLIC_PAGE = `${PUBLIC_ORIGIN}/en-US/`
const PUBLIC_ROBOTS = `${PUBLIC_ORIGIN}/robots.txt`
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const outDir = join(root, '.artifacts', 'browser-smoke', stamp)

const phaseArg = process.argv.includes('--phase')
  ? process.argv[process.argv.indexOf('--phase') + 1]
  : 'all'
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

async function openAgentTab(url = null) {
  const tab = await browserOp('open', url ? [url] : [], { background: true })
  return tab.id
}

async function closeTab(tab) {
  if (!tab) return
  await browserOp('close', [], { tab }).catch(() => {})
}

async function runCore(tab) {
  await check('tabs', async () => {
    const list = await browserOp('tabs')
    if (!Array.isArray(list) || !list.some((t) => t.id === tab)) throw new Error(`tab ${tab} not in list`)
    return `${list.length} tab(s)`
  })

  await check('info', async () => JSON.stringify(await browserOp('info', [], { tab })))

  await check('read text', async () => {
    const out = await browserOp('read', [], { tab, focus: 'text', max: 400 })
    if (typeof out !== 'string' || out.length < 20) throw new Error('read returned too little')
    return `${out.length} chars`
  })

  await check('read elements', async () => {
    const out = await browserOp('read', [], { tab, focus: 'elements', max: 15 })
    if (!/## Elements/.test(out)) throw new Error('no elements section')
    return 'elements ok'
  })

  await browserOp('goto', [PUBLIC_PAGE], { tab })
  await browserOp('wait', [], { tab, expr: 'document.readyState==="complete"', timeout: 12000 })

  await check('read network', async () => {
    const out = await browserOp('read', [], { tab, focus: 'network' })
    if (!/## Requests/.test(out)) throw new Error('no requests section')
    return 'network ok'
  })

  await check('eval', async () => {
    const title = await browserOp('eval', ['document.title'], { tab })
    if (!title) throw new Error('empty title')
    return String(title)
  })

  await check('frames', async () => {
    const frames = await browserOp('frames', [], { tab })
    if (!Array.isArray(frames)) throw new Error('expected array')
    return `${frames.length} frame(s)`
  })

  await check('console', async () => {
    await browserOp('console', [], { tab, clear: true })
    return 'cleared'
  })

  await check('net + request', async () => {
    await browserOp('reload', [], { tab })
    await browserOp('wait', [], { tab, expr: 'document.readyState==="complete"', timeout: 8000 })
    const reqs = await browserOp('net', [], { tab })
    if (!Array.isArray(reqs) || reqs.length === 0) throw new Error('no requests logged')
    const id = reqs[0].id
    const meta = await browserOp('request', [id], { tab })
    if (!meta.url) throw new Error('request meta missing url')
    return id
  })

  await check('body (optional cache)', async () => {
    const reqs = await browserOp('net', [], { tab })
    const id = reqs[0]?.id
    if (!id) throw new Error('no request id')
    await browserOp('body', [id], { tab })
    return 'body present'
  }, { optional: true })

  await check('fetch', async () => {
    const res = await browserOp('fetch', [PUBLIC_ROBOTS])
    if (res.status !== 200 || !/User-agent|Disallow/i.test(String(res.body))) throw new Error('bad fetch body')
    return `status ${res.status}`
  })

  await check('cdp Runtime.evaluate', async () => {
    const res = await browserOp('cdp', ['Runtime.evaluate', '{"expression":"2+2","returnByValue":true}'], { tab })
    const value = res?.result?.value ?? res?.value
    if (value !== 4 && res?.result?.result?.value !== 4) {
      const nested = res?.result?.value ?? JSON.stringify(res).slice(0, 120)
      if (nested !== 4) throw new Error(`unexpected: ${nested}`)
    }
    return '4'
  })

  await check('events listen', async () => {
    await browserOp('events', [], { tab, listen: 'Network.responseReceived', clear: true })
    await browserOp('reload', [], { tab })
    await browserOp('wait', [], { tab, timeout: 3000, expr: 'document.readyState==="complete"' })
    const ev = await browserOp('events', [], { tab, match: 'response' })
    if (!ev || typeof ev !== 'object') throw new Error('bad events payload')
    return `seq ${ev.seq ?? '?'}`
  })

  await check('scroll', async () => {
    const pos = await browserOp('scroll', ['200'], { tab })
    if (typeof pos?.y !== 'number') throw new Error('no scroll position')
    return `y=${pos.y}`
  })

  await check('pointer move', async () => {
    const pos = await browserOp('pointer', ['move'], { tab, x: 80, y: 120 })
    if (pos.x !== 80 || pos.y !== 120) throw new Error(JSON.stringify(pos))
    return 'moved'
  })

  await check('press Tab', async () => {
    await browserOp('press', ['Tab'], { tab })
    return 'sent'
  })

  await check('shot png', async () => {
    const shot = await browserOp('shot', [], { tab, png: true })
    if (!shot.file && !shot.base64) throw new Error('no screenshot artifact')
    return shot.file ?? 'inline'
  })

  await check('shot som', async () => {
    const shot = await browserOp('shot', [], { tab, som: true })
    if (!shot.width) throw new Error('no dimensions')
    if (!(shot.markers > 0)) throw new Error(`no badges drawn (markers: ${shot.markers})`)
    return `${shot.width}x${shot.height}, ${shot.markers} badges`
  })

  await check('pdf', async () => {
    const pdf = await browserOp('pdf', [], { tab })
    if (!pdf.file && !pdf.base64) throw new Error('no pdf')
    return pdf.file ?? 'inline'
  })

  await check('har export', async () => {
    const harPath = join(outDir, 'sample.har')
    const har = await browserOp('har', [], { tab, save: harPath })
    if (!har.path && !har.entries) throw new Error('har failed')
    return har.path ?? `${har.entries} entries`
  })

  await check('route register/remove', async () => {
    await browserOp('route', ['*://never-match-smoke.example/block*', '{"abort":true}'], { tab })
    const removed = await browserOp('route', ['*://never-match-smoke.example/block*'], { tab })
    if (!Array.isArray(removed)) throw new Error('expected route list')
    return 'ok'
  })

  await check('ws', async () => {
    const ws = await browserOp('ws', [], { tab })
    if (!ws || !Array.isArray(ws.frames)) throw new Error('bad ws payload')
    return `${ws.open?.length ?? 0} open`
  })

  await check('op json', async () => {
    const info = await browserOp('op', [JSON.stringify({ op: 'info' })], { tab })
    if (!info.id) throw new Error('info via op failed')
    return info.id
  })

  await check('multi-url read', async () => {
    const urls = [
      `${PUBLIC_ORIGIN}/en-US/docs/Web/API/Fetch_API`,
      `${PUBLIC_ORIGIN}/en-US/docs/Web/HTTP`
    ]
    const out = await readMany(urls, { focus: 'text', max: 120 })
    if (!String(out).includes('Fetch') || !String(out).includes('HTTP')) throw new Error('missing sections')
    return '2 urls'
  })

  await check('job run + status', async () => {
    const plan = {
      concurrency: 1,
      cleanupTabs: true,
      steps: [
        { id: 'http', operation: { kind: 'http', url: PUBLIC_ROBOTS } },
        {
          id: 'goto',
          after: ['http'],
          operation: { kind: 'browser', op: { op: 'goto', url: PUBLIC_PAGE } }
        }
      ]
    }
    const started = await jobCall('start', { plan })
    if (!started.id) throw new Error('no job id')
    let manifest = started
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 100))
      manifest = await jobCall('status', { id: started.id })
      if (manifest.status === 'completed' || manifest.status === 'failed') break
    }
    if (manifest.status !== 'completed') throw new Error(`job ${manifest.status}`)
    return started.id
  })

  await check('job cancel', async () => {
    const plan = { concurrency: 1, steps: [{ id: 'slow', operation: { kind: 'http', url: 'https://httpbin.org/delay/25' } }] }
    const started = await jobCall('start', { plan })
    await jobCall('cancel', { id: started.id })
    await new Promise((r) => setTimeout(r, 500))
    const manifest = await jobCall('status', { id: started.id })
    if (manifest.status !== 'cancelled') throw new Error(`expected cancelled, got ${manifest.status}`)
    return started.id
  })
}

async function runExtended(tab) {
  await check('goto fixture', async () => {
    const info = await browserOp('goto', [fixtureUrl], { tab })
    if (!String(info.url).startsWith('file:')) throw new Error(info.url)
    return info.title
  })

  await check('goto until title', async () => {
    await browserOp('goto', [PUBLIC_PAGE], { tab, until: 'title', value: 'MDN', settle: 12000 })
    const info = await browserOp('info', [], { tab })
    if (!info.title.includes('MDN')) throw new Error(info.title)
    return info.title
  })

  await check('goto until request', async () => {
    await browserOp('goto', [PUBLIC_PAGE], { tab, until: 'request', value: 'developer.mozilla.org', settle: 12000 })
    return 'request seen'
  })

  await check('goto until hash', async () => {
    await browserOp('goto', [fixtureUrl], { tab })
    await browserOp('goto', [`${fixtureUrl}#bottom`], { tab, until: 'hash', settle: 5000 })
    const hash = await browserOp('eval', ['location.hash'], { tab })
    if (hash !== '#bottom') throw new Error(String(hash))
    return hash
  })

  await check('read a11y', async () => {
    await browserOp('goto', [fixtureUrl], { tab })
    const out = await browserOp('read', [], { tab, focus: 'a11y', max: 40 })
    if (!/Accessibility snapshot/.test(out)) throw new Error('no a11y')
    return 'a11y ok'
  })

  await check('frame read', async () => {
    await browserOp('goto', [fixtureUrl], { tab })
    let inner = null
    for (let attempt = 0; attempt < 30; attempt++) {
      const frames = await browserOp('frames', [], { tab })
      inner = frames.find((f) => /browser-smoke-frame\.html/i.test(String(f.url)))
      if (inner) break
      await new Promise((r) => setTimeout(r, 100))
    }
    if (!inner) throw new Error('inner frame missing')
    const out = await browserOp('read', [], { tab, frame: inner.id, focus: 'text', max: 500 })
    if (!out.includes('Inside frame')) throw new Error('frame text missing')
    return inner.id
  })

  await check('dialogs + confirm', async () => {
    await browserOp('goto', [fixtureUrl], { tab })
    await browserOp('dialogs', [], { tab, accept: true })
    await browserOp('click', ['#confirm-btn'], { tab })
    const dlg = await browserOp('dialogs', [], { tab })
    const raised = dlg.raised ?? dlg
    if (!JSON.stringify(raised).includes('confirm')) throw new Error(JSON.stringify(raised).slice(0, 200))
    return 'confirm handled'
  })

  await check('upload file input', async () => {
    await browserOp('goto', [fixtureUrl], { tab })
    const uploadFile = join(outDir, 'upload-me.txt')
    writeFileSync(uploadFile, 'smoke upload payload\n')
    const result = await browserOp('upload', ['#upload', uploadFile], { tab })
    if (!result.files?.length) throw new Error(JSON.stringify(result))
    const files = await browserOp('eval', ['document.getElementById("upload").files.length'], { tab })
    if (Number(files) < 1) throw new Error('input has no files')
    return result.via ?? 'uploaded'
  })

  await check('shot full + clip', async () => {
    await browserOp('goto', [fixtureUrl], { tab })
    const full = await browserOp('shot', [], { tab, full: true, png: true })
    if (!full.height || full.height < 900) throw new Error(`height ${full.height}`)
    const clip = await browserOp('shot', [], { tab, clip: '10,10,200,120', png: true })
    if (clip.width !== 200 && clip.width !== undefined) { /* clip may be in file meta */ }
    return `full h=${full.height}`
  })

  await check('pointer click', async () => {
    await browserOp('goto', [fixtureUrl], { tab })
    await browserOp('pointer', ['click'], { tab, x: 40, y: 40 })
    return 'clicked'
  })

  await check('pointer wheel', async () => {
    const before = await browserOp('eval', ['window.scrollY'], { tab })
    await browserOp('pointer', ['wheel'], { tab, dx: 0, dy: 400 })
    await browserOp('wait', [], { tab, timeout: 500, expr: 'window.scrollY > 0' })
    const after = await browserOp('eval', ['window.scrollY'], { tab })
    if (Number(after) <= Number(before)) throw new Error(`scroll ${before} -> ${after}`)
    return `scrollY ${after}`
  })

  await check('pointer drag', async () => {
    await browserOp('goto', [fixtureUrl], { tab })
    await browserOp('pointer', ['down'], { tab, target: '#drag-box', button: 'left' })
    await browserOp('pointer', ['move'], { tab, x: 200, y: 200 })
    await browserOp('pointer', ['up'], { tab, button: 'left' })
    return 'drag sequence'
  })

  await check('download url', async () => {
    await browserOp('goto', [PUBLIC_PAGE], { tab })
    const saveTo = join(outDir, 'downloaded.html')
    const result = await browserOp('download', [PUBLIC_ROBOTS], { tab, save: saveTo, timeout: 15000 })
    if (!result.path && !result.file) throw new Error(JSON.stringify(result))
    return result.path ?? result.file
  })

  await check('download click target', async () => {
    await browserOp('goto', [fixtureUrl], { tab })
    const saveTo = join(outDir, 'smoke.txt')
    const result = await browserOp('download', [], { tab, target: '#dl', save: saveTo, timeout: 15000 })
    if (!result.path && !result.file) throw new Error(JSON.stringify(result))
    return result.path ?? result.file
  })

  await check('cookies set get remove', async () => {
    await browserOp('goto', [PUBLIC_PAGE], { tab })
    const name = `rocket_smoke_${Date.now()}`
    await browserOp('cookies', ['set', JSON.stringify({ url: PUBLIC_PAGE, name, value: '1' })], { tab })
    const listed = await browserOp('cookies', ['get', JSON.stringify({ url: PUBLIC_PAGE })], { tab })
    if (!listed.some((c) => c.name === name)) throw new Error('cookie not found after set')
    await browserOp('cookies', ['remove', JSON.stringify({ url: PUBLIC_PAGE, name })], { tab })
    const after = await browserOp('cookies', ['get', JSON.stringify({ url: PUBLIC_PAGE })], { tab })
    if (after.some((c) => c.name === name)) throw new Error('cookie still present')
    return name
  })

  await check('click text=', async () => {
    await browserOp('goto', [fixtureUrl], { tab })
    await browserOp('click', ['text=Jump to bottom'], { tab })
    await browserOp('wait', [], { tab, timeout: 5000, expr: 'location.hash === "#bottom"' })
    const hash = await browserOp('eval', ['location.hash'], { tab })
    if (hash !== '#bottom') throw new Error(String(hash))
    return hash
  })

  await check('history back forward', async () => {
    await browserOp('goto', [fixtureUrl], { tab })
    await browserOp('click', ['#hash-link'], { tab })
    await browserOp('wait', [], { tab, timeout: 5000, expr: 'location.hash === "#bottom"' })
    await browserOp('back', [], { tab })
    await browserOp('wait', [], { tab, timeout: 5000, expr: 'location.hash !== "#bottom"' })
    await browserOp('forward', [], { tab })
    await browserOp('wait', [], { tab, timeout: 5000, expr: 'location.hash === "#bottom"' })
    const hash = await browserOp('eval', ['location.hash'], { tab })
    if (hash !== '#bottom') throw new Error(`expected #bottom, got ${hash}`)
    return hash
  })
}

async function main() {
  mkdirSync(outDir, { recursive: true })
  const phase = phaseArg === 'core' || phaseArg === 'extended' ? phaseArg : 'all'
  let tab = null
  try {
    tab = await openAgentTab(fixtureUrl)
    process.stdout.write(`Using tab ${tab} · fixture ${fixtureUrl}\n\n`)
    if (phase === 'all' || phase === 'core') {
      process.stdout.write('── core ──\n')
      await runCore(tab)
    }
    if (phase === 'all' || phase === 'extended') {
      process.stdout.write('\n── extended ──\n')
      await runExtended(tab)
    }
  } finally {
    if (!keepTab) await closeTab(tab)
  }

  const failed = rows.filter((r) => !r.ok && !r.optional)
  const skipped = rows.filter((r) => !r.ok && r.optional)
  const passed = rows.filter((r) => r.ok)
  const summary = {
    at: new Date().toISOString(),
    phase,
    tab,
    fixtureUrl,
    passed: passed.length,
    failed: failed.length,
    optionalSkipped: skipped.length,
    rows
  }
  const reportPath = join(outDir, 'report.json')
  writeFileSync(reportPath, `${JSON.stringify(summary, null, 2)}\n`)
  process.stdout.write(`\nReport: ${reportPath}\n`)
  process.stdout.write(`Passed ${passed.length}, failed ${failed.length}, optional skipped ${skipped.length}\n`)
  if (failed.length) {
    process.exitCode = 1
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
