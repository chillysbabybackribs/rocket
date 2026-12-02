#!/usr/bin/env node
/**
 * Drive Rocket's browser from a shell: every BrowserAgentOp (src/shared/types.ts) over the
 * loopback control channel, including raw DevTools protocol. One verb per op, JSON in, text out.
 * Images and long output are written under `<profile>/browser-results/` and the path is printed.
 *
 *   npm run browser -- help
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { call, dataDir, parseFlags, print } from './control.mjs'

const num = (value) => (value === undefined || value === true ? null : Number(value))
const text = (value) => (value === undefined || value === true ? null : String(value))
const need = (value, what) => {
  if (value === undefined || value === true || value === '') throw new Error(`Give ${what}.`)
  return String(value)
}
const json = (value, what) => {
  try { return JSON.parse(String(value)) } catch { throw new Error(`${what} must be JSON, e.g. '{"a":1}'.`) }
}

/** Verb → [help, builder(positional, flags) → op]. `--tab`, `--chat` and `--frame` apply to every verb. */
export const VERBS = {
  tabs: ['list the tabs', () => ({ op: 'tabs' })],
  open: ['open a new tab [url] [--background: out of sight, not the chat\'s own tab]', ([url], f) => ({ op: 'open', url: url ?? null, background: f.background === true })],
  info: ['title and url of the tab', () => ({ op: 'info' })],
  close: ['close the tab', () => ({ op: 'close' })],
  activate: ['show the tab to the user', () => ({ op: 'activate' })],
  goto: ['navigate <url> [--until title|hash|request] [--value v]', ([url], f) => ({ op: 'goto', url: need(url, 'a url'), until: text(f.until), untilValue: text(f.value), settleTimeout: num(f.settle) })],
  back: ['history back', () => ({ op: 'history', action: 'back' })],
  forward: ['history forward', () => ({ op: 'history', action: 'forward' })],
  reload: ['reload', () => ({ op: 'history', action: 'reload' })],
  read: ['[url] [--focus all|text|elements|network|a11y] [--selector s] [--query q] [--max n] [--answer-dialog true|false]', ([url], f) => ({
    op: 'read', url: url ?? null, focus: text(f.focus) ?? 'all', selector: text(f.selector), query: text(f.query), max: num(f.max),
    answerDialog: f['answer-dialog'] === undefined ? null : f['answer-dialog'] !== 'false'
  })],
  eval: ['<js> run in the page', ([...js]) => ({ op: 'eval', expression: js.join(' ') })],
  click: ['<target> a ref (e12), text=… or CSS', ([target]) => ({ op: 'click', target: need(target, 'a target') })],
  fill: ['<target> <value>', ([target, ...value]) => ({ op: 'fill', target: need(target, 'a target'), value: value.join(' ') })],
  type: ['<text> into the focused element', ([...t]) => ({ op: 'type', text: t.join(' ') })],
  press: ['<key> e.g. Enter, Control+Shift+K [--action down|up]', ([key], f) => ({ op: 'press', key: need(key, 'a key'), action: text(f.action) })],
  wait: ['[target] [--expr js] [--timeout ms]', ([target], f) => ({ op: 'wait', target: target ?? null, expression: text(f.expr), timeout: num(f.timeout) ?? 10_000 })],
  pointer: ['<click|move|down|up|wheel|drag> [target] [--x n --y n] [--to target] [--dx n --dy n] [--button b]', ([action, target], f) => ({ op: 'pointer', action: need(action, 'an action'), target: target ?? null, x: num(f.x), y: num(f.y), to: f.to ? { target: String(f.to), x: null, y: null } : null, button: text(f.button), clickCount: num(f.count), modifiers: text(f.mod), deltaX: num(f.dx), deltaY: num(f.dy), steps: num(f.steps) })],
  scroll: ['<pixels down, negative up>', ([dy]) => ({ op: 'pointer', action: 'wheel', target: null, x: null, y: null, to: null, button: null, clickCount: null, modifiers: null, deltaX: 0, deltaY: Number(dy ?? 600), steps: null })],
  shot: ['[--full] [--png] [--som] [--element target] [--clip x,y,w,h]', (_p, f) => ({ op: 'screenshot', som: f.som === true, fullPage: f.full === true, png: f.png === true, element: text(f.element), clip: f.clip ? (([x, y, width, height]) => ({ x, y, width, height }))(String(f.clip).split(',').map(Number)) : null })],
  pdf: ['[--landscape]', (_p, f) => ({ op: 'pdf', landscape: f.landscape === true })],
  net: ['[match] the tab\'s request log', ([match]) => ({ op: 'requests', match: match ?? null })],
  body: ['<request id> a logged response body', ([request]) => ({ op: 'body', request: need(request, 'a request id from net') })],
  request: ['<request id> headers, post data and timing', ([request]) => ({ op: 'request', request: need(request, 'a request id from net') })],
  har: ['[--since seq] [--save path]', (_p, f) => ({ op: 'har', sinceSeq: num(f.since), saveTo: text(f.save) })],
  console: ['[--since seq] [--clear]', (_p, f) => ({ op: 'console', since: num(f.since), clear: f.clear === true })],
  dialogs: ['[--accept true|false] [--text answer]', (_p, f) => ({ op: 'dialogs', accept: f.accept === undefined ? null : f.accept !== 'false', promptText: text(f.text) })],
  ws: ['[--clear] WebSocket frames', (_p, f) => ({ op: 'websockets', clear: f.clear === true })],
  frames: ['the page\'s frames', () => ({ op: 'frames' })],
  upload: ['<target> <file…>', ([target, ...files]) => ({ op: 'upload', target: need(target, 'a target'), files: files.map((file) => resolve(file)) })],
  download: ['[url] [--target t] [--save path] [--timeout ms]', ([url], f) => ({ op: 'download', url: url ?? null, target: text(f.target), saveTo: text(f.save), timeout: num(f.timeout) ?? 60_000 })],
  fetch: ['<url> [--method M] [--header "K: V"] [--body s] logged-in, no page', ([url], f) => ({ op: 'fetch', url: need(url, 'a url'), method: text(f.method), headers: f.header ? Object.fromEntries([].concat(f.header).map((h) => [String(h).slice(0, String(h).indexOf(':')), String(h).slice(String(h).indexOf(':') + 1).trimStart()])) : null, body: text(f.body) })],
  cookies: ['<get|set|remove> [json]', ([action, data]) => ({ op: 'cookies', action: need(action, 'get, set or remove'), filter: action === 'get' && data ? json(data, 'filter') : null, cookie: action !== 'get' && data ? json(data, 'cookie') : null })],
  route: ['<glob> <json action> | <glob> alone removes. {"abort":true} {"status":200,"body":"…"}', ([pattern, action]) => ({ op: 'route', pattern: pattern ?? null, action: action ? json(action, 'action') : null })],
  cdp: ['<Domain.method> [json params] [--session id] raw DevTools protocol', ([method, params], f) => ({ op: 'cdp', method: need(method, 'a protocol method such as Page.reload'), params: params ? json(params, 'params') : null, session: text(f.session) })],
  events: ['[--listen Network.,Runtime.] [--match s] [--clear] buffered protocol events', (_p, f) => ({ op: 'cdpEvents', listen: f.listen ? String(f.listen).split(',') : null, match: text(f.match), clear: f.clear === true })],
  op: ['<json> any BrowserAgentOp as it is', ([raw]) => json(need(raw, 'an op as JSON'), 'The op')]
}

/** The op a command line asks for, with the tab, chat and frame every verb shares. */
export function buildOp(verb, positional, flags) {
  const entry = VERBS[verb]
  if (!entry) throw new Error(`Unknown verb "${verb}". Run npm run browser -- help.`)
  const op = entry[1](positional, flags)
  const common = { chat: text(flags.chat) ?? process.env.ROCKET_CHAT ?? null, tab: text(flags.tab), frame: text(flags.frame) }
  return { ...common, ...op }
}

/** Completed pages close after reading; verification pages stay available for the user. */
export async function readMany(urls, flags, limit = 4, request = call) {
  const results = new Array(urls.length)
  let next = 0
  const worker = async () => {
    while (next < urls.length) {
      const index = next++
      const tab = await request('browser.op', { op: { op: 'open', chat: text(flags.chat) ?? process.env.ROCKET_CHAT ?? null, url: null, background: true } })
      let keep = false
      try {
        results[index] = String(await request('browser.op', { op: buildOp('read', [urls[index]], { ...flags, tab: tab.id }) }))
        keep = results[index].startsWith('BROWSER_VERIFICATION_REQUIRED\n')
      } catch (error) {
        results[index] = `# Unreadable: ${urls[index]}\n${error.message}`
      } finally {
        if (!keep) await request('browser.op', { op: { op: 'close', chat: null, tab: tab.id } }).catch(() => {})
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, urls.length) }, worker))
  return results.join('\n\n---\n\n')
}

/** Binary answers go to a file; anything long goes to a file and the head is printed. */
function present(result) {
  const dir = join(dataDir, 'browser-results')
  const save = (name, data) => { mkdirSync(dir, { recursive: true }); const path = join(dir, name); writeFileSync(path, data); return path }
  const stamp = Date.now()
  if (result && typeof result === 'object' && typeof result.base64 === 'string') {
    const { base64, ...rest } = result
    const ext = result.mimeType === 'image/png' ? 'png' : result.mimeType === 'image/jpeg' ? 'jpg' : 'pdf'
    return { ...rest, file: save(`${stamp}.${ext}`, Buffer.from(base64, 'base64')) }
  }
  const out = typeof result === 'string' ? result : JSON.stringify(result, null, 2)
  if (out && out.length > 20_000) {
    return `${out.slice(0, 3000)}\n… ${out.length} characters in all; the rest is in ${save(`${stamp}.txt`, out)}`
  }
  return result
}

function help() {
  const rows = Object.entries(VERBS).map(([verb, [about]]) => `  ${verb.padEnd(9)} ${about}`)
  console.log(`Usage: npm run browser -- <verb> [args] [--tab t3] [--chat id] [--frame id]\n\n${rows.join('\n')}\n  run       <plan.json | -> start a structured collection plan; returns job ID and manifest path\n  status    <job id> inspect progress\n  cancel    <job id> stop queued operations and abort HTTP requests\n\nread with several urls reads them side by side in background tabs. Targets are refs from \`read\` (e12), text=…, or CSS. Set ROCKET_CHAT to keep a chat's own work tab.`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [verb, ...argv] = process.argv.slice(2)
    if (!verb || verb === 'help' || verb === '-h') { help(); process.exit(0) }
    const { params, positional } = parseFlags(argv, false)
    if (verb === 'run') {
      const source = positional[0] && positional[0] !== '-' ? readFileSync(positional[0], 'utf8') : readFileSync(0, 'utf8')
      print(await call('browser.jobs.start', { plan: JSON.parse(source) }))
      process.exit(0)
    }
    if (verb === 'status' || verb === 'cancel') {
      print(await call(`browser.jobs.${verb}`, { id: need(positional[0], 'a job id') }))
      process.exit(0)
    }
    if (verb === 'read' && positional.length > 1) {
      print(present(await readMany(positional, params)))
      process.exit(0)
    }
    const result = await call('browser.op', { op: buildOp(verb, positional, params) })
    print(present(result))
    process.exit(0)
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  }
}
