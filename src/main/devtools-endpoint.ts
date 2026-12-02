import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { recordOf, stringOf } from '../host/json.ts'

// The winning main process picks the debugging port before Chromium starts. Keep it here so
// liveUiConnection can confirm the endpoint over HTTP instead of trusting DevToolsActivePort,
// which a second instance that lost the lock could overwrite before it quits.
let remoteDebuggingPort: number | null = null

export function setRemoteDebuggingPort(port: number | null): void {
  remoteDebuggingPort = port
}

export function getRemoteDebuggingPort(): number | null {
  return remoteDebuggingPort
}

async function webSocketFromJsonVersion(port: number): Promise<string | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2_000) })
    if (!response.ok) return null
    const body = recordOf(await response.json())
    const url = stringOf(body?.webSocketDebuggerUrl)
    return url?.startsWith('ws://127.0.0.1:') ? url : null
  } catch {
    return null
  }
}

async function endpointFromDevToolsActivePort(userDataPath: string): Promise<string | null> {
  try {
    const [portLine, pathLine] = (await readFile(join(userDataPath, 'DevToolsActivePort'), 'utf8')).trim().split('\n')
    if (!/^\d+$/.test(portLine ?? '') || !pathLine?.startsWith('/devtools/browser/')) return null
    const fromHttp = await webSocketFromJsonVersion(Number(portLine))
    if (fromHttp) return fromHttp
    return `ws://127.0.0.1:${portLine}${pathLine}`
  } catch {
    return null
  }
}

/** Browser-target WebSocket for CDP; prefers the in-process port confirmed via /json/version. */
export async function resolveDevToolsBrowserEndpoint(userDataPath: string): Promise<string> {
  if (remoteDebuggingPort !== null) {
    const fromMemory = await webSocketFromJsonVersion(remoteDebuggingPort)
    if (fromMemory) return fromMemory
  }
  const fromFile = await endpointFromDevToolsActivePort(userDataPath)
  if (fromFile) return fromFile
  throw new Error('The live UI connection is not ready. Restart Rocket and try again.')
}
