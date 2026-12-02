import { readdirSync, rmSync, statSync, unlinkSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import { RETENTION_MS } from './tool-ledger.ts'

/** Drop saved tool results older than the ledger retention window; remove empty chat folders. */
export function pruneToolResults(root: string, now = Date.now(), retentionMs = RETENTION_MS): { files: number; dirs: number } {
  let files = 0
  let dirs = 0
  try {
    for (const chatId of readdirSync(root)) {
      const chatPath = join(root, chatId)
      let stat
      try { stat = statSync(chatPath) } catch { continue }
      if (!stat.isDirectory()) continue
      for (const name of readdirSync(chatPath)) {
        const filePath = join(chatPath, name)
        try {
          if (now - statSync(filePath).mtimeMs > retentionMs) {
            unlinkSync(filePath)
            files++
          }
        } catch { /* Best effort; a busy file waits for the next prune. */ }
      }
      try {
        if (!readdirSync(chatPath).length) {
          rmdirSync(chatPath)
          dirs++
        }
      } catch { /* */ }
    }
  } catch {
    // Profile not writable yet, or the folder does not exist.
  }
  return { files, dirs }
}

/** Remove every saved result for a chat that was deleted for good. */
export function removeToolResultsForChat(root: string, chatId: string): void {
  try { rmSync(join(root, chatId), { recursive: true, force: true }) } catch { /* */ }
}
