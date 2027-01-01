import { test, expect } from '../fixtures'
import { join } from 'node:path'
import { writeFile, readFile } from 'node:fs/promises'
test('Finder, cancel custom path, Escape and unavailable export location', async ({mainPage:p, electronApp, userDataPath}) => {
  const original = await p.evaluate(() => window.api.getDatabaseInfo())
  const blocked = join(userDataPath, 'not-a-directory')
  await writeFile(blocked, 'keep')
  await electronApp.evaluate(({ dialog, shell }, filePath) => {
    shell.showItemInFolder = path => { process.env.TEST_REVEALED_PATH = path }
    dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] })
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, join(blocked, 'export.zip'))
  const click = (name: string) => p.getByRole('button', {name,exact:true}).click()
  await click('设置')
  await click('在 Finder 中显示')
  await expect.poll(() => electronApp.evaluate(() => process.env.TEST_REVEALED_PATH)).toBe(original.workspaceDirectory)
  await click('新建空间')
  await click('更换')
  await expect(p.locator('.workspace-create-location')).toContainText(original.defaultWorkspaceDirectory)
  await p.getByPlaceholder('输入空间名称').press('Escape')
  await expect(p.locator('.workspace-create-location')).toHaveCount(0)
  await click('导出备份')
  await expect(p.getByRole('button',{name:'导出备份'})).toBeEnabled()
  expect(await readFile(blocked,'utf8')).toBe('keep')
  expect((await p.evaluate(() => window.api.getDatabaseInfo())).workspaceId).toBe(original.workspaceId)
  await expect(p.getByText(/无法导出工作空间备份/)).toBeVisible({timeout:3000})
})
test.use({freeEdition:false})
