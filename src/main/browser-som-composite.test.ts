import assert from 'node:assert/strict'
import test from 'node:test'
import { badgeSize, drawSomMarkers } from './browser-som-draw.ts'

const pixel = (bitmap: Uint8Array, width: number, x: number, y: number): number[] => [...bitmap.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)]

test('a marker is drawn as a red badge with a white edge at its scaled spot', () => {
  const width = 200
  const height = 100
  const bitmap = new Uint8Array(width * height * 4)
  assert.equal(drawSomMarkers(bitmap, width, height, [{ ref: 'e12', left: 10, top: 20 }], 1), 1)
  assert.deepEqual(pixel(bitmap, width, 10, 20), [255, 255, 255, 255])
  assert.deepEqual(pixel(bitmap, width, 12, 22), [0x26, 0x26, 0xdc, 255])
  assert.deepEqual(pixel(bitmap, width, 9, 19), [0, 0, 0, 0])
})

test('the label is written in white inside the badge', () => {
  const width = 120
  const height = 40
  const bitmap = new Uint8Array(width * height * 4)
  drawSomMarkers(bitmap, width, height, [{ ref: 'e1', left: 0, top: 0 }], 1)
  const { width: w, height: h } = badgeSize('e1', 2)
  let ink = 0
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) if (pixel(bitmap, width, x, y)[2] === 255) ink++
  assert.ok(ink > 20, `expected glyph pixels, found ${ink}`)
})

test('markers off the picture are skipped and one at the right edge is pulled inside', () => {
  const width = 100
  const height = 50
  const bitmap = new Uint8Array(width * height * 4)
  const drawn = drawSomMarkers(bitmap, width, height, [{ ref: 'e1', left: 500, top: 10 }, { ref: 'e2', left: 95, top: 10 }], 1)
  assert.equal(drawn, 1)
  assert.deepEqual(pixel(bitmap, width, width - 1, 10), [255, 255, 255, 255])
})

test('a bitmap of the wrong length is left alone', () => {
  const bitmap = new Uint8Array(10)
  assert.equal(drawSomMarkers(bitmap, 100, 100, [{ ref: 'e1', left: 0, top: 0 }], 1), 0)
})
