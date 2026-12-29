import { _electron as electron } from 'playwright'
import { strict as assert } from 'node:assert'
import { mkdtempSync, realpathSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const paths = process.argv.slice(2).map(path => realpathSync(path))
assert.equal(new Set(paths).size, 2)
const apps = []
const profiles = new Set()
try {
  for (const cwd of paths) {
    assert(statSync(join(cwd, '.git')).isFile())
    const fallback = mkdtempSync(join(tmpdir(), 'yishankanban-test-'))
    const app = await electron.launch({
      cwd, executablePath: join(cwd, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
      args: ['.', '--user-data-dir=' + fallback],
      env: { ...process.env, YISHANKANBAN_TEST_FREE: '1', YISHANKANBAN_E2E: '0' }
    })
    apps.push(app)
    const page = await app.firstWindow({ timeout: 15000 })
    await page.locator('.app-shell').waitFor({ timeout: 15000 })
    const profile = await app.evaluate(({ app }) => app.getPath('userData'))
    const db = await page.evaluate(() => window.api.getDatabaseInfo())
    assert(profile.includes('/Cardex-Worktrees/'))
    assert(db.path.startsWith(join(profile, 'workspaces') + '/'))
    profiles.add(profile)
  }
  assert.equal(profiles.size, 2)
  for (const app of apps) assert(await app.evaluate(({ app }) => app.hasSingleInstanceLock()))
  console.log('Two live windows, separate profiles, locks and SQLite workspaces')
} finally {
  for (const app of apps) await app.close()
}
