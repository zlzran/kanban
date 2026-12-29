import { expect, test } from './fixtures'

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
    await mainPage.keyboard.press('Control+Shift+S')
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
