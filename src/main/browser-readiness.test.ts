import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BrowserReadiness } from './browser-readiness.ts'

test('an already ready document returns immediately', async () => {
  const readiness = new BrowserReadiness()
  assert.equal(await readiness.wait(20_000), true)
})

test('readiness wakes concurrent waiters and a new navigation waits again', async () => {
  const readiness = new BrowserReadiness()
  readiness.ready = false
  const first = readiness.wait(20_000)
  const second = readiness.wait(20_000)
  readiness.ready = true
  assert.deepEqual(await Promise.all([first, second]), [true, true])
  readiness.ready = false
  let resolved = false
  const next = readiness.wait(20_000).then((value) => { resolved = true; return value })
  await Promise.resolve()
  assert.equal(resolved, false)
  readiness.ready = true
  assert.equal(await next, true)
})

test('a deadline releases a stalled wait without marking the page ready', async () => {
  const readiness = new BrowserReadiness()
  readiness.ready = false
  assert.equal(await readiness.wait(1), false)
  assert.equal(readiness.ready, false)
  const later = readiness.wait(20_000)
  readiness.ready = true
  assert.equal(await later, true)
})
