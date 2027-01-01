import { expect, test, createTestProject } from './fixtures'
import { cardFixture } from '../contracts/cardFixture'

test('deleted items continue across pages and reset after switching lifecycle', async ({ mainPage: page }) => {
  await createTestProject(page)
  const boardId = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(board => board.projectId === state.lastProjectId)!.id
  })
  const tasks = Array.from({ length: 245 }, (_, index) => cardFixture({
    id: 'trash-' + String(index).padStart(3, '0'), title: '分页任务 ' + index, boardId, sort: index + 1
  }))
  expect(await page.evaluate(async cards => {
    if (!await window.api.createCards(cards)) return false
    await window.api.applyCardMutationBatch({
      creates: [], patches: cards.map(card => ({ cardId: card.id, patch: { status: 'deleted' } }))
    })
    return (await window.api.loadDataManagementPage('deleted', 1)).total === cards.length
  }, tasks)).toBe(true)
  await page.reload()
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('button', { name: '数据', exact: true }).click()
  await page.getByRole('button', { name: '数据管理', exact: true }).click()
  const tabs = page.locator('.data-management-tabs')
  await tabs.getByRole('button', { name: '已删除' }).click()
  const rows = page.locator('.data-management-row').filter({ hasText: '分页任务' })
  const more = page.locator('.data-management-list .cards-load-more')
  // Scroll the sentinel in one DOM call. It unmounts as soon as the observer fires.
  await expect(rows).toHaveCount(120)
  await more.evaluate(marker => marker.scrollIntoView({ block: 'center' }))
  await expect(rows).toHaveCount(240)
  await more.evaluate(marker => marker.scrollIntoView({ block: 'center' }))
  await expect(rows).toHaveCount(245)
  await expect(more).toHaveCount(0)
  expect(new Set(await rows.allTextContents()).size).toBe(245)
  await tabs.getByRole('button', { name: '已归档' }).click()
  await expect(rows).toHaveCount(0)
  await tabs.getByRole('button', { name: '已删除' }).click()
  await expect(rows.first()).toBeVisible()
})
