import { expect, test } from './fixtures'
import { cardFixture } from '../contracts/cardFixture'

test('subcard scrollbar hides after scrolling without changing the text width', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  await mainPage.getByRole('textbox', { name: '重命名项目' }).press('Enter')
  const boardId = await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(board => board.projectId === state.lastProjectId)!.id
  })
  await mainPage.evaluate(cards => window.api.createCards(cards), [
    cardFixture({ id: 'parent', boardId }),
    ...Array.from({ length: 7 }, (_, i) => cardFixture({
      id: 'child-' + i, parentId: 'parent', boardId, title: '子任务 ' + i, sort: i
    }))
  ])
  await mainPage.reload()
  const list = mainPage.locator('.subcards-list.repeat-children-scroll').first()
  await expect(list).toBeVisible()
  const thumb = () => list.evaluate(el => getComputedStyle(el, '::-webkit-scrollbar-thumb').backgroundColor)
  const width = await list.evaluate(el => el.clientWidth)
  await expect.poll(thumb).toBe('rgba(0, 0, 0, 0)')
  await list.evaluate(el => { el.scrollTop = 35 })
  await expect.poll(thumb).not.toBe('rgba(0, 0, 0, 0)')
  expect(await list.evaluate(el => el.clientWidth)).toBe(width)
  await expect.poll(thumb).toBe('rgba(0, 0, 0, 0)')
  expect(await list.evaluate(el => [el.clientWidth, el.scrollTop])).toEqual([width, 35])
})

test('kanban replaces its arrow during a page fetch and clears both at the end', async ({ mainPage, electronApp }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  await mainPage.getByRole('textbox', { name: '重命名项目' }).press('Enter')
  const boardId = await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(board => board.projectId === state.lastProjectId)!.id
  })
  await mainPage.evaluate(cards => window.api.createCards(cards), Array.from({ length: 48 }, (_, i) =>
    cardFixture({ boardId, id: 'page-' + i, title: '卡片 ' + i, sort: i })))
  await electronApp.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as any)._invokeHandlers
    const original = handlers.get('boards:load-card-page')
    const gate = new Promise<void>(resolve => { (globalThis as any).releasePage = resolve })
    handlers.set('boards:load-card-page', async (...args: unknown[]) => {
      if (args[2]) await gate
      return original(...args)
    })
  })
  await mainPage.reload()
  const board = mainPage.locator(`[data-page-focus-id="${boardId}"].board-column`)
  const list = board.locator(':scope > .cards-list')
  const arrow = board.locator('button.board-card-overflow-button')
  const spinner = board.locator('.board-card-overflow-button.loading')
  const scrollEnd = () => list.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(arrow).toBeVisible()
  await scrollEnd()
  await expect(spinner).toBeVisible()
  await expect(arrow).toHaveCount(0)
  expect(await spinner.evaluate(el => getComputedStyle(el, '::after').animationName)).toBe('cards-load-more-spin')
  await electronApp.evaluate(() => (globalThis as any).releasePage())
  await expect(arrow).toBeVisible()
  await expect(spinner).toHaveCount(0)
  await expect.poll(async () => {
    await scrollEnd()
    return list.locator(':scope > .card-item').count()
  }).toBe(48)
  await scrollEnd()
  await expect(board.locator('.board-card-overflow-button')).toHaveCount(0)
})

test('right arrow stops at the last kanban even when the add action is offscreen', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  await mainPage.getByRole('textbox', { name: '重命名项目' }).press('Enter')
  const viewport = mainPage.locator('.boards-viewport')
  const last = viewport.locator('.board-column').last()
  await expect(last).toBeVisible()
  await mainPage.addStyleTag({ content: `
    .boards-viewport { width: 400px !important }
    .boards-row { flex-wrap: nowrap !important; width: max-content !important }
    .boards-row > :is(.board-column, .add-board) { min-width: 500px !important; width: 500px !important }
  ` })
  const arrow = mainPage.locator('.boards-overflow-button.right')
  await expect(arrow).toBeVisible()
  await last.evaluate((column) => column.scrollIntoView({ inline: 'end', behavior: 'instant' }))
  await expect(arrow).toHaveCount(0)
  expect(await viewport.evaluate(el => el.scrollWidth - el.clientWidth - el.scrollLeft)).toBeGreaterThan(400)
  await viewport.evaluate(el => el.scrollLeft = 0)
  await expect(arrow).toBeVisible()
})
