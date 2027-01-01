import { test as base, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

interface ElectronFixtures {
  bundleLaunch: boolean
  freeEdition: boolean
  electronApp: ElectronApplication
  mainPage: Page
  userDataPath: string
}

export const auxiliaryShortcut = (key: 'F' | 'S' | 'T') =>
  (process.platform === 'win32' ? 'Control+Alt+Shift+' : 'Control+Shift+') + key

// AppKit can prompt after abrupt test teardown. Scope these defaults to each test process.
export const macWindowRestoreArgs = process.platform === 'darwin'
  ? ['-ApplePersistenceIgnoreState', 'YES', '-NSQuitAlwaysKeepsWindows', 'NO']
  : []

export const test = base.extend<ElectronFixtures>({
  bundleLaunch: [false, { option: true }],
  freeEdition: [true, { option: true }],
  userDataPath: async ({}, use) => {
    const directory = await mkdtemp(resolve(tmpdir(), 'yishankanban-e2e-'))
    await writeFile(resolve(directory, 'legal-acceptance.json'), JSON.stringify({ version: '1.1', acceptedAt: new Date().toISOString() }))
    try { await use(directory) } finally {
      // Chromium helpers may finish writing their profile just after Electron exits.
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  },
  electronApp: async ({ userDataPath, freeEdition, bundleLaunch }, use) => {
    const app = await electron.launch({
      args: [...(bundleLaunch ? [] : ['.']), `--user-data-dir=${userDataPath}`, ...macWindowRestoreArgs],
      cwd: process.cwd(),
      env: { ...process.env, YISHANKANBAN_TEST_FREE: freeEdition ? '1' : '0', YISHANKANBAN_E2E: '1' }
    })
    const child = app.process()
    try {
      await use(app)
    } finally {
      // On Windows Playwright can launch through a wrapper. Ask Electron itself
      // to release Chromium's profile before terminating any remaining launcher.
      if (process.platform === 'win32' && child.exitCode == null && child.signalCode == null) {
        await app.evaluate(({ app }) => {
          setImmediate(() => app.exit(0))
        }).catch(() => {})
        if (child.exitCode == null && child.signalCode == null) {
          await new Promise<void>(resolve => {
            const done = () => {
              clearTimeout(timer)
              child.off('exit', done)
              resolve()
            }
            const timer = setTimeout(done, 5000)
            child.once('exit', done)
          })
        }
      }
      // The product's normal close path deliberately waits for renderer write
      // drains and may show a recovery dialog. E2E teardown is not part of
      // that behavior contract: every test owns a disposable process and
      // workspace, so terminate it directly after assertions. Close-handshake
      // behavior has dedicated tests that exercise it before teardown.
      if (child.exitCode == null && child.signalCode == null) {
        const exited = new Promise<void>(resolve => child.once('exit', () => resolve()))
        if (child.kill('SIGKILL')) await exited
      }
    }
  },
  mainPage: async ({ electronApp, userDataPath }, use) => {
    // The floating focus bar may be the first Chromium window.
    const first = await electronApp.firstWindow()
    let page = first
    if (first.url().startsWith('data:')) {
      await expect.poll(() => electronApp.windows().some(w => w.url().includes('index.html'))).toBe(true)
      page = electronApp.windows().find(w => w.url().includes('index.html'))!
    }
    const actualUserDataPath = await electronApp.evaluate(({ app }) => app.getPath('userData'))
    expect(await realpath(actualUserDataPath)).toBe(await realpath(userDataPath))
    await page.waitForSelector('.app-shell')
    await expect(page.getByText('移山看板渲染时出现错误')).toHaveCount(0)
    await use(page)
    if (process.env.YS_UI_TIMINGS && !page.isClosed()) {
      const rows = await page.evaluate(() => window.api.interactionSamples!())
      const groups = new Map<string, number[]>()
      for (const {stage, operation, ms} of rows) {
        if (!Number.isFinite(ms) || ms < 0) throw new Error('Invalid timing sample')
        const key = stage + '.' + operation
        const values = groups.get(key) ?? []
        values.push(ms)
        groups.set(key, values)
      }
      for (const [key, values] of groups) {
        values.sort((a,b) => a-b)
        const pct = (n: number) => values[Math.ceil(n * values.length) - 1].toFixed(1)
        console.log('PERF ' + (process.platform === 'win32' ? 'windows' : 'mac') + '.' + key + ' n=' + values.length + ' p95=' + pct(.95) + ' p99=' + pct(.99))
      }
    }
  }
})

export { expect } from '@playwright/test'

export async function createTestProject(page: Page): Promise<void> {
  await page.getByRole('button', { name: '添加项目' }).click()
  const input = page.getByRole('textbox', { name: '项目名称' })
  await input.fill('测试项目')
  await input.press('Enter')
}
