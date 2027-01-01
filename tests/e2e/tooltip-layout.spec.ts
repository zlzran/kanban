import { openProjectView } from './openProjectView'
import { expect, test, createTestProject } from './fixtures'

test('right-edge toolbar hints stay on one line inside the window', async ({ mainPage }) => {
  await createTestProject(mainPage)

  for (const name of ['视图管理', '项目管理']) {
    await mainPage.getByRole('button', { name, exact: true }).hover()
    const hint = mainPage.getByRole('tooltip', { name, exact: true })
    await expect(hint).toBeVisible()
    const layout = await hint.evaluate(element => {
      const range = document.createRange()
      range.selectNodeContents(element)
      const rect = element.getBoundingClientRect()
      return { lines: range.getClientRects().length, rightGap: window.innerWidth - rect.right }
    })
    expect(layout.lines).toBe(1)
    expect(layout.rightGap).toBeGreaterThanOrEqual(8)
  }
})

test('note outline hint stays above the editor and outside the clipping container', async ({ mainPage: page }) => {
  await createTestProject(page)
  await openProjectView(page, '笔记视图')
  const target = page.getByRole('button', { name: /空看板和空目录/ })
  await target.evaluate(button => {
    const toolbar = button.parentElement!
    toolbar.style.overflow = 'hidden'
    toolbar.style.width = '82px'
  })
  await target.hover()
  const tip = page.getByRole('tooltip')
  await expect(tip).toHaveText((await target.getAttribute('aria-label'))!)
  expect(await tip.evaluate(node => {
    const rect = node.getBoundingClientRect()
    return node.matches(':popover-open') && node.parentElement === document.body &&
      rect.left >= 8 && rect.right <= innerWidth - 8 && rect.bottom <= innerHeight - 8 &&
      node.scrollWidth <= node.clientWidth
  })).toBe(true)
  await page.keyboard.press('Escape')
  await expect(tip).toHaveCount(0)
})

test('sidebar and search menus escape clipped controls and stay clickable', async ({ mainPage: page }) => {
  await page.locator('.sidebar-more-wrap').evaluate(el => { el.style.overflow = 'hidden' })
  await page.getByRole('button', { name: '管理侧边栏' }).click()
  const check = async (selector: string) => {
    const menu = page.locator(selector)
    await expect(menu).toBeVisible()
    await expect.poll(() => menu.evaluate(el => {
      const box = el.getBoundingClientRect()
      return el.matches(':popover-open') && box.left >= 7 && box.top >= 7 &&
        box.bottom <= innerHeight - 7 && box.right <= innerWidth - 7 &&
        el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
    })).toBe(true)
  }
  await check('.sidebar-more-menu')
  await page.getByRole('button', { name: '管理侧边栏' }).click()
  await page.getByRole('button', { name: '搜索', exact: true }).click()
  const control = page.locator('.search-filter-control').first()
  await control.evaluate(el => { el.style.overflow = 'hidden' })
  await control.locator('.search-filter-button').click()
  await check('.search-filter-popover')
  await page.locator('.search-filter-popover input').first().click()
})

test('floating panels flip above low triggers and stay usable while resizing and scrolling', async ({ mainPage: page, electronApp }) => {
  await createTestProject(page)
  const trigger = page.getByRole('button', { name: '项目管理', exact: true })
  const menu = page.locator('.project-info-popover')
  await trigger.evaluate(el => { Object.assign(el.style, {
    position: 'fixed', bottom: '58px', right: '2px', zIndex: '100'
  }) })
  await trigger.click({ timeout: 4000 })
  const check = async () => {
    await expect(menu).toBeVisible()
    await expect.poll(() => menu.evaluate(el => {
      const box = el.getBoundingClientRect()
      const anchor = document.querySelector('.project-info-menu [aria-expanded="true"]')!.getBoundingClientRect()
      return box.left >= 8 && box.right <= innerWidth - 8 && box.top >= 8 && box.bottom <= anchor.top &&
        el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
    })).toBe(true)
  }
  await check()
  await menu.evaluate(el => { el.lastElementChild!.setAttribute('style', 'min-height: 140vh') })
  await check()
  await menu.evaluate(el => { el.scrollTop = 100 })
  await expect.poll(() => menu.evaluate(el => el.scrollTop)).toBe(100)
  const win = await electronApp.browserWindow(page)
  const oldWidth = await page.evaluate(() => innerWidth)
  await win.evaluate(w => w.setContentSize(1000, 650))
  await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(oldWidth)
  await check()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
})
