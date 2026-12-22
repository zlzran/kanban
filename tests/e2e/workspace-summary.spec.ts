import { expect, test } from './fixtures'

test('workspace totals are complete and refresh when switching workspaces', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = mainPage.getByRole('textbox', { name: '重命名项目' })
  await projectTitle.fill('统计项目')
  await projectTitle.press('Enter')

  await mainPage.getByRole('button', { name: /添加看板/ }).click()
  const boardTitle = mainPage.getByRole('textbox', { name: '重命名看板' })
  await boardTitle.fill('统计看板')
  await boardTitle.press('Enter')
  const board = mainPage.locator('.board-column', { has: mainPage.getByRole('button', { name: '统计看板', exact: true }) })
  await board.locator('.add-card').click()
  const cardTitle = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await cardTitle.fill('统计卡片')
  await cardTitle.press('Enter')

  await mainPage.getByRole('button', { name: '设置' }).click()
  const totals = mainPage.locator('.workspace-loader .settings-value')
  await expect(totals).toContainText(/1 个项目.*1 个看板.*1 张卡片/)
  const workspaceSelect = mainPage.locator('#workspace-select')
  const originalWorkspaceId = await workspaceSelect.inputValue()

  await mainPage.getByRole('button', { name: '新建空间' }).click()
  await mainPage.getByPlaceholder('输入空间名称').fill('空白统计空间')
  await mainPage.getByRole('button', { name: '创建', exact: true }).click()
  await expect(workspaceSelect).toBeHidden()
  await mainPage.getByRole('button', { name: '设置' }).click()
  await expect(totals).toContainText(/0 个项目.*0 个看板.*0 张卡片/)

  await workspaceSelect.selectOption(originalWorkspaceId)
  await expect(totals).toContainText(/1 个项目.*1 个看板.*1 张卡片/)
})
