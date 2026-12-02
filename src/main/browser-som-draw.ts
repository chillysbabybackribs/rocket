import type { SomMarker } from './browser-som-types.ts'

// Set-of-Marks badges drawn straight into a BGRA bitmap (what nativeImage.toBitmap gives), so no
// Electron is needed. nativeImage cannot decode SVG, and a ref is only "e" and digits, so a 5×7
// pixel font is all the text there is.

const GLYPHS: Record<string, string[]> = {
  e: ['00000', '00000', '01110', '10001', '11111', '10000', '01110'],
  0: ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  2: ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  3: ['11111', '00010', '00100', '00010', '00001', '10001', '01110'],
  4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  5: ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  6: ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  8: ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  9: ['01110', '10001', '10001', '01111', '00001', '00010', '01100']
}

const FILL = [0x26, 0x26, 0xdc] as const
const INK = [0xff, 0xff, 0xff] as const

/** A badge's size in image pixels for a label, at a glyph pixel size. */
export function badgeSize(label: string, dot: number): { width: number; height: number } {
  const pad = Math.max(2, dot)
  const chars = [...label].filter((char) => GLYPHS[char]).length
  return { width: chars * 6 * dot - dot + 2 * pad + 2, height: 7 * dot + 2 * pad + 2 }
}

/**
 * Draw each marker's ref as a red badge at its spot. `markers` are in CSS pixels of the captured
 * area and `scale` turns them into image pixels. Returns how many badges landed on the image.
 */
export function drawSomMarkers(bitmap: Uint8Array, width: number, height: number, markers: SomMarker[], scale: number): number {
  if (bitmap.length !== width * height * 4 || scale <= 0) return 0
  const dot = Math.max(1, Math.round(2 * Math.min(scale, 2)))
  const pad = Math.max(2, dot)
  const paint = (x: number, y: number, color: readonly number[]): void => {
    if (x < 0 || y < 0 || x >= width || y >= height) return
    const at = (y * width + x) * 4
    bitmap[at] = color[0]!
    bitmap[at + 1] = color[1]!
    bitmap[at + 2] = color[2]!
    bitmap[at + 3] = 255
  }
  let drawn = 0
  for (const marker of markers) {
    const size = badgeSize(marker.ref, dot)
    let left = Math.round(marker.left * scale)
    const top = Math.round(marker.top * scale)
    if (left >= width || top >= height || left + size.width <= 0 || top + size.height <= 0) continue
    // A control at the right edge keeps its whole badge on the picture.
    left = Math.max(0, Math.min(left, width - size.width))
    for (let y = 0; y < size.height; y++) {
      for (let x = 0; x < size.width; x++) {
        const edge = x === 0 || y === 0 || x === size.width - 1 || y === size.height - 1
        paint(left + x, top + y, edge ? INK : FILL)
      }
    }
    let pen = left + 1 + pad
    for (const char of marker.ref) {
      const rows = GLYPHS[char]
      if (!rows) continue
      rows.forEach((row, ry) => {
        for (let rx = 0; rx < 5; rx++) {
          if (row[rx] !== '1') continue
          for (let dy = 0; dy < dot; dy++) for (let dx = 0; dx < dot; dx++) paint(pen + rx * dot + dx, top + 1 + pad + ry * dot + dy, INK)
        }
      })
      pen += 6 * dot
    }
    drawn++
  }
  return drawn
}
