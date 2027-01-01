import { expect, test } from './fixtures'

test('slow startup shows the headline before offering reload and keeps diagnostics private', async ({ electronApp, mainPage }) => {
  await electronApp.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('boards:load')
    ipcMain.handle('boards:load', () => new Promise(() => {}))
  })
  await mainPage.reload()
  const screen = mainPage.locator('.loading-content')
  await expect(screen.locator('.loading-headline')).toHaveText(/\S/)
  const headline = await screen.locator('.loading-headline').innerText()
  await expect(screen.getByRole('button')).toHaveCount(0)
  await expect(screen.getByRole('status')).toHaveText('正在打开工作区…')
  await expect(screen.getByRole('button', { name: '重新加载' })).toBeVisible({ timeout: 8000 })
  await expect(screen.locator('.loading-headline')).toHaveText(headline)
  await expect(screen).not.toContainText('诊断版本号')
})
