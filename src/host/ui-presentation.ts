import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { AnswerPresentation, TaskPresentation } from '../shared/presentation.ts'
import type { RunRequest, RunResult, TurnSink } from './providers/provider.ts'

// Controlled content only, never injected into a real provider session.
export const TASK_EXAMPLE: TaskPresentation = {
  kind: 'task', headline: 'Tracing how every provider reaches the same transcript',
  phases: [{ text: 'Map', status: 'done' }, { text: 'Read', status: 'doing' }, { text: 'Connect', status: 'todo' }, { text: 'Verify', status: 'todo' }],
  metrics: [{ value: '4', label: 'providers traced' }, { value: '1', label: 'shared transcript' }, { value: '2', label: 'views to verify' }],
  updates: [{ title: 'The presentation belongs to Rocket', detail: 'Every provider sends the same structured content. The renderer owns the layout, controls and responsive behaviour.' }, { title: 'Found the shared path', detail: 'The host stores each update before sending it to the renderer. Replacing a snapshot keeps one task card in the conversation.' }, { title: 'Mapped the provider boundary', detail: 'The adapter translates provider events. It does not choose the presentation.' }]
}
export const ANSWER_EXAMPLE: AnswerPresentation = {
  kind: 'answer', headline: 'Every provider reaches the same interactive transcript.',
  summary: 'Rocket owns the conversation and its presentation. Select a step to see how content moves from the model to the screen.',
  sections: [{ title: 'The route', layout: 'route', entries: [
    { title: 'Provider', summary: 'Supplies the content', detail: 'The model supplies a headline, actual phases and findings as structured presentation content in the transcript.' },
    { title: 'Agent host', summary: 'Validates and saves', detail: 'The host validates the content and saves it in the **SQLite transcript**. Each task snapshot replaces the previous one.' },
    { title: 'Transcript', summary: 'One shared renderer', detail: 'The same React components render the answer for Claude, Codex, Cursor and Antigravity. The provider changes the accent colour.' },
    { title: 'You', summary: 'Explore without another turn', detail: 'Selecting a step reveals its details locally. Clicking a suggested follow-up sends it to the chat immediately.' }
  ] }, { title: 'Where you see the cost', layout: 'image', image: { path: resolve('docs/mockups/assets/tools-panel-built.png'), alt: 'Rocket with the tool usage panel open' }, entries: [
    { title: 'Usage', summary: 'Each provider’s share of this week, always in view.', detail: 'Provider usage stays in the title strip.', region: { x: 39.2, y: .6, width: 22.4, height: 3.9 } },
    { title: 'Composer', summary: 'Pick the provider per message; the chat is shared.', detail: 'The composer keeps the conversation shared between providers.', region: { x: 2.6, y: 41, width: 41.6, height: 15.6 } },
    { title: 'Prompt cost', summary: 'What every turn sends before your words.', detail: 'Inspect the prompt cost in the tools panel.', region: { x: 46.8, y: 10.8, width: 52.4, height: 14 } },
    { title: 'Every tool', summary: 'Calls, failures and cost, per tool.', detail: 'The tools table reports actual usage.', region: { x: 46.8, y: 48.6, width: 52.4, height: 51 } }
  ] }, { title: 'How the work unfolds', layout: 'timeline', entries: [
    { title: 'Start with intent', summary: 'A clear headline and phases', detail: 'The task view describes what is being investigated, with no invented percentage.' },
    { title: 'Report findings', summary: 'Replace the snapshot at milestones', detail: 'Expandable updates preserve the evidence while keeping the latest finding visible.' },
    { title: 'Keep the result', summary: 'Interactive answer stays in history', detail: 'The complete text is retained for provider handoff and the **View as text** control.' }
  ] }], followups: ['Explain the host validation', 'Show how provider handoff works']
}
export async function runPresentationExample(request: RunRequest, sink: TurnSink, profile: string, signal: AbortSignal): Promise<RunResult> {
  const turnId = request.turnId
  sink.item({ type: 'presentation', id: `${turnId}:presentation:task`, turnId, view: TASK_EXAMPLE })
  const release = join(profile, `ui-release-${turnId}`)
  const deadline = Date.now() + 60_000
  while (!existsSync(release)) {
    if (Date.now() > deadline) throw new Error('The presentation test did not release the turn.')
    await delay(25, undefined, { signal })
  }
  sink.item({ type: 'presentation', id: `${turnId}:presentation:task`, turnId, view: { ...TASK_EXAMPLE, headline: 'All providers share the same presentation path', phases: TASK_EXAMPLE.phases.map(p => ({ ...p, status: 'done' })) } })
  sink.item({ type: 'presentation', id: `${turnId}:presentation:answer`, turnId, view: ANSWER_EXAMPLE })
  return { status: 'completed' }
}
