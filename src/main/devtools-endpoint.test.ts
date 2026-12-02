import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { test } from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  getRemoteDebuggingPort,
  resolveDevToolsBrowserEndpoint,
  setRemoteDebuggingPort
} from './devtools-endpoint.ts'

function listen(server: Server): Promise<number> {
  return new Promise((done, fail) => {
    server.once('error', fail)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      done(typeof address === 'object' && address ? address.port : 0)
    })
  })
}

test('resolveDevToolsBrowserEndpoint uses /json/version on the in-process port', async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ webSocketDebuggerUrl: 'ws://127.0.0.1:9/devtools/browser/abc' }))
  })
  const port = await listen(server)
  setRemoteDebuggingPort(port)
  try {
    assert.equal(await resolveDevToolsBrowserEndpoint('/unused'), 'ws://127.0.0.1:9/devtools/browser/abc')
    assert.equal(getRemoteDebuggingPort(), port)
  } finally {
    server.close()
    setRemoteDebuggingPort(null)
  }
})

test('resolveDevToolsBrowserEndpoint falls back to DevToolsActivePort when memory port is unset', async () => {
  setRemoteDebuggingPort(null)
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/browser/from-file' }))
  })
  const port = await listen(server)
  const userData = await mkdtemp(join(tmpdir(), 'rocket-devtools-'))
  await writeFile(join(userData, 'DevToolsActivePort'), `${port}\n/devtools/browser/stale-path\n`)
  try {
    assert.equal(await resolveDevToolsBrowserEndpoint(userData), 'ws://127.0.0.1:1/devtools/browser/from-file')
  } finally {
    server.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('resolveDevToolsBrowserEndpoint rejects when nothing answers', async () => {
  setRemoteDebuggingPort(59_999)
  try {
    await assert.rejects(resolveDevToolsBrowserEndpoint('/missing'), /not ready/)
  } finally {
    setRemoteDebuggingPort(null)
  }
})
