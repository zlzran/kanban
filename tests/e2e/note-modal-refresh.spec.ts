import { expect, test } from './fixtures'
import { cardFixture } from '../contracts/cardFixture'

test('opening a recent note suspends Today queries and reopens the latest saved document', async ({ mainPage, electronApp }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  await mainPage.getByRole('textbox', { name: '重命名项目' }).press('Enter')
  const boardId = await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find((board) => board.projectId === state.lastProjectId)!.id
  })
  await mainPage.evaluate((note) => window.api.createCards([note]), cardFixture({
    id: 'modal-refresh-note', boardId, title: '弹窗编辑回归', kind: 'note', cardType: 'note', contentMode: 'note',
    updatedAt: new Date().toISOString()
  }))
  await mainPage.locator('.nav-button[aria-label="今天"]').click()
  await mainPage.locator('.now-recent-note').filter({ hasText: '弹窗编辑回归' }).click()
  // Recent notes navigate to the owning project and its Notes view.
  await expect(mainPage.locator('.notes-title-row.active')).toContainText('弹窗编辑回归')
  const editor = mainPage.locator('.note-editor-host .note-block-prosemirror')
  await expect(editor).toBeVisible({ timeout: 20_000 })
  await editor.click()
  await expect(editor).toBeFocused()
  // Count the real handler calls without replacing the database implementation.
  await electronApp.evaluate(({ ipcMain }) => {
    const ipc = ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, (...args: any[]) => any> }
    const channel = [...ipc._invokeHandlers.keys()].find((key) => key.includes('now') && key.includes('card'))!
    if (!channel) throw new Error('Now query handler missing')
    const original = ipc._invokeHandlers.get(channel)!
    ;(globalThis as any).noteModalNowQueries = 0
    ipc._invokeHandlers.set(channel, (...args: any[]) => {
      ;(globalThis as any).noteModalNowQueries++
      return original(...args)
    })
  })
  await editor.fill('弹窗输入保留第一段')
  await mainPage.evaluate(() => {
    for (let index = 0; index < 5; index++) {
      window.dispatchEvent(new CustomEvent('yishankanban:entities-changed', { detail: [] }))
    }
  })
  await expect.poll(() => mainPage.evaluate(async () =>
    JSON.stringify((await window.api.loadNoteDocument('modal-refresh-note')).document)
  )).toContain('弹窗输入保留第一段')
  expect(await electronApp.evaluate(() => (globalThis as any).noteModalNowQueries)).toBe(0)
  await mainPage.locator('.nav-button[aria-label="今天"]').click()
  await expect(editor).toBeHidden()
  await expect.poll(() => electronApp.evaluate(() => (globalThis as any).noteModalNowQueries)).toBeGreaterThan(0)
  await mainPage.locator('.now-recent-note').filter({ hasText: '弹窗编辑回归' }).click()
  await expect(editor).toContainText('弹窗输入保留第一段')
  await editor.click()
  await expect(editor).toBeFocused()
  await expect(mainPage.locator('.notes-title-row.active')).toContainText('弹窗编辑回归')
  await editor.fill('第二次编辑也必须保存')
  await expect.poll(() => mainPage.evaluate(async () =>
    JSON.stringify((await window.api.loadNoteDocument('modal-refresh-note')).document)
  )).toContain('第二次编辑也必须保存')
})

test('editing an inbox note focuses the end of the saved document on reopen', async ({mainPage}) => {
  await mainPage.locator('.nav-button[aria-label="收件箱"]').click()
  const boardId = '__yishankanban_inbox__'
  await mainPage.evaluate(card => window.api.createCards([card]), cardFixture({
    id:'modal-note', boardId, title:'弹窗笔记', kind:'note', cardType:'note', contentMode:'note'
  }))
  await mainPage.reload()
  const card = mainPage.locator('.card-item.note-card').filter({hasText:'弹窗笔记'})
  const editor = mainPage.locator('.note-card-edit-modal .note-block-prosemirror')
  const open = async () => {
    await expect(card).toBeVisible()
    await card.click({position:{x:8,y:8}})
    await mainPage.keyboard.press('Meta+E')
    await expect(editor).toBeFocused()
  }
  await open()
  await editor.fill('弹窗输入保留第一段')
  await mainPage.keyboard.press('Escape')
  await expect(editor).toHaveCount(0)
  await open()
  await expect(editor).toContainText('弹窗输入保留第一段')
  await expect.poll(() => editor.evaluate(element => {
    const selection = element.ownerDocument.getSelection()
    return selection?.isCollapsed === true && selection.anchorNode?.textContent === '弹窗输入保留第一段'
      && selection.anchorOffset === '弹窗输入保留第一段'.length
  })).toBe(true)
})
