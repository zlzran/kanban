import { cardFixture } from '../contracts/cardFixture'
import { openProjectView } from './openProjectView'
import { createTestProject, expect, test } from './fixtures'

test('inline titles stay visible while writes wait and failed card edits can be retried', async ({ mainPage: page, electronApp }) => {
  await createTestProject(page)
  const boardId = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(board => board.projectId === state.lastProjectId)!.id
  })
  await page.evaluate(note => window.api.createCards([note]), cardFixture({
    id: 'test-note', boardId, title: '旧笔记', kind: 'note', cardType: 'note', contentMode: 'note'
  }))
  await page.locator('.add-card').click()
  const input = page.getByRole('textbox', { name: '编辑卡片标题' })
  await input.fill('旧标题')
  await input.press('Enter')
  await expect.poll(() => page.evaluate(async () => (await window.api.loadBoards()).boards
    .flatMap(b => b.cards).some(c => c.title === '旧标题'))).toBe(true)
  await electronApp.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    for (const key of ['cards:patch', 'boards:patch', 'projects:patch', 'notes:update-metadata']) {
      const write = handlers.get(key)!
      handlers.set(key, async (...args) => {
        const title = (args[2] as { title?: string }).title
        if (title === '待重试') throw new Error('simulated failure')
        if (title?.startsWith('新')) await new Promise<void>(resolve => Reflect.set(globalThis, 'releaseTitle', resolve))
        return write(...args)
      })
    }
  })
  const verify = async (selector: string, expected: string) => {
    await expect.poll(() => electronApp.evaluate(() => typeof Reflect.get(globalThis, 'releaseTitle'))).toBe('function')
    try {
      expect(await page.locator(selector).first().innerText()).toBe(expected)
    } finally {
      await electronApp.evaluate(() => {
        Reflect.get(globalThis, 'releaseTitle')()
        Reflect.deleteProperty(globalThis, 'releaseTitle')
      })
    }
  }
  const title = '.card-item:not([data-page-focus-id="test-note"]) .card-inline-display.title'
  const edit = async () => {
    await page.locator(title).first().click()
    if (!await input.isVisible()) await page.locator(title).first().click()
  }
  await edit()
  await input.fill('新标题')
  await input.press('Enter')
  await verify(title, '新标题')
  await expect.poll(() => page.evaluate(async () => (await window.api.loadBoards()).boards
    .flatMap(b => b.cards).some(c => c.title === '新标题'))).toBe(true)
  await page.getByRole('button', { name: /添加看板/ }).click()
  const board = page.locator('input.board-title')
  await board.fill('新看板名')
  await board.press('Enter')
  await verify('.board-column:not([data-page-focus-id^="__yishankanban_project_inbox__"]) button.board-title', '新看板名')
  await page.getByRole('button', { name: '项目管理', exact: true }).click()
  await page.getByRole('button', { name: '重命名项目', exact: true }).click()
  const project = page.getByRole('textbox', { name: '重命名项目' })
  await project.fill('新项目名')
  await project.press('Enter')
  await verify('.project-bar .project-tab.active .project-name-text', '新项目名')
  await edit()
  await input.fill('待重试')
  await input.press('Enter')
  await expect(page.getByText('卡片保存失败，请重试', { exact: true })).toBeVisible()
  await expect(page.locator(title).first()).toHaveText('新标题')
  await edit()
  await expect(input).toHaveValue('待重试')
  await input.fill('重试成功')
  await input.press('Enter')
  await expect.poll(() => page.evaluate(async () => (await window.api.loadBoards()).boards
    .flatMap(b => b.cards).some(c => c.title === '重试成功'))).toBe(true)
  await page.reload()
  await openProjectView(page, '笔记视图')
  const note = '[data-notes-note-id="test-note"] .notes-title-select'
  await page.locator(note).click()
  const noteTitle = page.getByRole('textbox', { name: '笔记标题' })
  await noteTitle.fill('新笔记名')
  await noteTitle.press('Enter')
  await verify(note, '新笔记名')
  await expect.poll(() => page.evaluate(async () => (await window.api.loadCardEntities(['test-note']))[0].title)).toBe('新笔记名')
})
