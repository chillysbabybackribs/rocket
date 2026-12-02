import assert from 'node:assert/strict'
import test from 'node:test'
import { agentEnvironmentContext, agentSituationFull, agentSituationIncremental, AGENT_SITUATION } from './agent-situation.ts'

test('a fresh provider session gets the rules and the where line, but not the map tools already carry', () => {
  const block = agentEnvironmentContext('Where you are: one chat pane, this chat is pane 0 (ui.pane(0)); no side panel.', true)
  assert.match(block, /<agent-environment>/)
  assert.ok(block.includes(AGENT_SITUATION))
  assert.ok(block.includes('this chat is pane 0'))
  assert.ok(!block.includes('Places ('), 'the app map is not duplicated in agent-environment')
  assert.ok(!block.includes('present tool'), 'presentation guidance stays out of agent-environment')
})

test('a resumed session gets only where the shell is', () => {
  const block = agentEnvironmentContext('Where you are: browser open beside the chat.', false)
  assert.equal(block, '<agent-environment>\nWhere you are: browser open beside the chat.\n</agent-environment>')
})

test('without a readable window both blocks report unread', () => {
  assert.ok(agentSituationFull().includes('the window could not be read for this turn'))
  assert.ok(agentSituationIncremental(null).includes('the window could not be read for this turn'))
})
