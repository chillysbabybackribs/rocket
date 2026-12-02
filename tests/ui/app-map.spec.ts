import { test, expect } from './app'
import { PLACES } from '../../src/shared/app-map.ts'

test('every place in the app map is reachable by name and reports itself', async ({ rocket }) => {
  const { page } = rocket
  const go = (place: string, params: Record<string, unknown> = {}) => page.evaluate(([place, params]) => window.rocketMap.go(place as string, params as Record<string, unknown>), [place, params] as const)
  const act = (action: string, params: Record<string, unknown> = {}) => page.evaluate(([action, params]) => window.rocketMap.act(action as string, params as Record<string, unknown>), [action, params] as const)

  await test.step('Every parameterless place round-trips', async () => {
    for (const [place, spec] of Object.entries(PLACES)) {
      if ('params' in spec && spec.params && Object.values(spec.params).some((what) => what.includes('required'))) continue
      const result = await go(place)
      expect(result.ok, `${place}: ${result.ok ? '' : result.error}`).toBe(true)
      expect(result.where.place).toBe(place)
    }
    await go('chat')
  })

  await test.step('A required parameter that is missing or wrong is refused with the choices', async () => {
    const missing = await act('library.open')
    expect(missing.ok).toBe(false)
    expect(missing.ok ? '' : missing.error).toContain('Give id')
    const nowhere = await go('library.nowhere')
    expect(nowhere.ok ? '' : nowhere.error).toContain('There is no place')
  })

  await test.step('Actions run the same code as the buttons and report the panes', async () => {
    const added = await act('pane.add')
    expect(added.ok).toBe(true)
    expect(added.where.panes).toHaveLength(2)
    expect(added.where.focused).toBe(1)
    await expect(page.locator('.pane')).toHaveCount(2)
    const closed = await act('pane.close', { pane: 1 })
    expect(closed.where.panes).toHaveLength(1)
    const refused = await act('pane.close', { pane: 0 })
    expect(refused.ok ? '' : refused.error).toContain('The only pane cannot close')
    const opened = await go('library')
    expect(opened.where.side).toBe('library')
    await act('library.clear')
    expect(opened.where.place).toBe('library')
  })

  await test.step('Going to the library opens the shelf beside the chat', async () => {
    await go('chat')
    const seen = await page.evaluate(() => window.rocketMap.where())
    expect(seen.place).toBe('chat')
    const went = await go('library')
    expect(went.ok).toBe(true)
    expect(went.where.place).toBe('library')
    await expect(page.locator('.library-panel')).toBeVisible()
  })
})
