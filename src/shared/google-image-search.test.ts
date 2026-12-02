import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { planGoogleImageSearch } from './google-image-search.ts'

describe('planGoogleImageSearch', () => {
  it('uses search-by-image for http(s) URLs', () => {
    const plan = planGoogleImageSearch('https://example.com/pic.png')
    assert.equal(plan.needsClipboard, false)
    assert.equal(plan.url, 'https://www.google.com/searchbyimage?image_url=' + encodeURIComponent('https://example.com/pic.png'))
  })

  it('opens Lens and copies first for data URLs and other schemes', () => {
    assert.deepEqual(planGoogleImageSearch('data:image/png;base64,abc'), {
      url: 'https://lens.google.com/',
      needsClipboard: true
    })
    assert.deepEqual(planGoogleImageSearch('file:///tmp/x.png'), {
      url: 'https://lens.google.com/',
      needsClipboard: true
    })
  })
})
