import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { test, expect, createTestProject } from './fixtures'

test.use({ freeEdition: false })
function button(page: Page, name: string) { return page.getByRole('button', { name, exact: true }) }
async function data(page: Page) {
  await button(page, '设置').click()
  await button(page, '数据').click()
  await button(page, '工作空间').click()
  await expect(button(page, '重命名空间')).toBeEnabled()
}
function info(page: Page) { return page.evaluate(() => window.api.getDatabaseInfo()) }

test('Mac records the creator in both the index and workspace folder on first creation', async ({ mainPage }) => {
  const { deviceCode } = await mainPage.evaluate(() => window.api.getSystemInfo())
  expect(deviceCode).toMatch(/^[A-F0-9]{8}$/)
  await data(mainPage)
  await button(mainPage, '系统').click()
  const about = mainPage.locator('.device-about')
  await expect(about.locator('code')).toHaveText(deviceCode)
  await mainPage.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => { document.body.dataset.copied = text } }
    })
  })
  await about.getByRole('button', { name: '复制', exact: true }).click()
  await expect(mainPage.locator('body')).toHaveAttribute('data-copied', deviceCode)
  const field = about.getByRole('textbox', { name: '设备名称' })
  await expect(field).toHaveValue('Mac')
  await field.fill('办公室')
  await field.press('Enter')
  await expect(about.getByRole('button', { name: '保存' })).toBeDisabled()
  await expect.poll(() => mainPage.evaluate(async () => (await window.api.getSystemInfo()).deviceName)).toBe('办公室')
  for (const name of ['默认空间', '手动新建']) {
    if (name === '手动新建') await mainPage.evaluate(() => window.api.createWorkspace('手动新建'))
    const current = await info(mainPage)
    const row = current.workspaces.find(space => space.id === current.workspaceId)
    const originDevice = (name === '默认空间' ? 'Mac' : '办公室') + ' · ' + deviceCode
    expect(row).toMatchObject({ name, originDevice })
    const metadata = JSON.parse(await readFile(join(current.workspaceDirectory, 'workspace.json'), 'utf8'))
    expect(metadata).toMatchObject({ id: current.workspaceId, name, originDevice, syncId: row?.syncId })
  }
  await mainPage.reload()
  expect(await mainPage.evaluate(() => window.api.getSystemInfo())).toMatchObject({ deviceCode, deviceName: '办公室' })
})

test('workspace name bounds, cancellation, custom location, removal and reopening in place', async ({ mainPage: p, userDataPath, electronApp }) => {
  await data(p)
  const before = await info(p)
  const input = p.getByPlaceholder('输入空间名称')
  await expect(button(p, '移除空间')).toBeDisabled()
  await button(p, '重命名空间').click()
  await input.fill('    ')
  await expect(button(p, '保存名称')).toBeDisabled()
  await input.fill('界'.repeat(65))
  await expect(input).toHaveValue('界'.repeat(60))
  await button(p, '取消').click()
  expect((await info(p)).workspaceName).toBe(before.workspaceName)
  await button(p, '重命名空间').click()
  await input.fill('  工作区 A 🎯  ')
  await input.press('Enter')
  await expect(input).toBeHidden()
  expect((await info(p)).workspaceName).toBe('工作区 A 🎯')
  await electronApp.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, userDataPath)
  await button(p, '新建空间').click()
  await button(p, '更换').click()
  await expect(p.locator('.workspace-create-popover')).toContainText(userDataPath)
  await input.fill('空间 B')
  await button(p, '创建').click()
  await expect(input).toBeHidden()
  await data(p)
  const b = await info(p)
  expect(b.workspaceDirectory.startsWith(userDataPath + '/')).toBe(true)
  expect(b.workspaceId).not.toBe(before.workspaceId)
  await button(p, '移除空间').click()
  await button(p, '取消').click()
  expect((await info(p)).workspaces).toHaveLength(2)
  await button(p, '移除空间').click()
  await button(p, '移除').click()
  await expect.poll(async () => (await info(p)).workspaceId).toBe(before.workspaceId)
  expect((await stat(join(b.workspaceDirectory, 'data.sqlite'))).size).toBeGreaterThan(0)
  await electronApp.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, b.workspaceDirectory)
  await data(p)
  await button(p, '从本地导入').click()
  await expect.poll(async () => (await info(p)).workspaceDirectory).toBe(b.workspaceDirectory)
  expect((await info(p)).workspaces).toHaveLength(2)
})

test('cancel, corrupt ZIP, delayed export and real backup restore', async ({ mainPage: p, userDataPath, electronApp }) => {
  await createTestProject(p)
  await data(p)
  const before = await info(p)
  const file = join(userDataPath, '工作空间测试.zip')
  await writeFile(file, 'broken')
  await electronApp.evaluate(({ dialog }) => {
    dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] })
    dialog.showSaveDialog = async () => ({ canceled: true, filePath: '' })
  })
  await button(p, '导出备份').click()
  await expect(button(p, '导出备份')).toBeEnabled()
  await button(p, '从本地导入').click()
  await expect(button(p, '从本地导入')).toBeEnabled()
  expect(await info(p)).toMatchObject({ workspaceId: before.workspaceId })
  await electronApp.evaluate(({ dialog }, filePath) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] })
    dialog.showSaveDialog = async () => {
      await new Promise(resolve => setTimeout(resolve, 1200))
      return { canceled: false, filePath }
    }
  }, file)
  await button(p, '从本地导入').click()
  await expect(p.locator('.database-error')).toBeVisible()
  await expect(p.locator('.database-error')).not.toContainText(/Error:|sqlite|\.zip|\/Users\//i)
  expect((await info(p)).workspaceId).toBe(before.workspaceId)
  await button(p, '导出备份').click()
  await expect(button(p, '正在导出…')).toBeDisabled()
  for (const name of ['从本地导入','新建空间','重命名空间']) await expect(button(p, name)).toBeDisabled()
  await expect(button(p, '导出备份')).toBeEnabled()
  expect((await stat(file)).size).toBeGreaterThan(100)
  await button(p, '从本地导入').click()
  await expect.poll(async () => (await info(p)).workspaceId).not.toBe(before.workspaceId)
  await expect.poll(() => p.evaluate(async () => (await window.api.loadBoards()).projects.map(x => x.title))).toContain('测试项目')
  expect((await stat(join(before.workspaceDirectory, 'data.sqlite'))).size).toBeGreaterThan(0)
})

test('archive restore, trash cancel and irreversible project removal', async ({ mainPage: p }) => {
  await createTestProject(p)
  const id = await p.evaluate(async () => (await window.api.loadBoards()).projects[0].id)
  await p.evaluate(id => window.api.saveProjectLifecycle(id, new Date().toISOString(), null), id)
  await p.reload()
  await data(p)
  await button(p, '数据管理').click()
  await button(p, '已归档').click()
  const row = p.locator('.data-management-row').filter({ hasText: '测试项目' })
  await row.locator('.data-restore-button').click()
  await button(p, '取消').click()
  await row.locator('.data-restore-button').click()
  await button(p, '确认恢复').click()
  await expect(row).toHaveCount(0)
  await p.evaluate(id => window.api.saveProjectLifecycle(id, null, new Date().toISOString()), id)
  await p.reload()
  await data(p)
  await button(p, '数据管理').click()
  await button(p, '已删除').click()
  await row.locator('.data-delete-button').click()
  await button(p, '取消').click()
  await row.locator('.data-delete-button').click()
  const verify = p.locator('.data-delete-verification input')
  await expect(p.getByText('正在核对受影响的数据…', { exact: false })).toHaveCount(0)
  if (await verify.isVisible()) {
    await verify.fill('错的名字')
    await expect(button(p, '确认彻底删除')).toBeDisabled()
    await verify.fill('测试项目')
  }
  await button(p, '确认彻底删除').click()
  await expect(row).toHaveCount(0)
  await expect.poll(() => p.evaluate(async () => (await window.api.loadDataManagementPage('deleted', 1)).total)).toBe(0)
})

// Only replace the provider boundary. No keys or bucket operations leave the test process.
test('S3 validation, failure, retry, masked credentials and cancelled edits', async ({ mainPage: p, electronApp }) => {
  await electronApp.evaluate(({ ipcMain }) => {
    let attempts = 0
    let connection: unknown = { configured: false, provider: null, location: '' }
    ipcMain.removeHandler('sync:get-connection')
    ipcMain.handle('sync:get-connection', () => connection)
    ipcMain.removeHandler('sync:configure-s3')
    ipcMain.handle('sync:configure-s3', (_, s) => {
      if (++attempts === 1) throw Error('denied ' + s.secretAccessKey)
      connection = { configured: true, provider: 's3', location: 's3://fixture',
        details: { bucket: s.bucket, region: s.region, endpoint: s.endpoint, prefix: s.prefix,
          pathStyle: s.pathStyle, accessKeyIdHint: '***1234', hasSessionToken: true } }
      return connection
    })
  })
  await data(p)
  await button(p, '云端同步').click()
  const connect = button(p, '连接对象存储')
  await expect(connect).toBeDisabled()
  await p.getByLabel('服务地址（AWS 可留空）').fill('http://127.0.0.1:1')
  await p.getByLabel('存储桶', { exact: true }).fill('fixture')
  await p.getByLabel('Access Key ID').fill('test-access-1234')
  const secret = p.getByLabel('Secret Access Key')
  await expect(secret).toHaveAttribute('type', 'password')
  await secret.fill('')
  await expect(connect).toBeDisabled()
  await secret.fill('fake-secret-value')
  await p.getByLabel('临时会话令牌（可选）').fill('fake-token-value')
  await p.locator('.sync-path-style input').check()
  await connect.click()
  await expect(p.locator('.sync-connection-error')).toContainText('无法连接对象存储')
  await expect(p.locator('body')).not.toContainText('fake-secret-value')
  await connect.click()
  await button(p, '查看').click()
  await expect(p.locator('.sync-connection-details')).toContainText('***1234')
  await expect(p.locator('.sync-connection-details')).not.toContainText(/fake-|test-access/)
  await button(p, '收起').click()
  await p.locator('.sync-inline-actions button').last().click()
  await expect(secret).toHaveValue('')
  await expect(p.getByLabel('临时会话令牌（可选）')).toHaveValue('')
  await expect(button(p, '保存并验证')).toBeDisabled()
  await button(p, '取消').click()
  await expect(p.locator('.sync-folder-location')).toHaveText('s3://fixture')
})

test('cloud toggle failures, ten cycles, import failure, delete cancellation and retry', async ({ mainPage: p, electronApp }) => {
  const original = await info(p)
  await electronApp.evaluate(({ ipcMain }, workspaceId) => {
    let enabled = false, toggles = 0, deletes = 0, lists = 0
    const remote = { workspaceId: 'test-remote', name: '远端测试', updatedAt: new Date().toISOString() }
    const handlers = {
      'sync:get-connection': () => ({ configured: true, provider: 's3', location: 's3://fixture' }),
      'sync:load-workspace-settings': () => [{ workspaceId, remoteWorkspaceId: null, enabled }],
      'sync:set-workspace-enabled': async (_: unknown, id: string, value: boolean) => {
        if (++toggles === 1 || id !== workspaceId || enabled === value) throw Error('offline')
        enabled = value
      },
      'sync:list-remote-workspaces': () => {
        if (++lists === 1) throw Error('offline')
        return deletes >= 2 ? [] : [remote]
      },
      'sync:import-remote-workspace': () => { throw Error('offline') },
      'sync:delete-remote-workspace': (_: unknown, id: string) => {
        if (id !== remote.workspaceId || ++deletes === 1) throw Error('denied')
      }
    }
    for (const [key, handler] of Object.entries(handlers)) {
      ipcMain.removeHandler(key)
      ipcMain.handle(key, handler)
    }
  }, original.workspaceId)
  await data(p)
  const toggle = p.locator('.workspace-sync-toggle input')
  await toggle.click()
  await expect(p.locator('.settings-data-page .sync-connection-error')).toContainText('无法修改')
  await expect(toggle).not.toBeChecked()
  for (let i = 0; i < 20; i++) {
    await toggle.click()
    await expect(toggle).toBeChecked({ checked: i % 2 === 0 })
  }
  const open = button(p, '从云端导入')
  await open.click()
  await expect(p.getByText(/无法读取云端空间/).first()).toBeVisible()
  await p.keyboard.press('Escape')
  await open.click()
  await button(p, '导入').click()
  await expect(p.getByText(/无法下载远端/).first()).toBeVisible()
  const remove = p.locator('.remote-workspace-actions .danger')
  await remove.click()
  const modal = p.locator('.remote-workspace-delete-dialog')
  await modal.getByText('取消').click()
  await expect(modal).toBeHidden()
  if (!await remove.isVisible()) await open.click()
  await remove.click()
  await modal.locator('.danger').click()
  await expect(modal.getByRole('alert')).toContainText('无法删除云端空间')
  await modal.locator('.danger').click()
  await expect(modal).toBeHidden()
  await open.click()
  await expect(p.getByText('云端没有检测到任何工作空间')).toBeVisible()
  expect((await info(p)).workspaceId).toBe(original.workspaceId)
  expect((await stat(join(original.workspaceDirectory, 'data.sqlite'))).size).toBeGreaterThan(0)
})

test('settings search opens scoped pages and bounds recurrence defaults', async ({ mainPage: p }) => {
  await data(p)
  const search = p.getByRole('searchbox', { name: '搜索设置' })
  await search.fill('S3')
  await search.press('Enter')
  await expect(p.locator('.sync-settings-page')).toBeVisible()
  await expect(p.locator('#workspace-select')).toHaveCount(0)
  await p.reload()
  await expect(p.locator('.sync-settings-page')).toBeVisible()
  await search.fill('回收站')
  await p.locator('.settings-results button').click()
  await expect(p.locator('.data-management-tabs .active')).toHaveText('已删除')
  await search.fill('撤销')
  await search.press('Enter')
  await expect(p.locator('#settings-shortcut-undo')).toBeInViewport()
  await search.fill('没有这个选项')
  await expect(p.getByText('没有匹配的设置')).toBeVisible()
  await search.fill('重复任务')
  await search.press('Enter')
  for (const max of ['1440', '744']) {
    const input = p.locator('input[max="' + max + '"]')
    await input.fill('9999')
    await expect(input).toHaveValue(max)
    await input.fill('0')
    await expect(input).toHaveValue('1')
  }
})

test('clearing recurrence numbers does not insert or save a prefix', async ({ mainPage: p }) => {
  await button(p, '设置').click()
  await p.locator('.settings-tabs').getByRole('button', { name: '卡片' }).click()
  const fields = ['100', '59', '1440', '744'].map(max => p.locator('input.settings-number-input[max="' + max + '"]'))
  for (const input of fields) {
    const original = await input.inputValue()
    await input.selectText()
    await input.press('Backspace')
    await expect(input).toHaveValue('')
    await input.blur()
    await expect(input).toHaveValue(original)
    await input.selectText()
    await input.press('Backspace')
    await input.pressSequentially('25', { delay: 50 })
    await expect(input).toHaveValue('25')
    await input.blur()
    await expect(input).toHaveValue('25')
  }
  await expect.poll(() => p.evaluate(async () => {
    const s = (await window.api.loadBoards()).scheduleSettings
    return [s.repeatEarlyCompletionLimit, s.repeatHourlyStartMinute, s.repeatHourlyDurationMinutes, s.repeatLongDurationHours]
  })).toEqual([25, 25, 25, 25])
  await p.reload()
  for (const input of fields) await expect(input).toHaveValue('25')
})

test('settings search locates privacy policy and tips in both languages without buying', async ({ mainPage: p }) => {
  await button(p, '设置').click()
  const search = p.locator('.settings-search')
  for (const [policy, tips] of [['隐私政策', '打赏'], ['Privacy policy', 'Tips']]) {
    await search.fill(policy)
    await p.locator('.settings-results button').filter({ hasText: policy }).click()
    await expect(p.locator('#settings-privacy-policy summary')).toBeInViewport()
    await p.locator('#settings-privacy-policy summary').click()
    await expect(p.locator('#settings-privacy-policy div')).toBeVisible()
    await search.fill(tips)
    await search.press('Enter')
    await expect(p.locator('#settings-tips button').first()).toBeInViewport()
    await expect(p.locator('#settings-tips')).toContainText(tips)
    if (policy === '隐私政策') {
      await p.locator('select.settings-select').filter({ hasText: 'English' }).selectOption('en')
      await expect(search).toHaveAttribute('placeholder', 'Search settings')
    }
  }
})
