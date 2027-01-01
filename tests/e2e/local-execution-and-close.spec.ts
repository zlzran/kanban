import { expect, test } from './fixtures'
import type { BoardState } from '../../src/shared/types'
import { cardFixture } from '../contracts/cardFixture'

async function createProject(page: import('@playwright/test').Page): Promise<void> {
  await page.getByRole('button', { name: '添加项目' }).click()
  const title = page.getByRole('textbox', { name: '项目名称' })
  await title.fill('本地执行与保存回归')
  await title.press('Enter')
}

for (const field of ['title', 'content'] as const) {
  test(`native close submits the focused ordinary card ${field} draft before acknowledging`, async ({ mainPage, electronApp }) => {
    await createProject(mainPage)
    await mainPage.locator('.add-card').click()
    const title = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
    await title.fill('关闭前草稿测试')
    await title.press('Enter')
    const card = mainPage.locator('.card-item').filter({ hasText: '关闭前草稿测试' })
    const id = await card.getAttribute('data-page-focus-id')
    await card.click({ position: { x: 4, y: 4 } })
    await expect(card).not.toHaveClass(/status-done/)
    if (field === 'title') await card.locator('.card-inline-display.title').click()
    else await mainPage.keyboard.press('ControlOrMeta+E')
    const input = field === 'title' ? title : card.locator('textarea.card-inline-input')
    await input.fill('尚未失焦的最后输入')
    await expect(input).toBeFocused()
    await electronApp.evaluate(({ ipcMain, BrowserWindow }) => {
      const state = globalThis as typeof globalThis & { closeSaved?: boolean }
      ipcMain.removeHandler('app:close-flush-complete')
      ipcMain.handle('app:close-flush-complete', (_event, _requestId, saved) => { state.closeSaved = saved; return true })
      BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().includes('index.html'))!.close()
    })
    await expect.poll(() => electronApp.evaluate(() => (globalThis as typeof globalThis & { closeSaved?: boolean }).closeSaved)).toBe(true)
    const stored = await mainPage.evaluate(async (id) => (await window.api.loadCardEntities([id!]))[0], id)
    expect(stored[field]).toBe('尚未失焦的最后输入')
    const closed = mainPage.waitForEvent('close')
    await electronApp.evaluate(({ BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.destroy() })
    await closed
  })
}

for (const surface of ['project', 'inbox'] as const) {
  test(`${surface} classifies a child blocked above its loaded parallel parent`, async ({ mainPage, electronApp }) => {
    await createProject(mainPage)
    if (surface === 'inbox') await mainPage.locator('.nav-button[aria-label="收件箱"]').click()
    // Persist the complete hierarchy, then emulate a bounded page containing
    // only the immediate parent and child. Exact context reads remain real SQLite.
    const initial = await mainPage.evaluate(async () => await window.api.loadBoards() as BoardState)
    const board = initial.boards.find((board) => surface === 'inbox'
      ? board.id === '__yishankanban_inbox__' : board.projectId === initial.lastProjectId)!
    expect(board).toBeTruthy()
    const grandparent = cardFixture({ id: 'reg-grandparent', boardId: board.id, title: '未加载的串行祖先', childMode: 'serial' })
    const predecessor = cardFixture({ id: 'reg-predecessor', boardId: board.id, parentId: grandparent.id, title: '未完成的前序任务', sort: 0 })
    const parent = cardFixture({ id: 'reg-parent', boardId: board.id, parentId: grandparent.id, title: '已加载的并行父卡片', childMode: 'parallel', sort: 1 })
    const child = cardFixture({ id: 'reg-child', boardId: board.id, parentId: parent.id, title: '必须等待的子卡片', sort: 0 })
    await mainPage.evaluate((cards) => window.api.createCards(cards), [grandparent, predecessor, parent, child])
    const partial: BoardState = {
      ...initial,
      boards: initial.boards.map((value) => value.id === board.id ? { ...value, cards: [parent, child] } : { ...value, cards: [] }),
      deferredBoardIds: [], boardPageCursors: {},
      lastView: surface === 'inbox' ? 'inbox' : 'boards'
    }
    await electronApp.evaluate(({ ipcMain }, { partial, boardId, parent, child }) => {
      ipcMain.removeHandler('boards:load')
      ipcMain.handle('boards:load', () => partial)
      // Scope changes also refresh root pages. Keep these reads bounded to the
      // same partial branch instead of accidentally hydrating the predecessor.
      ipcMain.removeHandler('boards:load-card-page')
      ipcMain.handle('boards:load-card-page', (_event, id) => ({
        boardId: id, cards: id === boardId ? [parent, child] : [], rootCount: id === boardId ? 1 : 0, nextCursor: null
      }))
    }, { partial, boardId: board.id, parent, child })
    await mainPage.reload()
    const childRow = mainPage.locator('.card-item[data-page-focus-id="reg-child"]')
    await expect(childRow).toBeVisible()
    await expect(childRow.locator('.status-check')).toHaveClass(/waiting/)
    await expect(mainPage.locator('.card-item[data-page-focus-id="reg-predecessor"]')).toHaveCount(0)
    // Completion of an unloaded predecessor must clear the child's blocker.
    await mainPage.evaluate(() => window.api.patchCard('reg-predecessor', { status: 'done' }))
    await expect(childRow.locator('.status-check')).not.toHaveClass(/waiting/)
    await expect(childRow.locator('.status-check')).toBeEnabled()
  })
}

test('completion feedback keeps a focused title editable until commit', async ({ mainPage }) => {
  await createProject(mainPage)
  await mainPage.locator('.add-card').click()
  const title = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await title.fill('完成后编辑')
  await title.press('Enter')
  const card = mainPage.locator('.card-item').filter({ hasText: '完成后编辑' })
  const id = await card.getAttribute('data-page-focus-id')
  await card.locator('.status-check').click()
  await expect(card).toHaveClass(/status-change-feedback/)
  await card.locator('.card-inline-display.title').click({ timeout: 2000 })
  await title.fill('完成后保留输入')
  // Cross the completion feedback deadline while the input still owns focus.
  await mainPage.waitForTimeout(550)
  await expect(title).toBeFocused()
  await title.press('Enter')
  await expect.poll(async () => mainPage.evaluate(async (id) => {
    const [stored] = await window.api.loadCardEntities([id!])
    return [stored.status, stored.title]
  }, id)).toEqual(['done', '完成后保留输入'])
  await expect(mainPage.locator('.card-item.status-done')).toHaveCount(0)
})
