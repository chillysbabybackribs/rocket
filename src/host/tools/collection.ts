import type { BrowserJobs } from '../browser-jobs.ts'
import { textResult, type Tool } from './registry.ts'

/** MCP and CLI submit to the same host executor. Full evidence stays in job artifacts. */
export function collectionTool(jobs: BrowserJobs): Tool {
  return {
    name: 'browser_jobs',
    description: 'Start, inspect or cancel background collection jobs. Plan steps: {kind:"http",url}, {kind:"browser",op:{…BrowserAgentOp}}, or {kind:"reads",urls:[…],concurrency,max,focus}. Example playbooks in playbooks/*.plan.json. networkCapture controls post-goto quiet wait and static/tracker filtering. Tabbed browser steps persist filtered network bodies under the step directory. Shell and MCP share tab locks with jobs. Bind prior outputs with {$ref:"step-id",path:["id"]}. Independent tabs run concurrently; same-tab calls serialize. Raw CDP/session work is exclusive. cleanupTabs:false keeps job-opened tabs. Returns manifest path; read artifacts on disk. Cancel aborts HTTP and skips queued browser work.',
    inputSchema: { type: 'object', properties: { action: { enum: ['start', 'status', 'cancel'] }, plan: { type: 'object' }, id: { type: 'string' } }, required: ['action'], additionalProperties: false },
    run: async (args, context) => {
      let plan = args.plan
      if (args.action === 'start' && plan && typeof plan === 'object' && 'steps' in plan && Array.isArray(plan.steps)) {
        plan = { ...plan, steps: plan.steps.map(step => step?.operation?.kind === 'browser' ? { ...step, operation: { ...step.operation, op: { chat: context.chatId, ...step.operation.op } } } : step) }
      }
      const result = args.action === 'start' ? await jobs.start(plan) : args.action === 'cancel' ? jobs.cancel(String(args.id)) : jobs.status(String(args.id))
      return textResult(JSON.stringify(result, null, 2))
    }
  }
}
