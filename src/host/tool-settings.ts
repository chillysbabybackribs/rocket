import { readFileSync, writeFileSync } from 'node:fs'
import { applyToolChanges, migrateRetiredToolSettings, normalizeToolSettings, type ToolScope, type ToolSettings, type ToolState } from '../shared/tool-settings.ts'

// Which tools each provider is offered (shared/tool-settings.ts), kept in the profile so a choice
// survives a restart. The channel reads `current()` each time a provider asks for its tools, so a
// change reaches a provider when it next starts a session; one already running keeps what it had.

export class ToolSettingsStore {
  private settings: ToolSettings

  constructor(private readonly file: string | null, private readonly known: () => string[]) {
    let saved: unknown = null
    let parsed = false
    try {
      if (file) {
        saved = JSON.parse(readFileSync(file, 'utf8'))
        parsed = true
      }
    } catch {
      // First run, or a file that cannot be read: every tool is On.
    }
    const migrated = migrateRetiredToolSettings(saved)
    this.settings = normalizeToolSettings(migrated, known())
    if (file && parsed) {
      try { writeFileSync(file, JSON.stringify(this.settings, null, 2) + '\n', { mode: 0o600 }) } catch {
        // The choice still holds in memory; it is written on the next set().
      }
    }
  }

  current(): ToolSettings {
    return this.settings
  }

  set(scope: ToolScope, changes: Record<string, ToolState | null>): ToolSettings {
    this.settings = normalizeToolSettings(applyToolChanges(this.settings, scope, changes), this.known())
    try {
      if (this.file) writeFileSync(this.file, JSON.stringify(this.settings, null, 2) + '\n', { mode: 0o600 })
    } catch {
      // The choice still holds until the app closes; it is read again from memory.
    }
    return this.settings
  }
}
