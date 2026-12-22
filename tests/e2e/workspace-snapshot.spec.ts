import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, expect } from './fixtures'

test('workspace snapshot restores verified SQLite state and creates a protection snapshot', async ({ mainPage }) => {
  const info = await mainPage.evaluate(() => window.api.getDatabaseInfo())
  const database = new DatabaseSync(info.path)
  database.prepare("INSERT OR REPLACE INTO metadata(key,value) VALUES('snapshot_e2e_marker','before')").run()
  database.close()

  const snapshot = await mainPage.evaluate(() => window.api.createWorkspaceSnapshot('E2E snapshot'))
  expect(snapshot.name).toBe('E2E snapshot')
  expect(snapshot.databaseSha256).toMatch(/^[a-f0-9]{64}$/)

  const changed = new DatabaseSync(info.path)
  changed.prepare("UPDATE metadata SET value='after' WHERE key='snapshot_e2e_marker'").run()
  changed.close()

  await mainPage.evaluate((snapshotId) => window.api.restoreWorkspaceSnapshot(snapshotId), snapshot.id)
  const restored = new DatabaseSync(info.path, { readOnly: true })
  expect((restored.prepare("SELECT value FROM metadata WHERE key='snapshot_e2e_marker'").get() as { value: string }).value).toBe('before')
  restored.close()

  const snapshots = await mainPage.evaluate(() => window.api.listWorkspaceSnapshots())
  expect(snapshots.some((item) => item.id === snapshot.id)).toBe(true)
  expect(snapshots.some((item) => item.name === '恢复前保护' || item.name === 'Before restore')).toBe(true)

  const manifestPath = join(info.workspaceDirectory, '.yishankanban-snapshots', snapshot.id, 'manifest.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { databaseSha256: string }
  const databaseBytes = await readFile(join(info.workspaceDirectory, '.yishankanban-snapshots', snapshot.id, 'data.sqlite'))
  expect(createHash('sha256').update(databaseBytes).digest('hex')).toBe(manifest.databaseSha256)
})
