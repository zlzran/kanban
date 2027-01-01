import { expect, test } from './fixtures'

test('new conflicts prompt once and require confirmation; a peer resolution closes the prompt', async ({ mainPage, electronApp }) => {
  await mainPage.getByRole('button', { name: '设置', exact: true }).waitFor()
  await electronApp.evaluate(({ ipcMain }) => {
    const state = globalThis as typeof globalThis & { pendingId?: string; decisions?: string[] }
    state.decisions = []
    ipcMain.removeHandler('sync:load-conflicts')
    ipcMain.removeHandler('sync:resolve-conflict')
    ipcMain.handle('sync:load-conflicts', () => ({
      total: state.pendingId ? 1 : 0,
      items: state.pendingId === 'settings' ? [{
        id: 'settings', entityId: 'page_filter_settings', entityType: 'app_state', entityTitle: 'page_filter_settings',
        conflictingFields: ['patch.nowTodayCardIds', 'patch.pageFocusTargets.boards:private-id.id'],
        createdAt: '2026-01-01T00:00:00Z'
      }] : state.pendingId ? [{ id: state.pendingId, entityId: 'n', entityType: 'note_block',
        entityTitle: '测试笔记', conflictingFields: ['block'], localPreview: '本机草稿', remotePreview: '另一端内容',
        createdAt: '2026-01-01T00:00:00Z' }] : []
    }))
    ipcMain.handle('sync:resolve-conflict', (_, id, resolution) => {
      state.decisions!.push(id + ':' + resolution)
      state.pendingId = ''
      return true
    })
  })
  const publish = (id: string) => electronApp.evaluate(({ BrowserWindow }, value) => {
    Object.assign(globalThis, { pendingId: value })
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send('sync:state-changed', 'success')
  }, id)
  const decisions = () => electronApp.evaluate(() => (globalThis as typeof globalThis & { decisions: string[] }).decisions)
  const dialog = mainPage.locator('dialog.sync-review')
  await publish('settings')
  await expect(dialog).toContainText('今天任务')
  await expect(dialog).not.toContainText('page_filter_settings')
  await expect(dialog).not.toContainText('private-id')
  await publish('')
  await expect(dialog).toHaveCount(0)
  await publish('first')
  await expect(dialog).toContainText('另一端内容')
  await dialog.getByText('使用远端', { exact: true }).click()
  await dialog.getByText('取消').click()
  expect(await decisions()).toEqual([])
  await dialog.getByText('保留本机', { exact: true }).click()
  await dialog.getByText('确认保留本机', { exact: true }).click()
  await expect(dialog).toHaveCount(0)
  expect(await decisions()).toEqual(['first:keep_local'])
  await publish('second')
  await expect(dialog).toBeVisible()
  expect(await dialog.evaluate(el => {
    el.style.setProperty('--area-floating', 'rgba(30, 60, 90, 0.2)')
    const ctx = document.createElement('canvas').getContext('2d')!
    ctx.fillStyle = getComputedStyle(el).backgroundColor
    ctx.fillRect(0, 0, 1, 1)
    return Array.from(ctx.getImageData(0, 0, 1, 1).data)
  })).toEqual([30, 60, 90, 255])
  await dialog.getByText('稍后处理').click()
  await mainPage.reload()
  await mainPage.getByRole('button', { name: '设置', exact: true }).waitFor()
  await publish('second')
  await mainPage.waitForTimeout(250)
  await expect(dialog).toHaveCount(0)
  await publish('third')
  await dialog.getByText('使用远端', { exact: true }).click()
  await publish('')
  await expect(dialog).toHaveCount(0)
  expect(await decisions()).toEqual(['first:keep_local'])
})

test('locked workspace does not fetch conflict previews or open a blocking dialog', async ({ mainPage, electronApp }) => {
  await electronApp.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('privacy:get-state')
    ipcMain.handle('privacy:get-state', () => ({ configured: true, unlocked: false, privateProjectIds: [] }))
    ipcMain.removeHandler('sync:load-conflicts')
    Object.assign(globalThis, { previewReads: 0 })
    ipcMain.handle('sync:load-conflicts', () => {
      const state = globalThis as typeof globalThis & { previewReads: number }
      state.previewReads++
      return { total: 1, items: [{ id: 'hidden' }] }
    })
  })
  await mainPage.reload()
  await mainPage.getByRole('button', { name: '解锁隐私空间' }).waitFor()
  await mainPage.evaluate(() => window.dispatchEvent(new Event('yishankanban:conflicts-changed')))
  await expect(mainPage.locator('dialog.sync-review')).toHaveCount(0)
  expect(await electronApp.evaluate(() => (globalThis as typeof globalThis & { previewReads: number }).previewReads)).toBe(0)
})
