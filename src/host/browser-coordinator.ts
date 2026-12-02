import { BrowserJobResources, browserResource } from './browser-job-resources.ts'
import type { BrowserAgentOp } from '../shared/types.ts'

/** One lock table for collection jobs and every other browser caller (CLI, MCP, control channel). */
export const browserTabLocks = new BrowserJobResources()

/** Run a browser operation under tab or exclusive coordination when required. */
export async function withBrowserLock<T>(op: BrowserAgentOp, run: () => Promise<T>): Promise<T> {
  const key = browserResource(op as Record<string, unknown>)
  if (key === null) return run()
  return browserTabLocks.run(key, run)
}
