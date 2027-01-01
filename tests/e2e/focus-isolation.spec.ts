import { test, expect, createTestProject } from './fixtures'
import { cardFixture } from "../contracts/cardFixture"

test('only focus records refresh the global focus total during project edits', async ({ mainPage: page, electronApp }) => {
  await createTestProject(page)
  await electronApp.evaluate(({ ipcMain }) => {
    let reads = 0
    ipcMain.removeHandler('statistics:load-global-focus')
    ipcMain.handle('statistics:load-global-focus', () => ({ totalMinutes: 120 + ++reads, totalPomodoros: 0 }))
  })
  await page.reload()
  const focus = page.locator('button.bottom-bar-global-focus-button')
  await expect(focus).toHaveAttribute('aria-label', /总推进时长 121\.0 分钟/)
  await page.locator('.board-column').first().locator('.add-card').click()
  await expect(page.locator('input.card-inline-input')).toBeFocused()
  await expect(focus).toHaveAttribute('aria-label', /总推进时长 121\.0 分钟/)
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('yishankanban:entities-changed', {
    detail: [{ entityType: 'focus_record', operation: 'upsert', entityId: 'test-focus' }]
  })))
  await expect(focus).toHaveAttribute('aria-label', /总推进时长 122\.0 分钟/)
})

test('waiting cards keep the disabled focus button and explain the blocker on hover', async ({ mainPage: page }) => {
  await createTestProject(page)
  await page.locator('.board-column').first().waitFor()
  const boardId = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(board => board.projectId === state.lastProjectId)!.id
  })
  await page.evaluate(cards => window.api.createCards(cards), [
    cardFixture({ boardId, id: 'future-focus', title: '尚未到开始时间', availableAt: '2099-01-01T09:00' }),
    cardFixture({ boardId, id: 'ready-focus', title: '可推进' })
  ])
  await page.reload()
  const card = page.locator('[data-page-focus-id="future-focus"]')
  await card.hover()
  await expect(card.locator('.waiting-action-badge')).toHaveCount(0)
  const focus = card.locator('.focus-action')
  await expect(focus).toBeDisabled()
  await focus.hover()
  await expect(page.locator('.global-hover-tooltip')).toContainText(/无法开始推进[\s\S]*• .+/)
  await expect(page.locator('[data-page-focus-id="ready-focus"] .focus-action')).toBeEnabled()
})
