// Google Voice web client, observed 2026-10-22 in the signed-in Messages tab. This is an
// undocumented read contract, not a public API: api2thread/list returns thread[2] messages;
// message[0] is its stable id, [1] milliseconds, [4] 10 incoming / 11 outgoing, [9] text,
// [14][2] its attachments, each [mime, id, …], [15] the other number and [29] the thread id.
// Fail closed if that shape changes. Outgoing MMS text reads "MMS Sent"; an incoming picture
// with words carries them in [9], and a bare picture's [9] is "MMS Received" (both observed
// 2026-10-22), which reads as no words. The signed-in page serves an attachment at
// /u/N/a/i/<id>?s=1 at full size (s=1 matches the [1, w, h] size entry; s=3 is the 512 preview).
// A sent message can take 15–20 s to appear in api2thread/list (one text, observed
// 2026-10-22, listed about 18 s after Send), so confirmation waits up to a minute.
// The live reply composer uses textarea[placeholder="Type a message"] (no aria-label)
// and button[aria-label="Send message"], observed 2026-10-22. Its one file input accepts
// "image/jpeg, image/png, image/gif, image/bmp" (multiple); with an image queued the button is
// labelled "Send message with an attachment", observed the same day.
// Authentication stays in Google's page client; Rocket never copies cookies or auth headers.
import type { AgentTab, BrowserAgentOp, BrowserDownload } from '../shared/types.ts'

export type PhoneMessage = { id: string; at: number; text: string; incoming: boolean; media?: number; images?: string[] }
/** One SMS chunk, or one image sent on its own. */
export type PhoneOutgoing = { text: string; file?: string }
const CONFIRM_MS = 60_000
export const PHONE_IMAGE_TYPES = ['.png', '.jpg', '.jpeg', '.gif', '.bmp']

export function voiceMessages(value: unknown, phone: string): PhoneMessage[] {
  if (!Array.isArray(value) || !Array.isArray(value[0])) throw new Error('Google Voice returned an unfamiliar response. Turn remote control off and inspect the Messages page.')
  const thread = value[0].find((row: unknown) => Array.isArray(row) && row[0] === `t.${phone}`)
  if (!thread) throw new Error('Your phone conversation is not in the recent Google Voice messages. Send a text to your Voice number and try again.')
  if (!Array.isArray(thread[2])) throw new Error('Google Voice messages could not be read. Open the phone conversation and try again.')
  const result = new Map<string, PhoneMessage>()
  for (const row of thread[2] as unknown[]) {
    if (!Array.isArray(row) || typeof row[0] !== 'string' || typeof row[1] !== 'number'
      || !Number.isFinite(row[1]) || ![10, 11].includes(row[4]) || row[15] !== phone || row[29] !== `t.${phone}`) {
      throw new Error('Google Voice changed its message format. Turn remote control off and inspect the conversation.')
    }
    const media = (Array.isArray(row[14]) && Array.isArray(row[14][2]) ? row[14][2] as unknown[] : [])
      .flatMap(item => Array.isArray(item) && typeof item[0] === 'string' && typeof item[1] === 'string' ? [{ mime: item[0], id: item[1] }] : [])
    const images = media.filter(item => item.mime.startsWith('image/')).map(item => item.id)
    const words = typeof row[9] === 'string' && !/^MMS (Sent|Received)$/i.test(row[9].trim()) ? row[9].trim() : ''
    // Anything Rocket cannot pass on is named, never presented as if the model had seen it.
    const unread = media.filter(item => !item.mime.startsWith('image/')).map(item => `[Your phone also sent ${item.mime}, which Rocket cannot read.]`)
    const text = [words, ...unread].filter(Boolean).join('\n\n') || (images.length ? '' : '[A phone message arrived without readable text.]')
    result.set(row[0], { id: row[0], at: row[1], text, incoming: row[4] === 10, media: media.length, ...(images.length ? { images } : {}) })
  }
  return [...result.values()].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))
}

export const VOICE_READ = `(async () => {
  if (location.origin !== 'https://voice.google.com' || typeof globalThis.gapi?.client?.request !== 'function')
    throw new Error('Sign in to Google Voice in Rocket and open Messages, then try again.')
  const response = await globalThis.gapi.client.request({
    path: 'https://clients6.google.com/voice/v1/voiceclient/api2thread/list', method: 'POST',
    params: { alt: 'protojson' }, headers: { 'Content-Type': 'application/json+protobuf' },
    body: JSON.stringify([1, 20, 15, null, null, [null, 1, 1, 1]])
  })
  if (response.status !== 200) throw new Error('Google Voice could not read messages. Check your connection and sign-in.')
  return JSON.parse(response.body)
})()`

async function voiceTab(request: (op: BrowserAgentOp) => Promise<unknown>, voiceUrl: string, fixtureOrigin?: string): Promise<{ tab: AgentTab; origin: string; account: string }> {
  // Only the host's marked UI-test profile supplies a loopback fixture origin.
  const origin = fixtureOrigin ? new URL(fixtureOrigin).origin : 'https://voice.google.com'
  const tabs = await request({ op: 'tabs' }) as AgentTab[]
  const account = new URL(voiceUrl).pathname.match(/^\/u\/\d+\//)?.[0] ?? '/u/0/'
  const tab = tabs.find(tab => {
    try { const url = new URL(tab.url); return url.origin === origin && url.pathname.startsWith(account) } catch { return false }
  })
  if (!tab) throw new Error('Open Google Voice in Rocket and sign in to resume remote control.')
  return { tab, origin, account }
}

export async function readPhone(request: (op: BrowserAgentOp) => Promise<unknown>, voiceUrl: string, phone: string, fixtureOrigin?: string): Promise<PhoneMessage[]> {
  const { tab, origin } = await voiceTab(request, voiceUrl, fixtureOrigin)
  try {
    return voiceMessages(await request({ op: 'eval', tab: tab.id, chat: null, background: true, expression: VOICE_READ.replace("'https://voice.google.com'", JSON.stringify(origin)) }), phone)
  } catch (error) {
    // Browser eval attaches page stack frames; setup needs the actionable sentence only.
    throw new Error(error instanceof Error ? error.message.replace(/^Error: /, '').split('\n')[0] : 'Google Voice could not read messages. Check your connection and sign-in.')
  }
}

/** A picture from the phone, saved through the signed-in Voice tab's session into `folder`. */
export async function downloadPhoneImage(request: (op: BrowserAgentOp) => Promise<unknown>, voiceUrl: string, id: string, folder: string, fixtureOrigin?: string): Promise<string> {
  const { tab, origin, account } = await voiceTab(request, voiceUrl, fixtureOrigin)
  const saved = await request({ op: 'download', tab: tab.id, chat: null, url: `${origin}${account}a/i/${encodeURIComponent(id)}?s=1`, target: null, saveTo: folder, timeout: 60_000 }) as BrowserDownload
  if (saved.state !== 'completed' || !saved.path) throw new Error('Google Voice did not finish sending the picture to Rocket.')
  return saved.path
}

/**
 * The host sends through the web composer; only a server-observed outgoing id confirms it. An
 * image goes through the composer's file input, the same path as the Add image button.
 */
export async function sendPhone(
  request: (op: BrowserAgentOp) => Promise<unknown>, voiceUrl: string, phone: string, outgoing: PhoneOutgoing,
  active: () => boolean, fixtureOrigin?: string
): Promise<void> {
  const { text, file } = outgoing
  const origin = fixtureOrigin ? new URL(fixtureOrigin).origin : 'https://voice.google.com'
  const target = new URL(voiceUrl)
  const path = `${target.pathname}?itemId=${encodeURIComponent(`t.${phone}`)}`
  const url = `${origin}${path}`
  const tabs = await request({ op: 'tabs' }) as AgentTab[]
  let tab = tabs.find(tab => tab.url === url)
  const before = new Set((await readPhone(request, voiceUrl, phone, fixtureOrigin)).map(message => message.id))
  if (!active()) return
  if (!tab) tab = await request({ op: 'open', chat: null, url, background: true }) as AgentTab
  const tabId = tab.id
  const evaluate = (expression: string) => request({ op: 'eval', tab: tabId, chat: null, background: true, expression })
  const guard = `if (location.origin !== ${JSON.stringify(origin)} || location.pathname !== ${JSON.stringify(target.pathname)} || new URL(location.href).searchParams.get('itemId') !== ${JSON.stringify(`t.${phone}`)}) throw new Error('The Google Voice conversation changed. Review the reply before trying again.');`
  let ready = false
  for (let attempt = 0; attempt < 20 && active(); attempt++) {
    ready = await evaluate(`(() => { ${guard} return !!document.querySelector('textarea[placeholder="Type a message"]') })()`) === true
    if (ready) break
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  if (!active()) return
  if (!ready) throw new Error('Google Voice did not open the reply composer. Sign in and review the connected conversation.')
  if (file) {
    await evaluate(`(() => { ${guard}
      const input = document.querySelector('textarea[placeholder="Type a message"]');
      if (!input || input.value || document.querySelector('button[aria-label="Send message with an attachment"]'))
        throw new Error('Google Voice has an unsent draft. Send or clear it before enabling remote control again.');
      return true;
    })()`)
    await request({ op: 'upload', tab: tabId, chat: null, target: 'input[type=file]', files: [file] })
    // Voice uploads the image before it enables Send; a large picture takes a few seconds.
    let queued = false
    for (let attempt = 0; attempt < 60 && active(); attempt++) {
      queued = await evaluate(`(() => { ${guard} const button = document.querySelector('button[aria-label="Send message with an attachment"]'); return !!button && !button.disabled })()`) === true
      if (queued) break
      await new Promise(resolve => setTimeout(resolve, 250))
    }
    if (!active()) return
    if (!queued) throw new Error('Google Voice did not accept the image. Check the conversation for a stuck attachment before enabling remote control again.')
    await evaluate(`(() => { ${guard} document.querySelector('button[aria-label="Send message with an attachment"]').click(); return true })()`)
    for (const deadline = Date.now() + CONFIRM_MS; Date.now() < deadline;) {
      const messages = await readPhone(request, voiceUrl, phone, fixtureOrigin)
      if (messages.some(message => !message.incoming && !before.has(message.id) && (message.media ?? 0) > 0)) return
      await new Promise(resolve => setTimeout(resolve, 1000))
    }
    throw new Error('Google Voice did not confirm the sent image. Check the conversation before enabling remote control again; Rocket will not retry it automatically.')
  }
  await evaluate(`(() => { ${guard}
    const input = document.querySelector('textarea[placeholder="Type a message"]');
    if (!input || input.value) throw new Error('Google Voice has an unsent draft. Send or clear it before enabling remote control again.');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(text)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`)
  await new Promise(resolve => setTimeout(resolve, 100))
  if (!active()) return
  await evaluate(`(() => { ${guard}
    const input = document.querySelector('textarea[placeholder="Type a message"]');
    const button = document.querySelector('button[aria-label="Send message"]');
    if (!input || input.value !== ${JSON.stringify(text)} || !button || button.disabled)
      throw new Error('The Google Voice reply is not ready to send. Review the draft before enabling remote control again.');
    button.click(); return true;
  })()`)
  for (const deadline = Date.now() + CONFIRM_MS; Date.now() < deadline;) {
    const messages = await readPhone(request, voiceUrl, phone, fixtureOrigin)
    if (messages.some(message => !message.incoming && !before.has(message.id) && message.text === text)) return
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  throw new Error('Google Voice did not confirm the sent reply. Check the conversation before enabling remote control again; Rocket will not retry this SMS automatically.')
}
