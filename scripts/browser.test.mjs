import assert from 'node:assert/strict'
import test from 'node:test'
import { buildOp, readMany } from './browser.mjs'

test('shell batch reads retain verification tabs while closing successes and ordinary failures', async () => {
  let next = 0
  const closed = []
  const result = await readMany(['https://a.test', 'https://b.test', 'https://c.test'], {}, 1, async (_method, { op }) => {
    if (op.op === 'open') return { id: `t${++next}` }
    if (op.op === 'close') { closed.push(op.tab); return null }
    if (op.tab === 't1') return 'BROWSER_VERIFICATION_REQUIRED\nhttps://a.test · tab t1'
    if (op.tab === 't2') return '# Article\nContent'
    throw new Error('HTTP 404')
  })
  assert.match(result, /BROWSER_VERIFICATION_REQUIRED/)
  assert.match(result, /HTTP 404/)
  assert.deepEqual(closed, ['t2', 't3'])
})

test('verbs become the ops main understands, with the shared tab and frame', () => {
  assert.deepEqual(buildOp('click', ['e12'], { tab: 't3' }), { chat: null, tab: 't3', frame: null, op: 'click', target: 'e12' })
  assert.deepEqual(buildOp('cdp', ['Page.reload', '{"ignoreCache":true}'], {}).params, { ignoreCache: true })
  assert.equal(buildOp('fill', ['#name', 'Ada', 'Lovelace'], {}).value, 'Ada Lovelace')
  assert.equal(buildOp('read', [], { focus: 'text', max: '500' }).max, 500)
  assert.equal(buildOp('op', ['{"op":"tabs"}'], {}).op, 'tabs')
  assert.throws(() => buildOp('click', [], {}), /Give a target/)
  assert.throws(() => buildOp('nope', [], {}), /Unknown verb/)
  assert.throws(() => buildOp('cdp', ['Page.reload', '{bad'], {}), /must be JSON/)
})

test('fetch preserves repeated headers and colons in values', () => {
  const op = buildOp('fetch', ['https://example.com'], { header: ['Authorization: Bearer abc:def', 'Accept: application/json'] })
  assert.deepEqual(op.headers, { Authorization: 'Bearer abc:def', Accept: 'application/json' })
})
