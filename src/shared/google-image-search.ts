/** Where an image search should land; chat attachments use data URLs Google cannot fetch. */
export function planGoogleImageSearch(srcURL: string): { url: string; needsClipboard: boolean } {
  if (/^https?:\/\//i.test(srcURL)) {
    return {
      url: `https://www.google.com/searchbyimage?image_url=${encodeURIComponent(srcURL)}`,
      needsClipboard: false
    }
  }
  return { url: 'https://lens.google.com/', needsClipboard: true }
}
