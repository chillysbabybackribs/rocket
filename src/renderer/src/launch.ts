import type { Item, Turn } from '../../shared/types.ts'

// A chat's status as the tab and composer show it (`Launch.tsx`). Read only from what the
// hub reports for every provider alike, so a Claude, Codex, Cursor or Antigravity chat in the
// same state looks the same.

export type LaunchStatus = 'working' | 'waiting' | 'failed' | 'done' | 'idle'

export function launchStatus(input: {
  running: boolean
  last: Turn | undefined
  question: Item | undefined
  unread: boolean
}): LaunchStatus {
  if (input.running) return 'working'
  if (!input.last) return 'idle'
  if (input.last.status === 'failed') return 'failed'
  if (input.question?.type === 'question' && input.question.answer === null) return 'waiting'
  if (input.unread) return 'done'
  return 'idle'
}
