import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const manager = readFileSync(join(process.cwd(), 'src/main/storage/databaseManager.ts'), 'utf8')
const settings = readFileSync(join(process.cwd(), 'src/renderer/src/features/settings/SettingsPage.tsx'), 'utf8')

test('workspace snapshots use online backup, hashes, explicit assets, and a restore protection point', () => {
  assert.match(manager, /await backup\(currentDatabase\(\), databaseFile\)/)
  assert.match(manager, /databaseSha256: createHash\('sha256'\)\.update\(databaseBytes\)\.digest\('hex'\)/)
  assert.match(manager, /referencedImageNames\(snapshotDatabase\)/)
  assert.match(manager, /assets: Array<\{ name: string; sha256: string; bytes: number \}>/)
  assert.match(manager, /await createWorkspaceSnapshot\(mainLocalize\('恢复前保护', 'Before restore'\)\)/)
  assert.match(manager, /PRAGMA integrity_check/)
})

test('snapshot restore stages and rolls back the database instead of overwriting in place', () => {
  assert.match(manager, /\.restore-\$\{randomUUID\(\)\}\.sqlite/)
  assert.match(manager, /await rename\(liveDatabase, previousDatabase\)/)
  assert.match(manager, /await rename\(stagedDatabase, liveDatabase\)/)
  assert.match(manager, /if \(replaced\)[\s\S]*?await rename\(previousDatabase, liveDatabase\)/)
  assert.doesNotMatch(manager, /cp\([^\n]*assets[^\n]*recursive:\s*true/)
})

test('the snapshot UI drains submitted writes before create and restore', () => {
  const drains = settings.match(/await workspaceRepository\.flushPendingWrites\(\)/g) || []
  assert.ok(drains.length >= 2)
  assert.match(settings, /window\.api\.createWorkspaceSnapshot\(\)/)
  assert.match(settings, /window\.api\.restoreWorkspaceSnapshot\(snapshot\.id\)/)
})
