import assert from 'node:assert/strict'
import { test } from 'node:test'
import { antigravityMessageText } from './images.ts'

test('antigravityMessageText lists staged image paths and instructs view_file', () => {
  const message = antigravityMessageText('What is shown?', [{
    id: 'img-1',
    name: 'screen.png',
    mimeType: 'image/png',
    size: 100,
    width: 800,
    height: 600,
    path: '/profile/attachments/img-1.png'
  }])
  assert.match(message, /<attached-images>/)
  assert.match(message, /view_file/)
  assert.match(message, /\/profile\/attachments\/img-1\.png/)
  assert.match(message, /800×600/)
  assert.match(message, /What is shown\?/)
})

test('antigravityMessageText with no images returns ordinary attachment text', () => {
  assert.equal(antigravityMessageText('Hello', []), 'Hello')
})
