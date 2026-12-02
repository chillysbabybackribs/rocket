import { test as base, expect } from '@playwright/test'
import { _electron, type ElectronApplication, type Locator, type Page } from 'playwright'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const SPA_HTML = readFileSync(resolve('tests/fixtures/browser/spa.html'), 'utf8')
const SPA_RECORDS: Record<string, { name: string; note: string }> = {
  alpha: { name: 'Alpha Corp', note: 'ALPHA-42' },
  beta: { name: 'Beta LLC', note: 'BETA-99' }
}
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

type Request = { turnId: string; provider: string; model: string | null; sessionId: string | null; cwd: string; handoffTurns: number }
type Rocket = {
  app: ElectronApplication
  page: Page
  profile: string
  workspace: string
  origin: string
  surface: (kind: 'browser' | 'suggestions' | 'fill') => Promise<Page>
  request: () => Promise<Request>
  release: () => Promise<void>
  capture: (name: string) => Promise<void>
  restart: () => Promise<void>
  allowConsoleError: (pattern: RegExp) => void
}

export const test = base.extend<{ rocket: Rocket }>({
  rocket: async ({}, use, info) => {
    const allowedConsoleErrors: RegExp[] = []
    const profile = info.outputPath('profile')
    const workspace = info.outputPath('workspace')
    await mkdir(profile, { recursive: true })
    await mkdir(workspace, { recursive: true })
    await writeFile(join(profile, 'ui-test-profile'), 'rocket-ui-check-v1')
    const server = createServer((request, response) => {
      const path = request.url ? new URL(request.url, 'http://127.0.0.1').pathname : ''
      if (request.url === '/favicon.ico') { response.writeHead(204).end(); return }
      // A local verification stand-in tests handoff and session continuity, never a live CAPTCHA.
      if (path === '/verification/complete') {
        response.writeHead(302, { 'Set-Cookie': 'rocket-verified=yes; HttpOnly; SameSite=Lax; Path=/; Max-Age=3600', Location: '/verification' }).end()
        return
      }
      if (path === '/verification') {
        const verified = request.headers.cookie?.includes('rocket-verified=yes')
        response.writeHead(verified ? 200 : 403, { 'Content-Type': 'text/html', ...(verified ? {} : { 'cf-mitigated': 'challenge' }) })
        response.end(`<!doctype html><title>Local account</title><style>body{font:20px system-ui;padding:40px;background:#eef3ff;color:#17264a}button{font:inherit;padding:12px}</style>
          <h1>${verified ? 'Account ready' : 'Continue to your account'}</h1>
          ${verified ? '<p>Your verified session is still here.</p>' : '<p>Local verification fixture. Complete this step to continue.</p><button onclick="location.href=\'/verification/complete\'">Complete verification</button>'}`)
        return
      }
      // Files served as attachments, and a page that links to one, for the download checks.
      if (request.url?.startsWith('/files/')) {
        const name = request.url.slice('/files/'.length).split('?')[0]!
        response.setHeader('Content-Type', name.endsWith('.pdf') ? 'application/pdf' : 'text/plain')
        response.setHeader('Content-Disposition', `attachment; filename="${name}"`)
        response.end(name.endsWith('.pdf') ? '%PDF-1.4 Rocket download check' : 'Rocket download check\n')
        return
      }
      // A picture texted to the Voice fixture, at the path the signed-in Voice page serves it from.
      if (path.startsWith('/u/0/a/i/')) {
        response.setHeader('Content-Type', 'image/png')
        response.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
        return
      }
      if (request.url === '/downloads') {
        response.setHeader('Content-Type', 'text/html')
        response.end('<!doctype html><title>Downloads</title><h1>Downloads</h1><a id="get" href="/files/notes.txt">Download notes</a>')
        return
      }
      if (path === '/spa' || path === '/spa/') {
        response.setHeader('Content-Type', 'text/html; charset=utf-8')
        response.end(SPA_HTML)
        return
      }
      if (path.startsWith('/spa/api/records/')) {
        const id = path.slice('/spa/api/records/'.length).split('/')[0]!
        const row = SPA_RECORDS[id]
        response.setHeader('Content-Type', 'application/json')
        if (!row) {
          response.writeHead(404)
          response.end(JSON.stringify({ error: 'not found' }))
          return
        }
        response.end(JSON.stringify(row))
        return
      }
      // Low-level browser tools: canvas, hover, HTML5 drag, uploads, dialogs, console, a fetch to
      // route, and frames two deep (a same-origin page holding an opaque-origin data: frame).
      if (path === '/lab') {
        response.setHeader('Content-Type', 'text/html')
        response.end(`<!doctype html><title>Lab</title><style>body{font:16px system-ui;margin:20px}#zone,#card-a{display:inline-block;padding:20px;margin:10px;border:1px solid #888}</style>
          <h1>Lab</h1>
          <canvas width="200" height="100" style="border:1px solid #000" onclick="const r=this.getBoundingClientRect();document.getElementById('canvas-hit').textContent=Math.round(event.clientX-r.left)+','+Math.round(event.clientY-r.top)"></canvas><p id="canvas-hit">none</p>
          <div id="menu-trigger" onmouseenter="document.getElementById('menu').hidden=false">Menu</div><div id="menu" hidden>Menu item</div>
          <div id="card-a" draggable="true" ondragstart="event.dataTransfer.setData('text/plain','A')">Card A</div>
          <div id="zone" ondragover="event.preventDefault()" ondrop="event.preventDefault();this.textContent='Dropped '+event.dataTransfer.getData('text/plain')">Drop here</div>
          <input type="file" id="file" onchange="document.getElementById('file-out').textContent=this.files[0].name"><p id="file-out">no file</p>
          <button onclick="document.getElementById('avatar').click()">Choose avatar</button><input type="file" id="avatar" hidden onchange="document.getElementById('avatar-out').textContent=this.files[0].name"><p id="avatar-out">no avatar</p>
          <button onclick="document.getElementById('del').textContent=confirm('Delete it?')?'deleted':'kept'">Delete</button><p id="del">untouched</p>
          <button onclick="console.log('lab says hi');setTimeout(()=>{throw new Error('lab broke')})">Log</button>
          <button onclick="fetch('/spa/api/records/alpha',{headers:{'X-Lab':'1'}}).then(r=>r.json()).then(j=>document.getElementById('record').textContent=j.name)">Load record</button><p id="record">no record</p>
          <iframe name="form" src="/lab/frame" style="display:block;width:420px;height:220px;margin-top:40px"></iframe>
          <div style="height:2000px"></div><p>Bottom of the lab</p>`)
        return
      }
      if (path === '/lab/frame') {
        const pay = encodeURIComponent('<!doctype html><input id="card"><button onclick="document.getElementById(\'o\').textContent=\'Paid \'+document.getElementById(\'card\').value">Pay</button><p id="o">Unpaid</p>')
        response.setHeader('Content-Type', 'text/html')
        response.end(`<!doctype html><title>Form frame</title><input id="q" aria-label="Query"><button onclick="document.getElementById('out').textContent='Got '+document.getElementById('q').value">Go</button><p id="out">nothing</p>
          <iframe name="pay" src="data:text/html,${pay}" style="width:300px;height:90px"></iframe>`)
        return
      }
      // A long read, for hands-free reading.
      if (path === '/long') {
        const paragraph = '<p>The night train leaves at half past nine. The cabins are small, the sheets are real, and the blind has a gap at the bottom through which the fields go grey and then gold before breakfast.</p>'
        response.setHeader('Content-Type', 'text/html')
        response.end(`<!doctype html><title>A long read</title>
          <style>body{font:19px/1.7 Georgia,serif;max-width:640px;margin:40px auto;padding:0 24px;background:#fbfaf7;color:#26272b}</style>
          <h1>The slow return of the night train</h1>${paragraph.repeat(60)}<a href="/one">Next page</a>`)
        return
      }
      // A thread with a reply box, a rich editor and a form, for Fill with Rocket; /hold keeps a fill working.
      if (path === '/forum' || path === '/hold') {
        const hold = path === '/hold'
        response.setHeader('Content-Type', 'text/html')
        response.end(`<!doctype html><title>${hold ? 'A slow thread' : 'Desktop forum'}</title>
          <style>body{font:16px system-ui;max-width:720px;margin:24px auto;padding:0 24px;background:#f6f7f9;color:#1d2026}
            textarea,input,[contenteditable]{display:block;width:100%;box-sizing:border-box;font:inherit;padding:8px;margin:6px 0 14px;border:1px solid #cfd3da;border-radius:7px;background:#fff}
            textarea{height:120px}[contenteditable]{min-height:70px}label{display:block;font-weight:600}</style>
          <h1>${hold ? 'UI check: hold' : 'Is there a way to permanently enable floating windows?'}</h1>
          <p>I like Hyprland for the ricing, but I am not digging the window tiling. Is there a way to permanently make windows float?</p>
          <label for="reply">Your reply</label><textarea id="reply"></textarea>
          <button id="post" onclick="document.getElementById('posted').textContent='Posted'">Post reply</button><p id="posted">Not posted</p>
          ${hold ? '' : `<label>Rich reply</label><div id="rich" contenteditable="true" aria-label="Rich reply"></div>
          <form id="issue" onsubmit="event.preventDefault();document.title='Submitted'"><h2>Report a bug</h2>
            <label>Title <input name="title"></label><label>What happened <textarea name="body"></textarea></label>
            <label>Contact email <input type="email" name="email"></label><label>Password <input type="password" name="password"></label>
            <button type="submit">Submit</button></form>`}`)
        return
      }
      if (path !== '/one' && path !== '/two') {
        response.writeHead(404).end('Not found')
        return
      }
      const second = path === '/two'
      response.setHeader('Content-Type', 'text/html')
      response.end(`<!doctype html><title>UI page ${second ? 'two' : 'one'}</title>
        <style>body{font:20px system-ui;padding:24px;background:#eef3ff;color:#17264a}input,button{font:inherit;padding:8px}a{display:block;margin:24px 0}</style>
        <h1>Rocket browser check</h1><p>Local test page ${second ? 'two' : 'one'}</p>
        <a href="${second ? '/one' : '/two'}">Next page</a>
        <label>Test input <input aria-label="Test input"></label>
        <button onclick="document.getElementById('result').textContent='Clicked successfully'">Test button</button><p id="result">Ready</p>`)
    })
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('The local fixture server did not start.')
    const origin = `http://127.0.0.1:${address.port}`
    await writeFile(join(profile, 'browser-tabs.json'), JSON.stringify({ active: 0, tabs: [{ url: `${origin}/one`, title: 'UI page one', favicon: null, pinned: false }] }))
    const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
    const noSandbox = env.ROCKET_NO_SANDBOX === '1'
    // Never inherit the parent app's profile, capture script, provider mode or Electron binary.
    for (const name of Object.keys(env)) {
      if (/^(ROCKET_|ELECTRON_|__NV_PRIME_RENDER_OFFLOAD$|__GLX_VENDOR_LIBRARY_NAME$|__VK_LAYER_NV_optimus$)/.test(name)) delete env[name]
    }
    Object.assign(env, { NODE_ENV: 'test', ROCKET_UI_TEST: '1', ROCKET_USER_DATA: profile, ROCKET_AUTO_COMMIT: '0', ROCKET_SELF_CHECK: '1', ROCKET_UI_TEST_ORIGIN: origin })
    const errors: string[] = []
    const logs: string[] = []
    let app: ElectronApplication | undefined
    let tracing = false
    let generation = 0
    let page!: Page
    const launch = async (): Promise<void> => {
      app = await _electron.launch({
        executablePath: createRequire(import.meta.url)('electron') as string,
        args: [resolve('.'), ...(noSandbox ? ['--no-sandbox'] : [])],
        cwd: resolve('.'), env, timeout: 30_000
      })
      const application = app
      application.process().stdout?.on('data', data => logs.push(String(data)))
      application.process().stderr?.on('data', data => logs.push(String(data)))
      application.context().setDefaultTimeout(10_000)
      const watch = (page: Page): void => {
        page.on('pageerror', error => errors.push(`${page.url()}: ${error.message}`))
        page.on('crash', () => errors.push(`Renderer crashed: ${page.url()}`))
        page.on('console', message => {
          logs.push(`[${message.type()}] ${page.url()}: ${message.text()}\n`)
          if (message.type() === 'error') {
            const detail = `${page.url()}: ${message.text()}`
            if (!allowedConsoleErrors.some(pattern => pattern.test(detail))) errors.push(detail)
          }
        })
      }
      for (const page of application.context().pages()) watch(page)
      application.context().on('page', watch)
      await application.context().tracing.start({ screenshots: true, snapshots: true, sources: true })
      tracing = true
      page = await application.firstWindow()
      await expect(page.getByRole('textbox', { name: 'Message', exact: true }).first()).toBeVisible()
      await application.evaluate(({ BrowserWindow, dialog }, workspace) => {
        BrowserWindow.getAllWindows()[0].setTitle('Rocket — UI check')
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [workspace] })
      }, workspace)
    }
    const close = async (): Promise<void> => {
      if (!app) return
      const closing = app
      try {
        if (tracing) {
          const path = info.outputPath(`trace-${generation++}.zip`)
          await closing.context().tracing.stop({ path }).then(() => info.attach('Trace', { path, contentType: 'application/zip' })).catch(error => logs.push(String(error)))
          tracing = false
        }
        await closing.close().catch(error => { errors.push(`Closing test app: ${String(error)}`); closing.process().kill('SIGKILL') })
      } finally { app = undefined }
    }
    try {
      await launch()
      const surface = async (kind: 'browser' | 'suggestions' | 'fill'): Promise<Page> => {
        const matches = (candidate: Page): boolean => kind === 'browser'
          ? candidate.url().startsWith(origin)
          : candidate.url().endsWith(kind === 'fill' ? '/fill.html' : '/suggest.html')
        await expect.poll(() => app!.context().pages().some(matches)).toBe(true)
        return app!.context().pages().find(matches)!
      }
      const request = async (): Promise<Request> => JSON.parse(await readFile(join(profile, 'ui-request.json'), 'utf8')) as Request
      const capture = async (name: string): Promise<void> => {
        const shell = info.outputPath(`${name}-shell.png`)
        await page.screenshot({ path: shell })
        await info.attach(`${name}: app shell`, { path: shell, contentType: 'image/png' })
        const views = await app!.evaluate(({ BrowserWindow, WebContentsView }) => BrowserWindow.getAllWindows()[0].contentView.children
          .filter(view => view instanceof WebContentsView && view.getVisible())
          .map(view => ({ url: (view as InstanceType<typeof WebContentsView>).webContents.getURL(), title: (view as InstanceType<typeof WebContentsView>).webContents.getTitle(), bounds: view.getBounds() })))
        await info.attach(`${name}: native view layout`, { body: JSON.stringify(views, null, 2), contentType: 'application/json' })
        for (const [index, view] of views.entries()) {
          const target = (await Promise.all(app!.context().pages().map(async candidate => ({ candidate, title: await candidate.title() })))).find(item => item.candidate.url() === view.url && item.title === view.title)?.candidate
          if (!target || target === page) continue
          const path = info.outputPath(`${name}-view-${index}.png`)
          await target.screenshot({ path })
          await info.attach(`${name}: ${view.url}`, { path, contentType: 'image/png' })
        }
        // CDP screenshots omit sibling native views. On this Linux app, X11 can capture the
        // actual composed window; other environments still retain each surface and its bounds.
        try {
          if (!process.env.DISPLAY) throw new Error('No X11 display is available.')
          const id = await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getNativeWindowHandle().readUInt32LE(0))
          const path = info.outputPath(`${name}-window.png`)
          await promisify(execFile)('import', ['-window', String(id), path], { timeout: 5_000 })
          await info.attach(`${name}: full window`, { path, contentType: 'image/png' })
        } catch (error) {
          await info.attach(`${name}: full-window capture unavailable`, { body: String(error), contentType: 'text/plain' })
        }
      }
      try {
        await use({ get app() { return app! }, get page() { return page }, profile, workspace, origin, surface, request,
          allowConsoleError: pattern => { allowedConsoleErrors.push(pattern) },
          restart: async () => { await close(); await launch() },
          release: async () => { await writeFile(join(profile, `ui-release-${(await request()).turnId}`), '') }, capture })
      } finally {
        if (info.status !== info.expectedStatus && !page.isClosed()) {
          await capture('failure').catch(error => logs.push(`Failure capture: ${String(error)}\n`))
        }
      }
    } finally {
      await close()
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
      await info.attach('App log', { body: logs.join(''), contentType: 'text/plain' })
      const journal = await readFile(join(profile, 'journal.jsonl'), 'utf8').catch(() => '')
      await info.attach('Journal', { body: journal || '(empty)', contentType: 'text/plain' })
      expect(errors, 'No renderer errors, crashes, or shutdown failures').toEqual([])
    }
  }
})

export { expect }

export type SectionName = 'Tools' | 'Library' | 'Browser'

/** Chat history in the composer's + menu. */
export function chatHistoryItem(page: Page, pane = 0): Locator {
  return page.locator('.pane').nth(pane).getByRole('menuitem', { name: 'Chat history' })
}

/** Open the chat history from one pane; it is a dialog in the window-wide modal overlay. */
export async function openHistory(page: Page, pane = 0): Promise<Locator> {
  await (await openAddMenu(page, pane)).getByRole('menuitem', { name: 'Chat history' }).click()
  const dialog = (await overlay(page, 'modal')).getByRole('dialog', { name: 'Chat history' })
  await expect(dialog).toBeVisible()
  return dialog
}

/** The composer's + menu in one pane, open. Its items are menuitems on the menu overlay. */
export async function openAddMenu(page: Page, pane = 0): Promise<Page> {
  await page.locator('.pane').nth(pane).getByRole('button', { name: 'Add', exact: true }).click()
  return overlay(page, 'menu')
}

/** Adds a chat beside one pane, the way the user does: its composer's + menu. */
export async function addPaneBeside(page: Page, pane = 0): Promise<void> {
  await (await openAddMenu(page, pane)).getByRole('menuitem', { name: 'Add a chat beside this one' }).click()
}

/** Tools, Library (shown as Files) or Browser: the side panel's places switch, leading the panel's
    tab line while it is open and beside the window controls while it is closed. */
export async function section(page: Page, name: SectionName): Promise<Locator> {
  const id = name.toLowerCase()
  return page.locator(`.place-switch [data-section="${id}"]`)
}

/** The shell's same-origin React portals live in these native documents. */
export async function overlay(page: Page, slot: 'menu' | 'modal' | 'flyout' | 'notice'): Promise<Page> {
  const find = async () => {
    for (const candidate of page.context().pages()) {
      if (!candidate.isClosed() && await candidate.title() === `Rocket overlay: ${slot}`) return candidate
    }
    return null
  }
  await expect.poll(async () => !!await find()).toBe(true)
  return (await find())!
}
