import { useProviderAccess, setProviderAccess } from '../provider-access.ts'
import type { ApiKeyProviderId } from '../../../shared/types.ts'
import './provider-access.css'

// The billing switch for a provider with an API key. Choosing API key without a saved key asks for one first.
export function ProviderAccess({ provider, onManage, onError }: {
  provider: ApiKeyProviderId
  onManage: (switchToApi: boolean) => void
  onError: (message: string | null) => void
}) {
  const status = useProviderAccess()?.[provider]
  if (!status) return null
  const name = provider === 'codex' ? 'OpenAI' : 'Anthropic'
  const choose = (mode: 'subscription' | 'api'): void => {
    if (mode === status.mode) return
    if (mode === 'api' && !status.keySaved) { onManage(true); return }
    onError(null)
    setProviderAccess(provider, mode).catch((reason: unknown) => {
      onError(reason instanceof Error ? reason.message : `Rocket could not switch ${name} billing. Try again.`)
    })
  }
  return <div className="access-mode" role="radiogroup" aria-label={`${name} billing`}>
    <button type="button" className="access-manage" onClick={() => onManage(false)}>
      {status.keySaved ? 'Manage saved key' : 'Add an API key'}
    </button>
    <div className="access-seg">
      <button type="button" role="radio" aria-checked={status.mode === 'subscription'} className={status.mode === 'subscription' ? 'is-on' : undefined}
        onClick={() => choose('subscription')}>Subscription</button>
      <button type="button" role="radio" aria-checked={status.mode === 'api'} className={`${status.mode === 'api' ? 'is-on' : ''}${status.keySaved ? '' : ' is-empty'}`}
        onClick={() => choose('api')}>{status.keySaved ? 'API key' : 'API key · add key'}</button>
    </div>
  </div>
}
