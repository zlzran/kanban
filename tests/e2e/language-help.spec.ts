import { expect, test } from './fixtures'

test('Mac Help menu and open user guide follow language changes without a restart', async ({ mainPage: page, electronApp }) => {
  test.skip(process.platform !== 'darwin', 'macOS application menu')
  const labels = () => electronApp.evaluate(({ Menu }) => {
    const help = Menu.getApplicationMenu()?.items.find(item => item.role === 'help')
    return [help?.label, ...help?.submenu?.items.map(item => item.label) ?? []]
  })
  const chinese = ['帮助', '使用帮助', '导出诊断报告…']
  await expect.poll(labels).toEqual(chinese)
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.locator('.settings-tabs').getByRole('button', { name: '系统' }).click()
  const language = page.locator('select.settings-select').filter({ hasText: 'English' })
  const opened = electronApp.waitForEvent('window')
  await electronApp.evaluate(({ Menu, BrowserWindow }) => {
    const guide = Menu.getApplicationMenu()!.items.find(item => item.role === 'help')!.submenu!.items[0]
    guide.click(guide, BrowserWindow.getFocusedWindow() ?? undefined, {})
  })
  const guide = await opened
  await expect(guide.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await language.selectOption('en')
  await expect.poll(labels).toEqual(['Help', 'User Guide', 'Export Diagnostic Report…'])
  await expect(guide.locator('html')).toHaveAttribute('lang', 'en')
  await expect(guide.locator('h1')).toContainText('User Guide')
  await language.selectOption('zh-CN')
  await expect.poll(labels).toEqual(chinese)
  await expect(guide.locator('h1')).toContainText('使用帮助')
})
