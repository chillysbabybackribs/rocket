import { useEffect, useRef, useState } from 'react'
import { Check } from 'lucide-react'
import { PickerSurface } from './PickerSurface.tsx'
import { ClaudeKeyDialog } from './ClaudeKeyDialog.tsx'
import { OpenAIKeyDialog } from './OpenAIKeyDialog.tsx'
import { PROVIDERS, type ApiKeyProviderId, type ModelInfo, type ProviderId } from '../../../shared/types.ts'
import { pickerKeyboard } from './picker-keyboard.ts'
import { usePane } from '../pane.ts'
import { loadModels, paneAt, selectModel, useApp } from '../store.ts'
import { effortLabel } from './EffortPicker.tsx'
import { ProviderGlyph } from './glyphs.tsx'
import { ProviderAccess } from './ProviderAccess.tsx'
import { isApiKeyProvider, loadProviderAccess, setProviderAccess, useProviderAccess } from '../provider-access.ts'

function effortRange(model: ModelInfo): string {
  const list = model.efforts ?? []
  return list.length > 1 ? `${effortLabel(list[0]!.id)}–${effortLabel(list.at(-1)!.id)}` : ''
}

// Provider browsing stays inside one surface. Only choosing a model changes the chat.
export function ModelPicker({ onClose }: { onClose?: () => void; compact?: boolean }) {
  const pane = usePane()
  const provider = useApp(state => paneAt(state, pane).provider)
  const choices = useApp(state => paneAt(state, pane).modelChoice)
  const models = useApp(state => state.models)
  const [open, setOpen] = useState(false)
  const [browsing, setBrowsing] = useState<ProviderId>(provider)
  const [filter, setFilter] = useState('')
  // The key dialog opens for one provider; switchToApi asks for API billing once a key is saved.
  const [keyDialog, setKeyDialog] = useState<{ provider: ApiKeyProviderId; switchToApi: boolean } | null>(null)
  const [accessError, setAccessError] = useState<string | null>(null)
  const access = useProviderAccess()
  const button = useRef<HTMLButtonElement>(null)
  const close = (): void => { setOpen(false); button.current?.focus(); onClose?.() }
  useEffect(() => { if (open) for (const entry of PROVIDERS) void loadModels(entry.id) }, [open])
  useEffect(() => { void loadProviderAccess().catch(() => {}) }, [])
  const closeKeyDialog = (): void => {
    const request = keyDialog
    setKeyDialog(null)
    if (request?.switchToApi) {
      // Cancelling leaves no saved key, so the switch is refused and the host's state is simply reread.
      setProviderAccess(request.provider, 'api').catch(() => loadProviderAccess().catch(() => {}))
    } else void loadProviderAccess().catch(() => {})
  }
  const modeChip = isApiKeyProvider(provider) && access ? access[provider].mode : null
  const label = choices[provider]?.label ?? models[provider]?.find(model => model.isDefault)?.label ?? PROVIDERS.find(entry => entry.id === provider)!.label
  const listed = models[browsing]
  const chosen = choices[browsing]
  const providerName = PROVIDERS.find(entry => entry.id === browsing)!.label
  const query = filter.trim().toLowerCase()
  const shown = listed && query ? listed.filter(model => model.label.toLowerCase().includes(query) || model.description.toLowerCase().includes(query)) : listed
  return <div className="picker composer-providers">
    <button ref={button} type="button" className={`picker-trigger fx-model provider-${provider}`} aria-haspopup="dialog" aria-expanded={open}
      title="Choose the provider and model for the next message" onClick={() => { setBrowsing(provider); setFilter(''); setOpen(!open) }}>
      <ProviderGlyph provider={provider} size={15} /><span className="picker-trigger-model">{label}</span>
      {modeChip && <span className={`access-chip${modeChip === 'api' ? ' is-api' : ''}`}>{modeChip === 'api' ? 'API key' : 'Subscription'}</span>}
    </button>
    {open && <PickerSurface anchor={button.current} close={close}>
      <div className="model-panel fx-menu is-open" onKeyDown={event => {
        if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
          const entry = PROVIDERS[Number(event.key) - 1]
          if (entry) { event.preventDefault(); event.stopPropagation(); setBrowsing(entry.id); setFilter(''); return }
        }
        pickerKeyboard(event)
      }} role="dialog" aria-label="Provider and model">
        {listed && listed.length > 10 && <input className="fx-filter" type="search" placeholder={`Filter ${listed.length} models`}
          value={filter} aria-label="Filter models" onChange={event => setFilter(event.target.value)} />}
        <div className="model-panel-list fx-list" role="group" aria-label={`${providerName} models`}>
          {!listed && <p className="picker-empty fx-empty">Reading models…</p>}
          {listed?.length === 0 && <p className="picker-empty fx-empty">No models reported. Check that {providerName} is installed and signed in.</p>}
          {listed && listed.length > 0 && shown?.length === 0 && <p className="picker-empty fx-empty">No model matches.</p>}
          {listed && listed.length > 0 && !query && !listed.some(model => model.isDefault) && <button type="button" className="model-option fx-option" aria-pressed={!chosen}
            onClick={() => { selectModel(pane, browsing, null); close() }}>
            <span className="fx-option-text"><span className="fx-option-name">Default</span></span>
            <Check size={14} className="fx-check" style={{ visibility: !chosen ? 'visible' : 'hidden' }} />
          </button>}
          {shown?.map(model => {
            const checked = chosen ? chosen.id === model.id : model.isDefault
            return <button type="button" key={model.id} className="model-option fx-option" aria-pressed={checked}
              onClick={() => { selectModel(pane, browsing, model.isDefault ? null : model); close() }}>
              <span className="fx-option-text">
                <span className="fx-option-name">{model.label}{model.isDefault && <span className="fx-chip">Default</span>}</span>
                {model.description && <small className="fx-option-note">{model.description}</small>}
              </span>
              <span className="fx-option-levels">{effortRange(model)}</span>
              <Check size={14} className="fx-check" style={{ visibility: checked ? 'visible' : 'hidden' }} />
            </button>
          })}
        </div>
        {isApiKeyProvider(browsing) && <ProviderAccess provider={browsing} onError={setAccessError}
          onManage={switchToApi => { setOpen(false); setKeyDialog({ provider: browsing, switchToApi }) }} />}
        {accessError && <p className="access-error" role="alert">{accessError}</p>}
        <div className="model-provider-tabs fx-providers" role="tablist" aria-label="Providers">
          {PROVIDERS.map(({ id, label }, index) => <button type="button" key={id} role="tab" aria-selected={browsing === id}
            tabIndex={browsing === id ? 0 : -1} title={`${label} (Ctrl+${index + 1})`} onClick={() => { setBrowsing(id); setFilter('') }}
            onKeyDown={event => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
              event.preventDefault()
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? PROVIDERS.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + PROVIDERS.length) % PROVIDERS.length
              setBrowsing(PROVIDERS[next]!.id)
              setFilter('')
              event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('button')[next]?.focus()
            }}><ProviderGlyph provider={id} size={18} /><span>{label}</span></button>)}
        </div>
      </div>
    </PickerSurface>}
    {keyDialog?.provider === 'claude' && <ClaudeKeyDialog onClose={closeKeyDialog} />}
    {keyDialog?.provider === 'codex' && <OpenAIKeyDialog onClose={closeKeyDialog} />}
  </div>
}
