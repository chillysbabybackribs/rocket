import assert from 'node:assert/strict'
import test from 'node:test'
import { verificationHeading, verificationNotice, verificationRead, verificationResponse } from './browser-verification.ts'
import { webReadProblem } from './web-evidence.ts'

test('challenge signals are specific, including multiline human-verification headings', () => {
  for (const heading of ['Just a moment...', 'Please verify that\nyou’re human', 'Verify you are human']) assert.ok(verificationHeading(heading))
  for (const heading of ['How to verify you are human', 'Cloudflare documentation', 'Access denied']) assert.equal(verificationHeading(heading), false)
  assert.ok(verificationResponse({ 'Cf-Mitigated': 'challenge' }))
  assert.equal(verificationResponse({ server: 'cloudflare' }), false)
  assert.equal(verificationResponse(null), false)
})

test('verification notices preserve the tab and cannot earn source credit', () => {
  const notice = verificationNotice('t17', 'https://example.com/login')
  assert.ok(verificationRead(notice))
  assert.ok(webReadProblem(notice))
  assert.match(notice, /read tab t17 without a URL/)
  assert.equal(verificationRead('# Article\nAn explanation of BROWSER_VERIFICATION_REQUIRED'), false)
})
