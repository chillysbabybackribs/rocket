import assert from 'node:assert/strict'
import test from 'node:test'
import {
  captureOptions, navigationHeavyOp, shouldCaptureRequest, tabForCapture, withNetworkArtifact
} from './browser-job-network.ts'

const row = (overrides: Partial<{ mime: string; url: string; kind: string }> = {}) => ({
  id: 'r1',
  method: 'GET',
  url: 'https://example.com/',
  kind: 'Fetch',
  status: 200,
  mime: 'application/json',
  size: 10,
  ...overrides
})

test('tabForCapture uses an explicit tab or an open result id', () => {
  assert.equal(tabForCapture({ op: 'goto', tab: 't2' }, null), 't2')
  assert.equal(tabForCapture({ op: 'open' }, { id: 't9' }), 't9')
  assert.equal(tabForCapture({ op: 'tabs' }, null), null)
})

test('navigationHeavyOp marks goto, follow, and url reads', () => {
  assert.equal(navigationHeavyOp({ op: 'goto' }), true)
  assert.equal(navigationHeavyOp({ op: 'read', url: 'https://x' }), true)
  assert.equal(navigationHeavyOp({ op: 'info' }), false)
})

test('shouldCaptureRequest drops static and tracker noise by default', () => {
  const opts = captureOptions()
  assert.equal(shouldCaptureRequest(row(), opts), true)
  assert.equal(shouldCaptureRequest(row({ mime: 'font/ttf', url: 'https://x/a.ttf' }), opts), false)
  assert.equal(shouldCaptureRequest(row({ mime: 'application/javascript', url: 'https://x/_next/static/chunks/1.js' }), opts), false)
  assert.equal(shouldCaptureRequest(row({ url: 'https://www.google.com/ccm/collect?x=1' }), opts), false)
  assert.equal(shouldCaptureRequest(row({ mime: 'application/javascript', url: 'https://notfair.co/ingest/s' }), opts), true)
  assert.equal(shouldCaptureRequest(row({ mime: 'text/html' }), opts), true)
  assert.equal(shouldCaptureRequest(row({ mime: 'text/x-component' }), opts), true)
})

test('withNetworkArtifact attaches capture metadata without dropping the step result', () => {
  assert.equal(withNetworkArtifact('ok', { entries: [], filtered: 0 }), 'ok')
  assert.deepEqual(withNetworkArtifact({ title: 'Home' }, {
    entries: [{ id: 'r1', method: 'GET', url: 'https://x/', kind: 'Fetch', status: 200, mime: 'application/json', size: 2, path: '/tmp/r1.json' }],
    filtered: 3
  }), {
    title: 'Home',
    network: [{ id: 'r1', method: 'GET', url: 'https://x/', kind: 'Fetch', status: 200, mime: 'application/json', size: 2, path: '/tmp/r1.json' }],
    networkFiltered: 3
  })
})
