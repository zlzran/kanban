import { test, expect } from './fixtures'

test('settings remembers its selected tab after a renderer reload', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '设置' }).click()
  await mainPage.getByRole('button', { name: '快捷键' }).click()
  await expect(mainPage.getByRole('button', { name: '快捷键' })).toHaveClass(/active/)
  await expect(mainPage.getByText('应用内快捷键')).toBeVisible()

  await mainPage.reload()

  await expect(mainPage.getByRole('button', { name: '快捷键' })).toHaveClass(/active/)
  await expect(mainPage.getByText('应用内快捷键')).toBeVisible()
})

test('settings orders reminders before system and keeps system last', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '设置', exact: true }).click()
  const tabs = mainPage.getByRole('navigation', { name: '设置分类' }).getByRole('button')
  await expect(tabs).toHaveText(['数据', '显示', '快捷键', '卡片', '提醒', '系统'])
  await tabs.last().click()
  await expect(tabs.last()).toHaveAttribute('aria-pressed', 'true')
})
