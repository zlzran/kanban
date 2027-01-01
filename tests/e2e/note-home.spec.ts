import { expect, test, createTestProject } from './fixtures'
import { openProjectView } from './openProjectView'
import { cardFixture } from '../contracts/cardFixture'
import { projectInboxBoardId } from '../../src/shared/constants/specialIds'
import { homeDocumentId } from '../../src/shared/noteHome'

test('directory and kanban homes save independently without adding outline entries', async ({ mainPage: page, electronApp }) => {
  await createTestProject(page)
  const boardId = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(board => board.projectId === state.lastProjectId)!.id
  })
  await page.evaluate(item => window.api.createCards([item]),
    cardFixture({ boardId, id: 'folder', cardType: 'directory', isDirectory: true, title: '复盘目录' }))
  const home = homeDocumentId('kanban', boardId)
  const dir = homeDocumentId('directory', 'folder')
  await page.reload()
  await openProjectView(page, '笔记视图')
  const folder = page.locator('[data-notes-note-id="folder"] .notes-title-select')
  const board = page.locator('.notes-board-group').filter({ has: folder }).locator('.notes-board-select')
  const editor = (id: string) => page.locator(`[data-note-document="${id}"] .note-block-prosemirror`)
  const body = (id: string) => page.evaluate(async id => (await window.api.loadNoteDocument(id)).plainTextProjection.trim(), id)
  await folder.click()
  await expect(editor(dir)).toHaveCount(1)
  await board.click()
  await expect(editor(home)).toHaveCount(1)
  expect(await page.evaluate(ids => window.api.loadCardEntities(ids), [dir, home])).toEqual([])
  await editor(home).click()
  await page.keyboard.insertText('看板交易体系')
  await folder.click()
  await expect.poll(() => body(home)).toBe('看板交易体系')
  await editor(dir).click()
  await page.keyboard.insertText('目录复盘规范')
  await expect.poll(() => body(dir)).toBe('目录复盘规范')
  await expect(page.locator('.note-home-children')).toHaveJSProperty('open', false)
  await page.locator('.note-home-children summary').click()
  await expect(page.locator('.note-home-children')).toHaveJSProperty('open', true)
  await page.reload()
  await folder.click()
  await expect(editor(dir)).toContainText('目录复盘规范')
  const heading = page.getByRole('textbox', { name: '目录名称' })
  await heading.fill('复盘方法')
  await heading.press('Enter')
  await expect(folder).toContainText('复盘方法')
  await expect(editor(dir)).toContainText('目录复盘规范')
  await board.click()
  await expect(editor(home)).toContainText('看板交易体系')
  await expect(board.locator('small')).toHaveText('0')
  await expect(page.locator('.note-home-children')).toHaveJSProperty('open', false)
  await page.getByRole('button', { name: '隐藏空看板和空目录' }).click()
  await expect(folder).toBeVisible()
  await page.evaluate(async id => {
    const targetId = (await window.api.loadNoteDocument(id)).document.blocks[0].id
    window.dispatchEvent(new CustomEvent('yishankanban:navigate-reference', { detail: { targetType: 'note_block', targetId } }))
  }, dir)
  await expect(editor(dir)).toContainText('目录复盘规范')
  expect(await page.evaluate(async id => (await window.api.loadBoardCardPage(id)).cards.map(c => c.id), boardId)).toEqual(['folder'])
  expect(await page.evaluate(async () => (await window.api.loadCardChildren('folder')).cards)).toEqual([])
  const paragraph = editor(dir).locator(':scope > p').first()
  await paragraph.click({ position: { x: 190, y: 10 } })
  await page.keyboard.press(process.platform === 'win32' ? 'End' : 'Meta+ArrowRight')
  await expect.poll(() => paragraph.evaluate(p => {
    const selection = window.getSelection()
    return selection?.isCollapsed && selection.anchorNode === p.firstChild && selection.anchorOffset === p.textContent?.length
  })).toBe(true)
  await page.keyboard.press('Enter')
  await expect(editor(dir).locator(':scope > p')).toHaveText(['目录复盘规范', ''])
  await page.keyboard.type('[ ] ')
  // Commit the real transaction, but drop its first reply.
  await electronApp.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, (...args: any[]) => any> })._invokeHandlers
    const key = 'notes:save-block-document'
    const original = handlers.get(key)!
    handlers.set(key, async (...args: any[]) => {
      const saved = await original(...args)
      if (args[2]?.createdBoundTasks?.length) {
        handlers.set(key, original)
        throw new Error('simulated lost reply')
      }
      return saved
    })
  })
  await page.keyboard.insertText('主页待办｜详细说明')
  await expect.poll(() => page.evaluate(async () => (await window.api.loadCardChildren('folder')).cards
    .map(card => [card.title, card.content, card.sourceNoteId]))).toEqual([['主页待办', '详细说明', dir]])
  expect(await page.evaluate(id => window.api.loadNoteTaskGroups(id, new Date().toISOString()), boardId)).toEqual([])
  await expect(page.locator('.history-notice').filter({ hasText: '已创建并绑定' })).toBeVisible()
  await board.click()
  await expect(editor(home)).toHaveText('看板交易体系')
  await folder.click()
  await expect(editor(dir).locator('li[data-bound-state="bound"]')).toContainText('主页待办')
  await expect(editor(dir).locator(':scope > p').first()).toHaveText('目录复盘规范')
  expect(await page.evaluate(async () => (await window.api.loadCardChildren('folder')).cards.map(card => card.title))).toEqual(['主页待办'])
  await editor(dir).locator('li[data-bound-state="bound"] .note-task-binding-action').first().dispatchEvent('mousedown', { button: 0 })
  await page.locator('.note-task-binding-menu').getByRole('button', { name: '解除绑定' }).click()
  await expect(editor(dir).locator('li[data-bound-state="bound"]')).toHaveCount(0)
  await board.click()
  await expect(editor(home)).toHaveText('看板交易体系')
  await folder.click()
  await expect(editor(dir)).toContainText('主页待办')
  await expect(editor(dir).locator('li[data-bound-state="bound"]')).toHaveCount(0)
  expect(await page.evaluate(async () => (await window.api.loadCardChildren('folder')).cards.map(card => card.title))).toEqual(['主页待办'])
})

test('failed saves create no tasks and only ordinary notes group their saved tasks', async ({ mainPage: page, electronApp }) => {
  await createTestProject(page)
  const boardId = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(board => board.projectId === state.lastProjectId)!.id
  })
  await page.evaluate(cards => window.api.createCards(cards), [
    cardFixture({ id: 'folder', boardId, title: '复盘目录', cardType: 'directory', isDirectory: true }),
    cardFixture({ id: 'ordinary', boardId, title: '复盘记录', kind: 'note', cardType: 'note', contentMode: 'note' })
  ])
  await page.reload()
  await openProjectView(page, '笔记视图')
  await electronApp.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, (...args: any[]) => any> })._invokeHandlers
    const key = 'notes:save-block-document'
    const save = handlers.get(key)!
    handlers.set(key, (...args: any[]) => {
      if (args[2]?.createdBoundTasks?.length) {
        handlers.set(key, save)
        throw new Error('Simulated failed save')
      }
      return save(...args)
    })
  })
  const folder = page.locator('[data-notes-note-id="folder"] .notes-title-select')
  const board = page.locator('.notes-board-group').filter({ has: folder }).locator('.notes-board-select')
  const icons = [board, folder, page.locator('[data-notes-note-id="ordinary"] .notes-title-select')]
    .map(row => row.locator('.notes-kind-icon svg'))
  for (const icon of icons) await expect(icon).toBeVisible()
  await expect(icons[0].locator('path')).toHaveAttribute('d', /\S+/)
  expect(new Set(await Promise.all(icons.map(icon => icon.innerHTML()))).size).toBe(3)
  const rootTasks = () => page.evaluate(async id => (await window.api.loadBoardCardPage(id)).cards
    .filter(card => card.cardType === 'task').map(card => card.title).sort(), boardId)
  const typeTodo = async (id: string, text: string) => {
    const body = page.locator(`[data-note-document="${id}"] .note-block-prosemirror`)
    await body.click()
    await page.keyboard.type('[ ] ')
    await page.keyboard.insertText(text)
    await expect(body.locator('li')).toContainText(text)
  }
  await board.click()
  await typeTodo(homeDocumentId('kanban', boardId), '看板任务')
  await expect(page.getByText('保存失败', { exact: true })).toBeVisible()
  expect(await rootTasks()).toEqual([])
  await folder.click()
  await expect.poll(rootTasks).toEqual(['看板任务'])
  await typeTodo(homeDocumentId('directory', 'folder'), '目录任务')
  await page.locator('[data-notes-note-id="ordinary"] .notes-title-select').click()
  await typeTodo('ordinary', '普通任务')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('最后任务')
  await expect.poll(rootTasks).toEqual(['普通任务', '最后任务', '看板任务'].sort())
  expect(await page.evaluate(id => window.api.loadNoteTaskGroups(id, new Date().toISOString()), boardId))
    .toMatchObject([{ noteId: 'ordinary', directChildCount: 2 }])
  await page.getByRole('button', { name: '任务视图', exact: true }).click()
  await expect(page.locator('.virtual-note-task-group-card')).toHaveCount(1)
  await expect(page.locator('.virtual-note-task-group-card')).toContainText('普通任务')
  for (const title of ['目录任务', '看板任务', '普通任务']) {
    await expect(page.locator('button.card-inline-display.title').filter({ hasText: title })).toHaveCount(1)
  }
  const group = page.locator('.virtual-note-task-group-card')
  const complete = (title: string) => group.locator('.card-item').filter({ hasText: title }).locator('.status-check').click()
  await complete('普通任务')
  await expect.poll(() => page.evaluate(id => window.api.loadNoteTaskGroups(id, new Date().toISOString()), boardId))
    .toMatchObject([{ noteId: 'ordinary', completedDescendantCount: 1 }])
  await expect(group).toContainText('最后任务')
  await complete('最后任务')
  await expect(group).toHaveCount(0, { timeout: 2000 })
  await expect(page.getByText('看板任务', { exact: true }).first()).toBeVisible()
  await expect.poll(() => page.evaluate(id => window.api.loadNoteTaskGroups(id, new Date().toISOString()), boardId)).toEqual([])
})

test('project inbox home task shows the localized source name', async ({ mainPage: page }) => {
  await createTestProject(page)
  const inbox = projectInboxBoardId(await page.evaluate(async () => (await window.api.loadBoards()).lastProjectId!))
  await openProjectView(page, '笔记视图')
  await page.locator(`[data-notes-board-id="${inbox}"] .notes-board-select`).click()
  const editor = page.locator(`[data-note-document="${homeDocumentId('kanban', inbox)}"] .note-block-prosemirror`)
  await editor.locator('p').first().click()
  await page.keyboard.type('[ ] ')
  await page.keyboard.insertText('可以买')
  await expect(editor.locator('li[data-bound-state="bound"]')).toContainText('可以买')
  await page.getByRole('button', { name: '任务视图', exact: true }).click()
  await page.locator('.note-task-source-action').first().hover()
  const popup = page.locator('.note-task-source-popover')
  await expect(popup).toContainText('收件箱 · 看板主页 > 可以买')
  await expect(popup).not.toContainText(/__yishankanban/i)
})
