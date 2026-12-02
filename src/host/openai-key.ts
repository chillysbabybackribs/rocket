import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

// The API key stays in the host process and is kept outside the transcript and renderer state.
export class OpenAIKeyStore {
  private readonly file: string

  constructor(profileDir: string) {
    this.file = join(profileDir, 'openai-api-key')
  }

  get(): string | null {
    try {
      const key = readFileSync(this.file, 'utf8').trim()
      return key || null
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw new Error(`Rocket could not read the OpenAI API key. Check access to ${this.file}.`, { cause: error })
    }
  }

  set(value: string): void {
    const key = value.trim()
    if (!key) throw new Error('Paste your OpenAI API key before saving it.')
    if (key.length > 500 || /\s/.test(key)) throw new Error('That API key does not look valid. Paste the key without spaces or line breaks.')

    const temporary = `${this.file}.${randomUUID()}.tmp`
    try {
      writeFileSync(temporary, `${key}\n`, { mode: 0o600, flag: 'wx' })
      // The rename installs the private file atomically, including when replacing a saved key.
      renameSync(temporary, this.file)
    } catch (error) {
      rmSync(temporary, { force: true })
      throw new Error('Rocket could not save the OpenAI API key. Check that its profile folder is writable.', { cause: error })
    }
  }

  remove(): void {
    try { rmSync(this.file, { force: true }) }
    catch (error) { throw new Error('Rocket could not remove the OpenAI API key. Check access to its profile folder.', { cause: error }) }
  }
}
