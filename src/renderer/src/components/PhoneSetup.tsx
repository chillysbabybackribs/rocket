import { Smartphone } from 'lucide-react'
import { NativeOverlay } from './NativeOverlay.tsx'
import { act } from '../app-map.ts'
import { paneAt, patchPhoneSetup, useApp } from '../store.ts'
import { usePane, usePaneChatId } from '../pane.ts'
import { providerLabel } from '../../../shared/types.ts'

/**
 * Remote control's button at the head of the chat (ChatHeader.tsx). A grey phone while off; in the
 * chat it is connected to, a pill with a dot and what it is doing (red dot when it needs review),
 * which is the chat's only remote control status (docs/mockups/chat-header, A).
 */
export function PhoneButton() {
  const pane = usePane()
  const chatId = usePaneChatId()
  const phone = useApp(state => state.phone)
  const running = useApp(state => chatId !== null && state.running.has(chatId))
  const here = !!phone?.chatId && phone.chatId === chatId
  const state = here && phone.error ? 'attention' : here && phone.enabled ? 'on' : 'off'
  const status = state === 'attention' ? 'needs attention'
    : !phone?.pending ? running ? 'working' : 'waiting for a text'
      : `${phone.pending} message${phone.pending === 1 ? '' : 's'} waiting`
  const title = state === 'attention' ? `Remote control needs attention: ${phone!.error} Click to review.`
    : state === 'on' ? 'Remote control: on. Texts from your phone continue this chat. Click to review.'
      : phone?.enabled ? 'Remote control is on in another chat. Click to review.'
        : 'Remote control: off. Connect your phone to this chat.'
  return <button type="button" className={`chat-head-button composer-phone${state === 'off' ? '' : ` is-${state}`}`}
    aria-label="Remote control" aria-pressed={state !== 'off'} title={title}
    onClick={() => void act('phone.setup', { pane })}>
    <Smartphone size={16} strokeWidth={1.75} />
    {state !== 'off' && <>
      <span className="composer-phone-dot" />
      <span className="composer-phone-label">Remote control</span>
      <span className="composer-phone-state">{status}</span>
    </>}
  </button>
}

export function PhoneSetup() {
  const setup = useApp(state => state.phoneSetup)
  const phone = useApp(state => state.phone)
  const selected = useApp(state => paneAt(state, state.phoneSetup?.pane ?? state.focused))
  if (!setup) return null
  const close = () => { void act('phone.close') }
  return <NativeOverlay slot="modal" onDismiss={close}>
    <div className="phone-backdrop" onClick={close}>
      <section className="phone-setup" role="dialog" aria-modal="true" aria-labelledby="phone-heading" onClick={event => event.stopPropagation()}>
        <h2 id="phone-heading">Remote control</h2>
        <p>Connect your phone to this chat. Its history, folder and model stay with it. No model runs while waiting.</p>
        {!selected.chatId && <p>Open an existing chat before connecting your phone.</p>}
        <form onSubmit={event => { event.preventDefault(); void act('phone.enable') }}>
          <label>Your phone number<input autoFocus type="tel" autoComplete="tel" placeholder="+1 555 123 4567" value={setup.number} disabled={setup.busy || phone?.enabled}
            onChange={event => patchPhoneSetup({ number: event.target.value })} /></label>
          <label>Google Voice account URL<input type="url" value={setup.voiceUrl} disabled={setup.busy || phone?.enabled}
            onChange={event => patchPhoneSetup({ voiceUrl: event.target.value })} /></label>
          <p>{phone?.enabled && phone.config ? `Using ${providerLabel(phone.config.provider)} · ${phone.config.model ?? 'provider default'}` : `Uses ${providerLabel(selected.provider)} · ${selected.modelChoice[selected.provider]?.label ?? 'provider default'}`}</p>
          <p className="phone-detail">Keep Rocket open, your laptop awake and online, and Google Voice signed in. Existing texts are skipped when enabled. New texts use your model subscription. Rocket sends final replies back to your phone.</p>
          {(setup.error || phone?.error) && <p role="alert">{setup.error || phone?.error}</p>}
          <div className="phone-buttons">
            <button type="button" disabled={setup.busy} onClick={close}>Close</button>
            {phone?.enabled ? <button type="button" onClick={() => void act('phone.disable')}>Turn off</button>
              : <button type="submit" disabled={setup.busy || !selected.chatId}>{setup.busy ? 'Connecting…' : 'Turn on'}</button>}
          </div>
        </form>
      </section>
    </div>
  </NativeOverlay>
}
