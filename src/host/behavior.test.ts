import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { behaviorContext, INITIAL_BEHAVIOR } from './behavior.ts'

test('shared summary is seeded once, reread completely, and survives a new context caller', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rocket-behavior-'))
  try {
    const profile = join(root, 'profile')
    const path = join(profile, 'behavior.md')
    const initial = await Promise.all([behaviorContext(profile), behaviorContext(profile)])
    assert.ok(initial.every(text => text.includes(INITIAL_BEHAVIOR)))
    assert.equal(await readFile(path, 'utf8'), INITIAL_BEHAVIOR)
    const revised = 'A rewritten understanding.\n'.repeat(1000)
    await writeFile(path, revised)
    const next = await behaviorContext(profile)
    assert.ok(next.includes(revised), 'no truncation or cached seed')
    assert.ok(next.includes(JSON.stringify(path)), 'providers can locate the shared source')
    assert.ok(!next.includes(INITIAL_BEHAVIOR))
    assert.equal(await readFile(path, 'utf8'), revised)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('unreadable summary reports an error rather than overwriting it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rocket-behavior-'))
  try {
    await mkdir(join(root, 'behavior.md'))
    await assert.rejects(behaviorContext(root))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
