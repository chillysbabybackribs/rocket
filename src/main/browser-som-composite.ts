import { nativeImage, type NativeImage } from 'electron'
import { drawSomMarkers } from './browser-som-draw.ts'
import type { SomMarker } from './browser-som-types.ts'

export type { SomMarker } from './browser-som-types.ts'

/**
 * Draw Set-of-Marks badges on a screenshot; the live page is never modified. `scale` turns the
 * markers' CSS pixels into the image's pixels. `drawn` is how many badges are on the picture.
 */
export function compositeSomMarkers(image: NativeImage, markers: SomMarker[], scale: number): { image: NativeImage; drawn: number } {
  if (!markers.length || scale <= 0 || image.isEmpty()) return { image, drawn: 0 }
  const { width, height } = image.getSize()
  const bitmap = image.toBitmap()
  const drawn = drawSomMarkers(bitmap, width, height, markers, scale)
  return drawn ? { image: nativeImage.createFromBitmap(bitmap, { width, height }), drawn } : { image, drawn }
}
