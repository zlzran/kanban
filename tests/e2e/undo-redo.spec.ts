import { expect, test } from './fixtures'

test('card edits undo and redo through SQLite and survive reload', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = mainPage.getByRole('textbox', { name: '重命名项目' })
  await projectTitle.fill('撤回测试')
  await projectTitle.press('Enter')

  await mainPage.locator('.add-card').click()
  const titleInput = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await titleInput.fill('原始标题')
  await titleInput.press('Enter')
  await expect(mainPage.locator('.card-item', { hasText: '原始标题' })).toBeVisible()
  // Start the edit scenario with an empty in-memory history so project/card
  // creation cannot be merged with the title mutation under test.
  await mainPage.reload()
  const original = mainPage.locator('.card-item', { hasText: '原始标题' })
  await expect(original).toBeVisible()
  const titleButton = original.locator('.card-inline-display.title')
  await titleButton.click()
  if (!await titleInput.isVisible()) await titleButton.click()
  await titleInput.fill('修改后的标题')
  await titleInput.press('Enter')
  await expect(mainPage.getByText('修改后的标题', { exact: true })).toBeVisible()

  await mainPage.keyboard.press('Meta+Z')
  await expect(mainPage.getByText('原始标题', { exact: true })).toBeVisible()
  await expect(mainPage.getByText('这个操作暂不支持安全撤回，数据未发生变化。')).toHaveCount(0)

  await mainPage.keyboard.press('Meta+Shift+Z')
  await expect(mainPage.getByText('修改后的标题', { exact: true })).toBeVisible()

  await mainPage.reload()
  await expect(mainPage.getByText('修改后的标题', { exact: true })).toBeVisible()
})

test('new cards undo and redo without removing their project', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = mainPage.getByRole('textbox', { name: '重命名项目' })
  await projectTitle.fill('新增卡片撤回测试')
  await projectTitle.press('Enter')
  await mainPage.reload()

  await mainPage.locator('.add-card').click()
  const titleInput = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await titleInput.fill('临时卡片')
  await titleInput.press('Enter')
  await expect(mainPage.getByText('临时卡片', { exact: true })).toBeVisible()

  await mainPage.keyboard.press('Meta+Z')
  await expect(mainPage.getByText('临时卡片', { exact: true })).toHaveCount(0)
  await expect(mainPage.getByRole('button', { name: '新增卡片撤回测试', exact: true })).toBeVisible()

  await mainPage.keyboard.press('Meta+Shift+Z')
  await expect(mainPage.getByText('临时卡片', { exact: true })).toBeVisible()

  await mainPage.reload()
  await expect(mainPage.getByText('临时卡片', { exact: true })).toBeVisible()
})
