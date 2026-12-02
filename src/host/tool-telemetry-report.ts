// Write a readable tool-usage report from the profile ledger. Quit Rocket first if you use
// --reset, or call toolLedger.reset from a live session.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { ToolLedger } from './tool-ledger.ts'
import { formatToolTelemetryMarkdown, loadToolTelemetryPanel, resetToolTelemetry, type RegisteredTool } from './tool-telemetry.ts'

// Electron's userData for productName "Rocket"; the folder name is case-sensitive on Linux.
const dataDir = process.env.ROCKET_DATA_DIR || join(homedir(), '.config', 'Rocket')
const args = process.argv.slice(2)
const reset = args.includes('--reset')
const outIndex = args.indexOf('--out')
const outArg = outIndex >= 0 ? args[outIndex + 1] : null

function loadManifest(): RegisteredTool[] {
  try {
    const rows = JSON.parse(readFileSync(join(dataDir, 'tool-manifest.json'), 'utf8')) as Array<{ name?: string; descriptionBytes?: number; definitionBytes?: number; version?: number }>
    return rows.flatMap(row => typeof row.name === 'string'
      ? [{
          name: row.name,
          description: 'x'.repeat(Math.max(0, Number(row.descriptionBytes) || 0)),
          inputSchema: { type: 'object' },
          version: row.version ?? 1,
          ...(typeof row.definitionBytes === 'number' ? { definitionBytes: row.definitionBytes } : {})
        }]
      : [])
  } catch {
    return []
  }
}

async function main(): Promise<void> {
  const dbPath = join(dataDir, 'tool-calls.db')
  let ledger: ToolLedger | undefined
  try {
    ledger = new ToolLedger(dbPath, createHash('sha256').update('telemetry-report').digest('hex'), () => ({ model: null, turnId: null }))
  } catch (error) {
    console.error(String(error))
    process.exit(1)
  }
  if (reset) {
    const result = resetToolTelemetry(dataDir, ledger)
    console.log(`Cleared tool-call ledger${result.path ? ` at ${result.path}` : ''}. New period starts at ${new Date(result.resetAt).toISOString()}.`)
  }
  const registered = loadManifest()
  const panel = loadToolTelemetryPanel(ledger, registered, dataDir)
  const markdown = formatToolTelemetryMarkdown(panel)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const outDir = join(process.cwd(), '.artifacts', 'tool-telemetry')
  mkdirSync(outDir, { recursive: true })
  const outPath = outArg ? resolve(outArg) : join(outDir, `report-${stamp}.md`)
  writeFileSync(outPath, markdown, 'utf8')
  console.log(outPath)
  ledger.close()
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
