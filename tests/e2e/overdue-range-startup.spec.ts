import { expect, test } from './fixtures'
import { cardFixture } from '../contracts/cardFixture'

test('overdue ignores both missing and previously saved date ranges', async ({ electronApp, mainPage: page }) => {
  await page.evaluate(cards => window.api.createCards(cards), [
    cardFixture({ boardId: '__yishankanban_inbox__', id: 'old-overdue', title: '范围外的过期任务', dueAt: '2020-01-01T00:00:00.000Z' })
  ])
  await electronApp.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, (...args: any[]) => any> })._invokeHandlers
    const load = handlers.get('boards:load')!
    let first = true
    handlers.set('boards:load', async (...args) => {
      const state = await load(...args)
      const settings = { ...state.pageFilterSettings, scheduleTab: 'overdue' }
      if (first) delete settings.overdueRange
      else settings.overdueRange = { from: '2026-01-02', through: '2026-01-31' }
      first = false
      return { ...state, pageFilterSettings: settings }
    })
  })
  for (let i = 0; i < 2; i++) {
    await page.reload()
    await page.locator('.sidebar').getByRole('button', { name: '日历', exact: true }).click()
    await expect(page.locator('.overdue-view').getByText('范围外的过期任务', { exact: true })).toBeVisible()
    await expect(page.locator('.plan-filter-region input[type=date]')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '只显示重要的过期任务' })).toBeVisible()
  }
})
