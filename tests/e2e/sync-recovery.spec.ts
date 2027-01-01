import { auxiliaryShortcut, expect, test } from './fixtures'

test.use({ freeEdition: false })

test('sync button reports both failures, coalesces input and clears the error on recovery', async ({ mainPage, electronApp }) => {
  const id = await mainPage.evaluate(async () => (await window.api.getDatabaseInfo()).workspaceId)
  expect(id).toBeTruthy()
  // Only replace the transport boundary in this disposable Electron process.
  await electronApp.evaluate(({ ipcMain }, workspaceId) => {
    const probe = { calls: 0, pending: null as null | ((ok: boolean) => void) }
    Object.assign(globalThis, { syncProbe: probe })
    for (const name of ['sync:get-connection', 'sync:load-workspace-settings', 'sync:run-now']) ipcMain.removeHandler(name)
    ipcMain.handle('sync:get-connection', () => ({ configured: true }))
    ipcMain.handle('sync:load-workspace-settings', () => [{ workspaceId, enabled: true }])
    ipcMain.handle('sync:run-now', () => {
      probe.calls++
      return new Promise<boolean>(resolve => { probe.pending = resolve })
    })
  }, id)
  const button = mainPage.locator('.bottom-bar-sync-button')
  const alert = mainPage.getByRole('alertdialog', { name: '同步失败' })
  const origin = await button.boundingBox()
  expect(origin).not.toBeNull()
  const calls = () => electronApp.evaluate(() => Reflect.get(globalThis, 'syncProbe').calls)
  for (const [index, ok] of [true, false, false, true].entries()) {
    await button.click()
    await expect(button).toBeDisabled()
    await expect(button).toHaveAccessibleName(/正在同步当前空间/)
    await expect.poll(calls).toBe(index + 1)
    await mainPage.keyboard.press(auxiliaryShortcut('S'))
    await electronApp.evaluate((_, result) => {
      const probe = Reflect.get(globalThis, 'syncProbe')
      const finish = probe.pending
      probe.pending = null
      finish(result)
    }, ok)
    if (!ok) {
      await expect(alert).toBeVisible()
      await expect(alert).toContainText('请检查网络和云端连接后重试')
      await alert.getByRole('button', { name: '知道了' }).click()
      await expect(button).toHaveAccessibleName(/同步失败，点击重试/)
      await expect(button).toHaveClass(/failed/)
    } else {
      await expect(button).toHaveAccessibleName(/当前空间同步成功/)
      await expect(button).toHaveClass(/success/)
      await expect(button).not.toHaveClass(/failed/)
    }
    await expect(button).toBeEnabled()
    await expect(alert).toHaveCount(0)
    expect(await button.boundingBox()).toEqual(origin)
    expect(await calls()).toBe(index + 1)
  }
  console.log('SYNC-RECOVERY Mac failures=2 recovered=1 calls=4')
})

test('local backlog replaces a stale failure and refreshes counts on completion', async ({ mainPage: page, electronApp }) => {
  const id = await page.evaluate(async () => (await window.api.getDatabaseInfo()).workspaceId)
  await electronApp.evaluate(({ ipcMain }, workspaceId) => {
    for (const name of ['sync:get-connection', 'sync:load-workspace-settings', 'sync:load-status', 'sync:get-runtime-state']) {
      ipcMain.removeHandler(name)
    }
    ipcMain.handle('sync:get-connection', () => ({ configured: true, provider: 's3', location: 's3://fixture' }))
    ipcMain.handle('sync:load-workspace-settings', () => [{ workspaceId, enabled: true }])
    ipcMain.handle('sync:get-runtime-state', () => 'failed')
    ipcMain.handle('sync:load-status', () => ({ downloadedPendingCount: 522, lastError: 'sync_cycle_failed' }))
  }, id)
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('button', { name: '工作空间', exact: true }).click()
  const panel = page.locator('.workspace-sync-management')
  await expect(panel.locator('.sync-last-error')).toBeVisible()
  await electronApp.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('sync:state-changed', 'syncing')
  })
  await expect(panel).toContainText('正在应用已下载的变更')
  await expect(page.locator('.workspace-sync-heading')).toContainText('同步中')
  await expect(page.locator('.settings-data-nav button')).toHaveText(['工作空间', '数据管理'])
  await page.locator('.settings-data-page').screenshot({path: 'test-results/import-progress/workspace-sync-merged.png'})
  await expect(panel.locator('.sync-last-error')).toHaveCount(0)
  await electronApp.evaluate(({ BrowserWindow, ipcMain }) => {
    ipcMain.removeHandler('sync:load-status')
    ipcMain.handle('sync:load-status', () => ({ downloadedPendingCount: 0, lastError: null }))
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('sync:state-changed', 'success')
  })
  await expect(panel.locator('.sync-summary-grid strong').nth(1)).toHaveText('0')
  await expect(panel.locator('.sync-last-error')).toHaveCount(0)
  await expect(panel).not.toContainText('正在应用已下载的变更')
})
