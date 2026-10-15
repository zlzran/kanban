import { test, expect } from './fixtures'

test('starts in an isolated workspace and survives a renderer reload', async ({ mainPage }) => {
  await expect(mainPage.locator('.app-shell')).toBeVisible()
  await expect(mainPage.getByRole('button', { name: '添加项目' })).toBeVisible()

  await mainPage.reload()

  await expect(mainPage.locator('.app-shell')).toBeVisible()
  await expect(mainPage.getByText('Vistask 渲染时出现错误')).toHaveCount(0)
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
