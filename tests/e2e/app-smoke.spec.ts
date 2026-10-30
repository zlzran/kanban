import { test, expect } from './fixtures'

test('macOS runtime exposes the product name instead of Electron', async ({ electronApp }) => {
  const identity = await electronApp.evaluate(({ app }) => ({ name: app.getName(), processTitle: process.title }))
  expect(identity).toEqual({ name: '移山看板', processTitle: '移山看板' })
})

test('starts in an isolated workspace and survives a renderer reload', async ({ mainPage }) => {
  await expect(mainPage.locator('.app-shell')).toBeVisible()
  await expect(mainPage.getByRole('button', { name: '添加项目' })).toBeVisible()

  await mainPage.reload()

  await expect(mainPage.locator('.app-shell')).toBeVisible()
  await expect(mainPage.getByText('移山看板渲染时出现错误')).toHaveCount(0)
})

test('new project title is immediately visible and persists after reload', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const titleInput = mainPage.getByRole('textbox', { name: '重命名项目' })
  await expect(titleInput).toBeFocused()
  await titleInput.fill('端到端测试项目')
  await titleInput.press('Enter')

  const projectTab = mainPage.locator('.project-tab', { hasText: '端到端测试项目' })
  await expect(projectTab).toBeVisible()
  await expect(projectTab).toHaveJSProperty('tagName', 'BUTTON')
  expect(await projectTab.evaluate((element) => (
    element.getAttribute('title') || (element as HTMLElement).dataset.hoverTooltipTitle || ''
  ))).toContain('1')
  await mainPage.reload()
  await expect(mainPage.locator('.project-tab', { hasText: '端到端测试项目' })).toBeVisible()
})

test('kanban execution mode icon switches directly between parallel and sequential', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  await mainPage.getByRole('textbox', { name: '重命名项目' }).press('Enter')
  await mainPage.getByRole('button', { name: /添加看板/ }).click()

  const mode = mainPage.getByRole('button', { name: '切换为顺序执行' })
  await expect(mode).toBeVisible()
  await mode.click()
  await expect(mainPage.getByRole('button', { name: '切换为并行执行' })).toBeVisible()
  await mainPage.getByRole('button', { name: '切换为并行执行' }).click()
  await expect(mainPage.getByRole('button', { name: '切换为顺序执行' })).toBeVisible()
})

test('calendar-created card remains after a renderer reload', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '计划' }).click()
  await mainPage.getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '今天' }).click()
  const slot = mainPage.locator('.calendar-grid-add-slots button').first()
  await expect(slot).toBeVisible()
  await slot.click()
  const dialog = mainPage.getByRole('dialog', { name: '添加日历卡片' })
  await dialog.getByPlaceholder('输入卡片标题').fill('日历持久化回归测试')
  await dialog.getByRole('button', { name: '确认添加' }).click()
  await expect(mainPage.getByText('日历持久化回归测试')).toBeVisible()

  await mainPage.reload()
  await mainPage.getByRole('button', { name: '计划' }).click()
  await mainPage.getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '今天' }).click()
  await expect(mainPage.getByText('日历持久化回归测试')).toBeVisible()
})

test('project-filtered calendar creation waits for and persists to the project inbox', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const titleInput = mainPage.getByRole('textbox', { name: '重命名项目' })
  await titleInput.fill('日历目标项目')
  await titleInput.press('Enter')
  await mainPage.reload()
  await expect(mainPage.locator('.project-tab', { hasText: '日历目标项目' })).toBeVisible()

  await mainPage.getByRole('button', { name: '计划' }).click()
  await mainPage.getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '今天' }).click()
  await mainPage.getByRole('button', { name: '项目筛选' }).click()
  await mainPage.getByLabel('日历目标项目').check()

  await mainPage.locator('.calendar-grid-add-slots button').first().click()
  const dialog = mainPage.getByRole('dialog', { name: '添加日历卡片' })
  await dialog.getByPlaceholder('输入卡片标题').fill('项目日历持久化回归测试')
  const submit = dialog.getByRole('button', { name: '确认添加' })
  await expect(submit).toBeEnabled()
  await submit.click()
  await expect(mainPage.getByText('项目日历持久化回归测试')).toBeVisible()

  await mainPage.reload()
  await mainPage.getByRole('button', { name: '计划' }).click()
  await mainPage.getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '今天' }).click()
  await expect(mainPage.getByText('项目日历持久化回归测试')).toBeVisible()
})
