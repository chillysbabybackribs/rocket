import { net } from 'electron'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'

/** Upload a local image and return the Google Search results URL (reverse image search). */
export async function uploadImageToGoogleSearch(filePath: string, mimeType: string): Promise<string> {
  const bytes = await readFile(filePath)
  const ext = extname(filePath).slice(1) || (mimeType === 'image/jpeg' ? 'jpg' : 'png')
  const form = new FormData()
  form.append('encoded_image', new Blob([bytes], { type: mimeType }), `image.${ext}`)
  const response = await net.fetch('https://www.google.com/searchbyimage/upload?hl=en', {
    method: 'POST',
    body: form,
    redirect: 'follow',
    headers: {
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    }
  })
  if (!response.ok) throw new Error(`Google image search could not start (${response.status}). Try again in a moment.`)
  const url = response.url
  if (!url.includes('google.com/search')) throw new Error('Google image search did not return a results page. Try again.')
  return url
}
