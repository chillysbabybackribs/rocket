import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizeAppearance } from './browser-appearance.ts'

test('browser preferences reject executable URLs and unsupported image formats', () => {
  const prefs = normalizeAppearance({ background: 90, theme: 'oops', accent: 'red;display:none', image: 'data:image/svg+xml;base64,PHN2Zz4=', links: [{ name: 'Bad', url: 'javascript:alert(1)' }, { name: 'Good', url: 'https://example.com', x: 100.4, y: 200.6 }, { name: '   ', url: 'https://unnamed.com', x: NaN }, { url: 'https://noname.org' }] })
  assert.equal(prefs.background, 0)
  assert.equal(prefs.theme, 'dark')
  assert.equal(prefs.accent, '#9190ff')
  assert.equal(prefs.image, null)
  assert.deepEqual(prefs.links, [
    { name: 'Good', url: 'https://example.com/', x: 100, y: 201 },
    { name: '', url: 'https://unnamed.com/' },
    { name: '', url: 'https://noname.org/' }
  ])
})

test('browser preferences preserve choices and empty shortcut lists', () => {
  const prefs = { background: 3, image: 'data:image/png;base64,YQ==', accent: '#74b7ff', theme: 'system', shortcuts: false, clock: false, note: true, noteText: 'Remember this', links: [] }
  assert.deepEqual(normalizeAppearance(prefs), prefs)
  assert.equal(normalizeAppearance(null).shortcuts, true)
})


test('home widgets migrate old preferences and constrain stored notes', () => {
  const old = normalizeAppearance({ shortcuts: false, background: 2 })
  assert.equal(old.clock, true)
  assert.equal(old.note, true)
  assert.equal(old.noteText, '')
  assert.equal(old.shortcuts, false)
  const malformed = normalizeAppearance({ clock: 'yes', note: 0, noteText: 'x'.repeat(10001) })
  assert.equal(malformed.clock, true)
  assert.equal(malformed.note, true)
  assert.equal(malformed.noteText.length, 10000)
})
