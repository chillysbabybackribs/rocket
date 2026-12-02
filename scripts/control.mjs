// The loopback control channel's client, shared by `npm run rocket` and `npm run browser`.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(fileURLToPath(import.meta.url), '..', '..')
export const dataDir = process.env.ROCKET_DATA_DIR || join(process.env.ROCKET_USER_DATA || join(root, '.rocket-profile'))

function loadChannel() {
  const file = join(dataDir, 'control-channel.json')
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    throw new Error(`Rocket is not running or has not started the control channel yet (${file}).`)
  }
}

export async function call(method, params = {}) {
  const { port, secret } = loadChannel()
  const response = await fetch(`http://127.0.0.1:${port}/control/${secret}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, params })
  })
  const body = await response.json()
  if (!body.ok) throw new Error(body.error || `HTTP ${response.status}`)
  return body.result
}

/** `pairs` reads key=value words as flags (the shell commands); the browser's targets (text=…) need it off. */
export function parseFlags(argv, pairs = true) {
  const params = {}
  const positional = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--') { positional.push(...argv.slice(i + 1)); break }
    if (arg.startsWith('--')) {
      const key = arg.slice(2)
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) params[key] = true
      else { params[key] = key === 'header' && params[key] !== undefined ? [].concat(params[key], next) : next; i++ }
    } else if (pairs && arg.includes('=')) {
      const [key, ...rest] = arg.split('=')
      params[key] = rest.join('=')
    } else positional.push(arg)
  }
  return { params, positional }
}

export function print(value) {
  if (value === null || value === undefined) return
  if (typeof value === 'string') console.log(value)
  else console.log(JSON.stringify(value, null, 2))
}
