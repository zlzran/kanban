import { expect, test, createTestProject } from './fixtures'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'

test('free edition keeps two workspaces and blocks a third', async ({ mainPage: page }) => {
  await page.evaluate(() => window.api.createWorkspace('第二空间'))
  await expect(page.evaluate(() => window.api.createWorkspace('第三空间'))).rejects.toThrow(/免费版|Upgrade to Pro/)
  expect(await page.evaluate(async () => (await window.api.getDatabaseInfo()).workspaces.length)).toBe(2)
})

test('free edition keeps three projects and unlimited cards', async ({ mainPage: page }) => {
  const addProject = page.getByRole('button', { name: '添加项目' })
  for (let index = 1; index <= 3; index++) {
    await addProject.click()
    const title = page.getByRole('textbox', { name: '项目名称' })
    await title.fill('项目' + index)
    await title.press('Enter')
    await expect.poll(() => page.evaluate(async () => (await window.api.loadWorkspaceSummary()).projectCount)).toBe(index)
  }
  await addProject.click()
  await expect(page.getByText(/最多允许 3 个项目/)).toBeVisible()
  await page.getByRole('button', { name: /添加看板/ }).click()
  await page.getByRole('textbox', { name: '重命名看板' }).press('Enter')
  await page.getByRole('button', { name: '看板管理' }).first().click()
  await page.getByRole('button', { name: '批量添加', exact: true }).click()
  const modal = page.locator('.batch-add-cards-modal')
  await modal.locator('textarea').fill(Array.from({ length: 101 }, (_, i) => '任务' + i).join('\n'))
  await modal.getByRole('button', { name: '批量添加' }).click()
  await expect(modal).toBeHidden()
  await expect.poll(() => page.evaluate(async () => (await window.api.loadWorkspaceSummary()).cardCount)).toBe(101)
  const first = await page.evaluate(async () => (await window.api.loadBoards()).projects[0])
  await expect(page.evaluate(project => window.api.applyWorkspaceMutationBatch({
    cards: { patches: [], creates: [] }, projectCreates: [{ ...project, id: 'batch-fourth' }]
  }), first)).rejects.toThrow(/3|three/)
  await expect(page.evaluate(project => window.api.createProject({ ...project, id: 'fourth' }), first)).rejects.toThrow(/3|three/)
  await page.evaluate(id => window.api.saveProjectLifecycle(id, null, new Date().toISOString()), first.id)
  await page.evaluate(project => window.api.createProject({ ...project, id: 'fourth', title: '第四个' }), first)
  await expect(page.evaluate(id => window.api.restoreEntity('project', id), first.id)).rejects.toThrow(/3|three/)
})

test('free edition blocks new private projects, sync and a fourth active habit', async ({ mainPage: page }) => {
  await expect(page.evaluate(() => window.api.setupProjectPrivacy('test-only', []))).rejects.toThrow(/专业版|requires Pro/)
  await expect(page.evaluate(() => window.api.requestSyncNow())).rejects.toThrow(/专业版|requires Pro/)
  const add = (title: string) => page.evaluate(name => window.api.createHabit({
    title: name, kind: 'boolean', targetValue: 1, unit: '', color: '#4f9688',
    weekdays: [1, 3], monthDays: [], startDate: '2025-01-01'
  }), title)
  const first = await add('A')
  await add('B')
  await add('C')
  await expect(add('D')).rejects.toThrow(/3 个活跃习惯|3 active habits/)
  await page.evaluate(id => window.api.archiveHabit(id), first.id)
  expect((await add('D')).title).toBe('D')
})

test('free edition shares five user kanbans across views, excluding the inbox', async ({ mainPage: page }) => {
  await createTestProject(page)
  const add = page.getByRole('button', { name: /添加看板/ })
  const rename = page.getByRole('textbox', { name: '重命名看板' })
  for (let n = 0; n < 5; n++) {
    await add.click()
    await rename.fill('工作 ' + n)
    await rename.press('Enter')
    await expect(rename).toBeHidden()
  }
  await add.click()
  await expect(page.getByText(/5 个看板/)).toBeVisible()
  await expect(rename).toBeHidden()
})

test('localized purchase and tip options remain separate without a store', async ({ mainPage: page }) => {
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.locator('.settings-tabs').getByRole('button', { name: '系统' }).click()
  await expect(page.getByText(/2 个工作空间 · 每空间 3 个项目/)).toBeVisible()
  if (process.platform === 'win32') {
    await expect(page.getByText(/Windows 测试版暂不支持购买/)).toBeVisible()
    await expect(page.locator('.purchase-settings-row button, #settings-tips')).toHaveCount(0)
    await expect(page.locator('.purchase-settings-row')).not.toContainText('Mac App Store')
  } else await expect(page.getByRole('button', { name: '查看打赏选项' })).toBeDisabled()
  await page.getByText('隐私政策', { exact: true }).click()
  await expect(page.locator('.settings-privacy-policy div')).toContainText('六、你的选择与联系')
  await page.getByText('隐私政策', { exact: true }).click()
  await page.locator('select.settings-select').filter({ hasText: 'English' }).selectOption('en')
  await expect(page.getByText(/2 workspaces · 3 projects per workspace/)).toBeVisible()
  if (process.platform === 'win32') {
    await expect(page.getByText(/unavailable in this Windows preview/)).toBeVisible()
    await expect(page.locator('.purchase-settings-row button, #settings-tips')).toHaveCount(0)
  } else {
    await expect(page.locator('#settings-tips')).not.toContainText('Tips are optional')
    await expect(page.getByRole('button', { name: 'View tip options' })).toBeDisabled()
  }
  await page.getByText('Privacy policy', { exact: true }).click()
  await expect(page.locator('.settings-privacy-policy div')).toContainText('Yishan Kanban Privacy Policy')
})

test('free backup import confirms switching and leaves the original database in place', async ({ mainPage: page, electronApp, userDataPath }) => {
  const before = await page.evaluate(() => window.api.getDatabaseInfo())
  await electronApp.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] })
    dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false })
  }, join(userDataPath, 'backup.zip'))
  expect(await page.evaluate(() => window.api.exportWorkspaceBackup())).toBe(true)
  const second = await page.evaluate(async () => (await window.api.importWorkspace())!.info)
  expect(second.workspaces).toHaveLength(2)
  expect(second.workspaceId).not.toBe(before.workspaceId)
  expect(await page.evaluate(() => window.api.importWorkspace())).toBeNull()
  expect(await page.evaluate(async () => (await window.api.getDatabaseInfo()).workspaceId)).toBe(second.workspaceId)
  await electronApp.evaluate(({ dialog }) => {
    // Choose an independent copy first, then confirm switching at capacity.
    dialog.showMessageBox = async (...args) => ({
      response: ('buttons' in args[0] && args[0].buttons?.length === 3) ? 0 : 1, checkboxChecked: false
    })
  })
  const after = await page.evaluate(async () => (await window.api.importWorkspace())?.info)
  expect(after?.workspaces).toHaveLength(2)
  expect(after?.workspaces.map(item => item.id)).toContain(before.workspaceId)
  expect(after?.workspaceId).not.toBe(second.workspaceId)
  expect((await stat(join(second.workspaceDirectory, 'data.sqlite'))).size).toBeGreaterThan(0)
  expect(after?.workspaceId).not.toBe(before.workspaceId)
  expect((await stat(join(before.workspaceDirectory, 'data.sqlite'))).size).toBeGreaterThan(0)
})
