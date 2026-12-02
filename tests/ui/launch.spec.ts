import { test, expect } from './app'

// The launch (`Launch.tsx`): a chat's status on its tab and composer, read from what every
// provider reports alike. The same steps under each provider must give the same phase and dot.
const PROVIDERS = [['claude', 'Control+1'], ['codex', 'Control+2'], ['cursor', 'Control+3'], ['antigravity', 'Control+4']] as const

test('every provider shows working, landing, waiting and failed the same way', async ({ rocket }) => {
  const { page } = rocket
  const message = page.getByRole('textbox', { name: 'Message', exact: true })
  const launch = page.locator('.pane .launch')
  const tab = page.locator('.tab.is-active')
  await page.locator('.composer-folder').click()

  for (const [provider, keys] of PROVIDERS) {
    await message.press(keys)
    await message.fill('UI check: stream')
    await message.press('Enter')
    await expect(launch).toHaveAttribute('data-phase', 'working')
    await expect(launch).toHaveAttribute('data-provider', provider)
    await expect(tab.locator('.tab-loader')).toHaveCount(1)
    // The running turn shows its provider's glyph in a turning ring, and says its step in words.
    const head = page.locator('.turn-head').last()
    await expect(head).toHaveAttribute('data-provider', provider)
    await expect(head.locator('.turn-who.is-running')).toHaveCount(1)
    await expect(head.locator('.turn-status')).toHaveText(/Writing the answer|Reading|Thinking/)
    await rocket.capture(`launch-working-${provider}`)

    await rocket.release()
    await expect(launch).toHaveAttribute('data-phase', 'landing')
    await expect(launch).toHaveAttribute('data-phase', '')
    await expect(tab.locator('.tab-loader, .tab-dot')).toHaveCount(0)

    await message.fill('UI check: ask')
    await message.press('Enter')
    await expect(launch).toHaveAttribute('data-phase', 'waiting')
    await expect(tab.locator('.tab-dot.is-waiting')).toHaveCount(1)
    await rocket.capture(`launch-waiting-${provider}`)

    await message.fill('UI check: fail')
    await message.press('Enter')
    await expect(tab.locator('.tab-dot.is-failed')).toHaveCount(1)
    await expect(launch).toHaveAttribute('data-phase', '')
  }
})

test('a chat that finishes behind another tab is marked done until it is opened', async ({ rocket }) => {
  const { page } = rocket
  const message = page.getByRole('textbox', { name: 'Message', exact: true })
  await page.locator('.composer-folder').click()
  await message.fill('UI check: stream')
  await message.press('Enter')
  await expect(page.locator('.prose').last()).toContainText('Streaming from claude.')
  const first = page.locator('.tab').first()

  await page.getByRole('button', { name: 'New chat', exact: true }).click()
  await expect(first.locator('.tab-loader')).toHaveCount(1)
  await rocket.release()
  await expect(first.locator('.tab-dot.is-done')).toHaveCount(1)
  await rocket.capture('launch-done-behind')

  await first.locator('.tab-main').click()
  await expect(first.locator('.tab-dot')).toHaveCount(0)
})

test('the composer is lit evenly from its top edge, and the launch colours still show on it', async ({ rocket }) => {
  const { page } = rocket
  const message = page.getByRole('textbox', { name: 'Message', exact: true })
  const group = page.locator('.composer-group').first()
  const look = () => page.evaluate(() => {
    const group = document.querySelector('.composer-group')!
    const box = getComputedStyle(group.querySelector('.composer')!)
    const tab = getComputedStyle(group.querySelector('.tab.is-active')!)
    return {
      edge: getComputedStyle(group).getPropertyValue('--edge').trim(),
      border: box.borderTopColor,
      layers: box.backgroundImage,
      tabFoot: tab.backgroundImage,
      placeholder: getComputedStyle(group.querySelector('.composer-input')!, '::placeholder').color
    }
  })
  await page.locator('.composer-folder').click()
  await page.locator('.transcript, .welcome').first().click({ position: { x: 4, y: 4 } })
  await expect.poll(async () => (await look()).edge).toBe('rgb(80, 81, 85)')
  const rest = await look()
  // The edge is painted by a border-box gradient from --edge, under a wash and a grain; the
  // selected tab's foot is the washed top of the fill, so the two meet without a seam.
  expect(rest.border).toBe('rgba(0, 0, 0, 0)')
  expect(rest.layers).toContain('url(')
  expect(rest.layers.match(/linear-gradient/g)).toHaveLength(3)
  expect(rest.tabFoot).toContain('rgb(39, 40, 42)')
  expect(rest.placeholder).toBe('rgb(138, 143, 152)')
  await rocket.capture('composer-lit-rest')

  await message.focus()
  await expect.poll(async () => (await look()).edge).toBe('rgb(93, 94, 99)')
  await rocket.capture('composer-lit-focus')

  await message.fill('UI check: ask')
  await message.press('Enter')
  await expect(page.locator('.pane .launch')).toHaveAttribute('data-phase', 'waiting')
  await expect.poll(async () => (await look()).edge).toBe('rgb(74, 73, 168)')
  await expect(group).toBeVisible()
  await rocket.capture('composer-lit-waiting')
})
