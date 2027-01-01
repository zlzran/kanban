import { cardFixture } from '../contracts/cardFixture'
import { expect, test, createTestProject } from './fixtures'

test('convert scheduled task to directory and undo without losing child cards', async ({ mainPage: page }) => {
  await createTestProject(page)
  const boardId = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(b => b.projectId === state.lastProjectId)!.id
  })
  const dueAt = '2030-01-02T09:00:00.000Z'
  await page.evaluate(cards => window.api.createCards(cards), [
    cardFixture({ id: 'root', boardId, title: '目录转换测试', content: '正文', flagged: true, dueAt }),
    cardFixture({ id: 'child', boardId, title: '保留子任务', parentId: 'root' })
  ])
  await page.reload()
  const root = page.locator('[data-page-focus-id="root"]').first()
  await root.hover()
  await root.getByRole('button', { name: '编辑卡片' }).first().click()
  await page.getByRole('button', { name: '设为目录' }).click()
  await page.getByRole('dialog', { name: '确认作为目录' }).getByRole('button', { name: '转换', exact: true }).click()
  const read = () => page.evaluate(async () => Object.fromEntries(
    (await window.api.loadCardEntities(['root', 'child'])).map(row => [row.id, row])))
  await expect.poll(read).toMatchObject({
    root: { cardType: 'directory', kind: 'task', isDirectory: true, title: '目录转换测试', content: '正文', flagged: false, dueAt: null, startedAt: null },
    child: { parentId: 'root', cardType: 'task' }
  })
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(read).toMatchObject({
    root: { cardType: 'task', isDirectory: false, flagged: true, dueAt }, child: { parentId: 'root' }
  })
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect.poll(read).toMatchObject({ root: { cardType: 'directory', isDirectory: true } })
  await page.reload()
  await expect(root.locator('.card-kind-status.directory').first()).toBeVisible()
  await expect.poll(read).toMatchObject({
    root: { cardType: 'directory', content: '正文' }, child: { parentId: 'root' }
  })
})
