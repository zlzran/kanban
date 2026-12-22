import { expect, test } from './fixtures'

test('compact sidebar reserves window controls and tracks navigation', async ({ mainPage }) => {
  const rail = mainPage.locator('.sidebar')
  await expect(rail).toHaveCSS('width', '52px')
  const header = mainPage.locator('.project-bar')
  await expect(header).toHaveCSS('background-color', 'rgb(248, 249, 250)')
  await expect(rail).toHaveCSS('background-color', 'rgb(236, 238, 240)')
  await expect(header).toHaveCSS('border-bottom-width', '0px')
  await expect(rail).toHaveCSS('border-right-width', '0px')
  const bounds = (await header.boundingBox())!
  expect(bounds.y + bounds.height).toBeCloseTo((await rail.boundingBox())!.y)
  await expect(mainPage.locator('.project-tabs')).toBeVisible()
  expect((await mainPage.locator('.project-tabs').boundingBox())!.x).toBeGreaterThanOrEqual(90)
  for (const name of ['收件箱', '今天', '设置']) {
    const target = rail.getByRole('button', { name, exact: true })
    await target.click()
    await expect(target).toHaveClass(/active/)
    await expect(target.locator('svg')).not.toHaveCSS('fill', 'none')
    await expect(target).toHaveCSS('box-shadow', 'none')
  }
})

test('custom sidebar follows the workspace tint below the title bar', async ({ mainPage }) => {
  const shell = mainPage.locator('.app-shell')
  await shell.evaluate(node => {
    node.classList.replace('selection-default-theme', 'selection-themed')
    node.style.setProperty('--preview-project-surface', 'rgb(200, 220, 240)')
  })
  await expect(mainPage.locator('.project-bar')).toHaveCSS('background-color', 'rgb(200, 220, 240)')
  const rgb = await mainPage.locator('.sidebar').evaluate(node => {
    const ctx = document.createElement('canvas').getContext('2d')!
    ctx.fillStyle = getComputedStyle(node).backgroundColor
    ctx.fillRect(0, 0, 1, 1)
    return Array.from(ctx.getImageData(0, 0, 1, 1).data)
  })
  expect(rgb).toEqual([190, 209, 228, 255])
})
