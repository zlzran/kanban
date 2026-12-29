import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { currentDatabase, databasePath } from '../../src/main/storage/connection'
import * as storage from '../../src/main/storage/databaseManager'
import { writeZipBackup, extractZipBackup } from '../../src/main/storage/workspaceZip'

test('workspace activation, recovery, backup and removal preserve files and registrations', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workspace-lifecycle-'))
  const info = storage.getDatabaseInfo
  try {
    await storage.initializeStorage(root)
    const first = info()
    const name = '甲'.repeat(60)
    const collision = join(first.defaultWorkspaceDirectory, name)
    await writeFile(collision, 'keep')
    await storage.createWorkspace(name)
    assert.equal(await readFile(collision, 'utf8'), 'keep')
    const second = info()
    const db = currentDatabase()
    const index = join(root, 'workspaces.json')
    await rename(index, index + '.original')
    await mkdir(index)
    await assert.rejects(storage.switchWorkspace(first.workspaceId))
    assert.equal(currentDatabase(), db)
    assert.equal(databasePath, second.path)
    assert.deepEqual(info(), second)
    await assert.rejects(storage.renameWorkspace(second.workspaceId, 'changed'))
    assert.equal(JSON.parse(await readFile(join(second.workspaceDirectory, 'workspace.json'), 'utf8')).name, name)
    assert.equal(db.prepare("SELECT value FROM metadata WHERE key='workspace_name'").get()?.value, name)
    await assert.rejects(storage.createWorkspace('failed'))
    assert.deepEqual(info(), second)
    await rm(index, { recursive: true })
    await rename(index + '.original', index)

    const zip = join(root, 'backup.zip')
    const asset = join('assets', 'images', 'test.png')
    const bytes = Buffer.alloc(400000, 17)
    await writeFile(join(second.workspaceDirectory, asset), bytes)
    await storage.exportCurrentWorkspace(zip)
    await storage.importWorkspaceBackup(zip, second.workspaceId)
    assert.equal(info().workspaces.length, 2)
    assert.notEqual(info().workspaceName, name)
    assert.ok(info().workspaceName.length <= 60)
    assert.deepEqual(await readFile(join(info().workspaceDirectory, asset)), bytes)
    assert.deepEqual(await readFile(join(second.workspaceDirectory, asset)), bytes)
    assert.equal(await readFile(collision, 'utf8'), 'keep')
    const restored = info()
    await storage.createWorkspace('third')
    const third = info()
    await rename(first.workspaceDirectory, first.workspaceDirectory + '-offline')
    await storage.deleteWorkspace(third.workspaceId)
    assert.equal(info().workspaceId, restored.workspaceId)
    await storage.deleteWorkspace(first.workspaceId)
    assert.equal(info().workspaces.length, 1)
    storage.closeStorage()
    await storage.initializeStorage(root)
    assert.equal(info().workspaceId, restored.workspaceId)
  } finally {
    storage.closeStorage()
    await rm(root, { recursive: true, force: true })
  }
})

test('ZIP failures preserve previous exports and reject corrupt content', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workspace-zip-'))
  try {
    const zip = join(root, 'existing.zip')
    const staging = join(root, 'private-staging')
    await mkdir(staging)
    await writeFile(zip, 'keep')
    await assert.rejects(writeZipBackup(zip, new Map([['file', join(root, 'missing')]]), new Date(), staging))
    assert.equal(await readFile(zip, 'utf8'), 'keep')
    await writeZipBackup(zip, new Map([['file', Buffer.alloc(200000)]]), new Date(), staging)
    const bytes = await readFile(zip)
    const central = bytes.readUInt32LE(bytes.length - 6)
    bytes.writeUInt32LE(1, central + 24)
    await writeFile(zip, bytes)
    await assert.rejects(extractZipBackup(zip, join(root, 'out')))
  } finally { await rm(root, { recursive: true, force: true }) }
})
