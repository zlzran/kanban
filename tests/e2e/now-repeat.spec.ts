import { expect, test } from './fixtures'
import { DatabaseSync } from 'node:sqlite'

test('enabling recurrence from a query-backed Today card saves the rule before its instances', async ({ mainPage, electronApp }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = mainPage.getByRole('textbox', { name: '重命名项目' })
  await projectTitle.fill('现在重复测试')
  await projectTitle.press('Enter')

  await mainPage.locator('.add-card').click()
  const titleInput = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await titleInput.fill('从现在开启重复')
  await titleInput.press('Enter')

  const cardId = await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards()
    const card = state.boards.flatMap((kanban) => kanban.cards).find((candidate) => candidate.title === '从现在开启重复')
    if (!card) throw new Error('Test card was not persisted')
    await window.api.patchCard(card.id, {
      flagged: true,
      dueAt: new Date(Date.now() + 60 * 60 * 1000).toISOString()
    }, card.recordVersion)
    return card.id
  })

  await mainPage.getByRole('button', { name: '今天', exact: true }).click()
  const nowCard = mainPage.locator('.now-card', { hasText: '从现在开启重复' })
  await expect(nowCard).toBeVisible()

  // Simulate an update that advances SQLite without refreshing Now's bounded
  // query cache. Structural edits must rebase on this authoritative row.
  const databasePath = await mainPage.evaluate(async () => (await window.api.getDatabaseInfo()).path)
  const database = new DatabaseSync(databasePath)
  database.prepare(`
    UPDATE cards
    SET content = ?, record_version = record_version + 1
    WHERE id = ?
  `).run('并发写入后仍应保留', cardId)
  database.close()

  await nowCard.hover()
  await nowCard.getByRole('button', { name: '更多' }).click()
  const editor = mainPage.getByRole('menu', { name: '卡片管理' })
  const repeat = editor.getByRole('checkbox', { name: '重复' })
  await expect(repeat).not.toBeChecked()
  await repeat.click()
  await expect(repeat).toBeChecked()

  await expect.poll(() => mainPage.evaluate(async (id) => {
    const [card] = await window.api.loadCardEntities([id])
    return card ? { repeatEnabled: card.repeatEnabled, cardType: card.cardType, content: card.content } : null
  }, cardId)).toEqual({
    repeatEnabled: true,
    cardType: 'recurrence_rule',
    content: '并发写入后仍应保留'
  })
  await expect(mainPage.getByText('卡片保存失败，请重试', { exact: true })).toHaveCount(0)

  const generatedCount = await mainPage.evaluate(async (id) => {
    const context = await window.api.loadCardContext(id)
    return context?.board.cards.filter((card) => card.generatedByRuleId === id).length || 0
  }, cardId)
  expect(generatedCount).toBeGreaterThan(0)
  // This regression intentionally mutates the live SQLite file from a second
  // connection to simulate an unseen concurrent writer. Dispose the isolated
  // window directly after verification instead of invoking the normal draft
  // flush handshake against that artificial version skew.
  await electronApp.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) window.destroy()
  })
})
