import type { Item, QuestionOption } from '../../shared/types.ts'
import { oneLine, recordOf, stringOf } from '../json.ts'

// Question cards in the transcript (answered through question.answer). Parsing and message
// formatting stay here for the renderer and handoff; there is no ask_user MCP tool.

const MAX_OPTIONS = 4
const MIN_OPTIONS = 2
const QUESTION_LIMIT = 240
const LABEL_LIMIT = 48
const DETAIL_LIMIT = 180

type Question = Extract<Item, { type: 'question' }>

function optionOf(value: unknown): QuestionOption | null {
  const record = recordOf(value)
  const label = oneLine(stringOf(record.label), LABEL_LIMIT)
  const detail = oneLine(stringOf(record.detail), DETAIL_LIMIT)
  return label ? { label, detail } : null
}

/** Check and tidy a call's arguments; a string is what is wrong with them, in words for the model. */
export function parseQuestion(args: Record<string, unknown>): { text: string; options: QuestionOption[]; recommended: number } | string {
  const text = oneLine(stringOf(args.question), QUESTION_LIMIT)
  if (!text) return 'Give the question in `question`, as one sentence the user can answer without reading code.'
  const raw = Array.isArray(args.options) ? args.options : []
  const options = raw.map(optionOf).filter((option): option is QuestionOption => option !== null)
  if (options.length < MIN_OPTIONS) {
    return `Give ${MIN_OPTIONS} to ${MAX_OPTIONS} options, each with a short \`label\` and its \`detail\`: what picking it means. If there are not two real choices, decide yourself and say so in your reply.`
  }
  if (options.length > MAX_OPTIONS) return `Give at most ${MAX_OPTIONS} options; fold the rest into the closest one or leave them out.`
  if (options.some((option) => !option.detail)) return 'Every option needs a `detail`: one sentence on what picking it means for the work.'
  const labels = new Set(options.map((option) => option.label.toLowerCase()))
  if (labels.size !== options.length) return 'Two options have the same label. Make each one a different choice.'
  const recommended = typeof args.recommended === 'number' ? Math.trunc(args.recommended) : NaN
  if (!(recommended >= 0 && recommended < options.length)) {
    return `Give \`recommended\`: the index (0 to ${options.length - 1}) of the option you would pick, so the user can take your word for it with one click, and so you know what to do if they never answer.`
  }
  return { text, options, recommended }
}

/** The answer as it goes to the model: the question quoted, then what the user said. */
export function answerMessage(question: Question, answer: string): string {
  return `> ${question.text}\n\n${answer}`
}
