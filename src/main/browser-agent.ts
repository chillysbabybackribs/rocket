import { nativeImage, session, type WebContents, type WebFrameMain } from 'electron'
import type { AgentTab, BrowserAgentOp, GotoUntil, RouteAction } from '../shared/types.ts'
import { BrowserReadiness } from './browser-readiness.ts'
import { BrowserDownloads } from './browser-downloads.ts'
import { buildA11ySnapshot, digestMaxFor, filterReadByQuery, type AxNode } from './browser-a11y.ts'
import { formatAttachedJson } from './browser-json-attach.ts'
import { formatNetworkDelta, formatReadDelta } from './browser-run-delta.ts'
import { buildHar, harSummary, type HarRequestRow } from './browser-har.ts'
import { SPA_HOOK } from './browser-spa-hook.ts'
import { existsSync, writeFileSync } from 'node:fs'
import { uniquePath } from './download-path.ts'
import { compositeSomMarkers, type SomMarker } from './browser-som-composite.ts'
import { PAGE_LIB, type DigestOptions } from './browser-page-lib.ts'
import type { BrowserPane, TabHandle } from './browser-pane.ts'
import { sameBrowserDocument, toUrl } from './browser-url.ts'
import { verificationHeading, verificationNotice, verificationResponse } from '../shared/browser-verification.ts'
import { cdpPattern, globToRegExp } from './browser-route.ts'
import { answerPendingDialog, browserDialogState, formatBlockingDialog, formatDialogsForRead, untilBrowserDialog, wireBrowserDialogs } from './browser-dialogs.ts'
import type { Attached, LoggedRequest } from './browser-agent-state.ts'
import { clip, modifierBits, sizeOf } from './browser-agent-helpers.ts'
import { BrowserAgentFrames } from './browser-agent-frames.ts'

// The hands of the browser tools. The agent host asks for one thing at a time (shared/types.ts,
// BrowserAgentOp) and this does it to a tab through the DevTools protocol, which Electron lets
// the app speak to its own pages directly: no debugging port, no second browser.
//
// Every tab's debugger is attached by the pane as the tab is made, for the user-agent client-hint
// override (browser-pane.ts); attaching alone enables nothing a page can see. The domains the
// tools need are enabled the first time a tool touches a tab and stay on, so a tab only the user
// browses in is never instrumented. Reading and finding run in an isolated world
// (browser-page-lib.ts); a model's own JavaScript runs in the page's world; clicks and keys are
// real input events, which pages cannot tell from the user's.
//
// Beyond the ready-made operations a model has the protocol itself (`cdp`, with the events it
// asks to keep), so nothing the DevTools protocol can do is out of reach. Frames are driven
// through Electron's WebFrameMain, which reaches cross-origin (out-of-process) frames as well;
// pointer input into a frame goes to the top page at the frame's offset, as a person's would.

const PARTITION = 'persist:browser'
// A page is ready to work with when its document is: the ads, trackers and embeds a heavy page
// goes on loading for many seconds are not waited for. Sites that render content later can be
// waited for explicitly with waitFor; a fixed grace period cannot guarantee that content is ready.
const READY_TIMEOUT_MS = 20_000
const SETTLE_CAP_MS = 5_000
const SHOT_WIDTH = 1280
const SHOT_QUALITY = 72
const REQUEST_LOG = 300
const FETCH_LIMIT = 5_000_000
const CONSOLE_LOG = 500
const SOCKET_LOG = 500
const EVENT_LOG = 2_000

const KEYS: Record<string, { code: number; text?: string }> = {
  Enter: { code: 13, text: '\r' }, Tab: { code: 9 }, Escape: { code: 27 }, Backspace: { code: 8 }, Delete: { code: 46 },
  ArrowLeft: { code: 37 }, ArrowUp: { code: 38 }, ArrowRight: { code: 39 }, ArrowDown: { code: 40 },
  PageUp: { code: 33 }, PageDown: { code: 34 }, End: { code: 35 }, Home: { code: 36 }, Space: { code: 32, text: ' ' },
  Insert: { code: 45 }, ContextMenu: { code: 93 }, CapsLock: { code: 20 },
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`F${i + 1}`, { code: 112 + i }]))
}
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))


export class BrowserAgent {
  private readonly attached = new WeakMap<WebContents, Attached>()
  /** Tabs whose Network and Page domains this has enabled on the current debugger attachment. */
  private readonly enabled = new WeakSet<WebContents>()
  /** chat → the tab its model works in. */
  private readonly workTabs = new Map<string, string>()
  /** chat → the pages its running turn has used. */
  private readonly touched = new Map<string, Set<WebContents>>()
  /** Chats that work out of sight (a fill), and the tabs they opened, which never take the view. */
  private readonly quiet = new Set<string>()
  private readonly quietTabs = new Set<string>()
  /** Browser chats still running, and whether the user has taken the view. */
  private readonly activeChats = new Set<string>()
  private followSuppressed = false
  /** The last JSON body attached to a read, by tab and request, so the next read need not fetch it again. */
  private jsonMemo: { key: string; text: string } | null = null

  private readonly downloads: BrowserDownloads
  private readonly frames: BrowserAgentFrames

  constructor(private readonly pane: BrowserPane) {
    this.downloads = new BrowserDownloads(session.fromPartition(PARTITION), (contents) => this.ownerOf(contents))
    this.frames = new BrowserAgentFrames({
      attach: (tab) => this.attach(tab),
      send: (tab, method, params) => this.send(tab, method, params),
      evaluate: (tab, expression, isolated) => this.evaluate(tab, expression, isolated),
      settle: (tab) => this.settle(tab),
      locate: (tab, target, retry, frame) => this.locate(tab, target, retry, frame),
      viewport: (tab) => this.viewport(tab),
      click: (tab, target, frame) => this.click(tab, target, frame)
    })
    pane.setUserActivityListener(() => {
      if (this.activeChats.size) this.followSuppressed = true
    })
  }

  dispose(): void {
    this.downloads.dispose()
  }

  /** A fill's chat works out of sight: its tabs open behind the page being filled. */
  setQuiet(chat: string, quiet: boolean): void {
    if (quiet) this.quiet.add(chat)
    else this.quiet.delete(chat)
  }

  private open(key: string, background = false): TabHandle {
    this.activeChats.add(key)
    const quiet = background || this.quiet.has(key) || this.followSuppressed
    const tab = this.pane.agentOpen(!quiet)
    if (quiet) this.quietTabs.add(tab.id)
    return tab
  }

  private show(id: string): void {
    if (!this.quietTabs.has(id) && !this.followSuppressed) this.pane.agentShow(id)
  }

  /** The chat whose turn is working in a page (its own tab, or one it touched), or null for the user's alone. */
  private ownerOf(contents: WebContents): string | null {
    for (const [chat, used] of this.touched) if (used.has(contents)) return chat
    for (const [chat, id] of this.workTabs) if (this.pane.agentTab(id)?.contents === contents) return chat
    return null
  }

  async handle(op: BrowserAgentOp): Promise<unknown> {
    // An action may be waiting for page JavaScript that is suspended by a modal. Return
    // the modal to the caller so its next read can answer it and release that action.
    if ('tab' in op && ['goto', 'follow', 'eval', 'click', 'pointer', 'fill', 'type', 'press', 'wait', 'history'].includes(op.op)) {
      const tab = this.tab(op)
      wireBrowserDialogs(tab.contents)
      return untilBrowserDialog(tab.contents, () => this.dispatch({ ...op, tab: tab.id }))
    }
    return this.dispatch(op)
  }

  private async dispatch(op: BrowserAgentOp): Promise<unknown> {
    switch (op.op) {
      case 'engage':
        this.activeChats.add(op.chat)
        return null
      case 'tabs':
        return this.pane.agentTabs()
      case 'open': {
        const key = op.chat ?? ''
        const tab = this.open(key, op.background === true)
        if (!op.background) this.workTabs.set(key, tab.id)
        try {
          if (op.url) await this.navigate(tab, op.url)
        } catch (error) {
          // A background caller cannot clean up a tab whose ID it never received.
          if (op.background) await this.dispatch({ op: 'close', chat: op.chat, tab: tab.id })
          throw error
        }
        return this.info(tab)
      }
      case 'fetch':
        return this.fetch(op)
      case 'info':
        return this.info(this.tab(op))
      case 'close': {
        const key = op.chat ?? ''
        const ref = op.tab ?? this.workTabs.get(key)
        if (!ref) return null
        await this.pane.agentClose(ref)
        this.quietTabs.delete(ref)
        for (const [chat, id] of this.workTabs) if (id === ref) this.workTabs.delete(chat)
        return null
      }
      case 'goto': {
        const tab = this.tab(op)
        const problem = await this.navigate(tab, op.url)
        if (op.until && op.until !== 'none') await this.settleAfterGoto(tab, op.url, op.until, op.untilValue ?? null, op.settleTimeout ?? null)
        return { ...this.info(tab), ...(problem ? { problem } : {}) }
      }
      case 'follow': {
        const tab = this.tab(op)
        const base = tab.contents.getURL()
        if (!base || base === 'about:blank') throw new Error('Open a page before following a link from it.')
        let full: string
        try { full = new URL(op.href, base).href } catch { throw new Error(`"${op.href}" is not a link this tab can follow.`) }
        const problem = await this.navigate(tab, full)
        const until = op.until ?? (new URL(full).hash ? 'hash' : null)
        if (until && until !== 'none') await this.settleAfterGoto(tab, full, until, op.untilValue ?? null, op.settleTimeout ?? null)
        return { ...this.info(tab), ...(problem ? { problem } : {}) }
      }
      case 'read': {
        // With nothing to go to and no tab of its own yet, a model means the page the user is on.
        const tab = this.tab(op, !op.url)
        let problem: string | null = null
        if (op.url) {
          const current = tab.contents.getURL()
          if (!sameBrowserDocument(current, op.url)) {
            problem = await this.navigate(tab, op.url)
          }
        }
        if (op.frame) return this.frames.readFrame(tab, this.frames.frameFor(tab, op.frame)!, op)
        return this.read(tab, op, problem)
      }
      case 'eval': {
        const tab = this.tab(op)
        return await this.evalIn(tab, this.frames.frameFor(tab, op.frame), op.expression, false) ?? null
      }
      case 'click': {
        const tab = this.tab(op)
        await this.click(tab, op.target, this.frames.frameFor(tab, op.frame))
        return null
      }
      case 'pointer':
        return this.frames.pointer(this.tab(op), op)
      case 'cdp': {
        const tab = this.tab(op)
        await this.attach(tab)
        return await tab.contents.debugger.sendCommand(op.method, op.params ?? {}, op.session ?? undefined) ?? null
      }
      case 'cdpEvents': {
        const state = await this.attach(this.tab(op))
        for (const name of op.listen ?? []) if (!state.listen.includes(name)) state.listen.push(name)
        const events = state.events.filter((event) => !op.match || event.method.startsWith(op.match))
        if (op.clear) state.events = state.events.filter((event) => !events.includes(event))
        return { seq: state.eventSeq, listening: state.listen, events }
      }
      case 'frames':
        return this.frames.frameList(this.tab(op))
      case 'upload': {
        const tab = this.tab(op)
        return this.frames.upload(tab, this.frames.frameFor(tab, op.frame), op.target, op.files)
      }
      case 'console': {
        const state = await this.attach(this.tab(op))
        const entries = state.console.filter((entry) => op.since === null || entry.seq > op.since)
        if (op.clear) state.console = []
        return entries
      }
      case 'dialogs': {
        const tab = this.tab(op)
        await this.attach(tab)
        const dialogs = browserDialogState(tab.contents)
        if (op.accept !== null) {
          dialogs.policy = { accept: op.accept, promptText: op.promptText, autoAnswer: true }
          if (dialogs.pending) await answerPendingDialog(tab.contents, op.accept, op.promptText)
        }
        return { answer: dialogs.policy, raised: dialogs.log, pending: dialogs.pending }
      }
      case 'route':
        return this.route(this.tab(op), op.pattern, op.action)
      case 'websockets': {
        const state = await this.attach(this.tab(op))
        const frames = state.socketFrames
        if (op.clear) state.socketFrames = []
        return { open: [...state.sockets.values()], frames }
      }
      case 'request': {
        const tab = this.tab(op)
        const state = await this.attach(tab)
        const request = state.requests.find((entry) => entry.id === op.request)
        if (!request) throw new Error(`There is no request ${op.request} in this tab's log. tab.requests() lists them.`)
        const extra = state.extra.get(request.cdpId)
        let postData = request.detail.postData
        if (postData === null && request.detail.hasPostData) {
          postData = await (this.send(tab, 'Network.getRequestPostData', { requestId: request.cdpId }) as Promise<{ postData: string }>)
            .then((answer) => answer.postData, () => null)
        }
        const { cdpId: _cdpId, detail, ...row } = request
        return {
          ...row, ...detail, postData,
          requestHeaders: extra?.requestHeaders ?? detail.requestHeaders,
          responseHeaders: extra?.responseHeaders ?? detail.responseHeaders
        }
      }
      case 'history': {
        const tab = this.tab(op)
        const state = await this.attach(tab)
        const history = tab.contents.navigationHistory
        if (op.action === 'back' && !history.canGoBack()) throw new Error('This tab has nothing to go back to.')
        if (op.action === 'forward' && !history.canGoForward()) throw new Error('This tab has nothing to go forward to.')
        if (op.action === 'reload') state.readiness.ready = false
        if (op.action === 'back') history.goBack()
        else if (op.action === 'forward') history.goForward()
        else tab.contents.reload()
        await sleep(120)
        await this.whenReady(tab, state)
        return this.info(tab)
      }
      case 'activate': {
        const tab = this.tab(op)
        this.pane.agentShow(tab.id)
        return this.info(tab)
      }
      case 'pdf': {
        const tab = this.tab(op)
        const data = await tab.contents.printToPDF({ landscape: op.landscape ?? false, printBackground: true })
        return { base64: Buffer.from(data).toString('base64'), ...this.info(tab) }
      }
      case 'cookies': {
        const cookies = session.fromPartition(PARTITION).cookies
        if (op.action === 'set') {
          if (!op.cookie?.url) throw new Error('A cookie to set needs at least url, name and value.')
          await cookies.set(op.cookie as unknown as Electron.CookiesSetDetails)
          return null
        }
        if (op.action === 'remove') {
          const { url, name } = (op.cookie ?? {}) as { url?: string; name?: string }
          if (!url || !name) throw new Error('Say which cookie to remove: url and name.')
          await cookies.remove(url, name)
          return null
        }
        return cookies.get((op.filter ?? {}) as Electron.CookiesGetFilter)
      }
      case 'download': {
        const tab = this.tab(op)
        let url: string | null = null
        if (op.url) {
          const base = /^https?:/.test(tab.contents.getURL()) ? tab.contents.getURL() : undefined
          try { url = new URL(op.url, base).href } catch { throw new Error(`"${op.url}" is not an address. Give a full URL, or one relative to the tab's page.`) }
        } else if (!op.target) throw new Error('Say what to download: a url, or a click target that starts the download.')
        const startWithin = url ? 30_000 : 15_000
        const pending = this.downloads.expect(tab.contents, op.chat ?? '', op.saveTo, url, startWithin)
        if (url) tab.contents.downloadURL(url)
        else await this.click(tab, op.target!)
        const entry = await pending
        if (!entry) {
          throw new Error(url
            ? `${url} did not start downloading within ${startWithin / 1000}s. Check the address in browser_read.`
            : `Clicking ${op.target} did not start a download within ${startWithin / 1000}s. Read the page for the real download link and pass it as url.`)
        }
        return this.downloads.settle(entry, op.timeout)
      }
      case 'downloads':
        return this.downloads.since(op.chat ?? '', op.since)
      case 'fill': {
        const tab = this.tab(op)
        const frame = this.frames.frameFor(tab, op.frame)
        // Inside a frame the field is clicked first: that is what moves keyboard focus into it.
        if (frame) await this.click(tab, op.target, frame)
        const how = await this.focusTarget(tab, op.target, op.value, true, frame)
        // The field's old text is selected: typing replaces it, and an empty value deletes it.
        if (how === 'typed') await (op.value ? this.send(tab, 'Input.insertText', { text: op.value }) : this.press(tab, 'Backspace'))
        return null
      }
      case 'type':
        await this.send(this.tab(op), 'Input.insertText', { text: op.text })
        return null
      case 'press': {
        const tab = this.tab(op)
        await this.press(tab, op.key, op.action ?? 'press')
        await this.settle(tab)
        return null
      }
      case 'wait': {
        const tab = this.tab(op)
        return this.wait(tab, op, this.frames.frameFor(tab, op.frame))
      }
      case 'waitSpa':
        return this.waitSpa(this.tab(op), op.timeout)
      case 'mark':
        return this.mark(this.tab(op))
      case 'delta':
        return this.delta(this.tab(op))
      case 'requests': {
        const tab = this.tab(op)
        const { requests } = await this.attach(tab)
        return requests
          .filter((request) => !op.match || request.url.includes(op.match))
          .map(({ cdpId: _cdpId, detail: _detail, ...request }) => request)
      }
      case 'body': {
        const tab = this.tab(op)
        const request = (await this.attach(tab)).requests.find((entry) => entry.id === op.request)
        if (!request) throw new Error(`There is no request ${op.request} in this tab's log.`)
        const { body, base64Encoded } = await this.send(tab, 'Network.getResponseBody', { requestId: request.cdpId }) as { body: string; base64Encoded: boolean }
        return base64Encoded ? { base64: body } : body
      }
      case 'screenshot': {
        const tab = this.tab(op)
        this.show(tab.id)
        await this.attach(tab)
        if (op.fullPage || op.element || op.clip || op.png || op.full) return this.renderShot(tab, op)
        const view = await this.viewport(tab)
        const layout = op.som ? await this.somLayout(tab, op.somMax) : null
        const { drawn, ...shot } = await this.capture(tab, layout)
        return {
          ...shot,
          ...this.info(tab),
          width: shot.width, height: shot.height, viewport: { width: view.width, height: view.height },
          scale: view.width ? shot.width / view.width : 1, origin: { x: 0, y: 0 },
          ...(op.som ? { som: true, markers: drawn } : {})
        }
      }
      case 'har': {
        const tab = this.tab(op)
        const state = await this.attach(tab)
        const since = op.sinceSeq ?? state.scriptMark ?? state.pageStart
        const rows: HarRequestRow[] = state.requests.map(({ id, method, url, kind, status, mime, size }) =>
          ({ id, method, url, kind, status, mime, size }))
        const har = buildHar(rows, since)
        if (op.saveTo) {
          const path = uniquePath(op.saveTo, (candidate) => existsSync(candidate))
          writeFileSync(path, `${JSON.stringify(har, null, 2)}\n`)
          return { path, entries: har.log.entries.length, summary: harSummary(har, tab.contents.getURL()) }
        }
        return har
      }
      case 'rest':
        this.rest(op.chat)
        return null
      case 'forget': {
        this.rest(op.chat)
        const own = this.workTabs.get(op.chat)
        this.workTabs.delete(op.chat)
        this.quiet.delete(op.chat)
        if (own) {
          this.quietTabs.delete(own)
          this.pane.agentClose(own)
        }
        return null
      }
    }
  }

  /**
   * What the tab's page looks like, as a JPEG no wider than a model can use. A picture goes into
   * the model's context whole, so it is kept small: a full-size PNG of a page runs to megabytes.
   */
  private async capture(
    tab: TabHandle,
    som: { markers: SomMarker[]; viewportWidth: number } | null = null
  ): Promise<{ base64: string; mimeType: string; width: number; height: number; drawn: number }> {
    let image = await tab.contents.capturePage()
    if (image.isEmpty()) {
      // A hidden view may have no surface to copy; the protocol renders the page afresh instead.
      const shot = await this.send(tab, 'Page.captureScreenshot', { format: 'jpeg', quality: SHOT_QUALITY }) as { data: string }
      image = nativeImage.createFromBuffer(Buffer.from(shot.data, 'base64'))
    }
    if (image.isEmpty()) throw new Error(`Tab ${tab.id} has nothing drawn to capture.`)
    if (image.getSize().width > SHOT_WIDTH) image = image.resize({ width: SHOT_WIDTH, quality: 'good' })
    let drawn = 0
    if (som && som.viewportWidth > 0) ({ image, drawn } = compositeSomMarkers(image, som.markers, image.getSize().width / som.viewportWidth))
    return { base64: image.toJPEG(SHOT_QUALITY).toString('base64'), mimeType: 'image/jpeg', ...image.getSize(), drawn }
  }

  /** Where the Set-of-Marks badges go: the visible controls' corners in viewport CSS pixels, by the refs a click takes. */
  private async somLayout(tab: TabHandle, max: number | null | undefined): Promise<{ markers: SomMarker[]; viewportWidth: number }> {
    const layout = await this.evaluate(tab, `__rocket.somMarkers(${max ?? 40})`, true) as { markers?: SomMarker[]; viewportWidth?: number } | null
    return { markers: layout?.markers ?? [], viewportWidth: layout?.viewportWidth ?? 0 }
  }

  /** The layout viewport in CSS pixels, and how far the page is scrolled. */
  private async viewport(tab: TabHandle): Promise<{ x: number; y: number; width: number; height: number; contentWidth: number; contentHeight: number }> {
    const metrics = await this.send(tab, 'Page.getLayoutMetrics') as {
      cssLayoutViewport: { pageX: number; pageY: number; clientWidth: number; clientHeight: number }
      cssContentSize: { width: number; height: number }
    }
    const { pageX, pageY, clientWidth, clientHeight } = metrics.cssLayoutViewport
    return { x: pageX, y: pageY, width: clientWidth, height: clientHeight, contentWidth: metrics.cssContentSize.width, contentHeight: metrics.cssContentSize.height }
  }

  /** A screenshot the protocol renders: the whole page, one element, a clip, PNG or full size. */
  private async renderShot(tab: TabHandle, op: Extract<BrowserAgentOp, { op: 'screenshot' }>): Promise<unknown> {
    let view = await this.viewport(tab)
    let area = { x: view.x, y: view.y, width: view.width, height: view.height }
    if (op.element) {
      const box = await this.evaluate(tab, `__rocket.box(${JSON.stringify(op.element)})`, true) as { x: number; y: number; width: number; height: number }
      view = await this.viewport(tab)
      area = { x: box.x + view.x, y: box.y + view.y, width: box.width, height: box.height }
    } else if (op.clip) area = { x: op.clip.x + view.x, y: op.clip.y + view.y, width: op.clip.width, height: op.clip.height }
    else if (op.fullPage) area = { x: 0, y: 0, width: view.contentWidth, height: view.contentHeight }
    if (area.width < 1 || area.height < 1) throw new Error('There is nothing to capture: the area is empty.')
    const beyond = Boolean(op.fullPage || op.element || op.clip)
    const shot = await this.send(tab, 'Page.captureScreenshot', {
      format: op.png ? 'png' : 'jpeg', ...(op.png ? {} : { quality: SHOT_QUALITY }),
      clip: { ...area, scale: 1 }, captureBeyondViewport: beyond
    }) as { data: string }
    let image = nativeImage.createFromBuffer(Buffer.from(shot.data, 'base64'))
    if (image.isEmpty()) throw new Error(`Tab ${tab.id} has nothing drawn to capture.`)
    if (!op.full && image.getSize().width > SHOT_WIDTH) image = image.resize({ width: SHOT_WIDTH, quality: 'good' })
    const size = image.getSize()
    const origin = { x: area.x - view.x, y: area.y - view.y }
    let drawn = 0
    if (op.som) {
      // Only controls in the viewport get badges, so a full-page shot marks its visible part.
      const layout = await this.somLayout(tab, op.somMax)
      const markers = layout.markers.map((marker) => ({ ...marker, left: marker.left - origin.x, top: marker.top - origin.y }))
      ;({ image, drawn } = compositeSomMarkers(image, markers, size.width / area.width))
    }
    return {
      base64: (op.png ? image.toPNG() : image.toJPEG(SHOT_QUALITY)).toString('base64'),
      mimeType: op.png ? 'image/png' : 'image/jpeg',
      ...this.info(tab),
      width: size.width, height: size.height, viewport: { width: view.width, height: view.height },
      scale: size.width / area.width, origin,
      ...(op.som ? { som: true, markers: drawn } : {})
    }
  }

  // ── Tabs ────────────────────────────────────────────────────────────

  /** The tab an operation is for: the one it names, or the calling chat's own. */
  private tab(op: { chat: string | null; tab: string | null; background?: boolean }, preferActive = false): TabHandle {
    // Host watchers read a named tab without claiming it as model activity or changing selection.
    if (op.background && op.tab) return this.resolve(op.chat ?? '', op.tab, preferActive)
    const key = op.chat ?? ''
    this.activeChats.add(key)
    const tab = this.resolve(key, op.tab, preferActive)
    let used = this.touched.get(key)
    if (!used) this.touched.set(key, used = new Set())
    used.add(tab.contents)
    this.show(tab.id)
    return tab
  }

  private resolve(key: string, name: string | null, preferActive: boolean): TabHandle {
    if (name) {
      const named = this.pane.agentTab(name)
      if (!named) throw new Error(`There is no tab ${name}. Open tabs: ${this.pane.agentTabs().map((tab) => tab.id).join(', ') || 'none'}.`)
      return named
    }
    const own = this.pane.agentTab(this.workTabs.get(key) ?? '')
    if (own) return own
    const active = preferActive ? this.pane.agentActive() : null
    if (active) return active
    const opened = this.open(key)
    this.workTabs.set(key, opened.id)
    return opened
  }

  /**
   * A turn has ended. The pages it used stop running at full speed out of sight; the next tool
   * call that touches one wakes it again. Calls that could not be tied to a chat share a key of
   * their own, which rests with every turn.
   */
  private rest(chat: string): void {
    this.activeChats.delete(chat)
    this.activeChats.delete('')
    if (!this.activeChats.size) this.followSuppressed = false
    for (const key of [chat, '']) {
      for (const contents of this.touched.get(key) ?? []) {
        const state = this.attached.get(contents)
        if (contents.isDestroyed() || !state?.awake) continue
        contents.setBackgroundThrottling(true)
        state.awake = false
      }
      this.touched.delete(key)
    }
  }

  private info(tab: TabHandle): Pick<AgentTab, 'id' | 'url' | 'title'> {
    const url = tab.contents.getURL()
    return { id: tab.id, url: url === 'about:blank' ? '' : url, title: tab.contents.getTitle() }
  }

  /** Go to an address and wait for the page's document. Returns what went wrong, if anything did. */
  private async navigate(tab: TabHandle, input: string): Promise<string | null> {
    // Callers decide whether to follow this tab before navigation; keeping this routine view-neutral
    // also lets a read aimed at a background tab stay there.
    const url = toUrl(input)
    if (!url) throw new Error('There is no address to go to.')
    // Attached first, so the requests the page makes while loading are in the log.
    const state = await this.attach(tab)
    state.readiness.ready = false
    let problem: string | null = null
    // Chromium's error page counts as ready before loadURL rejects, so the failure is heard here.
    const failed = (_event: unknown, code: number, description: string, failedUrl: string, mainFrame: boolean): void => {
      if (!mainFrame || code === -3) return
      problem = `The page could not be loaded (${description || code}): ${failedUrl}`
      state.readiness.ready = true
    }
    tab.contents.on('did-fail-load', failed)
    void tab.contents.loadURL(url).catch((error: unknown) => {
      // A redirect the page makes itself aborts the first load; that is not a failure.
      const message = error instanceof Error ? error.message : String(error)
      if (/ERR_ABORTED/.test(message)) return
      problem ??= message
      state.readiness.ready = true
    })
    try {
      await this.whenReady(tab, state)
    } finally {
      if (!tab.contents.isDestroyed()) tab.contents.off('did-fail-load', failed)
    }
    return problem ?? (state.readiness.ready ? null : `The page had not finished parsing after ${READY_TIMEOUT_MS / 1000}s`)
  }

  /** After an action: if it started a navigation, wait for the new page's document. */
  private async settle(tab: TabHandle): Promise<void> {
    await sleep(60)
    const state = this.attached.get(tab.contents)
    if (state && !state.readiness.ready) await this.whenReady(tab, state)
  }

  private async whenReady(tab: TabHandle, state: Attached): Promise<void> {
    if (tab.contents.isDestroyed()) return
    await state.readiness.wait(READY_TIMEOUT_MS)
  }

  // ── The DevTools protocol ───────────────────────────────────────────

  private async attach(tab: TabHandle): Promise<Attached> {
    const { contents } = tab
    let state = this.attached.get(contents)
    // A tab a model works in is usually hidden, and a hidden page is throttled: timers slow to a
    // crawl and nothing is drawn. While a turn uses it, it keeps running at full speed out of sight.
    const wake = (attached: Attached): void => {
      if (attached.awake) return
      contents.setBackgroundThrottling(false)
      attached.awake = true
    }
    // The pane attaches every tab as it is made (browser-pane.ts), so being attached does not
    // mean this tab's domains are enabled yet; `enabled` tracks that for the current attachment.
    if (state && this.enabled.has(contents) && contents.debugger.isAttached()) {
      wake(state)
      return state
    }
    if (!contents.debugger.isAttached()) {
      try {
        contents.debugger.attach('1.3')
      } catch (error) {
        throw new Error(`Tab ${tab.id} cannot be driven right now (${error instanceof Error ? error.message : String(error)}). If its DevTools are open, close them.`)
      }
    }
    if (!state) {
      const fresh: Attached = {
        world: null, requests: [], requestSeq: 0, pageStart: 0, readiness: new BrowserReadiness(), awake: false,
        scriptMark: null, readSnapshot: null, urlAtMark: null, spaHookInstalled: false,
        console: [], consoleSeq: 0,
        routes: [], sockets: new Map(), socketFrames: [], socketSeq: 0, listen: [], events: [], eventSeq: 0,
        extra: new Map(), chooser: null, drag: null
      }
      state = fresh
      this.attached.set(contents, fresh)
      wireBrowserDialogs(contents)
      contents.debugger.on('message', (_event, method, params, sessionId) =>
        this.onProtocol(contents, fresh, method, params as Record<string, unknown>, sessionId || null))
      // Opening DevTools detaches the debugger. The pane re-attaches when they close; the domains
      // this needs come back on the next tool call. Routes go with the attachment.
      contents.debugger.on('detach', () => { fresh.world = null; fresh.routes = []; this.enabled.delete(contents) })
      // Electron's own console event, not Runtime.enable: pages can detect the protocol's console
      // domain, and this hears every frame, uncaught errors included.
      contents.on('console-message', (details) => {
        const message = details as unknown as { level: string; message: string; lineNumber: number; sourceId: string; frame?: WebFrameMain | null }
        let frame: string | null = null
        try { frame = message.frame && message.frame !== contents.mainFrame ? message.frame.url : null } catch { frame = null }
        fresh.console.push({ seq: ++fresh.consoleSeq, level: message.level, text: message.message, source: message.sourceId, line: message.lineNumber, frame, at: Date.now() })
        if (fresh.console.length > CONSOLE_LOG) fresh.console.shift()
      })
      contents.on('did-navigate', () => { fresh.world = null; fresh.spaHookInstalled = false })
      contents.on('did-start-navigation', (details) => {
        if (!details.isMainFrame || details.isSameDocument) return
        fresh.pageStart = fresh.requestSeq
        fresh.readiness.ready = false
      })
      contents.on('dom-ready', () => {
        fresh.readiness.ready = true
        if (this.pane.isAgentTab(tab.id)) void this.injectSpaHook(tab, fresh)
      })
      // A navigation that fails or becomes a download leaves the old document, which is ready.
      contents.on('did-stop-loading', () => { fresh.readiness.ready = true })
      contents.once('destroyed', () => { fresh.readiness.ready = true })
    }
    state.world = null
    wake(state)
    await contents.debugger.sendCommand('Network.enable')
    await contents.debugger.sendCommand('Page.enable')
    // A tab working in the background still behaves as the focused page it would be for a person.
    await contents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
    this.enabled.add(contents)
    wireBrowserDialogs(contents)
    // Page script cannot run while a JS dialog is open; skip until it is answered.
    if (!browserDialogState(contents).pending) await this.injectSpaHook(tab, state)
    return state
  }

  private async send(tab: TabHandle, method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    await this.attach(tab)
    return tab.contents.debugger.sendCommand(method, params)
  }

  private onProtocol(contents: WebContents, state: Attached, method: string, params: Record<string, unknown>, sessionId: string | null): void {
    if (state.listen.some((name) => method.startsWith(name))) {
      state.events.push({ seq: ++state.eventSeq, method, params, session: sessionId })
      if (state.events.length > EVENT_LOG) state.events.shift()
    }
    if (sessionId) return
    if (method === 'Page.fileChooserOpened') {
      state.chooser = Number(params.backendNodeId)
      return
    }
    if (method === 'Input.dragIntercepted') {
      state.drag = params.data
      return
    }
    if (method === 'Fetch.requestPaused') {
      void this.answerRoute(contents, state, params)
      return
    }
    if (method === 'Network.webSocketCreated') {
      state.sockets.set(String(params.requestId), String(params.url))
      return
    }
    if (method === 'Network.webSocketClosed') {
      state.sockets.delete(String(params.requestId))
      return
    }
    if (method === 'Network.webSocketFrameSent' || method === 'Network.webSocketFrameReceived') {
      const frame = params.response as { opcode: number; payloadData: string }
      state.socketFrames.push({
        seq: ++state.socketSeq, dir: method.endsWith('Sent') ? 'sent' : 'received', url: state.sockets.get(String(params.requestId)) ?? '',
        opcode: frame.opcode, data: frame.payloadData, at: Date.now()
      })
      if (state.socketFrames.length > SOCKET_LOG) state.socketFrames.shift()
      return
    }
    if (method === 'Network.requestWillBeSentExtraInfo' || method === 'Network.responseReceivedExtraInfo') {
      const id = String(params.requestId)
      const entry = state.extra.get(id) ?? {}
      if (method === 'Network.requestWillBeSentExtraInfo') entry.requestHeaders = params.headers as Record<string, string>
      else entry.responseHeaders = params.headers as Record<string, string>
      state.extra.set(id, entry)
      if (state.extra.size > REQUEST_LOG * 2) state.extra.delete(state.extra.keys().next().value!)
      return
    }
    if (method === 'Network.requestWillBeSent') {
      const request = params.request as { url: string; method: string; headers?: Record<string, string>; postData?: string; hasPostData?: boolean }
      if (!/^https?:/.test(request.url)) return
      const initiator = params.initiator as { type?: string; url?: string } | undefined
      state.requests.push({
        id: `r${++state.requestSeq}`, cdpId: String(params.requestId), method: request.method, url: request.url,
        kind: String(params.type ?? ''), status: null, mime: '', size: null,
        detail: {
          requestHeaders: request.headers ?? {}, postData: request.postData ?? null, hasPostData: Boolean(request.hasPostData),
          initiator: initiator ? [initiator.type, initiator.url].filter(Boolean).join(' ') : null,
          statusText: null, responseHeaders: null, remote: null, protocol: null, fromCache: false, failure: null,
          startedAt: Date.now(), finishedAt: null
        }
      })
      if (state.requests.length > REQUEST_LOG) state.requests.shift()
      return
    }
    if (method !== 'Network.responseReceived' && method !== 'Network.loadingFinished' && method !== 'Network.loadingFailed') return
    const logged = state.requests.findLast((entry) => entry.cdpId === params.requestId)
    if (!logged) return
    if (method === 'Network.responseReceived') {
      const response = params.response as {
        status: number; mimeType: string; statusText?: string; headers?: Record<string, string>
        remoteIPAddress?: string; remotePort?: number; protocol?: string; fromDiskCache?: boolean
      }
      logged.status = response.status
      logged.mime = response.mimeType
      logged.detail.statusText = response.statusText ?? null
      logged.detail.responseHeaders = response.headers ?? null
      logged.detail.remote = response.remoteIPAddress ? `${response.remoteIPAddress}:${response.remotePort ?? ''}` : null
      logged.detail.protocol = response.protocol ?? null
      logged.detail.fromCache = Boolean(response.fromDiskCache)
    } else if (method === 'Network.loadingFailed') {
      logged.detail.failure = String(params.errorText ?? 'failed')
      logged.detail.finishedAt = Date.now()
    } else {
      logged.size = Number(params.encodedDataLength)
      logged.detail.finishedAt = Date.now()
    }
  }

  // ── Routes ──────────────────────────────────────────────────────────

  /** Add, replace or remove a route; the Fetch domain is on exactly while there are routes. */
  private async route(tab: TabHandle, pattern: string | null, action: RouteAction | null): Promise<unknown> {
    const state = await this.attach(tab)
    if (pattern === null) state.routes = []
    else {
      state.routes = state.routes.filter((route) => route.pattern !== pattern)
      if (action) state.routes.push({ pattern, match: globToRegExp(pattern), action, hits: 0 })
    }
    if (state.routes.length) {
      await this.send(tab, 'Fetch.enable', { patterns: state.routes.map((route) => ({ urlPattern: cdpPattern(route.pattern), requestStage: 'Request' })) })
    } else await this.send(tab, 'Fetch.disable').catch(() => null)
    return state.routes.map(({ pattern: glob, action: what, hits }) => ({ pattern: glob, action: what, hits }))
  }

  private async answerRoute(contents: WebContents, state: Attached, params: Record<string, unknown>): Promise<void> {
    const requestId = String(params.requestId)
    const request = params.request as { url: string; headers?: Record<string, string> }
    const send = (method: string, args: Record<string, unknown>): Promise<unknown> => contents.debugger.sendCommand(method, { requestId, ...args })
    const route = state.routes.findLast((entry) => entry.match.test(request.url))
    try {
      if (!route) return void await send('Fetch.continueRequest', {})
      route.hits++
      const { action } = route
      if (action.abort) return void await send('Fetch.failRequest', { errorReason: 'BlockedByClient' })
      if (action.status !== undefined || action.body !== undefined) {
        const body = action.body === undefined ? '' : action.base64 ? action.body : Buffer.from(action.body).toString('base64')
        return void await send('Fetch.fulfillRequest', {
          responseCode: action.status ?? 200,
          responseHeaders: Object.entries(action.headers ?? {}).map(([name, value]) => ({ name, value: String(value) })),
          body
        })
      }
      const headers = action.requestHeaders ? { ...(request.headers ?? {}), ...action.requestHeaders } : null
      await send('Fetch.continueRequest', {
        ...(action.url ? { url: action.url } : {}),
        ...(action.method ? { method: action.method } : {}),
        ...(action.postData !== undefined ? { postData: Buffer.from(action.postData).toString('base64') } : {}),
        ...(headers ? { headers: Object.entries(headers).map(([name, value]) => ({ name, value: String(value) })) } : {})
      })
    } catch {
      // A paused request must always be let go, or the page hangs on it.
      await send('Fetch.continueRequest', {}).catch(() => {})
    }
  }

  private evalIn(tab: TabHandle, frame: WebFrameMain | null, expression: string, isolated: boolean): Promise<unknown> {
    return frame ? this.frames.frameEval(frame, expression, isolated) : this.evaluate(tab, expression, isolated)
  }

  /**
   * Run JavaScript in the tab: in the page's own world, or in the isolated one that holds the
   * page library. A navigation throws the isolated world away, so one stale failure is retried
   * in a new one.
   */
  private async evaluate(tab: TabHandle, expression: string, isolated: boolean, retry = true): Promise<unknown> {
    const state = await this.attach(tab)
    let contextId: number | undefined
    if (isolated) {
      if (state.world === null) {
        const { frameTree } = await tab.contents.debugger.sendCommand('Page.getFrameTree') as { frameTree: { frame: { id: string } } }
        const made = await tab.contents.debugger.sendCommand('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'rocket' }) as { executionContextId: number }
        await tab.contents.debugger.sendCommand('Runtime.evaluate', { expression: PAGE_LIB, contextId: made.executionContextId })
        state.world = made.executionContextId
      }
      contextId = state.world
    }
    let out: { result?: { value?: unknown }; exceptionDetails?: { text?: string; exception?: { description?: string; value?: unknown } } }
    try {
      out = await tab.contents.debugger.sendCommand('Runtime.evaluate', {
        expression, awaitPromise: true, returnByValue: true, userGesture: true, ...(contextId === undefined ? {} : { contextId })
      }) as typeof out
    } catch (error) {
      const stale = /context|navigat|target closed/i.test(error instanceof Error ? error.message : '')
      if (!stale || !retry) throw error
      state.world = null
      await this.settle(tab)
      return this.evaluate(tab, expression, isolated, false)
    }
    const thrown = out.exceptionDetails
    if (thrown) {
      const detail = thrown.exception?.description ?? (thrown.exception?.value === undefined ? thrown.text : String(thrown.exception.value)) ?? 'The script threw'
      // The page library's own errors are sentences for the model; the stack under them is noise.
      throw new Error(isolated ? detail.replace(/^Error: /, '').split('\n')[0]! : detail.split('\n').slice(0, 4).join('\n'))
    }
    return out.result?.value
  }

  // ── Operations ──────────────────────────────────────────────────────

  private readHeader(url: string, title: string, id: string, problem: string | null, dialogs: string): string {
    let hash = '(no hash)'
    let route = ''
    if (url) {
      try {
        const parsed = new URL(url)
        hash = parsed.hash || '(no hash)'
        if (/#\/record\//i.test(parsed.hash)) route = 'route: detail (hash record)'
        else if (parsed.pathname.includes('/spa') && !parsed.hash) route = 'route: list (SPA home)'
      } catch {
        hash = '(url not parseable)'
      }
    }
    const lines = [`# ${title || '(untitled)'}`, `hash: ${hash}`, ...(route ? [route] : []), `${url || '(blank tab)'}  ·  tab ${id}`]
    if (problem) lines.push(`(${problem})`)
    return lines.join('\n') + dialogs
  }

  private async readA11y(tab: TabHandle, maxRefs: number, query: string | null): Promise<string> {
    await this.send(tab, 'Accessibility.enable')
    await this.send(tab, 'DOM.enable')
    const { nodes } = await this.send(tab, 'Accessibility.getFullAXTree', {}) as { nodes: AxNode[] }
    const { text, pins } = buildA11ySnapshot(nodes, maxRefs, query)
    if (pins.length) await this.evaluate(tab, '0', true)
    for (const pin of pins) await this.pinA11yRef(tab, pin.ref, pin.backendDOMNodeId)
    return text
  }

  private async pinA11yRef(tab: TabHandle, ref: string, backendDOMNodeId: number): Promise<void> {
    const resolved = await this.send(tab, 'DOM.resolveNode', { backendNodeId: backendDOMNodeId }) as { object?: { objectId: string } }
    if (!resolved.object?.objectId) return
    const state = await this.attach(tab)
    if (state.world === null) await this.evaluate(tab, '1', true)
    await tab.contents.debugger.sendCommand('Runtime.callFunctionOn', {
      objectId: resolved.object.objectId,
      functionDeclaration: 'function(id){ return __rocket.pinRef(id, this); }',
      arguments: [{ value: ref }],
      contextId: state.world!,
      userGesture: true,
      silent: true
    })
  }

  private async read(tab: TabHandle, op: Extract<BrowserAgentOp, { op: 'read' }>, problem: string | null): Promise<string> {
    const { id, url, title } = this.info(tab)
    wireBrowserDialogs(tab.contents)
    const dialogState = browserDialogState(tab.contents)
    if (op.answerDialog !== null && op.answerDialog !== undefined) {
      await answerPendingDialog(tab.contents, op.answerDialog, dialogState.policy.promptText)
    }
    if (dialogState.pending) {
      const note = formatBlockingDialog(dialogState.pending) + formatDialogsForRead(dialogState.sinceRead.splice(0))
      return this.readHeader(url, title, id, problem, note)
    }
    const state = await this.attach(tab)
    const documentResponse = state.requests.findLast(request => request.kind === 'Document'
      && request.url.split('#')[0] === url.split('#')[0])
    if (problem) throw new Error(problem)
    // HTTP challenges still have a usable document. Return the tab before rejecting its status,
    // including reads attached after navigation when the original response was not recorded.
    const heading = String(await this.evalIn(tab, null, 'document.querySelector("h1")?.innerText || ""', false).catch(() => ''))
    if (verificationResponse(documentResponse?.detail.responseHeaders) || verificationHeading(title) || verificationHeading(heading)) {
      return verificationNotice(id, url)
    }
    if (documentResponse?.status && documentResponse.status >= 400) {
      throw new Error(`HTTP ${documentResponse.status} reading ${url}. Try another primary source or web_read.`)
    }
    const dialogNote = formatDialogsForRead(dialogState.sinceRead.splice(0))
    const parts = [this.readHeader(url, title, id, problem, dialogNote)]
    if (op.focus === 'a11y' && url) {
      parts.push(await this.readA11y(tab, op.max ?? 120, op.query ?? null))
    } else if (op.focus !== 'network' && op.focus !== 'a11y' && url) {
      await this.untilText(tab)
      const digestMax = digestMaxFor(op.query ?? null, op.max)
      const options: DigestOptions = { focus: op.focus, selector: op.selector, max: digestMax }
      let body = String(await this.evaluate(tab, `__rocket.digest(${JSON.stringify(options)})`, true))
      if (op.query) body = filterReadByQuery(body, op.query, op.max)
      parts.push(body)
    }
    if (op.focus === 'all' || op.focus === 'network') {
      const all = op.focus === 'network'
      const calls = state.requests.filter((request) => all || (Number(request.id.slice(1)) > state.pageStart && /^(XHR|Fetch)$/i.test(request.kind)))
      const shown = calls.slice(all ? -(op.max ?? 80) : -12)
      if (shown.length) {
        parts.push(`## ${all ? 'Requests' : 'Data requests the page made'}${calls.length > shown.length ? ` (last ${shown.length} of ${calls.length})` : ''}\n`
          + shown.map((request) =>
            `${request.id} ${request.method} ${request.status ?? '…'} ${request.mime.replace(/^application\//, '') || request.kind} ${sizeOf(request.size)} ${clip(request.url, 160)}`
          ).join('\n'))
      } else if (all) parts.push('(No requests logged. The log starts when a tool first touches the tab; reload to capture a page\'s own.)')
    }
    if (op.attachJson !== false && op.focus !== 'network' && url) {
      const jsonCalls = state.requests.filter((request) =>
        Number(request.id.slice(1)) > state.pageStart && /^(XHR|Fetch)$/i.test(request.kind)
      )
      const attached = await this.attachJsonFromLog(tab, jsonCalls)
      if (attached) parts.push(attached)
    }
    // A frame's content is not in the page's reading; saying the frames are there is what lets a
    // model reach into them.
    const frames = this.frames.frameList(tab).filter((frame) => frame.url && frame.url !== 'about:blank')
    if (frames.length && op.focus !== 'network') {
      parts.push(`## Frames (read or act inside with frame: id)\n${frames.map((frame) => `${'  '.repeat(frame.depth)}${frame.id}${frame.name ? ` "${frame.name}"` : ''} ${clip(frame.url, 140)}`).join('\n')}`)
    }
    return parts.join('\n\n')
  }

  private async injectSpaHook(tab: TabHandle, state?: Attached): Promise<void> {
    if (!this.pane.isAgentTab(tab.id)) return
    const attached = state ?? this.attached.get(tab.contents)
    if (attached?.spaHookInstalled) return
    try {
      await this.attach(tab)
      await tab.contents.debugger.sendCommand('Runtime.evaluate', { expression: SPA_HOOK })
      const probe = await tab.contents.debugger.sendCommand('Runtime.evaluate', {
        expression: 'Boolean(globalThis.__rocketSpaHook)', returnByValue: true
      }) as { result?: { value?: boolean } }
      if (probe.result?.value && attached) attached.spaHookInstalled = true
    } catch {
      // Non-http pages or destroyed views.
    }
    try {
      await tab.contents.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: SPA_HOOK })
    } catch {
      // Debugger may be unavailable on this view.
    }
  }

  private async attachJsonFromLog(tab: TabHandle, calls: LoggedRequest[]): Promise<string | null> {
    const candidate = [...calls].reverse().find((request) =>
      request.method === 'GET' && request.status === 200 && /json/i.test(request.mime) && request.cdpId
    )
    if (!candidate) return null
    // A read repeats the same page's latest JSON until the page makes another request, so the
    // last body is kept. One entry is enough and bounds the memory.
    const key = `${tab.id}:${candidate.cdpId}`
    if (this.jsonMemo?.key === key) return this.jsonMemo.text
    try {
      const { body, base64Encoded } = await this.send(tab, 'Network.getResponseBody', { requestId: candidate.cdpId }) as { body: string; base64Encoded: boolean }
      if (base64Encoded) return null
      const text = formatAttachedJson(candidate.id, body)
      this.jsonMemo = { key, text }
      return text
    } catch {
      return null
    }
  }

  private async mark(tab: TabHandle): Promise<null> {
    const state = await this.attach(tab)
    await this.injectSpaHook(tab, state)
    state.scriptMark = state.requestSeq
    state.urlAtMark = tab.contents.getURL()
    state.readSnapshot = String(await this.evaluate(tab, `__rocket.digest(${JSON.stringify({ focus: 'elements', selector: null, max: 60 } satisfies DigestOptions)})`, true).catch(() => ''))
    return null
  }

  private async delta(tab: TabHandle): Promise<string | null> {
    const state = this.attached.get(tab.contents)
    if (!state || state.scriptMark === null) return null
    const parts: string[] = []
    const network = formatNetworkDelta(state.requests, state.scriptMark)
    if (network) parts.push(network)
    const url = tab.contents.getURL()
    if (state.urlAtMark && url !== state.urlAtMark) parts.push(`## Since script started (location)\n${state.urlAtMark} → ${url}`)
    if (state.readSnapshot) {
      const now = String(await this.evaluate(tab, `__rocket.digest(${JSON.stringify({ focus: 'elements', selector: null, max: 60 } satisfies DigestOptions)})`, true).catch(() => ''))
      const page = formatReadDelta(state.readSnapshot, now)
      if (page) parts.push(page)
    }
    state.scriptMark = null
    state.readSnapshot = null
    state.urlAtMark = null
    return parts.length ? parts.join('\n\n') : null
  }

  private async waitSpa(tab: TabHandle, timeout: number): Promise<null> {
    await this.injectSpaHook(tab)
    const start = Number(await this.evaluate(tab, 'globalThis.__rocketSpaNavigation?.seq ?? 0', false) ?? 0)
    const deadline = Date.now() + timeout
    for (;;) {
      const seq = Number(await this.evaluate(tab, 'globalThis.__rocketSpaNavigation?.seq ?? 0', false) ?? 0)
      if (seq > start) return null
      if (Date.now() >= deadline) {
        throw new Error(`Waited ${timeout}ms for a client-side route change (pushState/replaceState/popstate). The page is at ${tab.contents.getURL()}.`)
      }
      await sleep(50)
    }
  }

  /** Bounded wait after goto for hash routes, title, or a matching XHR (opt-in). */
  /**
   * A page built by script (x.com) is parsed long before it has anything to read, and its frame
   * comes before its content. With little text, wait until the text holds still for two checks,
   * at most SETTLE_CAP_MS; a page that already has text costs one check.
   */
  private async untilText(tab: TabHandle): Promise<void> {
    const length = async (): Promise<number> => Number(await this.evaluate(tab, 'document.body?.innerText.length ?? 0', true)) || 0
    const deadline = Date.now() + SETTLE_CAP_MS
    let last = await length()
    if (last >= 200) return
    let still = 0
    while (Date.now() < deadline) {
      await sleep(400)
      const now = await length()
      still = now > 0 && now === last ? still + 1 : 0
      if (still >= 2) return
      last = now
    }
  }

  private async settleAfterGoto(
    tab: TabHandle, url: string, until: GotoUntil, untilValue: string | null, settleTimeout: number | null
  ): Promise<void> {
    const deadline = Date.now() + Math.min(Math.max(settleTimeout ?? SETTLE_CAP_MS, 100), 15_000)
    const state = await this.attach(tab)
    if (until === 'hash') {
      let want: string
      try { want = new URL(url).hash } catch { return }
      if (!want) return
      for (;;) {
        const hash = String(await this.evaluate(tab, 'location.hash', false) ?? '')
        if (hash === want) return
        if (Date.now() >= deadline) throw new Error(`After goto, hash stayed ${hash || '(empty)'} instead of ${want} within ${settleTimeout ?? SETTLE_CAP_MS}ms.`)
        await sleep(50)
      }
    }
    if (until === 'title') {
      const want = untilValue?.trim() ?? ''
      for (;;) {
        const title = tab.contents.getTitle()
        if (title && (!want || title.includes(want))) return
        if (Date.now() >= deadline) throw new Error(`After goto, title "${title}" never matched${want ? ` "${want}"` : ''} within ${settleTimeout ?? SETTLE_CAP_MS}ms.`)
        await sleep(50)
      }
    }
    if (until === 'request') {
      const match = untilValue?.trim() ?? ''
      if (!match) throw new Error('tab.goto(..., { until: "request", untilValue: "url fragment" }) needs untilValue.')
      for (;;) {
        const hit = state.requests.find((request) =>
          request.url.includes(match) && request.status === 200 && Number(request.id.slice(1)) > state.pageStart
        )
        if (hit) return
        if (Date.now() >= deadline) throw new Error(`After goto, no GET ${match} with status 200 appeared within ${settleTimeout ?? SETTLE_CAP_MS}ms.`)
        await sleep(50)
      }
    }
  }

  private async locate(tab: TabHandle, target: string, retry = true, frame: WebFrameMain | null = null): Promise<{ x: number; y: number }> {
    try {
      return await this.evalIn(tab, frame, `__rocket.locate(${JSON.stringify(target)})`, true) as { x: number; y: number }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      const stale = /no longer on the page|Nothing on the page says/.test(msg)
      if (!stale || !retry) {
        if (/no longer on the page/.test(msg)) {
          throw new Error(`${target} is stale. Read the page again (capture a new snapshot) for current refs.`)
        }
        throw error
      }
      await this.evalIn(tab, frame, `__rocket.digest(${JSON.stringify({ focus: 'elements', selector: null, max: 150 } satisfies DigestOptions)})`, true)
      return this.locate(tab, target, false, frame)
    }
  }

  private async focusTarget(tab: TabHandle, target: string, value: string, retry = true, frame: WebFrameMain | null = null): Promise<'typed' | 'set'> {
    try {
      return await this.evalIn(tab, frame, `__rocket.focus(${JSON.stringify(target)}, ${JSON.stringify(value)})`, true) as 'typed' | 'set'
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      const stale = /no longer on the page|Nothing on the page says/.test(msg)
      if (!stale || !retry) {
        if (/no longer on the page/.test(msg)) {
          throw new Error(`${target} is stale. Read the page again (capture a new snapshot) for current refs.`)
        }
        throw error
      }
      await this.evalIn(tab, frame, `__rocket.digest(${JSON.stringify({ focus: 'elements', selector: null, max: 150 } satisfies DigestOptions)})`, true)
      return this.focusTarget(tab, target, value, false, frame)
    }
  }

  /** A real click at the target's centre; if it starts a navigation, the new page is waited for. */
  private async click(tab: TabHandle, target: string, frame: WebFrameMain | null = null): Promise<void> {
    const { x, y } = await this.frames.spotOf(tab, frame, { target, x: null, y: null })
    const point = { x, y, button: 'left', clickCount: 1 }
    await this.send(tab, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await this.send(tab, 'Input.dispatchMouseEvent', { type: 'mousePressed', ...point })
    await this.send(tab, 'Input.dispatchMouseEvent', { type: 'mouseReleased', ...point })
    await this.settle(tab)
  }

  private async press(tab: TabHandle, combo: string, action: 'press' | 'down' | 'up' = 'press'): Promise<void> {
    const names = combo.length > 1 ? combo.split('+').map((part) => part.trim()).filter(Boolean) : [combo]
    const name = names.pop() ?? ''
    const modifiers = modifierBits(names.join('+'))
    const known = KEYS[name]
    if (!known && name.length !== 1) throw new Error(`"${name}" is not a key this knows. Keys: ${Object.keys(KEYS).join(', ')}, or one character.`)
    const key = known
      ? { key: name === 'Space' ? ' ' : name, code: name, windowsVirtualKeyCode: known.code, ...(known.text && !modifiers ? { text: known.text } : {}) }
      : { key: name, code: /[a-z]/i.test(name) ? `Key${name.toUpperCase()}` : '', windowsVirtualKeyCode: name.toUpperCase().charCodeAt(0), ...(modifiers ? {} : { text: name }) }
    if (action !== 'up') await this.send(tab, 'Input.dispatchKeyEvent', { type: 'text' in key ? 'keyDown' : 'rawKeyDown', modifiers, ...key })
    if (action !== 'down') await this.send(tab, 'Input.dispatchKeyEvent', { type: 'keyUp', modifiers, ...key })
  }

  private async wait(tab: TabHandle, op: Extract<BrowserAgentOp, { op: 'wait' }>, frame: WebFrameMain | null = null): Promise<null> {
    const deadline = Date.now() + op.timeout
    const check = op.target ? `__rocket.has(${JSON.stringify(op.target)})` : `Boolean(${op.expression})`
    for (;;) {
      // A page in the middle of navigating has nothing to ask; it will, shortly.
      const met = await this.evalIn(tab, frame, check, op.target !== null).catch(() => false)
      if (met) return null
      if (Date.now() >= deadline) throw new Error(`Waited ${op.timeout}ms and ${op.target ?? 'the condition'} never came true. The page is at ${tab.contents.getURL()}.`)
      await sleep(100)
    }
  }

  private async fetch(op: Extract<BrowserAgentOp, { op: 'fetch' }>): Promise<unknown> {
    const response = await session.fromPartition(PARTITION).fetch(op.url, {
      method: op.method ?? (op.body === null ? 'GET' : 'POST'),
      ...(op.headers ? { headers: op.headers } : {}),
      ...(op.body === null ? {} : { body: op.body })
    })
    const type = response.headers.get('content-type') ?? ''
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.length > FETCH_LIMIT) throw new Error(`The response is ${sizeOf(bytes.length)}, over the ${sizeOf(FETCH_LIMIT)} limit.`)
    const textual = /json|text|xml|javascript|csv|html/i.test(type) || !type
    return {
      status: response.status,
      url: response.url,
      type,
      body: textual ? bytes.toString('utf8') : { base64: bytes.toString('base64') }
    }
  }
}
