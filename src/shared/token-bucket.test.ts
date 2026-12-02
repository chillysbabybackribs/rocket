import assert from 'node:assert/strict'
import test from 'node:test'
import { createTokenBucket } from './token-bucket.ts'

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

test('starts full, allows a burst of capacity, then blocks', () => {
  const bucket = createTokenBucket({ capacity: 3, refillPerSecond: 0.001 })
  assert.equal(bucket.snapshot().tokens, 3)
  assert.equal(bucket.allow(), true)
  assert.equal(bucket.allow(), true)
  assert.equal(bucket.allow(), true)
  assert.equal(bucket.allow(), false)
  assert.ok(bucket.snapshot().tokens >= 0)
})

test('refill restores allowance after a wait', async () => {
  const bucket = createTokenBucket({ capacity: 1, refillPerSecond: 50 })
  assert.equal(bucket.allow(), true)
  assert.equal(bucket.allow(), false)
  await sleep(60)
  assert.equal(bucket.allow(), true)
})

test('tokens never exceed capacity', async () => {
  const bucket = createTokenBucket({ capacity: 2, refillPerSecond: 1000 })
  await sleep(30)
  assert.equal(bucket.snapshot().tokens, 2)
  bucket.allow()
  await sleep(30)
  assert.equal(bucket.snapshot().tokens, 2)
})
