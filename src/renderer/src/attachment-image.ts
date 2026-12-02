import type { ImageAttachment } from '../../shared/types.ts'
import { call } from './host.ts'

function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(',')
  if (comma < 0) throw new Error('This image could not be read.')
  const mime = /^data:([^;,]+)/.exec(dataUrl.slice(0, comma))?.[1] ?? 'image/png'
  const binary = atob(dataUrl.slice(comma + 1))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

async function imageBlob(attachment: ImageAttachment): Promise<Blob> {
  const dataUrl = await call('attachment.read', { id: attachment.id })
  return dataUrl.startsWith('data:') ? dataUrlToBlob(dataUrl) : fetch(dataUrl).then(response => response.blob())
}

export async function copyAttachmentImage(attachment: ImageAttachment): Promise<void> {
  const blob = await imageBlob(attachment)
  await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })])
}

export async function searchAttachmentImageOnGoogle(attachment: ImageAttachment): Promise<void> {
  const path = await call('attachment.locate', { id: attachment.id })
  const url = await window.rocket.searchImageOnGoogle(path, attachment.mimeType)
  window.rocket.browser.send({ type: 'newTab', url })
}
