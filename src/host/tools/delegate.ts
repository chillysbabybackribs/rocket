import { PROVIDERS, type ProviderId } from '../../shared/types.ts'
import type { Assignment, Delegation } from '../delegate.ts'
import { messageOf, recordOf, stringOf } from '../json.ts'
import { failureResult, textResult, type Tool } from './registry.ts'

// Orchestrate mode's one tool (src/host/delegate.ts). It works only in a turn the user sent with
// Orchestrate on; the `<orchestrate>` block ahead of that message says which workers to use.

export function delegateTools(runner: () => Delegation): Tool[] {
  return [{
    name: 'delegate',
    description: 'Only inside a message that came with an <orchestrate> block: hand assignments to worker models and collect reports. start returns worker ids; collect waits up to 25s; review records kept, redone or unused; stop ends one or all.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['start', 'collect', 'review', 'stop'] },
        tasks: {
          type: 'array',
          description: 'start: the assignments.',
          items: {
            type: 'object',
            properties: {
              brief: { type: 'string', description: 'Self-contained: objective, files, what to return, where to stop.' },
              provider: { type: 'string', enum: PROVIDERS.map((provider) => provider.id), description: 'Omit for the first free preferred worker.' },
              model: { type: 'string', description: 'Live-list model id; omit for the preferred worker.' },
              reason: { type: 'string', description: 'Required when the model is not a preferred worker.' }
            },
            required: ['brief'],
            additionalProperties: false
          }
        },
        seconds: { type: 'number', description: 'collect: how long to wait, at most 25; default 20.' },
        worker: { type: 'string', description: 'stop or review: worker id; omit on stop for all.' },
        outcome: { type: 'string', enum: ['kept', 'redone', 'unused'], description: 'review: whether you used the report.' },
        note: { type: 'string', description: 'review: optional short reason.' }
      },
      required: ['action'],
      additionalProperties: false
    },
    run: async (args, context) => {
      try {
        if (!context.chatId) throw new Error('The calling chat could not be identified, so no workers can be started for it.')
        const delegation = runner()
        switch (args.action) {
          case 'start': {
            const tasks: Assignment[] = (Array.isArray(args.tasks) ? args.tasks : []).map((entry) => {
              const task = recordOf(entry)
              const provider = PROVIDERS.find((each) => each.id === task.provider)?.id as ProviderId | undefined
              return { brief: stringOf(task.brief), provider, model: stringOf(task.model) || undefined, reason: stringOf(task.reason) || undefined }
            })
            return textResult(JSON.stringify({ started: await delegation.start(context.chatId, tasks), next: 'Call delegate collect to wait for reports.' }))
          }
          case 'collect': {
            const seconds = typeof args.seconds === 'number' && Number.isFinite(args.seconds) ? args.seconds : 20
            return textResult(JSON.stringify(await delegation.collect(context.chatId, seconds)))
          }
          case 'review': {
            const workerId = stringOf(args.worker)
            if (!workerId) throw new Error('Give the worker id from delegate start.')
            const outcome = args.outcome
            if (outcome !== 'kept' && outcome !== 'redone' && outcome !== 'unused') throw new Error('Choose kept, redone or unused.')
            return textResult(JSON.stringify(delegation.review(context.chatId, workerId, outcome, stringOf(args.note) || undefined)))
          }
          case 'stop':
            return textResult(JSON.stringify({ stopped: await delegation.stop(context.chatId, stringOf(args.worker) || undefined) }))
          default:
            throw new Error('Choose start, collect, review or stop.')
        }
      } catch (error) {
        return failureResult('DELEGATE', messageOf(error), 'operation')
      }
    }
  }]
}
