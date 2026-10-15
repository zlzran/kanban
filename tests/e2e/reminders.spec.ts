import { expect, test } from './fixtures'
import { DatabaseSync } from 'node:sqlite'

test('card reminder presets load in the editor and persist when toggled off', async ({ mainPage }) => {
  test.setTimeout(60_000)
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = mainPage.getByRole('textbox', { name: '重命名项目' })
  await projectTitle.fill('提醒测试')
  await projectTitle.press('Enter')

  await mainPage.locator('.add-card').click()
  const titleInput = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await titleInput.fill('需要提醒的卡片')
  await titleInput.press('Enter')

  const databasePath = await mainPage.evaluate(() => window.api.getDatabaseInfo().then((info) => info.path))
  const database = new DatabaseSync(databasePath)
  const card = database.prepare(`SELECT id FROM cards WHERE title='需要提醒的卡片' LIMIT 1`).get() as { id: string }
  database.prepare(`UPDATE cards SET available_at=?,due_at=? WHERE id=?`).run(
    '2099-01-01T08:00:00.000Z', '2099-01-01T09:00:00.000Z', card.id
  )
  database.close()
  await mainPage.evaluate((cardId) => window.api.saveCardReminderSettings(cardId, [
    { anchor: 'start', offsetMinutes: 10 }
  ]), card.id)

  await mainPage.reload()
  const cardItem = mainPage.locator('.card-item', { hasText: '需要提醒的卡片' })
  await cardItem.hover()
  await cardItem.getByRole('button', { name: '编辑卡片' }).click()
  const editor = mainPage.getByRole('menu', { name: '卡片管理' })
  const preset = editor.getByRole('button', { name: '开始前10分钟' })
  await expect(preset).toHaveAttribute('aria-pressed', 'true')

  await preset.click({ force: true })
  await expect.poll(() => mainPage.evaluate((cardId) => window.api.loadCardReminderSettings(cardId), card.id))
    .toEqual([])
  await expect(preset).toHaveAttribute('aria-pressed', 'false')

  await cardItem.getByRole('button', { name: '编辑卡片' }).click({ force: true })
  await expect(editor).toHaveCount(0)
  await cardItem.hover()
  await cardItem.getByRole('button', { name: '编辑卡片' }).click()
  await expect(mainPage.getByRole('menu', { name: '卡片管理' }).getByRole('button', { name: '开始前10分钟' }))
    .toHaveAttribute('aria-pressed', 'false')
})
