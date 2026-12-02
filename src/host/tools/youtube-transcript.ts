import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { messageOf } from '../json.ts'

const exec = promisify(execFile)

const INNERTUBE_URL = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false'
const INNERTUBE_CLIENT = {
  clientName: 'ANDROID',
  clientVersion: '20.10.38',
  androidSdkVersion: 30,
  hl: 'en',
  gl: 'US'
} as const

export type YouTubeVideoMeta = {
  videoId: string
  title: string
  author: string
  lengthSeconds: number
  description: string
  captionLanguage: string
  captionKind: 'manual' | 'asr' | 'unknown'
}

/** Parse a YouTube watch, embed, or youtu.be URL; returns null when not YouTube. */
export function youtubeVideoId(url: string): string | null {
  try {
    const parsed = new URL(url)
    const host = parsed.hostname.replace(/^www\./, '')
    if (host === 'youtu.be') {
      const id = parsed.pathname.slice(1).split('/')[0]
      return id && /^[\w-]{11}$/.test(id) ? id : null
    }
    if (host === 'youtube.com' || host === 'm.youtube.com') {
      if (parsed.pathname === '/watch') {
        const id = parsed.searchParams.get('v')
        return id && /^[\w-]{11}$/.test(id) ? id : null
      }
      const embed = parsed.pathname.match(/^\/(?:embed|shorts|live)\/([\w-]{11})/)
      if (embed) return embed[1]!
    }
  } catch { /* invalid URL */ }
  return null
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
}

/** YouTube timedtext XML (format 3) → plain lines of speech. */
export function parseTimedtextXml(xml: string): string {
  const parts: string[] = []
  for (const block of xml.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)) {
    const inner = block[1]!
    if (!inner.includes('<s')) continue
    let line = ''
    for (const seg of inner.matchAll(/<s(?:\s[^>]*)?>([^<]*)<\/s>/g)) line += decodeEntities(seg[1]!)
    const trimmed = line.trim()
    if (trimmed) parts.push(trimmed)
  }
  return parts.join('\n')
}

/** wireMagic / player caption JSON attached by the watch page → plain text. */
export function parseWireMagicCaptions(raw: string): string | null {
  let data: unknown
  try { data = JSON.parse(raw.trim()) } catch { return null }
  if (!data || typeof data !== 'object') return null
  const events = (data as { events?: unknown }).events
  if (!Array.isArray(events)) return null
  const lines: string[] = []
  for (const event of events) {
    if (!event || typeof event !== 'object') continue
    const segs = (event as { segs?: unknown }).segs
    if (!Array.isArray(segs)) continue
    let line = ''
    for (const seg of segs) {
      if (!seg || typeof seg !== 'object') continue
      const utf8 = (seg as { utf8?: unknown }).utf8
      if (typeof utf8 === 'string') line += utf8
    }
    const trimmed = line.replace(/\n+$/, '').trim()
    if (trimmed) lines.push(trimmed)
  }
  return lines.length ? lines.join('\n') : null
}

/** WebVTT from yt-dlp → plain text (cue text only). */
export function parseWebVtt(vtt: string): string {
  const lines: string[] = []
  for (const block of vtt.replace(/\r/g, '').split(/\n\n+/)) {
    const body = block.split('\n').filter((line) => line && !/^\d+$/.test(line) && !/^\d{2}:\d{2}:/.test(line) && line !== 'WEBVTT' && !/^NOTE/.test(line))
    const text = body.join(' ').replace(/<[^>]+>/g, '').trim()
    if (text) lines.push(text)
  }
  return lines.join('\n')
}

export function formatYouTubeDocument(meta: YouTubeVideoMeta, transcript: string): string {
  const minutes = Math.round(meta.lengthSeconds / 60)
  const desc = meta.description.trim()
  const descBlock = desc ? `\n\n## Description\n\n${desc.slice(0, 12_000)}${desc.length > 12_000 ? '\n[… description truncated …]' : ''}` : ''
  return `# ${meta.title}\nChannel: ${meta.author}\nDuration: ~${minutes} min (${meta.lengthSeconds}s)\nCaptions: ${meta.captionLanguage} (${meta.captionKind})${descBlock}\n\n## Transcript\n\n${transcript.trim()}`
}

type CaptionTrack = { baseUrl: string; languageCode: string; kind?: string }

function pickCaptionTrack(tracks: CaptionTrack[]): CaptionTrack | null {
  if (!tracks.length) return null
  const manualEn = tracks.find((t) => t.languageCode === 'en' && t.kind !== 'asr')
  if (manualEn) return manualEn
  const en = tracks.find((t) => t.languageCode === 'en' || t.languageCode.startsWith('en-'))
  if (en) return en
  return tracks[0]!
}

export async function fetchInnertubePlayer(
  videoId: string,
  fetcher: typeof fetch = fetch
): Promise<{ meta: YouTubeVideoMeta; captionUrl: string | null }> {
  const response = await fetcher(INNERTUBE_URL, {
    method: 'POST',
    signal: AbortSignal.timeout(20_000),
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'com.google.android.youtube/20.10.38 (Linux; U; Android 11)'
    },
    body: JSON.stringify({ context: { client: INNERTUBE_CLIENT }, videoId })
  })
  if (!response.ok) throw new Error(`innertube HTTP ${response.status}`)
  const data = await response.json() as {
    playabilityStatus?: { status?: string; reason?: string }
    videoDetails?: { title?: string; author?: string; lengthSeconds?: string; shortDescription?: string }
    captions?: { playerCaptionsTracklistRenderer?: { captionTracks?: CaptionTrack[] } }
  }
  const status = data.playabilityStatus?.status
  if (status && status !== 'OK') {
    throw new Error(data.playabilityStatus?.reason || `Video not playable (${status})`)
  }
  const details = data.videoDetails
  if (!details?.title) throw new Error('Innertube returned no video details.')
  const tracks = data.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? []
  const track = pickCaptionTrack(tracks)
  const kind = track?.kind === 'asr' ? 'asr' : track?.kind ? 'manual' : 'unknown'
  const meta: YouTubeVideoMeta = {
    videoId,
    title: details.title,
    author: details.author || 'Unknown',
    lengthSeconds: Number(details.lengthSeconds) || 0,
    description: details.shortDescription || '',
    captionLanguage: track?.languageCode || 'none',
    captionKind: kind
  }
  return { meta, captionUrl: track?.baseUrl ?? null }
}

export async function downloadCaptionText(captionUrl: string, fetcher: typeof fetch = fetch): Promise<string> {
  const response = await fetcher(captionUrl, {
    signal: AbortSignal.timeout(20_000),
    headers: { 'User-Agent': 'com.google.android.youtube/20.10.38 (Linux; U; Android 11)' }
  })
  if (!response.ok) throw new Error(`caption HTTP ${response.status}`)
  const body = await response.text()
  if (!body.trim()) throw new Error('Caption track was empty.')
  if (body.includes('<timedtext')) return parseTimedtextXml(body)
  const wire = parseWireMagicCaptions(body)
  if (wire) return wire
  if (body.includes('WEBVTT')) return parseWebVtt(body)
  throw new Error('Unsupported caption format.')
}

async function ytDlpOnPath(): Promise<string | null> {
  for (const bin of ['yt-dlp', 'youtube-dl']) {
    try {
      await exec(bin, ['--version'], { timeout: 5_000 })
      return bin
    } catch { /* next */ }
  }
  return null
}

export async function fetchTranscriptViaYtDlp(videoId: string, workDir: string): Promise<string> {
  const bin = await ytDlpOnPath()
  if (!bin) throw new Error('yt-dlp not installed.')
  const outBase = join(workDir, `yt-dlp-${videoId}`)
  const url = `https://www.youtube.com/watch?v=${videoId}`
  await exec(bin, [
    '--skip-download', '--no-warnings', '--write-auto-sub', '--write-sub',
    '--sub-langs', 'en,en.*', '--sub-format', 'vtt',
    '-o', outBase, url
  ], { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 })
  const glob = `${outBase}.en`
  const candidates = [`${glob}.vtt`, `${outBase}.en.vtt`, `${outBase}.vtt`]
  for (const path of candidates) {
    try {
      const vtt = await readFile(path, 'utf8')
      const text = parseWebVtt(vtt)
      if (text.trim()) return text
    } catch { /* try next */ }
  }
  throw new Error('yt-dlp did not produce English subtitles.')
}

export type YouTubeFetchResult = { document: string; method: string; meta: YouTubeVideoMeta }

/** Cached plain document on disk; refetch when missing. */
export async function readYouTubeDocument(
  watchUrl: string,
  cachePath: string,
  fetcher: typeof fetch = fetch,
  workDir: string
): Promise<YouTubeFetchResult> {
  const videoId = youtubeVideoId(watchUrl)
  if (!videoId) throw new Error('Not a YouTube watch URL.')

  try {
    const cached = await readFile(cachePath, 'utf8')
    if (cached.trim().length > 200) {
      return { document: cached, method: 'youtube+cache', meta: metaFromDocument(cached, videoId) }
    }
  } catch { /* fetch fresh */ }

  let lastError = ''
  try {
    const { meta, captionUrl } = await fetchInnertubePlayer(videoId, fetcher)
    if (!captionUrl) throw new Error('No caption tracks on this video.')
    const transcript = await downloadCaptionText(captionUrl, fetcher)
    if (transcript.trim().length < 40) throw new Error('Caption track too short.')
    const document = formatYouTubeDocument(meta, transcript)
    await writeFile(cachePath, document, { mode: 0o600 })
    return { document, method: 'youtube+innertube', meta }
  } catch (error) {
    lastError = messageOf(error)
  }

  try {
    const { meta } = await fetchInnertubePlayer(videoId, fetcher).catch(() => ({
      meta: {
        videoId,
        title: videoId,
        author: 'Unknown',
        lengthSeconds: 0,
        description: '',
        captionLanguage: 'en',
        captionKind: 'unknown' as const
      }
    }))
    const transcript = await fetchTranscriptViaYtDlp(videoId, workDir)
    const document = formatYouTubeDocument(meta, transcript)
    await writeFile(cachePath, document, { mode: 0o600 })
    return { document, method: 'youtube+yt-dlp', meta }
  } catch (error) {
    throw new Error(`${lastError}; yt-dlp: ${messageOf(error)}`)
  }
}

function metaFromDocument(document: string, videoId: string): YouTubeVideoMeta {
  const title = document.match(/^# (.+)/m)?.[1] || videoId
  const author = document.match(/^Channel: (.+)/m)?.[1] || 'Unknown'
  const length = Number(document.match(/Duration: .* \((\d+)s\)/)?.[1] || 0)
  const cap = document.match(/^Captions: (\S+) \((\w+)\)/m)
  return {
    videoId,
    title,
    author,
    lengthSeconds: length,
    description: '',
    captionLanguage: cap?.[1] || 'unknown',
    captionKind: (cap?.[2] === 'asr' ? 'asr' : cap?.[2] === 'manual' ? 'manual' : 'unknown')
  }
}

/** If JSON from browser_read is a caption payload, return formatted transcript block. */
export function formatAttachedCaptions(requestId: string, body: string, limit: number): string | null {
  const text = parseWireMagicCaptions(body) ?? (body.includes('<timedtext') ? parseTimedtextXml(body) : null)
  if (!text) return null
  const clipped = text.length <= limit ? text : `${text.slice(0, limit - 1)}…\n[… ${text.length - limit + 1} more characters; use tab.body(${requestId}) for the full transcript]`
  return `## Transcript (from ${requestId})\n\n${clipped}`
}
