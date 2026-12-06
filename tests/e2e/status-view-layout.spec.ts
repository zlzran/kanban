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

test('completing an in-progress card persists and moves it to Completed', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = mainPage.getByRole('textbox', { name: '重命名项目' })
  await projectTitle.fill('状态视图完成测试')
  await projectTitle.press('Enter')

  await mainPage.locator('.add-card').click()
  const cardTitle = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await cardTitle.fill('需要完成的进行中任务')
  await cardTitle.press('Enter')
  const taskCard = mainPage.locator('.card-item', { has: mainPage.getByText('需要完成的进行中任务', { exact: true }) })
  await expect(taskCard).toHaveClass(/status-in_progress/)

  await mainPage.getByRole('button', { name: '状态视图', exact: true }).click()
  const inProgressColumn = mainPage.locator('.board-column', { has: mainPage.getByText('进行中', { exact: true }) })
  const statusCard = inProgressColumn.locator('.card-item', { has: mainPage.getByText('需要完成的进行中任务', { exact: true }) })
  await expect(statusCard).toBeVisible()
  await statusCard.locator('.status-check').click()
  await expect(statusCard).toHaveClass(/status-done/)

  const completedColumn = mainPage.locator('.board-column', { has: mainPage.getByText('已完成', { exact: true }) })
  await expect(completedColumn.locator('.card-item', { has: mainPage.getByText('需要完成的进行中任务', { exact: true }) })).toBeVisible()
  await expect.poll(async () => mainPage.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.flatMap((board) => board.cards).find((card) => card.title === '需要完成的进行中任务')?.status
  })).toBe('done')
})
