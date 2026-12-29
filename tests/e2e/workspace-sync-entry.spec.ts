import { test, expect } from './fixtures'

test('an unconfigured cloud service keeps the workspace sync entry visible with guidance', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '设置' }).click()
  await expect(mainPage.getByRole('button', { name: '导出备份' })).toBeVisible()
  await expect(mainPage.getByText(/工作[区空]间?快照|创建快照/)).toHaveCount(0)
  expect(await mainPage.evaluate(() => Object.keys(window.api).filter(key => /workspaceSnapshot/i.test(key)))).toEqual([])

  const syncToggle = mainPage.getByRole('checkbox', { name: '开启云同步' })
  await expect(syncToggle).toBeVisible()
  await expect(syncToggle).toBeDisabled()
  await expect(mainPage.locator('#workspace-sync-guidance')).toHaveText('请先在“云端同步”中连接 S3 兼容对象存储')
  await expect(mainPage.getByRole('button', { name: '从云端导入' })).toBeDisabled()
})
