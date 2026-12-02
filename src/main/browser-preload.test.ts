import assert from 'node:assert/strict'
import { test } from 'node:test'
import { allowSpeculationRules } from './browser-preload.ts'

test('a CSP gains inline speculation rules and nothing else', () => {
  assert.equal(allowSpeculationRules("script-src 'nonce-a' 'strict-dynamic'; img-src *"), "script-src 'nonce-a' 'strict-dynamic' 'inline-speculation-rules'; img-src *")
  assert.equal(allowSpeculationRules("default-src 'none'"), "default-src 'none'; script-src 'none' 'inline-speculation-rules'")
  assert.equal(allowSpeculationRules("Script-Src-Elem 'self'; script-src 'self'"), "Script-Src-Elem 'self' 'inline-speculation-rules'; script-src 'self' 'inline-speculation-rules'")
  assert.equal(allowSpeculationRules("img-src *; frame-ancestors 'none'"), "img-src *; frame-ancestors 'none'")
  assert.equal(allowSpeculationRules("script-src 'self' 'inline-speculation-rules'"), "script-src 'self' 'inline-speculation-rules'")
  assert.equal(allowSpeculationRules("script-src 'self', default-src https:"), "script-src 'self' 'inline-speculation-rules', default-src https:; script-src https: 'inline-speculation-rules'")
})
