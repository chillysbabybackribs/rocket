import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import type { BrowserWindow, WebContents } from 'electron'
import { BrowserZoom } from './browser-zoom.ts'

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

function nextTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

test('browser zoom coalesces scroll corrections while one is in flight', async () => {
  const waits: Array<ReturnType<typeof deferred>> = []
  const scripts: string[] = []
  const contents = {
    isDestroyed: () => false,
    setZoomFactor: () => {},
    executeJavaScript: (source: string): Promise<void> => {
      scripts.push(source)
      const wait = deferred()
      waits.push(wait)
      return wait.promise
    }
  } as unknown as WebContents
  const window = {
    isDestroyed: () => false,
    webContents: { send: () => {} }
  } as unknown as BrowserWindow
  const zoom = new BrowserZoom(window, () => {})

  zoom.frame(contents, 1.1, 1, { x: 100, y: 100 })
  await nextTurn()
  zoom.frame(contents, 1.2, 1.1, { x: 120, y: 120 })
  zoom.frame(contents, 1.3, 1.2, { x: 130, y: 130 })
  assert.equal(scripts.length, 1)

  waits[0].resolve()
  await nextTurn()
  assert.equal(scripts.length, 2)
  assert.match(scripts[1], new RegExp(`const r=${1.3 / 1.1}`))

  waits[1].resolve()
  await nextTurn()
  assert.equal(scripts.length, 2)
})
