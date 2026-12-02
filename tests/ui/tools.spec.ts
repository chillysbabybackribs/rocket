import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join, resolve } from 'node:path'
import { test, expect, section } from './app'

// The tool-usage report opens from the places switch (tab line or window bar), in the side column
// the library and browser share, and goes through the app map like them (docs/mockups/tool-telemetry.html).
test('the tool-usage report opens beside the chat, takes the side from the library', async ({ rocket }) => {
  const { page } = rocket
  const tools = await section(page, 'Tools')
  const library = await section(page, 'Library')
  const panel = page.getByRole('complementary', { name: 'Tool usage', exact: true })

  await test.step('the place follows Files on the places switch', async () => {
    await expect(tools).toBeVisible()
    await expect(tools).toHaveAttribute('aria-pressed', 'false')
    const [toolsBox, libraryBox] = await Promise.all([tools.boundingBox(), library.boundingBox()])
    expect(toolsBox!.x).toBeGreaterThanOrEqual(libraryBox!.x + libraryBox!.width)
  })

  await test.step('it opens with its numbers, and the library replaces it', async () => {
    await tools.click()
    await expect(panel).toBeVisible()
    await expect(tools).toHaveAttribute('aria-pressed', 'true')
    await expect(panel.getByText('Configured tool definitions', { exact: true })).toBeVisible()
    await expect(panel.getByText('Estimated schema size')).toBeVisible()
    await expect(panel.getByRole('table', { name: 'Every tool' })).toBeVisible()
    await expect(panel.getByRole('region', { name: 'Returned content' })).toBeVisible()
    await expect(panel.getByText(/No output measurements yet/)).toBeVisible()
    await rocket.capture('tools-panel')
    await library.click()
    await expect(page.getByRole('complementary', { name: 'Files', exact: true })).toBeVisible()
    await expect(panel).toHaveCount(0)
  })

  await test.step('a tool can be deferred for everyone, and a provider can choose differently for itself', async () => {
    await tools.click()
    const row = (name: string) => panel.getByRole('row').filter({ has: page.getByText(name, { exact: true }) })
    await expect(panel.getByText('0 deferred')).toBeVisible()
    await row('orchestrator').getByRole('button', { name: 'Defer', exact: true }).click()
    await expect(panel.getByText('1 deferred')).toBeVisible()
    // Codex cannot defer, so the tool counts as On there and Defer is not offered.
    await panel.getByRole('tab', { name: 'Codex' }).click()
    await expect(row('orchestrator').getByRole('button', { name: 'Defer', exact: true })).toBeDisabled()
    await row('orchestrator').getByRole('button', { name: 'Off', exact: true }).click()
    await expect(row('orchestrator').getByText('custom here')).toBeVisible()
    await panel.getByRole('tab', { name: 'All providers', exact: true }).click()
    await expect(row('orchestrator').getByText('custom for Codex')).toBeVisible()
    await panel.getByRole('tab', { name: 'Codex' }).click()
    await row('orchestrator').getByRole('button', { name: 'Use the all-providers setting for orchestrator' }).click()
    await expect(row('orchestrator').getByText('custom here')).toHaveCount(0)
    await panel.getByRole('tab', { name: 'All providers', exact: true }).click()
    await rocket.capture('tools-controls')
    await panel.getByRole('button', { name: 'All on' }).click()
    await expect(panel.getByText('0 deferred')).toBeVisible()
    await tools.click()
    await expect(panel).toHaveCount(0)
  })

  await test.step('the icon opens it again through the app map, and reset asks twice', async () => {
    await tools.click()
    await expect(panel).toBeVisible()
    await panel.getByRole('button', { name: 'Reset…' }).click()
    await expect(panel.getByRole('button', { name: 'Clear history' })).toBeVisible()
    await panel.getByRole('button', { name: 'Cancel' }).click()
    await expect(panel.getByRole('button', { name: 'Reset…' })).toBeVisible()
    await tools.click()
    await expect(panel).toHaveCount(0)
  })
})


test('output measurements and recovery survive restart and clear with history', async ({ rocket }) => {
  // Seed only the isolated test profile, using the real registry/ledger result boundary.
  await promisify(execFile)(process.execPath, ['--experimental-transform-types', '--disable-warning=ExperimentalWarning', '--input-type=module', '-e', `
    import { ToolLedger } from ${JSON.stringify(resolve('src/host/tool-ledger.ts'))}
    import { ToolRegistry, failureResult, textResult } from ${JSON.stringify(resolve('src/host/tools/registry.ts'))}
    const ledger = new ToolLedger(${JSON.stringify(join(rocket.profile, 'tool-calls.db'))}, 'ui-fixture', () => ({ model: 'fixture', turnId: 'fixture-turn' }))
    const registry = new ToolRegistry(undefined, ledger)
    let failures = 2
    registry.add({ name: 'browser_read', description: 'Fixture', inputSchema: {}, run: () => failures-- > 0 ? failureResult('STALE_TARGET', 'Fixture stale target.') : textResult('x'.repeat(16384)) })
    const context = { provider: 'codex', chatId: 'fixture-chat' }
    await registry.call('browser_read', { tab: 't1' }, context)
    await registry.call('browser_read', { tab: 't1' }, context)
    await registry.call('browser_read', { tab: 't1' }, context)
    failures = 1
    await registry.call('browser_read', { tab: 't2' }, context)
    const failed = ledger.query().calls[0].id
    await registry.call('browser_read', { tab: 't3' }, context)
    ledger.linkRetry(failed, ledger.query().calls[0].id)
    ledger.close()
  `])
  const inspect = async () => {
    const page = rocket.page
    const toggle = await section(page, 'Tools')
    if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click()
    const panel = page.getByRole('complementary', { name: 'Tool usage', exact: true })
    const output = panel.getByRole('region', { name: 'Returned content' })
    await expect(output.getByText('5 of 5 completed calls measured')).toBeVisible()
    await expect(output.getByText(/largest 16.0 KiB/)).toBeVisible()
    await output.scrollIntoViewIfNeeded()
    await rocket.capture('tools-output-summary')
    await panel.getByRole('button', { name: /Fixture stale target/ }).click()
    const outcomes = panel.getByText('1 linked successes · 1 same-input successes · 1 repeated failures · 0 unknown')
    await expect(outcomes).toBeVisible()
    await outcomes.scrollIntoViewIfNeeded()
    return panel
  }
  await inspect()
  await rocket.capture('tools-output-recovery')
  await rocket.restart()
  const panel = await inspect()
  await panel.getByRole('button', { name: 'Reset…' }).click()
  await panel.getByRole('button', { name: 'Clear history' }).click()
  await expect(panel.getByText(/No output measurements yet/)).toBeVisible()
  await expect(panel.getByRole('button', { name: /Fixture stale target/ })).toHaveCount(0)
})
