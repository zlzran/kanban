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
