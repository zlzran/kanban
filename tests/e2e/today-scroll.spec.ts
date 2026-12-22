import { expect, test } from './fixtures'
import { cardFixture } from '../contracts/cardFixture'

test('Today tasks scroll independently within the full left column', async ({ mainPage }) => {
  await mainPage.setViewportSize({ width: 1050, height: 660 })
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  await mainPage.getByRole('textbox', { name: '重命名项目' }).press('Enter')
  const boardId = await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(board => board.projectId === state.lastProjectId)!.id
  })
  const cards = Array.from({ length: 9 }, (_, i) => cardFixture({
    id: 'today-' + i, boardId, title: '今天的任务'.repeat(i === 2 ? 12 : 1) + i
  }))
  await mainPage.evaluate(async tasks => {
    await window.api.createCards(tasks)
    await window.api.patchPageFilterSettings({
      nowTodayDate: new Date().toLocaleDateString('sv-SE'), nowTodayCardIds: tasks.map(task => task.id)
    })
  }, cards)
  await mainPage.reload()
  await mainPage.locator('.nav-button[aria-label="今天"]').click()
  const list = mainPage.locator('.now-today-list')
  const rows = list.locator(':scope > .card-item')
  await expect(rows).toHaveCount(9)
  const right = mainPage.locator('.now-right')
  const before = await right.boundingBox()
  expect(await list.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)
  await list.evaluate(el => el.scrollTop = el.scrollHeight)
  expect(await list.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
  await rows.last().hover()
  await rows.last().getByRole('button', { name: '移出今天' }).click()
  await expect(rows).toHaveCount(8)
  await expect(list).toHaveCSS('max-height', 'none')
  expect(await right.boundingBox()).toEqual(before)
  expect(await right.evaluate(el => el.scrollTop)).toBe(0)
})
