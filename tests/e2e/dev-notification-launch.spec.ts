import { existsSync } from 'node:fs'
import { test, expect } from './fixtures'

test.skip(process.platform !== 'darwin' || !existsSync('node_modules/electron/dist/Electron.app/Contents/Resources/app/entry.mjs'), 'Requires the prepared macOS test bundle')
test.use({ bundleLaunch: true })

test('notification launch without a project argument opens the kanban and activation restores it', async ({ electronApp, mainPage }) => {
  const info = await electronApp.evaluate(({ app }) => ({ path: app.getAppPath(), packaged: app.isPackaged }))
  expect(info).toEqual({ path: process.cwd(), packaged: false })
  const window = await electronApp.browserWindow(mainPage)
  await window.evaluate(win => win.hide())
  await electronApp.evaluate(({ app }) => {
    process.env.YISHANKANBAN_E2E_VISIBLE = '1'
    app.emit('activate')
  })
  await expect.poll(() => window.evaluate(win => win.isVisible())).toBe(true)
  await expect(mainPage.locator('.app-shell')).toBeVisible()
})
