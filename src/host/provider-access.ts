import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { AccessMode, ApiKeyProviderId, ProviderAccessStatus } from '../shared/types.ts'
import { recordOf, stringOf } from './json.ts'

// Which billing a provider uses is a choice the user makes, separate from whether a key is saved.
// A saved key stays put when the user switches to subscription, so switching back needs no re-paste.
// The host is the only reader of the key; adapters receive it only while API mode is chosen.

export const API_KEY_PROVIDERS: readonly ApiKeyProviderId[] = ['claude', 'codex']

type KeySource = { get(): string | null }

export class ProviderAccess {
  private modes: Partial<Record<ApiKeyProviderId, AccessMode>>

  constructor(
    private readonly file: string,
    private readonly keys: Record<ApiKeyProviderId, KeySource>
  ) {
    this.modes = this.load()
  }

  /** The billing mode in effect. API mode without a saved key is not in effect, so it reads as subscription. */
  mode(provider: ApiKeyProviderId): AccessMode {
    return this.modes[provider] === 'api' && this.keys[provider].get() ? 'api' : 'subscription'
  }

  /** The key an adapter should use for its next session, or null for the provider's own sign-in. */
  credential(provider: ApiKeyProviderId): string | null {
    return this.mode(provider) === 'api' ? this.keys[provider].get() : null
  }

  status(): Record<ApiKeyProviderId, ProviderAccessStatus> {
    return Object.fromEntries(API_KEY_PROVIDERS.map(provider => [provider, {
      mode: this.mode(provider),
      keySaved: this.keys[provider].get() !== null
    }])) as Record<ApiKeyProviderId, ProviderAccessStatus>
  }

  /** Choose a billing mode. API mode needs a saved key; the caller resets the provider's sessions. */
  set(provider: ApiKeyProviderId, mode: AccessMode): void {
    if (mode === 'api' && !this.keys[provider].get()) {
      throw new Error(`Add an ${provider === 'codex' ? 'OpenAI' : 'Anthropic'} API key before choosing API billing.`)
    }
    this.modes = { ...this.modes, [provider]: mode }
    this.save()
  }

  /** A removed key cannot leave API mode behind, or a later key would bill without the user choosing it. */
  forgetKey(provider: ApiKeyProviderId): void {
    if (this.modes[provider] === 'api') this.set(provider, 'subscription')
  }

  private load(): Partial<Record<ApiKeyProviderId, AccessMode>> {
    let text: string
    try { text = readFileSync(this.file, 'utf8') }
    catch { return {} }
    try {
      const data = recordOf(JSON.parse(text))
      return Object.fromEntries(API_KEY_PROVIDERS.flatMap(provider => {
        const mode = stringOf(data[provider])
        return mode === 'api' || mode === 'subscription' ? [[provider, mode]] : []
      })) as Partial<Record<ApiKeyProviderId, AccessMode>>
    } catch {
      // A damaged file falls back to subscription rather than blocking Rocket from starting.
      return {}
    }
  }

  private save(): void {
    const temporary = `${this.file}.${randomUUID()}.tmp`
    try {
      writeFileSync(temporary, `${JSON.stringify(this.modes, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
      renameSync(temporary, this.file)
    } catch (error) {
      rmSync(temporary, { force: true })
      throw new Error('Rocket could not save the provider billing choice. Check that its profile folder is writable.', { cause: error })
    }
  }
}

export function providerAccessFile(profileDir: string): string {
  return join(profileDir, 'provider-access.json')
}
