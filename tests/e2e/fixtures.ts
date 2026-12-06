import { test as base, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

interface ElectronFixtures {
  electronApp: ElectronApplication
  mainPage: Page
  userDataPath: string
}

export const test = base.extend<ElectronFixtures>({
  userDataPath: async ({}, use) => {
    const directory = await mkdtemp(resolve(tmpdir(), 'yishankanban-e2e-'))
    try { await use(directory) } finally { await rm(directory, { recursive: true, force: true }) }
  },
  electronApp: async ({ userDataPath }, use) => {
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${userDataPath}`],
      cwd: process.cwd(),
      env: { ...process.env, YISHANKANBAN_TEST_FREE: '1', YISHANKANBAN_E2E: '1' }
    })
    try {
      await use(app)
    } finally {
      // The product's normal close path deliberately waits for renderer write
      // drains and may show a recovery dialog. E2E teardown is not part of
      // that behavior contract: every test owns a disposable process and
      // workspace, so terminate it directly after assertions. Close-handshake
      // behavior has dedicated tests that exercise it before teardown.
      const process = app.process()
      if (process.exitCode == null && process.signalCode == null) process.kill('SIGKILL')
    }
  },
  mainPage: async ({ electronApp, userDataPath }, use) => {
    const page = await electronApp.firstWindow()
    const actualUserDataPath = await electronApp.evaluate(({ app }) => app.getPath('userData'))
    expect(await realpath(actualUserDataPath)).toBe(await realpath(userDataPath))
    await page.waitForSelector('.app-shell')
    await expect(page.getByText('移山看板渲染时出现错误')).toHaveCount(0)
    await use(page)
  }
})

export { expect } from '@playwright/test'
