import { useEffect, useState } from 'react'
import { Eye, EyeOff, KeyRound, X } from 'lucide-react'
import { call } from '../host.ts'
import { NativeOverlay } from './NativeOverlay.tsx'
import './claude-key.css'

export function ClaudeKeyDialog({ onClose }: { onClose: () => void }) {
  const [configured, setConfigured] = useState<boolean | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [revealedKey, setRevealedKey] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [showKey, setShowKey] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    void call('claudeKey.status', {}).then(value => { if (active) setConfigured(value.configured) })
      .catch(reason => { if (active) setError(reason instanceof Error ? reason.message : 'Claude credentials could not be read.') })
    return () => { active = false }
  }, [])

  const save = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await call('claudeKey.set', { apiKey })
      setConfigured(true)
      setApiKey('')
      setRevealedKey(null)
      setEditing(false)
      setShowKey(false)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The Claude API key could not be saved. Try again.')
    } finally { setBusy(false) }
  }

  const remove = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await call('claudeKey.remove', {})
      setConfigured(false)
      setApiKey('')
      setRevealedKey(null)
      setEditing(false)
      setShowKey(false)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The Claude API key could not be removed. Try again.')
    } finally { setBusy(false) }
  }

  const toggleVisibility = async (): Promise<void> => {
    if (configured && !editing) {
      if (showKey) {
        setShowKey(false)
        setRevealedKey(null)
        return
      }
      setBusy(true)
      setError(null)
      try {
        const saved = await call('claudeKey.reveal', {})
        setRevealedKey(saved.apiKey)
        setShowKey(true)
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : 'The Claude API key could not be revealed. Try again.')
      } finally { setBusy(false) }
      return
    }
    setShowKey(!showKey)
  }

  const beginReplacement = (): void => {
    setEditing(true)
    setApiKey('')
    setRevealedKey(null)
    setShowKey(false)
  }

  const cancelReplacement = (): void => {
    setEditing(false)
    setApiKey('')
    setRevealedKey(null)
    setShowKey(false)
  }

  const showingSavedKey = configured === true && !editing

  return <NativeOverlay slot="modal" onDismiss={onClose}>
    <div className="claude-key-backdrop" onClick={onClose}>
      <section className="claude-key-dialog" role="dialog" aria-modal="true" aria-labelledby="claude-key-heading" onClick={event => event.stopPropagation()}>
        <header className="claude-key-head">
          <div className="claude-key-mark"><KeyRound size={17} /></div>
          <div><span className="claude-key-crumb">Providers</span><span className="claude-key-crumb-detail">Claude access</span></div>
          <button type="button" className="claude-key-close" aria-label="Close" onClick={onClose}><X size={18} /></button>
        </header>
        <h2 id="claude-key-heading">Claude API key</h2>
        <p className="claude-key-intro">Use your Anthropic Console key for Claude Code in Rocket. The key is stored in Rocket’s private profile and sent only to Claude Code.</p>

        <div className="claude-key-card">
          <div className="claude-key-provider">
            <div className="claude-key-glyph">C</div>
            <div><strong>Claude Code</strong><small>Authentication</small></div>
            <span className={`claude-key-status${configured ? ' is-set' : ''}`} role="status">{configured === null ? 'Checking…' : configured ? '● API key saved' : '○ No API key'}</span>
          </div>
          <div className="claude-key-divider" />
          <form onSubmit={event => { event.preventDefault(); void save() }}>
            <label htmlFor="claude-api-key">Anthropic API key</label>
            <div className="claude-key-input-wrap">
              <input id="claude-api-key" type={showKey ? 'text' : 'password'} autoComplete="off" spellCheck={false}
                placeholder={showingSavedKey ? '' : configured ? 'Paste a replacement key' : 'Paste your Anthropic API key'}
                value={showingSavedKey ? (showKey ? revealedKey ?? '' : '••••••••••••••••') : apiKey}
                readOnly={showingSavedKey} disabled={busy || configured === null} onChange={event => setApiKey(event.target.value)} />
              <button type="button" aria-label={showKey ? 'Hide key' : 'Show key'} title={showKey ? 'Hide key' : 'Show key'} disabled={busy || configured === null} onClick={() => void toggleVisibility()}><span>{showKey ? <EyeOff size={15} /> : <Eye size={15} />}</span></button>
            </div>
            <p className="claude-key-hint">{showingSavedKey ? 'Use the eye to reveal the saved key, or replace it with another key.' : 'Paste a key from console.anthropic.com. Saving replaces the current key.'}</p>
            <div className="claude-key-billing"><strong>API billing</strong> · Claude requests use your Anthropic Console balance and rate limits. Subscription usage and limits do not apply while this key is active.</div>
            {error && <p className="claude-key-error" role="alert">{error}</p>}
            <div className="claude-key-actions">
              {showingSavedKey
                ? <button type="button" className="is-primary" disabled={busy} onClick={beginReplacement}>Replace key</button>
                : <button type="submit" className="is-primary" disabled={busy || configured === null || !apiKey.trim()}>{busy ? 'Saving…' : configured ? 'Save replacement' : 'Save key'}</button>}
              {editing && <button type="button" disabled={busy} onClick={cancelReplacement}>Cancel</button>}
              {configured && <button type="button" className="is-danger" disabled={busy} onClick={() => void remove()}>Remove key</button>}
            </div>
          </form>
        </div>
        <p className="claude-key-foot">Credentials stay on this device. Other provider integrations can be added here later.</p>
      </section>
    </div>
  </NativeOverlay>
}
