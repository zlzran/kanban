import { expect, test, createTestProject } from './fixtures'

test('project card actions receive the first pointer event without a draggable cursor', async ({ mainPage: page }) => {
  await createTestProject(page)
  await page.locator('.add-card').first().click()
  const title = page.getByRole('textbox', { name: '编辑卡片标题' })
  await title.fill('Hover target')
  await title.press('Enter')

  const addProject = page.locator('button.project-add-inline')
  const tooltip = page.locator('.global-hover-tooltip')
  await addProject.hover()
  await expect(tooltip).toHaveText('添加项目')
  const action = page.locator('.card-item .child-action-button').first()
  await expect(action).toHaveCSS('opacity', '0')
  const rect = await action.boundingBox()
  if (!rect) throw new Error('Missing card action')
  for (let attempt = 0; attempt < 3; attempt++) {
    await addProject.hover()
    // Waiting for :hover styles would miss the initial hit on the draggable parent.
    await page.evaluate(() => {
      document.addEventListener('pointermove', event => {
        const target = event.target as Element
        document.body.dataset.hoverMs = String(performance.now() - event.timeStamp)
        document.body.dataset.firstActionCursor = target.closest('.child-action-button')
          ? getComputedStyle(target).cursor : 'miss'
      }, { capture: true, once: true })
    })
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2)
    await expect(page.locator('body')).toHaveAttribute('data-first-action-cursor', 'pointer')
    const hoverMs = Number(await page.locator('body').getAttribute('data-hover-ms'))
    expect(Number.isFinite(hoverMs)).toBe(true)
    console.log('PERF mac.hover ms=' + hoverMs.toFixed(1))
    await expect(tooltip).toHaveCount(0)
    await expect(action).toHaveCSS('opacity', '1')
    await page.evaluate(() => { delete document.body.dataset.firstActionCursor })
  }
  await addProject.hover()
  await expect(action).toHaveCSS('opacity', '0')
})
