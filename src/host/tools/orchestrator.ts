import { PROVIDERS, type ProviderId } from '../../shared/types.ts'
import type { Orchestrator } from '../orchestrator.ts'
import { messageOf, stringOf } from '../json.ts'
import { failureResult, textResult, type Tool } from './registry.ts'

export function orchestratorTools(runner: () => Orchestrator): Tool[] {
  return [{
    name: 'orchestrator',
    description: 'Long-running multi-round orchestration, only when the user explicitly asks for it. Dispatches worker chats, reviews their reports and checkpoints in a Markdown progress file; the host continues review turns with no round limit. Not for single-turn delegation.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['start', 'status', 'dispatch', 'checkpoint', 'wait', 'resume', 'stop'] },
        task: { type: 'string', description: 'Start: the user task. Dispatch: one follow-up assignment.' },
        provider: { type: 'string', enum: PROVIDERS.map(provider => provider.id), description: 'Dispatch: worker provider (default model).' },
        summary: { type: 'string', description: 'Checkpoint: progress and accepted findings, with limits.' },
        next: { type: 'string', description: 'Checkpoint: next question or action.' },
        taskId: { type: 'string', description: 'Checkpoint: finished worker task being reviewed.' },
        review: { type: 'string', description: 'Checkpoint: evidence accepted, rejected, uncertain for taskId.' },
        seconds: { type: 'number', description: 'Wait up to 25s for progress; default 20.' },
        drain: { type: 'boolean', description: 'Stop: true lets workers finish and writes a final review; false cancels. Default true.' }
      },
      required: ['action'], additionalProperties: false
    },
    run: async (args, context) => {
      try {
        if (!context.chatId) throw new Error('The calling chat could not be identified. Use a provider with a chat-bound tool connection.')
        const host = runner()
        if (host.stateError) throw new Error(host.stateError)
        const chat = context.chatId
        let result
        switch (args.action) {
          case 'start': result = host.start(chat, context.provider, stringOf(args.task)); break
          case 'status': result = host.get(chat); break
          case 'dispatch': {
            const provider = PROVIDERS.find(entry => entry.id === args.provider)?.id
            if (!provider) throw new Error('Choose a worker provider.')
            result = host.dispatch(chat, provider as ProviderId, stringOf(args.task)); break
          }
          case 'checkpoint': result = host.checkpoint(chat, stringOf(args.summary), stringOf(args.next), stringOf(args.taskId) || undefined, stringOf(args.review)); break
          case 'wait': result = await host.wait(chat, typeof args.seconds === 'number' && Number.isFinite(args.seconds) ? args.seconds : 20); break
          case 'resume': result = host.resume(chat); break
          case 'stop': result = host.stop(chat, args.drain !== false); break
          default: throw new Error('Choose start, status, dispatch, checkpoint, wait, resume, or stop.')
        }
        if (!result) return textResult('This chat does not own an orchestration.')
        const pending = result.tasks.filter(task => !task.review || task.status === 'running')
        return textResult(JSON.stringify({ ...result, history: result.history.slice(-3), updates: result.updates.slice(-10), tasks: pending.slice(-12), totalTasks: result.tasks.length, omittedPendingTasks: Math.max(0, pending.length - 12), instruction: 'Full progress, history and reports are in progressFile. Review evidence before checkpointing.' }))
      } catch (error) { return failureResult('ORCHESTRATOR', messageOf(error), 'operation') }
    }
  }]
}
