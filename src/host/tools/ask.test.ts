import assert from 'node:assert/strict'
import { test } from 'node:test'
import { answerMessage, parseQuestion } from './ask.ts'

const options = [
  { label: 'Postgres', detail: 'What the other services use; one more database to run locally.' },
  { label: 'SQLite', detail: 'Nothing to install; harder to share between machines.' }
]

test('a question needs real options, their consequences and the model\'s own pick', () => {
  assert.match(parseQuestion({}) as string, /Give the question/)
  assert.match(parseQuestion({ question: 'Which database?', options: [options[0]], recommended: 0 }) as string, /2 to 4 options/)
  assert.match(parseQuestion({ question: 'Which database?', options: [...options, ...options, options[0]], recommended: 0 }) as string, /at most 4/)
  assert.match(parseQuestion({ question: 'Which database?', options: [options[0], { label: 'SQLite' }], recommended: 0 }) as string, /needs a `detail`/)
  assert.match(parseQuestion({ question: 'Which database?', options: [options[0], { ...options[0] }], recommended: 0 }) as string, /same label/)
  assert.match(parseQuestion({ question: 'Which database?', options }) as string, /`recommended`/)
  assert.match(parseQuestion({ question: 'Which database?', options, recommended: 2 }) as string, /`recommended`/)
  assert.deepEqual(parseQuestion({ question: ' Which database? ', options, recommended: 1 }), { text: 'Which database?', options, recommended: 1 })
})

test('the answer goes to the model with the question quoted above it', () => {
  const question = { type: 'question' as const, id: 'q', turnId: 't', text: 'Which database?', options, recommended: 0, answer: null }
  assert.equal(answerMessage(question, 'SQLite'), '> Which database?\n\nSQLite')
})
