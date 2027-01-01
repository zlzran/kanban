import { test, expect } from './fixtures'
import { DatabaseSync } from 'node:sqlite'
import { realpath, readdir } from 'node:fs/promises'
import { join, sep } from 'node:path'

test.use({ freeEdition: false })
test('workspace conversion requires approval and newer workspaces stay untouched', async ({ electronApp, mainPage, userDataPath }) => {
  const first = await mainPage.evaluate(() => window.api.getDatabaseInfo())
  const active = await mainPage.evaluate(async () => (await window.api.createWorkspace('另一空间')).info.workspaceId)
  const path = await realpath(first.path)
  expect(path.startsWith((await realpath(userDataPath)) + sep)).toBe(true)
  const prepare = (version: 5 | 7) => {
    const db = new DatabaseSync(path)
    try {
      db.exec(`DELETE FROM schema_migrations WHERE version > 5;
        UPDATE metadata SET value='${version}' WHERE key='schema_version'; PRAGMA user_version=${version}`)
    } finally { db.close() }
  }
  const info = () => mainPage.evaluate(() => window.api.getDatabaseInfo(true))
  const version = async () => (await info()).workspaces.find(item => item.id === first.workspaceId)?.schemaVersion
  const attempt = () => mainPage.evaluate(id => window.api.switchWorkspace(id).then(() => 'opened', error => String(error)), first.workspaceId)
  prepare(7)
  expect(await version()).toBe(7)
  expect(await attempt()).toContain('请升级应用')
  expect(await version()).toBe(7)
  expect((await info()).workspaceId).toBe(active)
  prepare(5)
  await electronApp.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false })
  })
  expect(await attempt()).toContain('取消升级')
  expect((await info()).workspaceId).toBe(active)
  expect(await version()).toBe(5)
  await electronApp.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false })
  })
  expect(await attempt()).toBe('opened')
  expect(await version()).toBe(6)
  const directory = join(first.workspaceDirectory, '.yishankanban-backups')
  const backup = (await readdir(directory)).find(name => name.includes('schema-5-to-6'))
  expect(backup).toBeTruthy()
  const original = new DatabaseSync(join(directory, backup!), { readOnly: true })
  try { expect(original.prepare('PRAGMA user_version').get()?.user_version).toBe(5) }
  finally { original.close() }
})
