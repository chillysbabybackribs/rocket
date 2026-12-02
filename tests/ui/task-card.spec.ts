import { test, expect } from './app'

// The running turn's work as one head line, and what a finished or failed turn offers next, read
// from tool items and turn status alone, so each provider shows the same thing.
const PROVIDERS = [['claude', 'Control+1'], ['codex', 'Control+2'], ['cursor', 'Control+3'], ['antigravity', 'Control+4']] as const

test('every provider shows its work as the same head line, which opens the steps and sums them up when done', async ({ rocket }) => {
  const { page } = rocket
  const message = page.getByRole('textbox', { name: 'Message', exact: true })
  await page.locator('.composer-folder').click()

  for (const [provider, keys] of PROVIDERS) {
    await message.press(keys)
    await message.fill('UI check: work')
    await message.press('Enter')
    const turn = page.locator('.turn').last()
    const head = turn.locator('.turn-head')
    await expect(head).toHaveAttribute('data-provider', provider)
    await expect(head.locator('.turn-who.is-running')).toHaveCount(1)
    // The step in words, a bold lead word and the rest after it.
    await expect(head.locator('.turn-lead')).toHaveText('Reading')
    await expect(head.locator('.turn-sub')).toHaveText('store.ts')
    // Opened, every step shows: what it did in a word, and the call.
    await head.getByRole('button').click()
    await expect(turn.locator('.tool-line .tool-verb')).toHaveText(['Read', 'Reading'])
    await expect(turn.locator('.tool-line .tool-label')).toHaveText(['cat src/host/hub.ts', 'cat src/host/store.ts'])
    await rocket.capture(`task-head-${provider}`)
    await head.getByRole('button').click()
    await expect(turn.locator('.tool-line')).toHaveCount(0)

    await expect(turn.locator('.prose').last()).toContainText('The transcript keeps one shape', { timeout: 60_000 })
    await expect(head.locator('.turn-who.is-running')).toHaveCount(0)
    await expect(head.locator('.turn-lead')).toHaveText('Worked')
    await expect(head.locator('.turn-sub')).toHaveText(/4 files read · 2 commands$/)
    await expect(head.locator('.turn-head-time')).not.toHaveText('')
  }
})

test('a failed last turn offers to try again, with the same provider or another', async ({ rocket }) => {
  const { page } = rocket
  const message = page.getByRole('textbox', { name: 'Message', exact: true })
  await page.locator('.composer-folder').click()
  await message.fill('UI check: fail')
  await message.press('Enter')
  const retry = page.locator('.turn').last().locator('.retry-row')
  await expect(retry.getByRole('button')).toHaveText(['Try again', 'Try with Codex', 'Try with Cursor', 'Try with Antigravity'])
  await rocket.capture('task-retry')

  await retry.getByRole('button', { name: 'Try with Codex' }).click()
  await expect(page.locator('.turn')).toHaveCount(2)
  await expect(page.locator('.turn-head').last()).toHaveAttribute('data-provider', 'codex')
  await expect(page.locator('.turn .user-bubble').last()).toHaveText('UI check: fail')
  // Only the last turn offers it.
  await expect(page.locator('.retry-row')).toHaveCount(1)
})

test('a usage limit is plain monochrome text with unboxed retry actions', async ({ rocket }) => {
  const { page } = rocket
  const message = page.getByRole('textbox', { name: 'Message', exact: true })
  await page.locator('.composer-folder').click()
  await message.fill('UI check: usage limit')
  await message.press('Enter')

  const turn = page.locator('.turn').last()
  await expect(turn).toHaveClass(/is-usage-limit/)
  await expect(turn.locator('.user-bubble')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(turn.locator('.user-bubble')).toHaveCSS('padding', '0px')
  await expect(turn.locator('.notice.is-error')).toHaveCSS('color', 'rgb(180, 184, 192)')
  const retry = turn.locator('.retry-row')
  const button = retry.getByRole('button').first()
  await expect(button).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(button).toHaveCSS('border-top-width', '0px')
  await rocket.capture('usage-limit-monochrome')
})
