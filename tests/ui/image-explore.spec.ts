import { test, expect } from './app'

test('image layers animate between measured regions, reset, and survive reload', async ({ rocket }) => {
  const { page } = rocket
  await page.locator('.composer-folder').click()
  const message = page.getByRole('textbox', { name: 'Message', exact: true })
  await message.fill('UI check: presentation')
  await message.press('Enter')
  await expect(page.locator('.expressive-task')).toBeVisible()
  await rocket.release()
  const section = page.getByRole('region', { name: 'Where you see the cost', exact: true })
  const camera = section.locator('.image-camera')
  await expect(camera.locator('img')).toBeVisible()
  await expect.poll(() => camera.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
  await section.scrollIntoViewIfNeeded()
  await rocket.capture('image-layers-whole')
  await section.getByRole('button', { name: 'Zoom to Usage', exact: true }).click()
  await expect(section.locator('.image-zoom-tag')).toHaveText('Usage · 2.8×')
  // During zoom, the image's layout pixels track its displayed pixels, rather than
  // magnifying a small composited bitmap and rerastering it only at the end.
  const samples = await camera.evaluate(async el => {
    const frames: Array<{ scale: number; stretch: number; transform: string }> = []
    const start = performance.now()
    while (performance.now() - start < 1000) {
      await new Promise(requestAnimationFrame)
      const img = el.querySelector('img')!
      frames.push({ scale: el.getBoundingClientRect().width / el.parentElement!.getBoundingClientRect().width,
        stretch: img.getBoundingClientRect().width / parseFloat(getComputedStyle(img).width), transform: getComputedStyle(el).transform })
    }
    return frames
  })
  expect(samples.some(frame => frame.scale > 1.05 && frame.scale < 2.75)).toBe(true)
  expect(samples.every(frame => Math.abs(frame.stretch - 1) < .001 && frame.transform === 'none')).toBe(true)
  await expect.poll(() => camera.evaluate(el => el.getBoundingClientRect().width / el.parentElement!.getBoundingClientRect().width)).toBeCloseTo(2.8, 2)
  const usage = await camera.getAttribute('style')
  await rocket.capture('image-layers-usage')
  const composer = section.getByRole('button', { name: /^2Composer|^2 Composer/ })
  await composer.focus()
  await composer.press('Enter')
  await expect(section.locator('.image-zoom-tag')).toHaveText('Composer · 2.0×')
  // Hold a real CSS transition at 250ms for an inspectable in-motion screenshot.
  await camera.evaluate(el => el.getAnimations().forEach(animation => { animation.pause(); animation.currentTime = 250 }))
  await rocket.capture('image-layers-motion-250ms')
  await camera.evaluate(el => el.getAnimations().forEach(animation => animation.play()))
  await expect.poll(() => camera.evaluate(el => el.getBoundingClientRect().width / el.parentElement!.getBoundingClientRect().width)).toBeCloseTo(82 / 41.6, 2)
  expect(await camera.getAttribute('style')).not.toBe(usage)
  await rocket.capture('image-layers-composer')
  // Interrupt a running camera move, then verify the final choice wins.
  await section.locator('.image-layer-options button').nth(2).click()
  await section.locator('.image-layer-options button').nth(0).click()
  await composer.click()
  await expect.poll(() => camera.evaluate(el => el.getBoundingClientRect().width / el.parentElement!.getBoundingClientRect().width)).toBeCloseTo(82 / 41.6, 2)
  await composer.press('Escape')
  await expect(section.getByRole('button', { name: 'Whole window', exact: true })).toBeFocused()
  await expect.poll(() => camera.evaluate(el => el.getBoundingClientRect().width / el.parentElement!.getBoundingClientRect().width)).toBeCloseTo(1, 3)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await composer.click()
  expect(await camera.evaluate(el => parseFloat(getComputedStyle(el).transitionDuration))).toBeLessThan(.001)
  await page.reload()
  await expect(page.locator('.image-camera img')).toBeVisible()
  await expect(page.locator('.image-zoom-tag')).toHaveText('Whole window')
  await page.setViewportSize({ width: 480, height: 860 })
  await page.locator('.image-explore').scrollIntoViewIfNeeded()
  expect(await page.locator('.image-explore-layout').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(1)
  expect(await page.locator('.image-explore').evaluate(el => el.scrollWidth > el.clientWidth + 1)).toBe(false)
  await rocket.capture('image-layers-narrow')
})
