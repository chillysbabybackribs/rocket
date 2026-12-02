import assert from 'node:assert/strict'
import test from 'node:test'
import { cdpPattern, globToRegExp } from './browser-route.ts'

test('a route glob matches as the protocol does, and a bare pattern matches anywhere', () => {
  assert.ok(globToRegExp('*api/items*').test('https://example.com/api/items?page=2'))
  assert.ok(!globToRegExp('*api/items').test('https://example.com/api/items?page=2'))
  assert.ok(globToRegExp('https://x.test/a?c').test('https://x.test/abc'))
  assert.ok(globToRegExp('api/items').test('https://example.com/v1/api/items.json'))
  assert.ok(!globToRegExp('*.png').test('https://example.com/png-guide'))
  assert.ok(globToRegExp('*(1)+[x]*').test('https://e.test/(1)+[x]'), 'regex characters are literal')
  assert.equal(cdpPattern('api/items'), '*api/items*')
  assert.equal(cdpPattern('*.css'), '*.css')
})
