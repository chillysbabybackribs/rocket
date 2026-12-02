import type { PlanStep } from './types.ts'

/** Declarative transcript content: providers supply facts; Rocket owns layout and interaction. */
export type TaskPresentation = {
  kind: 'task'
  headline: string
  phases: PlanStep[]
  metrics: Array<{ label: string; value: string }>
  updates: Array<{ title: string; detail: string }>
}
export type ImageRegion = { x: number; y: number; width: number; height: number }
type AnswerEntry = { title: string; summary: string; detail: string }
export type ImageSection = {
  title: string
  layout: 'image'
  image: { path: string; alt: string }
  entries: Array<AnswerEntry & { region: ImageRegion }>
}
export type AnswerSection = { title: string; layout: 'route' | 'timeline'; entries: AnswerEntry[] } | ImageSection
export type AnswerPresentation = {
  kind: 'answer'
  headline: string
  summary: string
  sections: AnswerSection[]
  followups: string[]
}
export type Presentation = TaskPresentation | AnswerPresentation

/** Shared by handoff and the text view, so no provider loses the interactive answer's contents. */
export function presentationText(view: Presentation): string {
  if (view.kind === 'task') return [view.headline, ...view.phases.map(p => `${p.status}: ${p.text}`), ...view.metrics.map(m => `${m.label}: ${m.value}`), ...view.updates.map(u => `${u.title}\n${u.detail}`)].join('\n\n')
  return [`# ${view.headline}`, view.summary, ...view.sections.flatMap(s => [`## ${s.title}`, ...(s.layout === 'image' ? [`Image: ${s.image.alt} (${s.image.path})`] : []), ...s.entries.map(e => `### ${e.title}\n${e.summary}\n\n${e.detail}`)]), ...view.followups].join('\n\n')
}
