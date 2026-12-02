import assert from 'node:assert/strict'
import test from 'node:test'
import { claudeEnvironment } from './claude.ts'

test('Claude Code receives the saved API key without changing Rocket’s environment', () => {
  const before = process.env.ANTHROPIC_API_KEY
  const disableCache = process.env.DISABLE_PROMPT_CACHING
  const disableSonnetCache = process.env.DISABLE_PROMPT_CACHING_SONNET
  process.env.ANTHROPIC_API_KEY = 'shell-key'
  process.env.DISABLE_PROMPT_CACHING = '1'
  process.env.DISABLE_PROMPT_CACHING_SONNET = '1'
  try {
    const env = claudeEnvironment('profile-key', false)
    assert.equal(env.ANTHROPIC_API_KEY, 'profile-key')
    assert.equal(env.ENABLE_TOOL_SEARCH, 'false')
    assert.equal(env.DISABLE_PROMPT_CACHING, undefined)
    assert.equal(env.DISABLE_PROMPT_CACHING_SONNET, undefined)
    assert.equal(process.env.ANTHROPIC_API_KEY, 'shell-key')
    assert.equal(process.env.DISABLE_PROMPT_CACHING, '1')
  } finally {
    if (before === undefined) delete process.env.ANTHROPIC_API_KEY
    else process.env.ANTHROPIC_API_KEY = before
    if (disableCache === undefined) delete process.env.DISABLE_PROMPT_CACHING
    else process.env.DISABLE_PROMPT_CACHING = disableCache
    if (disableSonnetCache === undefined) delete process.env.DISABLE_PROMPT_CACHING_SONNET
    else process.env.DISABLE_PROMPT_CACHING_SONNET = disableSonnetCache
  }
})

test('Claude subscription mode does not inherit an API key from Rocket’s launch environment', () => {
  const before = process.env.ANTHROPIC_API_KEY
  process.env.ANTHROPIC_API_KEY = 'shell-key'
  try {
    assert.equal(claudeEnvironment(null, true).ANTHROPIC_API_KEY, undefined)
    assert.equal(claudeEnvironment(null, true).ENABLE_TOOL_SEARCH, 'true')
  } finally {
    if (before === undefined) delete process.env.ANTHROPIC_API_KEY
    else process.env.ANTHROPIC_API_KEY = before
  }
})

test('API-key sessions request the one-hour prompt cache TTL; subscription sessions do not set it', () => {
  // The launch shell may already carry these, so the test clears them to see only what Rocket sets.
  const names = ['CLAUDE_CODE_PROMPT_CACHE_TTL', 'ENABLE_PROMPT_CACHING_1H'] as const
  const before = names.map((name) => process.env[name])
  for (const name of names) delete process.env[name]
  try {
    const apiEnv = claudeEnvironment('profile-key', false)
    assert.equal(apiEnv.CLAUDE_CODE_PROMPT_CACHE_TTL, '1h')
    assert.equal(apiEnv.ENABLE_PROMPT_CACHING_1H, '1')
    assert.equal(claudeEnvironment(null, false).CLAUDE_CODE_PROMPT_CACHE_TTL, undefined)
    assert.equal(claudeEnvironment(null, false).ENABLE_PROMPT_CACHING_1H, undefined)
  } finally {
    names.forEach((name, index) => {
      if (before[index] === undefined) delete process.env[name]
      else process.env[name] = before[index]
    })
  }
})

test('an inherited FORCE_PROMPT_CACHING_5M is dropped in both modes, and Rocket’s environment is unchanged', () => {
  const before = process.env.FORCE_PROMPT_CACHING_5M
  process.env.FORCE_PROMPT_CACHING_5M = '1'
  try {
    assert.equal(claudeEnvironment('profile-key', false).FORCE_PROMPT_CACHING_5M, undefined)
    assert.equal(claudeEnvironment(null, true).FORCE_PROMPT_CACHING_5M, undefined)
    assert.equal(process.env.FORCE_PROMPT_CACHING_5M, '1')
  } finally {
    if (before === undefined) delete process.env.FORCE_PROMPT_CACHING_5M
    else process.env.FORCE_PROMPT_CACHING_5M = before
  }
})

test('subscription sessions also drop inherited prompt-cache disables, and Rocket’s environment is unchanged', () => {
  const before = process.env.ANTHROPIC_API_KEY
  const disableCache = process.env.DISABLE_PROMPT_CACHING
  const disableOpusCache = process.env.DISABLE_PROMPT_CACHING_OPUS
  process.env.ANTHROPIC_API_KEY = 'shell-key'
  process.env.DISABLE_PROMPT_CACHING = '1'
  process.env.DISABLE_PROMPT_CACHING_OPUS = '1'
  try {
    const env = claudeEnvironment(null, true)
    assert.equal(env.ANTHROPIC_API_KEY, undefined)
    assert.equal(env.DISABLE_PROMPT_CACHING, undefined)
    assert.equal(env.DISABLE_PROMPT_CACHING_OPUS, undefined)
    assert.equal(process.env.DISABLE_PROMPT_CACHING, '1')
    assert.equal(process.env.DISABLE_PROMPT_CACHING_OPUS, '1')
  } finally {
    if (before === undefined) delete process.env.ANTHROPIC_API_KEY
    else process.env.ANTHROPIC_API_KEY = before
    if (disableCache === undefined) delete process.env.DISABLE_PROMPT_CACHING
    else process.env.DISABLE_PROMPT_CACHING = disableCache
    if (disableOpusCache === undefined) delete process.env.DISABLE_PROMPT_CACHING_OPUS
    else process.env.DISABLE_PROMPT_CACHING_OPUS = disableOpusCache
  }
})
