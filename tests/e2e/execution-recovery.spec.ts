import { expect, test } from './fixtures'
import type { BoardState } from '../../src/shared/types'

test('failed execution checks retain cards and recover through retry', async ({ mainPage, electronApp }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = mainPage.getByRole('textbox', { name: '项目名称' })
  await projectTitle.fill('执行条件回归')
  await projectTitle.press('Enter')
  // Project inboxes don't allow serial execution. Exercise an ordinary kanban.
  await mainPage.getByRole('button', { name: /添加看板/ }).click()
  await mainPage.getByRole('button', { name: '切换为顺序执行' }).click()
  await expect(mainPage.getByRole('button', { name: '切换为并行执行' })).toBeVisible()
  await mainPage.locator('.add-card').last().click()
  const title = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await title.fill('读取失败也保留此任务')
  await title.press('Enter')
  await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards() as BoardState
    const card = state.boards.flatMap((board) => board.cards).find((card) => card.title === '读取失败也保留此任务')!
    await window.api.patchCard(card.id, { status: 'in_progress', flagged: true, dueAt: new Date(Date.now() + 3_600_000).toISOString() })
    if (state.boards.find(board => board.id === card.boardId)?.executionMode !== 'serial') throw Error('Expected a serial kanban')
  })
  await electronApp.evaluate(({ ipcMain }) => {
    const control = globalThis as typeof globalThis & { executionFailure: boolean; executionCalls: number }
    control.executionFailure = true
    control.executionCalls = 0
    ipcMain.removeHandler('cards:load-execution-contexts')
    ipcMain.handle('cards:load-execution-contexts', () => {
      control.executionCalls++
      if (control.executionFailure) throw new Error('Injected read failure')
      return {}
    })
  })
  await mainPage.getByRole('button', { name: '今天', exact: true }).click()
  const suggestion = mainPage.locator('.now-card').filter({ hasText: '读取失败也保留此任务' })
  await expect(suggestion).toBeVisible()
  await suggestion.getByRole('button', { name: '加入今天' }).click()
  const card = mainPage.locator('.now-today-list > .card-item').filter({ hasText: '读取失败也保留此任务' })
  await expect(card.getByRole('button', { name: '执行条件加载失败，点击重试' })).toBeVisible()
  await expect(card.getByRole('button', { name: '开始推进' })).toBeDisabled()
  await mainPage.screenshot({ path: test.info().outputPath('execution-error.png') })
  await mainPage.setViewportSize({ width: 860, height: 700 })
  await mainPage.evaluate(async () => {
    await window.api.patchDisplaySettings({ language: 'en' })
    await window.api.patchAppSetting('theme_settings', { activeThemeId: 'default' })
  })
  await mainPage.reload()
  await expect(card.getByRole('button', { name: 'Execution check failed. Retry' })).toBeVisible()
  await mainPage.screenshot({ path: test.info().outputPath('execution-error-english-narrow.png') })
  await expect.poll(() => electronApp.evaluate(() => (globalThis as typeof globalThis & { executionCalls: number }).executionCalls)).toBeGreaterThanOrEqual(3)
  await electronApp.evaluate(() => { (globalThis as typeof globalThis & { executionFailure: boolean }).executionFailure = false })
  await card.getByRole('button', { name: 'Execution check failed. Retry' }).click()
  await expect(card.getByRole('button', { name: 'Start focus' })).toBeEnabled()

  // A predecessor changes without changing this card's id/version/timestamp.
  const before = await electronApp.evaluate(() => (globalThis as typeof globalThis & { executionCalls: number }).executionCalls)
  await mainPage.evaluate(() => window.dispatchEvent(new CustomEvent('yishankanban:entities-changed', { detail: [
    { entityType: 'card', entityId: 'unloaded-predecessor', operation: 'patch' }
  ] })))
  await expect.poll(() => electronApp.evaluate(() => (globalThis as typeof globalThis & { executionCalls: number }).executionCalls)).toBeGreaterThan(before)
  await expect(card.getByRole('button', { name: 'Start focus' })).toBeEnabled()
  // This test replaces a main-process IPC handler and deliberately exercises
  // renderer retry timers. Destroy its disposable window after the assertions
  // so the ordinary save-before-close handshake is not asked to settle an
  // intentionally fault-injected runtime.
  await electronApp.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) window.destroy()
  })
})

test('a close timeout prompts instead of silently closing the window', async ({ mainPage, electronApp }) => {
  await electronApp.evaluate(({ ipcMain, dialog, BrowserWindow }) => {
    const control = globalThis as typeof globalThis & { closePrompts: number }
    control.closePrompts = 0
    // Simulate a renderer whose save acknowledgement is still outstanding.
    ipcMain.removeHandler('app:close-flush-complete')
    ipcMain.handle('app:close-flush-complete', () => true)
    dialog.showMessageBox = (async () => {
      control.closePrompts++
      return { response: 0, checkboxChecked: false }
    }) as typeof dialog.showMessageBox
    BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().includes('index.html'))!.close()
  })
  await expect.poll(() => electronApp.evaluate(() => (globalThis as typeof globalThis & { closePrompts: number }).closePrompts), { timeout: 10_000 }).toBe(1)
  expect(mainPage.isClosed()).toBe(false)
  await expect(mainPage.locator('.app-shell')).toBeVisible()
  // Only the disposable test window is destroyed; the real app close path
  // intentionally remains unacknowledged in this fault-injection scenario.
  await electronApp.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) window.destroy()
  })
})
