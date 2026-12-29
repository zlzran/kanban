import { expect, test, createTestProject } from './fixtures'
import { cardFixture } from '../contracts/cardFixture'

test('opening a recent note suspends Today queries and reopens the latest saved document', async ({ mainPage, electronApp }) => {
  await createTestProject(mainPage)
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
  const heading = mainPage.getByRole('textbox', { name: '笔记标题' })
  await heading.focus()
  await heading.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await expect(heading).toBeFocused()
  await heading.press('Enter')
  await expect(editor).toBeFocused()
  await expect(editor.locator(':scope > p')).toHaveText(['', '弹窗输入保留第一段'])
  await mainPage.keyboard.insertText('新首行')
  await expect(editor.locator(':scope > p')).toHaveText(['新首行', '弹窗输入保留第一段'])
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
    await card.click({ position: { x: 100, y: 12 } })
    await mainPage.keyboard.press('Meta+E')
    await expect(editor).toBeFocused()
  }
  await open()
  await mainPage.getByRole('textbox', { name: '笔记标题' }).press('Enter')
  await expect(editor).toBeFocused()
  await expect(editor.locator(':scope > p')).toHaveCount(1)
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
  const originalId = await editor.locator(':scope > p').first().getAttribute('data-id')
  await mainPage.getByRole('textbox', { name: '笔记标题' }).press('Enter')
  await expect(editor).toBeFocused()
  await mainPage.keyboard.insertText('顶部输入')
  await expect(editor.locator(':scope > p')).toHaveText(['顶部输入', '弹窗输入保留第一段'])
  await mainPage.keyboard.press('Escape')
  await expect(editor).toHaveCount(0)
  await open()
  await expect(editor.locator(':scope > p')).toHaveText(['顶部输入', '弹窗输入保留第一段'])
  await expect(editor.locator(':scope > p').nth(1)).toHaveAttribute('data-id', originalId!)
})

test('opening an untitled note is read-only and failed title saves keep the modal draft for retry', async ({ mainPage: page, electronApp }) => {
  await page.locator('.nav-button[aria-label="收件箱"]').click()
  await page.evaluate(card => window.api.createCards([card]), cardFixture({
    id: 'title-draft', boardId: '__yishankanban_inbox__', title: '未命名', titleAutoGenerated: true,
    kind: 'note', cardType: 'note', contentMode: 'note'
  }))
  await page.reload()
  const read = () => page.evaluate(async () => (await window.api.loadCardEntities(['title-draft']))[0])
  const before = await read()
  const modal = page.locator('.note-card-edit-modal')
  const title = modal.getByRole('textbox', { name: '笔记标题' })
  const open = async () => {
    await page.locator('.card-item.note-card').click({ position: { x: 100, y: 12 } })
    await page.keyboard.press('Meta+E')
    await expect(modal.locator('.note-block-prosemirror')).toBeFocused()
  }
  await open()
  await page.keyboard.press('Escape')
  await expect(modal).toHaveCount(0)
  expect(await read()).toEqual(before)
  await open()
  await electronApp.evaluate(({ ipcMain }) => {
    const channel = 'notes:update-metadata'
    const handlers = (ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, (...args: any[]) => any> })._invokeHandlers
    const original = handlers.get(channel)!
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, () => {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, original)
      throw new Error('Injected note rename failure')
    })
  })
  await title.fill('失败后保留的标题')
  await title.press('Escape')
  await expect(modal.getByRole('alert')).toBeVisible()
  await expect(title).toHaveValue('失败后保留的标题')
  expect((await read()).title).toBe('未命名')
  await title.press('Escape')
  await expect(modal).toHaveCount(0)
  expect((await read()).title).toBe('失败后保留的标题')
})
