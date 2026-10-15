import { test, expect } from './fixtures'

test('status view keeps every status in one horizontally scrollable row', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const titleInput = mainPage.getByRole('textbox', { name: '重命名项目' })
  await titleInput.fill('状态视图布局测试')
  await titleInput.press('Enter')

  await mainPage.getByRole('button', { name: '状态视图', exact: true }).click()
  const stage = mainPage.locator('.status-view-stage')
  const row = stage.locator('.status-view-row')
  await expect(stage).toBeVisible()
  await expect(row.locator(':scope > .board-column')).toHaveCount(5)

  const layout = await stage.evaluate((element) => {
    const viewport = element.querySelector<HTMLElement>('.boards-viewport')!
    const row = element.querySelector<HTMLElement>('.status-view-row')!
    const boardTops = [...row.querySelectorAll<HTMLElement>(':scope > .board-column')]
      .map((board) => Math.round(board.getBoundingClientRect().top))
    return {
      flexWrap: getComputedStyle(row).flexWrap,
      distinctBoardTops: new Set(boardTops).size,
      horizontalOverflow: viewport.scrollWidth > viewport.clientWidth
    }
  })
  expect(layout.flexWrap).toBe('nowrap')
  expect(layout.distinctBoardTops).toBe(1)
  expect(layout.horizontalOverflow).toBe(true)
})
