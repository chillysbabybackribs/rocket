import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyToolChanges, chosenState, effectiveState, EMPTY_TOOL_SETTINGS, isOverridden, migrateRetiredToolSettings, normalizeToolSettings, promptCost, retiredToolMessage } from './tool-settings.ts'

test('a tool is On unless a setting says otherwise, and a provider\'s own choice wins over the setting for all', () => {
  const settings = normalizeToolSettings({ all: { orchestrator: 'defer', web_read: 'off' }, providers: { claude: { web_read: 'on' } } })
  assert.equal(chosenState(settings, 'all', 'browser_read'), 'on')
  assert.equal(chosenState(settings, 'claude', 'web_read'), 'on')
  assert.equal(chosenState(settings, 'codex', 'web_read'), 'off')
  assert.equal(isOverridden(settings, 'claude', 'web_read'), true)
  assert.equal(isOverridden(settings, 'codex', 'web_read'), false)
})

test('a deferral a provider cannot honour is On for it', () => {
  const settings = normalizeToolSettings({ all: { orchestrator: 'defer' } })
  assert.equal(effectiveState(settings, 'claude', 'orchestrator'), 'defer')
  assert.equal(effectiveState(settings, 'antigravity', 'orchestrator'), 'defer')
  assert.equal(effectiveState(settings, 'codex', 'orchestrator'), 'on')
  assert.equal(effectiveState(settings, 'cursor', 'orchestrator'), 'on')
})

test('retired ask_user settings are dropped from saved tool settings', () => {
  const settings = normalizeToolSettings(migrateRetiredToolSettings({ all: { ask_user: 'off' } }), ['web_read'])
  assert.deepEqual(settings.all, {})
  assert.match(retiredToolMessage('ask_user')!, /removed/)
})

test('retired tool names fold into their successors, and removed tools leave no setting', () => {
  const raw = {
    all: { rocket_tool_history: 'defer', rocket_tool_review: 'on', library_remove: 'defer', browser_run: 'defer' },
    providers: { claude: { chat_read: 'off', chat_search: 'defer' } }
  }
  const settings = normalizeToolSettings(migrateRetiredToolSettings(raw), ['browser_read', 'chat_history'])
  assert.deepEqual(settings.all, {})
  assert.deepEqual(settings.providers.claude, { chat_history: 'off' })
  assert.match(retiredToolMessage('rocket_ui_go')!, /removed/)
  assert.match(retiredToolMessage('library_remove')!, /removed/)
  assert.match(retiredToolMessage('browser_run')!, /removed/)
  assert.match(retiredToolMessage('browser_download')!, /browser_save/)
})

test('saved settings drop what is not a choice: On, unknown states and tools that no longer exist', () => {
  const settings = normalizeToolSettings({ all: { a: 'on', b: 'defer', c: 'sideways', gone: 'off' }, providers: { cursor: { b: 'off' } } }, ['a', 'b', 'c'])
  assert.deepEqual(settings, { all: { b: 'defer' }, providers: { cursor: { b: 'off' } } })
  assert.deepEqual(normalizeToolSettings('junk'), EMPTY_TOOL_SETTINGS)
})

test('a provider\'s choice that matches the setting for all is not stored twice, and null clears it', () => {
  let settings = applyToolChanges(EMPTY_TOOL_SETTINGS, 'all', { orchestrator: 'defer' })
  settings = applyToolChanges(settings, 'codex', { orchestrator: 'off', web_read: 'off' })
  assert.deepEqual(settings.providers.codex, { orchestrator: 'off', web_read: 'off' })
  settings = applyToolChanges(settings, 'codex', { orchestrator: 'defer', web_read: null })
  assert.deepEqual(settings.providers, {})
  assert.deepEqual(settings.all, { orchestrator: 'defer' })
  assert.deepEqual(applyToolChanges(settings, 'all', { orchestrator: 'on' }).all, {})
})

test('the prompt cost counts On tools whole, deferred ones by name and Off ones not at all', () => {
  const tools = [{ name: 'a', definitionBytes: 4000 }, { name: 'b', definitionBytes: 3000 }, { name: 'c', definitionBytes: 1000 }, { name: 'd', definitionBytes: 500 }]
  const settings = normalizeToolSettings({ all: { b: 'defer', c: 'off' } })
  assert.deepEqual(promptCost(settings, 'claude', tools), { bytes: 4000 + 60 + 500, on: 2, defer: 1, off: 1 })
  assert.deepEqual(promptCost(settings, 'codex', tools), { bytes: 4000 + 3000 + 500, on: 3, defer: 0, off: 1 })
  assert.equal(promptCost(settings, 'all', tools).defer, 1)
})
