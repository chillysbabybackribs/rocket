// The host waits, not a provider. Persist each incoming text before starting work and retain
// the queue while the connected chat is busy. A crash during dispatch pauses intake for inspection
// instead of guessing whether it is safe to repeat a command with real-world effects.
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { extname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PhoneConfig, PhoneStatus, Item, Turn } from '../shared/types.ts'
import { presentationText } from '../shared/presentation.ts'
import { PROVIDERS } from '../shared/types.ts'
import { PHONE_IMAGE_TYPES, type PhoneMessage, type PhoneOutgoing } from './phone-voice.ts'

type Outgoing = PhoneOutgoing & { turnId: string; sending: boolean }
type Saved = {
  version: 2; watched: string[]; finished: string[]; outbox: Outgoing[]
  enabled: boolean; config: PhoneConfig | null; chatId: string | null
  since: number; anchor: string | null; seen: string[]; pending: PhoneMessage[]; dispatching: string | null
}
type Dependencies = {
  read: (config: PhoneConfig) => Promise<PhoneMessage[]>
  exists: (chatId: string) => boolean
  reply: (config: PhoneConfig, outgoing: PhoneOutgoing, active: () => boolean) => Promise<void>
  /** The connected chat's folder, for image links written relative to it. */
  folder: (chatId: string) => string | null
  busy: (chatId: string) => boolean
  send: (chatId: string, config: PhoneConfig, message: PhoneMessage) => void | Promise<void>
  report: (message: string) => void
}

export function phoneConfig(value: PhoneConfig): PhoneConfig {
  if (!value || typeof value.phone !== 'string' || typeof value.chatId !== 'string' || !value.chatId.trim()) throw new Error('Enter your phone number and choose an existing chat.')
  const phone = value.phone.replace(/[\s().-]/g, '')
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) throw new Error('Enter your phone number with its country code, such as +1 followed by your number.')
  let url: URL
  try { url = new URL(value.voiceUrl) } catch { throw new Error('Open Google Voice in Rocket before enabling remote control.') }
  const account = url.pathname.match(/^\/u\/\d+\//)?.[0]
  if (url.origin !== 'https://voice.google.com' || !account) throw new Error('Choose a signed-in Google Voice account in Rocket.')
  if (!PROVIDERS.some(p => p.id === value.provider) || !value.chatId.trim() || (value.model !== null && typeof value.model !== 'string')) throw new Error('Choose a provider and existing chat before enabling remote control.')
  return { ...value, phone, voiceUrl: `${url.origin}${account}messages` }
}

export class PhoneBridge {
  private saved: Saved = { version: 2, watched: [], finished: [], outbox: [], enabled: false, config: null, chatId: null, since: 0, anchor: null, seen: [], pending: [], dispatching: null }
  private error: string | null = null
  private checkedAt: number | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private polling = false
  private generation = 0
  private closed = false

  constructor(private file: string, private deps: Dependencies) {
    if (existsSync(file)) {
      try {
        const saved = JSON.parse(readFileSync(file, 'utf8')) as Saved
        if (typeof saved.enabled !== 'boolean' || !(saved.anchor === null || typeof saved.anchor === 'string') || !(saved.dispatching === null || typeof saved.dispatching === 'string')
          || !saved.config || !Array.isArray(saved.seen) || !Array.isArray(saved.pending) || typeof saved.since !== 'number'
          || typeof saved.chatId !== 'string' || !saved.seen.every(id => typeof id === 'string') || !saved.pending.every(m => m && typeof m.id === 'string' && typeof m.text === 'string' && typeof m.at === 'number')) throw new Error('Invalid phone state')
        // The first bridge stored its dedicated chat beside config. Keep the setup details,
        // but require an explicit connection before the new automatic reply behavior starts.
        const legacy = saved.version === undefined
        if (legacy) {
          saved.config = phoneConfig({
            phone: saved.config.phone, voiceUrl: saved.config.voiceUrl,
            provider: saved.config.provider, model: saved.config.model, chatId: saved.chatId
          })
          saved.version = 2
          saved.enabled = false
          saved.watched = []
          saved.finished = []
          saved.outbox = []
          saved.pending = []
          saved.dispatching = null
        }
        if (saved.version !== 2) throw new Error('Unsupported phone state version')
        if (!Array.isArray(saved.watched) || !Array.isArray(saved.finished) || !Array.isArray(saved.outbox)) throw new Error('Invalid reply state')
        saved.config = phoneConfig(saved.config)
        if (saved.outbox.some(reply => reply.sending) || saved.watched.length) {
          saved.enabled = false
          saved.outbox = []
          saved.watched = []
          this.error = 'Remote control stopped during a turn or SMS send. Review the chat and Google Voice before enabling it again. No uncertain reply will be resent.'
        }
        this.saved = saved
        if (legacy) this.persist()
        if (saved.dispatching) {
          this.saved.enabled = false
          this.error = 'Rocket stopped while delivering a phone message. Review the connected chat before enabling remote control again; that message will not be retried automatically.'
          this.saved.pending = saved.pending.filter(m => m.id !== saved.dispatching)
          this.saved.dispatching = null
          this.persist()
        }
      } catch {
        this.saved = { version: 2, watched: [], finished: [], outbox: [], enabled: false, config: null, chatId: null, since: 0, anchor: null, seen: [], pending: [], dispatching: null }
        this.error = 'Remote control state could not be restored. Check the connected chat before setting it up again.'
      }
    }
  }

  status(): PhoneStatus {
    return { enabled: this.saved.enabled, config: this.saved.config, chatId: this.saved.chatId, pending: this.saved.pending.length, checkedAt: this.checkedAt, error: this.error }
  }

  async enable(input: PhoneConfig): Promise<PhoneStatus> {
    if (this.polling) throw new Error('Remote control is checking messages. Wait a moment and try again.')
    const config = phoneConfig(input)
    if (!this.deps.exists(config.chatId)) throw new Error('That chat no longer exists. Choose an existing chat.')
    if (this.saved.enabled) throw new Error('Turn remote control off before connecting another chat.')
    const generation = ++this.generation
    this.polling = true
    try {
      const messages = await this.deps.read(config)
      if (generation !== this.generation || this.closed) throw new Error('Remote control was turned off during setup. Enable it again when ready.')
      const same = this.saved.chatId !== null && this.deps.exists(this.saved.chatId) && this.saved.config?.phone === config.phone && this.saved.config.voiceUrl === config.voiceUrl && this.saved.chatId === config.chatId
      const chatId = config.chatId
      this.saved = { version: 2, watched: [], finished: same ? this.saved.finished : [], outbox: [], enabled: true, config, chatId, since: messages.at(-1)?.at ?? Date.now(), anchor: messages.at(-1)?.id ?? null,
        seen: messages.map(m => m.id), pending: same ? this.saved.pending.filter(m => m.id !== this.saved.dispatching) : [], dispatching: null }
      this.error = null
      this.checkedAt = Date.now()
      this.persist()
      return this.status()
    } finally { this.polling = false }
  }

  disable(): PhoneStatus {
    ++this.generation
    this.saved.enabled = false
    this.saved.watched = []
    this.saved.outbox = []
    if (this.saved.config) this.persist()
    return this.status()
  }

  context(chatId: string): string | null {
    if (this.saved.chatId !== chatId) return null
    return this.saved.enabled
      ? '<remote-control>Remote control is on. Messages may arrive from the user’s phone. Rocket automatically forwards your final replies to that phone conversation, with any local PNG, JPEG, GIF or BMP image your reply links to.</remote-control>'
      : '<remote-control>Remote control is off. Rocket is not forwarding replies to the phone.</remote-control>'
  }

  selection(value: { chatId: string; provider: PhoneConfig['provider']; model: string | null; orchestrate: boolean }): PhoneStatus {
    if (this.saved.config && this.saved.chatId === value.chatId) {
      this.saved.config = phoneConfig({ ...this.saved.config, ...value })
      this.persist()
    }
    return this.status()
  }

  observe(turn: Turn, items: Item[] = []): void {
    if (!this.saved.enabled || this.saved.chatId !== turn.chatId || this.saved.finished.includes(turn.id)) return
    if (turn.status === 'running') {
      if (!this.saved.watched.includes(turn.id)) { this.saved.watched.push(turn.id); this.persist() }
      return
    }
    if (!this.saved.watched.includes(turn.id)) return
    this.saved.watched = this.saved.watched.filter(id => id !== turn.id)
    this.saved.finished.push(turn.id)
    const reply = finalPhoneReply(items)
    if (turn.status === 'completed' && reply) {
      const { text, files } = phoneAttachments(reply, this.deps.folder(turn.chatId))
      for (const part of text ? splitPhoneReply(text) : []) this.saved.outbox.push({ turnId: turn.id, text: part, sending: false })
      for (const file of files) this.saved.outbox.push({ turnId: turn.id, text: '', file, sending: false })
    }
    this.persist()
  }

  start(): void {
    if (this.timer || this.closed) return
    this.timer = setTimeout(async () => {
      this.timer = null
      await this.tick()
      this.start()
    }, 4000)
    this.timer.unref()
  }

  shutdown(): void {
    this.closed = true
    ++this.generation
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  async tick(): Promise<void> {
    if (this.closed || this.polling || !this.saved.enabled || !this.saved.config || !this.saved.chatId) return
    this.polling = true
    const generation = this.generation
    try {
      // Replies go first, so a second incoming request cannot overtake the first answer.
      const outgoing = this.saved.outbox[0]
      if (outgoing) {
        if (outgoing.sending) throw new Error('An SMS send has an uncertain result. Review Google Voice, then turn remote control off and on.')
        outgoing.sending = true
        this.persist()
        try {
          await this.deps.reply(this.saved.config, { text: outgoing.text, ...(outgoing.file ? { file: outgoing.file } : {}) }, () => !this.closed && generation === this.generation && this.saved.enabled)
        } catch (error) {
          this.saved.enabled = false
          this.persist()
          throw error
        }
        if (generation !== this.generation || this.closed) return
        this.saved.outbox.shift()
        this.persist()
      }
      const messages = await this.deps.read(this.saved.config)
      if (this.closed || generation !== this.generation || !this.saved.enabled) return
      // The web response is a recent window. Never silently skip a gap after sleep or downtime.
      if (this.saved.anchor && !messages.some(m => m.id === this.saved.anchor)) {
        throw new Error('The last observed phone message is outside Google Voice’s recent window. Review the conversation, then turn remote control off and on to start from now.')
      }
      const seen = new Set(this.saved.seen)
      for (const message of messages) {
        if (!seen.has(message.id) && message.incoming && message.at >= this.saved.since) this.saved.pending.push(message)
        seen.add(message.id)
      }
      this.saved.seen = [...seen]
      this.saved.anchor = messages.at(-1)?.id ?? this.saved.anchor
      this.checkedAt = Date.now()
      this.persist()
      if (!this.saved.outbox.length && this.saved.pending.length && !this.deps.busy(this.saved.chatId)) {
        const next = this.saved.pending[0]!
        this.saved.dispatching = next.id
        this.persist()
        try { await this.deps.send(this.saved.chatId, this.saved.config, next) }
        catch (error) {
          // A failed dispatch can have partially created a turn. Pause rather than repeat it.
          this.saved.enabled = false
          throw error
        }
        this.saved.pending.shift()
        this.saved.dispatching = null
        this.persist()
      }
      this.error = null
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (this.error !== message) this.deps.report(message)
      this.error = message
    } finally { this.polling = false }
  }

  private persist(): void {
    const temp = `${this.file}.tmp`
    writeFileSync(temp, JSON.stringify(this.saved), { mode: 0o600 })
    renameSync(temp, this.file)
  }
}


/** Only the final answer after the last tool call is sent; progress and reasoning stay local. */
export function finalPhoneReply(items: Item[]): string {
  return items.slice(items.findLastIndex(item => item.type === 'tool') + 1).flatMap(item =>
    item.type === 'assistant' && !item.streaming ? [item.text.trim()]
      : item.type === 'presentation' && item.view.kind === 'answer' ? [presentationText(item.view)] : []
  ).filter(Boolean).join('\n\n')
}

export function splitPhoneReply(text: string): string[] {
  // Keep every character, including surrogate pairs, in modest SMS-sized submissions.
  const chars = Array.from(text)
  const parts: string[] = []
  for (let offset = 0; offset < chars.length; offset += 900) parts.push(chars.slice(offset, offset + 900).join(''))
  return parts
}

/**
 * Images a reply links to locally travel as their own picture messages; the link leaves the text,
 * which reads as plain SMS. A link to anything else (a missing file, a PDF Voice cannot send)
 * stays as written.
 */
export function phoneAttachments(text: string, folder: string | null): { text: string; files: string[] } {
  const files: string[] = []
  const local = (target: string): string | null => {
    let path = target.trim().replace(/^<(.*)>$/, '$1')
    try {
      if (path.startsWith('file://')) path = fileURLToPath(path)
      else if (/^[a-z][a-z\d+.-]*:/i.test(path)) return null
      else path = decodeURI(path)
    } catch { return null }
    if (!isAbsolute(path)) {
      if (!folder) return null
      path = resolve(folder, path)
    }
    if (!PHONE_IMAGE_TYPES.includes(extname(path).toLowerCase())) return null
    try { return statSync(path).isFile() ? path : null } catch { return null }
  }
  const stripped = text.replace(/(!?)\[([^\]\n]*)\]\(([^)\s]+|<[^>\n]+>)(?:\s+"[^"\n]*")?\)/g, (link, image: string, label: string, target: string) => {
    const path = local(target)
    if (!path) return link
    if (!files.includes(path)) files.push(path)
    return image ? '' : label
  })
  return { text: stripped.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim(), files }
}
