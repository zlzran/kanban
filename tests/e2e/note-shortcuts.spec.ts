import { expect, test, createTestProject } from './fixtures'
import { openProjectView } from './openProjectView'
import { cardFixture } from '../contracts/cardFixture'

test('notes shortcuts create notes beside and under directories', async ({ mainPage: page }) => {
  await createTestProject(page)
  const boardId = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(board => board.projectId === state.lastProjectId)!.id
  })
  await page.evaluate(item => window.api.createCards([item]),
    cardFixture({ boardId, id: 'folder', cardType: 'directory', isDirectory: true, title: '目录' }))
  await page.reload()
  await openProjectView(page, '笔记视图')
  const folder = page.locator('[data-notes-note-id="folder"] .notes-title-select')
  const title = page.getByRole('textbox', { name: '编辑标题' })
  await folder.click()
  await page.keyboard.press('ControlOrMeta+E')
  await title.fill('复盘目录')
  await title.press('Enter')
  await expect(folder).toContainText('复盘目录')
  await folder.click()
  await page.keyboard.press('ControlOrMeta+Shift+N')
  await title.fill('子笔记')
  await title.press('Enter')
  const children = () => page.evaluate(async () => (await window.api.loadCardChildren('folder')).cards.map(c => [c.title, c.cardType]))
  await expect.poll(children).toEqual([['子笔记', 'note']])
  await folder.click()
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('.note-block-editor')).toBeVisible()
  await page.keyboard.press('Backspace')
  await expect(page.getByText('确认删除笔记')).toBeVisible()
  await page.getByRole('button', { name: '取消', exact: true }).click()
  await folder.click()
  await page.keyboard.press('ControlOrMeta+N')
  await title.fill('同级笔记')
  await title.press('Enter')
  await expect.poll(() => page.evaluate(async id => (await window.api.loadBoardCardPage(id)).cards
    .filter(c => !c.parentId && c.id !== 'folder').map(c => [c.title, c.cardType]), boardId)).toEqual([['同级笔记', 'note']])
  await page.reload()
  await expect(page.locator('.note-block-editor')).toBeVisible()
  await expect.poll(children).toEqual([['子笔记', 'note']])
})
