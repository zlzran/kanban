import { expect, test } from './fixtures'

test.use({ freeEdition: false })

test('workspace totals are complete and refresh when switching workspaces', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = mainPage.getByRole('textbox', { name: '项目名称' })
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

  await mainPage.getByRole('button', { name: '设置', exact: true }).click()
  const totals = mainPage.locator('.workspace-loader .settings-value').filter({ hasText: '个项目' })
  await expect(totals).toContainText(/^1 个项目 ·\s*1 个看板 ·\s*1 张卡片$/)
  await expect(mainPage.locator('.workspace-loader .settings-value')).toHaveCount(1)
  await expect(mainPage.locator('#workspace-select option:checked')).toHaveText('默认空间')
  const workspaceSelect = mainPage.locator('#workspace-select')
  await workspaceSelect.hover()
  const tooltip = mainPage.locator('.global-hover-tooltip')
  const { deviceName, deviceCode } = await mainPage.evaluate(() => window.api.getSystemInfo())
  await expect(tooltip).toContainText(deviceName + ' · ' + deviceCode)
  await expect(tooltip).toContainText(/创建来源.+\s+创建时间\s+\d{4}.*空间编号\s+[a-z0-9]{6}/s)
  const originalWorkspaceId = await workspaceSelect.inputValue()

  await mainPage.getByRole('button', { name: '新建空间' }).click()
  await mainPage.getByPlaceholder('输入空间名称').fill('空白统计空间')
  await mainPage.getByRole('button', { name: '创建', exact: true }).click()
  await expect(workspaceSelect).toBeHidden()
  await mainPage.getByRole('button', { name: '设置', exact: true }).click()
  await expect(totals).toContainText(/^0 个项目 ·\s*0 个看板 ·\s*0 张卡片$/)

  await workspaceSelect.selectOption(originalWorkspaceId)
  await expect(totals).toContainText(/^1 个项目 ·\s*1 个看板 ·\s*1 张卡片$/)

  await mainPage.evaluate(async () => {
    const project = (await window.api.loadBoards()).projects.find(item => item.title === '统计项目')!
    await window.api.setupProjectPrivacy('privacy-test-password', [
      { questionId: 'first_school', answer: 'school' }, { questionId: 'childhood_nickname', answer: 'name' }
    ])
    await window.api.setProjectPrivate(project.id, true)
  })
  await mainPage.reload()
  await mainPage.locator('.app-bottom-bar').hover()
  await mainPage.getByRole('button', { name: '管理隐私空间' }).click()
  await mainPage.getByRole('menuitem', { name: '锁定', exact: true }).click()
  if (!await workspaceSelect.isVisible()) await mainPage.getByRole('button', { name: '设置', exact: true }).click()
  await expect(totals).toContainText(/^0 个项目 ·\s*0 个看板 ·\s*0 张卡片$/)
  await expect(mainPage.locator('.workspace-loader')).not.toContainText('隐私空间')
  await mainPage.locator('.app-bottom-bar').hover()
  await mainPage.getByRole('button', { name: '解锁隐私空间' }).click()
  const password = mainPage.getByPlaceholder('当前密码')
  await password.fill('privacy-test-password')
  await password.press('Enter')
  await expect(totals).toContainText(/^1 个项目 ·\s*1 个看板 ·\s*1 张卡片$/)
})
