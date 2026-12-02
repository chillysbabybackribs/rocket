import {
  app, BrowserWindow, dialog, ipcMain, MessageChannelMain, screen, session, shell, utilityProcess, type Display,
  type UtilityProcess
} from 'electron'
import { popupEditContextMenu } from './edit-context-menu.ts'
import { uploadImageToGoogleSearch } from './google-image-upload.ts'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { createServer, type AddressInfo } from 'node:net'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import type { HostToMainFill } from '../shared/fill.ts'
import type { BrowserAgentReply, BrowserAgentRequest, BrowserCommand, CaptureRequest } from '../shared/types.ts'
import { HOST_PORT_MESSAGE } from '../shared/types.ts'
import { readChatLink } from './chat-links.ts'
import { ScreenCapture } from './capture.ts'
import { BrowserAgent } from './browser-agent.ts'
import { BrowserPane } from './browser-pane.ts'
import { Overlays } from './overlays.ts'
import type { OverlayCommand } from '../shared/overlays.ts'
import { BROWSER_PARTITION } from './browser-url.ts'
import { defaultCookieSource, detectCookieSources, importCookies, persistCookies } from './cookie-import.ts'
import { appendJournal } from '../host/journal.ts'
import { uiTestProfile } from '../host/ui-test.ts'
import { isolateUiTestNetwork } from './ui-test-network.ts'
import { captureUiSnapshot } from './ui-snapshot.ts'
import { setRemoteDebuggingPort } from './devtools-endpoint.ts'
import { liveUiConnection } from './ui-connection.ts'

// Electron's main process does three things and nothing else: it owns the window, it owns the
// embedded views (the browser's tabs), and it forks the agent host and introduces
// it to the renderer over a MessageChannel. Chat traffic never passes through here.

// ROCKET_USER_DATA points the app at another profile folder, so a test run never touches real chats.
const testProfile = uiTestProfile()
// This copy shares rocketv1's app name, so without its own default it would open rocketv1's chats.
app.setPath('userData', process.env.ROCKET_USER_DATA || join(app.getPath('appData'), 'Rocket-disposable'))
// A launch that loses the lock must quit before binding a debugging port; otherwise it overwrites
// DevToolsActivePort and liveUiConnection share the same debugging endpoint (ui-connection.ts).
const ownsProfile = app.requestSingleInstanceLock()
if (ownsProfile) {
  app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1')
  // Chromium takes a remote debugging port of 0 as a sign of automation and sets
  // navigator.webdriver in every page (content/child/runtime_features.cc), which login pages read as
  // a bot. So the free port is found here and passed by number; ui-connection confirms it via
  // /json/version instead of trusting DevToolsActivePort alone.
  const debuggingPort = await freeLoopbackPort()
  setRemoteDebuggingPort(debuggingPort)
  app.commandLine.appendSwitch('remote-debugging-port', String(debuggingPort))
}
function freeLoopbackPort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer()
    probe.once('error', fail)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo
      probe.close(() => done(port))
    })
  })
}

let window: BrowserWindow | null = null
let host: UtilityProcess | null = null
let browser: BrowserPane | null = null
let overlays: Overlays | null = null
let browserAgent: BrowserAgent | null = null
let screenCapture: ScreenCapture | null = null
let quitting = false

function startHost(): UtilityProcess {
  const child = utilityProcess.fork(join(import.meta.dirname, 'host.js'), [], {
    serviceName: 'Rocket Agent Host',
    env: { ...process.env, ROCKET_DATA_DIR: app.getPath('userData') },
    stdio: 'inherit'
  })
  // The host's browser tools: one request in, one answer out, the work done here beside the pages.
  // A fill's progress comes the same way, for the chip beside the page (page-fill.ts).
  child.on('message', (message: BrowserAgentRequest | HostToMainFill) => {
    if (typeof message?.type === 'string' && message.type.startsWith('fill')) {
      const fill = message as HostToMainFill
      if (fill.type === 'fillChat') browserAgent?.setQuiet(fill.chatId, true)
      browser?.fill.onHost(fill)
      return
    }
    if (message?.type !== 'browser') return
    const reply = (answer: { ok: true; result: unknown } | { ok: false; error: string }): void => {
      if (host === child) child.postMessage({ type: 'browserReply', id: message.id, ...answer } satisfies BrowserAgentReply)
    }
    Promise.resolve()
      .then(() => {
        if (message.op.op === 'uiConnection') {
          if (!window) throw new Error('Rocket’s window is closed.')
          return liveUiConnection(window)
        }
        if (message.op.op === 'uiResize') {
          if (!window) throw new Error('Rocket’s window is closed.')
          const { width, height } = message.op
          if (!Number.isInteger(width) || !Number.isInteger(height) || width < 880 || height < 560 || width > 4000 || height > 2400) throw new Error('Use a window size between 880×560 and 4000×2400.')
          window.setSize(width, height)
          return { width, height }
        }
        if (message.op.op === 'uiSnapshot') {
          if (!window) throw new Error('Rocket’s window is closed. Open the app and try again.')
          return captureUiSnapshot(window)
        }
        if (message.op.op === 'uiMap') {
          // The renderer's dispatcher answers with a result object, never a thrown error, so a
          // refusal keeps its wording instead of Electron's "script failed to execute".
          if (!window) throw new Error('Rocket’s window is closed. Open the app and try again.')
          const { call } = message.op
          const expression = call === 'where' ? 'window.rocketMap.where()'
            : call === 'go' ? `window.rocketMap.go(${JSON.stringify(message.op.place)}, ${JSON.stringify(message.op.params)})`
              : `window.rocketMap.act(${JSON.stringify(message.op.action)}, ${JSON.stringify(message.op.params)})`
          return window.webContents.executeJavaScript(`(async () => { try { return await ${expression} } catch (error) { return { ok: false, error: String(error && error.message || error), where: window.rocketMap.where() } } })()`)
        }
        if (!browserAgent) throw new Error('The browser is not open')
        return browserAgent.handle(message.op)
      })
      .then((result) => reply({ ok: true, result }), (error: unknown) => reply({ ok: false, error: error instanceof Error ? error.message : String(error) }))
  })
  child.on('exit', (code) => {
    if (host !== child) return
    host = null
    if (quitting) return
    browser?.fill.hostGone()
    console.error(`[main] agent host exited with code ${code}; restarting`)
    appendJournal(join(app.getPath('userData'), 'journal.jsonl'), {
      at: Date.now(), source: 'main', severity: 'error', kind: 'restart', message: `The agent host exited with code ${code} and was restarted`
    })
    host = startHost()
    connectRenderer()
  })
  return child
}

/** Give the renderer a fresh port to the host. Called when the page asks, and after a host restart. */
function connectRenderer(): void {
  if (!window || window.isDestroyed() || !host) return
  const { port1, port2 } = new MessageChannelMain()
  host.postMessage({ type: 'connect' }, [port1])
  window.webContents.postMessage(HOST_PORT_MESSAGE, null, [port2])
}

// On the very first launch, seed the embedded browser with the user's logged-in sessions from
// their default OS browser, so a site signed in out there is signed in here. The `persist:browser`
// session keeps the cookies on disk, so this runs once; a marker records that it has. Re-importing
// later, or picking a different browser, is the right-click menu's job (`browser-pane.ts`).
async function firstRunCookieImport(): Promise<void> {
  const marker = join(app.getPath('userData'), 'cookies-imported')
  if (existsSync(marker)) return
  try {
    const source = defaultCookieSource(detectCookieSources())
    if (source) await importCookies(session.fromPartition(BROWSER_PARTITION), source)
    // Write the marker even when nothing was found, so we try exactly once; the menu covers the rest.
    await writeFile(marker, new Date().toISOString())
  } catch (error) {
    appendJournal(join(app.getPath('userData'), 'journal.jsonl'), {
      at: Date.now(), source: 'main', severity: 'warn', kind: 'observation',
      message: `First-run cookie import failed: ${error instanceof Error ? error.message : String(error)}`
    })
  }
}

// The window opens maximized on the largest display (by usable area, the primary on a tie), which
// on a laptop with a monitor attached is the monitor. Under native Wayland the compositor ignores
// the position and places the window itself; scripts/electron-env.mjs runs the app on XWayland
// so it is honoured. UI checks keep the fixed 1360x860 window their pictures are made at.
function largestDisplay(): Display {
  const primary = screen.getPrimaryDisplay()
  const area = (display: Display) => display.workArea.width * display.workArea.height
  return screen.getAllDisplays().reduce((best, each) => area(each) > area(best) ? each : best, primary)
}

function createWindow(): void {
  const fill = !testProfile
  // Centred on that display, so un-maximizing leaves the window there rather than at its corner.
  const { workArea } = largestDisplay()
  const width = fill ? Math.min(1360, workArea.width) : 1360
  const height = fill ? Math.min(860, workArea.height) : 860
  window = new BrowserWindow({
    width,
    height,
    ...(fill ? { x: workArea.x + Math.round((workArea.width - width) / 2), y: workArea.y + Math.round((workArea.height - height) / 2) } : {}),
    minWidth: 880,
    minHeight: 560,
    frame: false,
    show: false,
    backgroundColor: '#08090a',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      // An ESM preload cannot run in a sandboxed renderer; the page loads only this app's own UI.
      sandbox: false
    }
  })
  overlays = new Overlays(window)
  browser = new BrowserPane(
    window,
    (message) => host?.postMessage(message),
    contents => overlays?.watchPage(contents),
    () => window?.webContents.send('rocket:browser-follow')
  )
  browserAgent = new BrowserAgent(browser)
  screenCapture = new ScreenCapture(window, () => browser)
  window.once('ready-to-show', () => {
    if (fill) window?.maximize()
    window?.show()
  })
  window.on('closed', () => {
    window = null
    browser = null
    browserAgent?.dispose()
    browserAgent = null
    screenCapture = null
  })
  // Only trusted overlay documents become native app surfaces. Other links open inside
  // the app, in a browser tab, the way a chat link does; nothing goes to a system app.
  window.webContents.setWindowOpenHandler(({ url, frameName }) => {
    const overlay = overlays?.open(url, frameName)
    if (overlay) return overlay
    if (/^(https?|file):/i.test(url)) openInWindow({ href: url, cwd: homedir() })
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    if (url !== window?.webContents.getURL()) event.preventDefault()
  })
  window.webContents.on('context-menu', (_event, params) => {
    const shell = window
    if (!shell) return
    const openTab = (url: string) => browser?.handle(shell.webContents, { type: 'newTab', url })
    popupEditContextMenu(shell, shell.webContents, params, [], {
      openTab,
      onSearch: (query) => openTab(`https://www.google.com/search?q=${encodeURIComponent(query)}`)
    })
  })

  if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void window.loadFile(join(import.meta.dirname, '../renderer/index.html'))

  // Development hooks for checking the interface from a script. ROCKET_CAPTURE=<file.png> saves
  // a picture of the UI a few seconds after load, ROCKET_CAPTURE_SCRIPT=<file.js> first runs that
  // script in the page (to click through a flow), and ROCKET_CAPTURE_EXIT=1 quits afterwards.
  const capture = process.env.ROCKET_CAPTURE
  if (capture) {
    window.webContents.once('did-finish-load', () => {
      const script = process.env.ROCKET_CAPTURE_SCRIPT
      if (script) {
        setTimeout(() => {
          void readFile(script, 'utf8')
            .then((source) => window?.webContents.executeJavaScript(source, true))
            .catch((error: unknown) => console.error('[main] capture script failed:', error))
        }, 2_000)
      }
      setTimeout(async () => {
        const image = await window?.webContents.capturePage()
        if (image) await writeFile(capture, image.toPNG())
        if (process.env.ROCKET_CAPTURE_EXIT === '1') app.quit()
      }, Number(process.env.ROCKET_CAPTURE_DELAY_MS ?? 4_000))
    })
  }
}

ipcMain.on('rocket:request-host-port', (event) => {
  if (event.sender === window?.webContents) connectRenderer()
})
ipcMain.on('rocket:window', (event, action: string) => {
  if (event.sender !== window?.webContents || !window) return
  if (action === 'minimize') window.minimize()
  else if (action === 'toggleMaximize') window.isMaximized() ? window.unmaximize() : window.maximize()
  else if (action === 'close') window.close()
})
ipcMain.handle('rocket:pick-folder', async (event, current: string | null) => {
  if (event.sender !== window?.webContents || !window) return null
  const result = await dialog.showOpenDialog(window, {
    title: 'Choose the folder this chat works in',
    defaultPath: current || homedir(),
    properties: ['openDirectory', 'createDirectory']
  })
  return result.canceled ? null : result.filePaths[0] ?? null
})
ipcMain.handle('rocket:save-attachment-as', async (event, name: string) => {
  if (event.sender !== window?.webContents || !window) return null
  const result = await dialog.showSaveDialog(window, {
    title: 'Save attachment',
    defaultPath: join(app.getPath('downloads'), basename(String(name)) || 'attachment')
  })
  return result.canceled ? null : result.filePath ?? null
})
// Only the host's attachments folder is revealed, so a page cannot use this to open other places.
ipcMain.handle('rocket:reveal-attachment', (event, path: string) => {
  const folder = join(app.getPath('userData'), 'attachments')
  const target = resolve(String(path))
  if (event.sender !== window?.webContents || dirname(target) !== folder) throw new Error('Rocket can only reveal its own stored attachments.')
  shell.showItemInFolder(target)
})
ipcMain.handle('rocket:search-image-google', async (event, path: string, mimeType: string) => {
  const folder = join(app.getPath('userData'), 'attachments')
  const target = resolve(String(path))
  if (event.sender !== window?.webContents || dirname(target) !== folder) throw new Error('Rocket can only search its own stored attachments.')
  if (!/^image\/(png|jpeg|webp|gif)$/i.test(String(mimeType))) throw new Error('Only PNG, JPEG, WebP and GIF images can be searched on Google.')
  return uploadImageToGoogleSearch(target, mimeType)
})
ipcMain.handle('rocket:capture-sources', (event) => {
  if (event.sender !== window?.webContents || !screenCapture) throw new Error('Capture is only available from Rocket\'s window.')
  return screenCapture.sources()
})
ipcMain.handle('rocket:capture', (event, request: CaptureRequest) => {
  if (event.sender !== window?.webContents || !screenCapture) throw new Error('Capture is only available from Rocket\'s window.')
  return screenCapture.take(request)
})
ipcMain.handle('rocket:chat-link', (event, href: string, cwd: string) => {
  if (event.sender !== window?.webContents) throw new Error('This link cannot be opened from this window.')
  return readChatLink(href, cwd)
})
ipcMain.on('rocket:browser', (event, command: BrowserCommand) => {
  browser?.handle(event.sender, command)
})
ipcMain.handle('rocket:overlay', (event, command: OverlayCommand) => {
  overlays?.handle(event.sender, command)
})
// `rocket <path or URL>` opens it inside the app, as a link in the chat would: a page in a
// browser tab, a text file in the artifact panel. A second launch hands its arguments to the
// instance already running and exits; the first launch opens its argument once the page is up.
// The lock is per profile folder, so a test profile never reaches the real window.
function openTargetOf(argv: string[], cwd: string): { href: string; cwd: string } | null {
  const own = new Set(['.', app.getAppPath()])
  const arg = argv.slice(1).findLast((value) => value && !value.startsWith('-') && !own.has(value))
  if (!arg) return null
  return { href: /^(https?|file):/i.test(arg) ? arg : resolve(cwd, arg), cwd }
}

function openInWindow(target: { href: string; cwd: string } | null): void {
  if (!target || !window || window.isDestroyed()) return
  if (window.isMinimized()) window.restore()
  window.focus()
  window.webContents.send('rocket:open', target)
}

// The losing instance quits without starting a host or window; `ready` still fires on the way out.
if (!ownsProfile) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv, cwd) => openInWindow(openTargetOf(argv, cwd)))
  app.whenReady().then(() => {
    if (testProfile) isolateUiTestNetwork(process.env.ROCKET_UI_TEST_ORIGIN)
    host = startHost()
    createWindow()
    if (!testProfile) void firstRunCookieImport()
    const first = openTargetOf(process.argv, process.cwd())
    if (first) window?.webContents.once('did-finish-load', () => openInWindow(first))
  })
}

app.on('window-all-closed', () => app.quit())

app.on('before-quit', (event) => {
  if (quitting) return
  quitting = true
  event.preventDefault()
  // The browser's cookies are written to disk before the app goes, so a login made just before a
  // quit survives it and session-only cookies are kept (cookie-import.ts).
  let finished = false
  const done = (): void => {
    if (finished) return
    finished = true
    persistCookies(session.fromPartition(BROWSER_PARTITION))
      .catch((error: unknown) => appendJournal(join(app.getPath('userData'), 'journal.jsonl'), {
        at: Date.now(), source: 'main', severity: 'warn', kind: 'observation',
        message: `Could not save the browser's cookies at quit: ${error instanceof Error ? error.message : String(error)}`
      }))
      .finally(() => app.quit())
  }
  const child = host
  if (!child) return done()
  // Let the host stop its provider processes before it goes; it exits on its own when done.
  child.once('exit', done)
  child.postMessage({ type: 'shutdown' })
  setTimeout(() => {
    child.kill()
    done()
  }, 3_000).unref()
})
