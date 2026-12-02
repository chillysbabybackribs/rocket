import { useSyncExternalStore } from 'react'
import { call } from './host.ts'
import { refreshModels } from './store.ts'
import type { AccessMode, ApiKeyProviderId, ProviderAccessStatus } from '../../shared/types.ts'

// The billing mode per provider, read from the host so the composer and the picker show the same choice.
// Only the host knows the key; this module sees whether one is saved, never its value.
let current: Record<ApiKeyProviderId, ProviderAccessStatus> | null = null
const listeners = new Set<() => void>()

function publish(next: Record<ApiKeyProviderId, ProviderAccessStatus>): void {
  const previous = current
  current = next
  for (const provider of ['claude', 'codex'] as const) {
    if (previous && previous[provider].mode !== next[provider].mode) refreshModels(provider)
  }
  for (const listener of listeners) listener()
}

export async function loadProviderAccess(): Promise<void> {
  publish(await call('providerAccess.status', {}))
}

/** Rejects with the host's sentence when the switch is refused, such as during a running turn. */
export async function setProviderAccess(provider: ApiKeyProviderId, mode: AccessMode): Promise<void> {
  publish(await call('providerAccess.set', { provider, mode }))
}

export function useProviderAccess(): Record<ApiKeyProviderId, ProviderAccessStatus> | null {
  return useSyncExternalStore(
    listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
    () => current
  )
}

export function isApiKeyProvider(provider: string): provider is ApiKeyProviderId {
  return provider === 'claude' || provider === 'codex'
}
