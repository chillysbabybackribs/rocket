import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, expect, openAddMenu } from './app'

// Orchestrate mode (README.md, Orchestrate mode): the + menu's Orchestrate makes the picked model
// orchestrate the message. The controlled provider cannot call tools, so the test calls
// `delegate` on the orchestrator's behalf through the same loopback MCP server a CLI would use.
test('Orchestrate mode tells the model it orchestrates, shows its workers as cards and opens their chats', async ({ rocket }) => {
  const { page, profile } = rocket
  const first = page.locator('[data-pane-index="0"]')
  const message = first.getByRole('textbox', { name: 'Message', exact: true })
  await first.locator('.composer-folder').click()

  // Solo or Orchestrate is picked in the + menu; while on, a chip in the toolbar says so.
  await expect(first.locator('.composer-orchestrating')).toHaveCount(0)
  const menu = await openAddMenu(page)
  await expect(menu.getByRole('menuitemradio', { name: /^Solo/ })).toHaveAttribute('aria-checked', 'true')
  await menu.getByRole('menuitemradio', { name: /^Orchestrate/ }).click()
  await expect(first.getByRole('button', { name: 'Turn Orchestrate off', exact: true })).toContainText('Orchestrate')
  await expect(first.locator('.picker-trigger')).not.toContainText('Orchestrating')
  expect(await page.evaluate(() => (window as any).rocketMap.where().panes[0].orchestrate)).toBe(true)

  await message.fill('Plan this with workers\nUI check: stream')
  await first.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(first.locator('.prose').last()).toContainText('Streaming from claude.')
  // The controlled adapter records what a provider would be sent, context included, as `input`.
  const leader = await rocket.request() as Awaited<ReturnType<typeof rocket.request>> & { input: string }
  expect(leader.input).toContain('<orchestrate>')
  expect(leader.input).toContain('Haiku is not in its live model list')
  const owner = await page.evaluate(() => (window as any).rocketMap.where().panes[0].chatId) as string

  const channel = JSON.parse(await readFile(join(profile, 'tool-channel.json'), 'utf8')) as { port: number; secret: string }
  const delegate = async (args: Record<string, unknown>): Promise<{ isError?: boolean; value: any }> => {
    const response = await fetch(`http://127.0.0.1:${channel.port}/mcp/${channel.secret}/claude/${owner}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'delegate', arguments: args } })
    })
    const body = await response.json()
    const text = body.result.content[0].text as string
    return { isError: body.result.isError, value: body.result.isError ? text : JSON.parse(text) }
  }
  // The controlled models match no preferred worker, so naming one needs a reason.
  const refused = await delegate({ action: 'start', tasks: [{ brief: 'x', provider: 'cursor', model: 'ui-alternate' }] })
  expect(refused.value.started[0].error).toContain('Give a reason')
  const started = await delegate({ action: 'start', tasks: [{ brief: 'Greet the user\nUI check: good evening', provider: 'cursor', model: 'ui-alternate', reason: 'The UI check has no preferred models' }] })
  expect(started.value.started[0]).toMatchObject({ provider: 'cursor', model: 'ui-alternate' })

  const card = first.locator('.worker-card')
  await expect(card).toHaveCount(1)
  await expect(card).toContainText('Cursor')
  await expect(card).toContainText('UI alternate')
  await expect(card).toContainText('The UI check has no preferred models')
  await expect(card.locator('.worker-state')).toContainText('Done')
  // The worker was sent its rules ahead of the brief, and its own model.
  const worker = await rocket.request() as Awaited<ReturnType<typeof rocket.request>> & { input: string }
  expect(worker).toMatchObject({ provider: 'cursor', model: 'ui-alternate' })
  expect(worker.input).toContain('<rocket-worker>')
  expect(worker.input).not.toContain('<orchestrate>')
  const collected = await delegate({ action: 'collect', seconds: 5 })
  expect(collected.value.finished[0]).toMatchObject({ provider: 'cursor', status: 'done', report: 'Good evening.' })
  expect(collected.value.running).toEqual([])
  await rocket.capture('orchestrate-worker-card')

  // The worker's chat stays out of the history and the tabs, and opens beside from its card.
  await expect(first.getByRole('tab')).toHaveCount(1)
  await card.getByRole('button', { name: 'Open', exact: true }).click()
  const second = page.locator('[data-pane-index="1"]')
  await expect(second.locator('.prose').last()).toContainText('Good evening.')
  await expect(second.getByRole('tab', { selected: true })).toContainText('Worker: Greet the user')
  await expect(second.locator('.user-bubble')).toHaveText(/^Greet the user\s*UI check: good evening$/)
  await expect(second.locator('.picker-trigger')).not.toContainText('Orchestrating')

  await writeFile(join(profile, `ui-release-${leader.turnId}`), 'release')
  await expect.poll(async () => (await page.evaluate(() => (window as any).rocketMap.where().panes[0].running))).toBe(false)
  // Outside an orchestrating turn the tool refuses.
  const after = await delegate({ action: 'collect' })
  expect(after.isError).toBe(true)
  await rocket.capture('orchestrate-finished')

  // The switch is kept per chat, and the card survives a restart.
  await rocket.restart()
  const restored = rocket.page.locator('[data-pane-index="0"]')
  await expect(restored.locator('.worker-card .worker-state')).toContainText('Done')
  await expect(restored.getByRole('button', { name: 'Turn Orchestrate off', exact: true })).toBeVisible()
})
