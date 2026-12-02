import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ChatTrash } from './trash.ts'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

test('a held chat is removed when its hold ends', async () => {
  const removed: string[] = []
  const trash = new ChatTrash(async (id) => { removed.push(id) }, 10)
  trash.put('c1')
  assert.equal(trash.has('c1'), true)
  await wait(30)
  assert.deepEqual(removed, ['c1'])
  assert.equal(trash.has('c1'), false)
})

test('a restored chat is never removed, and a second restore says it was not held', async () => {
  const removed: string[] = []
  const trash = new ChatTrash(async (id) => { removed.push(id) }, 10)
  trash.put('c1')
  assert.equal(trash.restore('c1'), true)
  assert.equal(trash.restore('c1'), false)
  await wait(30)
  assert.deepEqual(removed, [])
})

test('flush removes everything still held at once, and only once', async () => {
  const removed: string[] = []
  const trash = new ChatTrash(async (id) => { removed.push(id) }, 10_000)
  trash.put('c1')
  trash.put('c2')
  trash.put('c1')
  await trash.flush()
  await trash.flush()
  assert.deepEqual(removed.sort(), ['c1', 'c2'])
})

test('a failed removal is reported and does not stop the others', async () => {
  const warnings: string[] = []
  const removed: string[] = []
  const trash = new ChatTrash(async (id) => { if (id === 'bad') throw new Error('locked'); removed.push(id) }, 10_000, (message) => warnings.push(message))
  trash.put('bad')
  trash.put('good')
  await trash.flush()
  assert.deepEqual(removed, ['good'])
  assert.match(warnings[0]!, /locked/)
})
