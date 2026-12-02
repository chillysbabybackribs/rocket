import { test, expect, addPaneBeside } from './app'

const PROVIDERS = [['claude', 'Control+1'], ['codex', 'Control+2'], ['cursor', 'Control+3'], ['antigravity', 'Control+4']] as const

test('all providers show real task milestones and interactive answers, retained after restart', async ({ rocket }) => {
  const { page } = rocket
  await page.locator('.composer-folder').click()
  const message = page.getByRole('textbox', { name: 'Message', exact: true })
  for (const [provider, keys] of PROVIDERS) {
    await message.press(keys)
    await message.fill('UI check: presentation')
    await message.press('Enter')
    const turn = page.locator('.turn').last()
    const task = turn.getByRole('region', { name: 'Task progress' })
    await expect(task).toHaveAttribute('data-provider', provider)
    await expect(task.locator('h2')).toHaveText('Tracing how every provider reaches the same transcript')
    await expect(task.locator('[aria-current=step]')).toContainText('Read')
    await task.getByText('Found the shared path', { exact: true }).click()
    await expect(task.getByText('The host stores each update', { exact: false })).toBeVisible()
    await rocket.capture(`presentation-task-${provider}`)
    await rocket.release()
    const answer = turn.getByRole('region', { name: 'Interactive answer', exact: true })
    await expect(answer.locator('h2')).toHaveText('Every provider reaches the same interactive transcript.')
    await answer.getByRole('button', { name: /2 Agent host/ }).click()
    await expect(answer.getByRole('region', { name: 'Agent host details' })).toContainText('SQLite transcript')
    await answer.getByRole('button', { name: /3 Keep the result/ }).click()
    await expect(answer.getByRole('region', { name: 'Keep the result details' })).toContainText('provider handoff')
    await answer.getByRole('button', { name: 'View as text' }).click()
    await expect(answer).toContainText('The same React components')
    await answer.getByRole('button', { name: 'Interactive view' }).click()
    await answer.locator('h2').evaluate(el => el.scrollIntoView({ block: 'start' }))
    await rocket.capture(`presentation-answer-${provider}`)

  }
  await rocket.restart()
  await expect(rocket.page.locator('.expressive-answer')).toHaveCount(4)
  const last = rocket.page.locator('.turn').last()
  await last.getByRole('button', { name: 'Review task' }).click()
  await expect(last.locator('.expressive-phases .is-done')).toHaveCount(4)
  await last.getByRole('button', { name: /2 Agent host/ }).click()
  await expect(last.getByRole('region', { name: 'Agent host details' })).toContainText('SQLite transcript')
})

test('interactive answers fit two panes with the browser open', async ({ rocket }) => {
  const { page } = rocket
  await page.locator('.composer-folder').click()
  await addPaneBeside(page)
  for (const pane of await page.locator('.pane').all()) {
    const message = pane.getByRole('textbox', { name: 'Message', exact: true })
    await message.fill('UI check: presentation')
    await message.press('Enter')
    await expect(pane.locator('.expressive-task')).toBeVisible()
    await rocket.release()
    await expect(pane.locator('.expressive-answer')).toBeVisible()
  }
  const browser = page.getByRole('button', { name: 'Browser', exact: true })
  if (await browser.getAttribute('aria-pressed') !== 'true') await browser.click()
  await expect(page.locator('.pane')).toHaveCount(2)
  for (const pane of await page.locator('.pane').all()) {
    await pane.locator('.expressive-answer').scrollIntoViewIfNeeded()
    await pane.getByRole('button', { name: /2 Agent host/ }).click()
    const overflow = await pane.locator('.expressive-answer').evaluate(el => el.scrollWidth > el.clientWidth + 1)
    expect(overflow).toBe(false)
  }
  for (const heading of await page.locator('.expressive-answer > h2').all()) await heading.evaluate(el => el.scrollIntoView({ block: 'start' }))
  await rocket.capture('presentation-two-panes-browser')
})


test('stopping a task keeps its actual last phase and reviewable findings', async ({ rocket }) => {
  const { page } = rocket
  await page.locator('.composer-folder').click()
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('UI check: presentation')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(page.locator('.expressive-task')).toBeVisible()
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(page.locator('.expressive-status')).toHaveText('Stopped')
  await page.getByRole('button', { name: 'Review task' }).click()
  await expect(page.locator('.expressive-phases .is-done')).toHaveCount(1)
  await expect(page.locator('.expressive-phases .is-doing')).toContainText('Last active')
  await expect(page.locator('.expressive-answer')).toHaveCount(0)
})


test('follow-up choices send once immediately with the selected provider and preserve the draft', async ({ rocket }) => {
  const { page } = rocket
  await page.locator('.composer-folder').click()
  const message = page.getByRole('textbox', { name: 'Message', exact: true })
  for (const [index, [provider, keys]] of PROVIDERS.entries()) {
    await message.press(keys)
    await message.fill('UI check: presentation')
    await message.press('Enter')
    await expect(page.locator('.turn')).toHaveCount(index * 2 + 1)
    await expect(page.locator('.turn').last().locator('.expressive-task.is-running')).toBeVisible()
    await rocket.release()
    const answer = page.locator('.expressive-answer').last()
    await expect(answer).toBeVisible()
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)
    await message.fill('Keep this unsent draft.')
    await answer.getByRole('button', { name: 'Explain the host validation', exact: true }).click()
    await expect(page.locator('.turn')).toHaveCount((index + 1) * 2)
    await expect(page.locator('.turn').last().locator('.user-bubble')).toHaveText('Explain the host validation')
    await expect(page.locator('.turn-head').last()).toHaveAttribute('data-provider', provider)
    await expect(message).toHaveValue('Keep this unsent draft.')
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)
  }
})
