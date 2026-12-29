import assert from 'node:assert/strict'
import test from 'node:test'
import { rmSync } from 'node:fs'
import { loadSyncEntityRows } from '../../src/main/storage/syncBaseline'
import { prepareBootstrapCopy } from '../../src/main/storage/sharedPreferences'
import { backup, DatabaseSync } from 'node:sqlite'
import { ensureSchema } from '../../src/main/storage/schema'
import { migrateSchema } from '../../src/main/storage/migrations/runner'
import { LogicalCheckpointTransport, downloadLatestWorkspaceBootstrap } from '../../src/main/sync/logicalCheckpointTransport'
import type { SyncObjectStore } from '../../src/main/sync/objectStore'

test('new device bootstrap retries a failed publication and leaves local settings on the Mac', async () => {
  const db = new DatabaseSync(':memory:')
  const objects = new Map<string, Uint8Array>()
  let fail = true
  const store: SyncObjectStore = {
    async list(prefix) { return { keys: [...objects.keys()].filter(k => k.startsWith(prefix)), nextCursor: null } },
    async get(key) { return objects.get(key) ?? null },
    async delete(key) { objects.delete(key) },
    async put(key, data, options) {
      if (fail && key.endsWith('/bootstrap/latest.json')) throw new Error('offline')
      if (options?.ifNoneMatch && objects.has(key)) throw new Error('immutable')
      objects.set(key, data.slice())
    }
  }
  const transport = new LogicalCheckpointTransport({
    async push() { throw Error('unexpected push') }, async pull() { throw Error('unexpected pull') }
  }, store, db, 'mac', {
    async checkpointPage(_workspace, cursor) {
      const page = loadSyncEntityRows(db, cursor, 100)
      return { ...page, objects: { chunk: JSON.stringify(page.rows), manifest: '{}', latest: '{}' } }
    },
    async exportBootstrap(_workspace, path) {
      await backup(db, path)
      const copy = new DatabaseSync(path)
      try {
        copy.exec('PRAGMA journal_mode=DELETE')
        prepareBootstrapCopy(copy)
      } finally { copy.close() }
    }
  })
  const publish = async () => {
    for (let i = 0; i < 50; i++) {
      if (!await transport.maintenance({ workspaceId: 'shared', replicaId: 'mac' })) return
    }
    assert.fail('checkpoint never finished')
  }
  try {
    migrateSchema(db, ensureSchema)
    db.exec(`INSERT OR REPLACE INTO metadata(key,value) VALUES('sync_baseline_complete','yes'),('workspace_sync_id','shared');
      INSERT OR REPLACE INTO app_state(key,value_json,updated_at) VALUES('shortcuts','{"local":true}',datetime('now')),
        ('schedule_settings','{"hour":9}',datetime('now'));
      INSERT INTO sync_outbox(operation_id,entity_type,entity_id,operation,payload_json,created_at)
        VALUES('old','app_state','shortcuts','patch','{}',datetime('now'))`)
    await assert.rejects(publish, /offline/)
    assert.equal(await downloadLatestWorkspaceBootstrap(store,'shared'), null)
    assert.equal(db.prepare("SELECT value FROM metadata WHERE key='sync_checkpoint_published_at'").get(), undefined)
    fail = false
    await publish()
    const restored = await downloadLatestWorkspaceBootstrap(store,'shared')
    assert.ok(restored)
    try {
      const copy = new DatabaseSync(restored.databasePath, { readOnly: true })
      try {
        assert.equal(copy.prepare("SELECT value_json FROM app_state WHERE key='schedule_settings'").get()?.value_json, '{"hour":9}')
        assert.equal(copy.prepare("SELECT 1 FROM app_state WHERE key='shortcuts'").get(), undefined)
        assert.equal(copy.prepare('SELECT 1 FROM sync_outbox').get(), undefined)
      } finally { copy.close() }
    } finally { rmSync(restored.directoryPath, { recursive: true, force: true }) }
    assert.ok(db.prepare("SELECT 1 FROM app_state WHERE key='shortcuts'").get())
    assert.ok(db.prepare("SELECT 1 FROM sync_outbox WHERE operation_id='old'").get())
  } finally { db.close() }
})
