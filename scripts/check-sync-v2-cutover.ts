// Read-only unless the explicit disposable storage probe is enabled. Never call prepare(), which also publishes metadata.
import { createHash } from 'node:crypto'
import { app } from 'electron'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { initializeSyncProviderStore, loadSyncProvider } from '../src/main/sync/providerConfigStore'
import { publishableSQL } from '../src/main/storage/sharedPreferences'
import { S3ObjectStore } from '../src/main/sync/s3ObjectStore'
app.setPath('userData', mkdtempSync(join(tmpdir(), 'ys-preflight-')))
app.setName('移山看板（测试版）')
async function audit() {
  const profile = join(homedir(), 'Library/Application Support/移山看板')
  const index = JSON.parse(readFileSync(join(profile, 'workspaces.json'), 'utf8'))
  const current = index.workspaces.find((w: {
    id: string
  }) => w.id === index.currentId)
  initializeSyncProviderStore(profile)
  const config = await loadSyncProvider(index.currentId)
  if (!config)
    throw new Error('provider')
  const db = new DatabaseSync(join(current.directoryPath, 'data.sqlite'), { readOnly: true })
  const read = (key: string) => String(db.prepare('SELECT value FROM metadata WHERE key=?').get(key)?.value || '')
  const startVersion = Number(db.prepare('PRAGMA data_version').get()?.data_version)
  db.exec('BEGIN')
  const id = read('workspace_sync_id')
  if (process.env.YISHAN_EXPECT_SYNC_ID && id !== process.env.YISHAN_EXPECT_SYNC_ID)
    throw new Error('identity')
  const cursor = JSON.parse(read('sync_pull_cursor') || '{}')
  const local = db.prepare(`SELECT
    (SELECT count(*) FROM sync_outbox WHERE synced_at IS NULL AND ${publishableSQL}) AS pendingUploads,
    (SELECT count(*) FROM sync_inbox WHERE applied_at IS NULL) AS pendingApply,
    (SELECT count(*) FROM sync_conflicts WHERE resolved_at IS NULL) AS conflicts,
    (SELECT count(*) FROM workspace_items) AS items`).get()!
  db.exec('COMMIT')
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id))
    throw new Error('identity')
  const store = new S3ObjectStore(config)
  const root = 'yishankanban-sync/workspaces/' + id
  const files = await store.list(root + '/manifests', null, 1000)
  if (files.nextCursor || !files.keys.length)
    throw new Error('manifest')
  const through: Record<string, number> = Object.create(null)
  let behind = 0, pendingPacks = 0
  for (const key of files.keys) {
    const raw = await store.get(key)
    if (!raw)
      throw new Error('manifest')
    const m = JSON.parse(new TextDecoder().decode(raw))
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(m.deviceId) || m.version !== 1 || m.workspaceId !== id || !Number.isSafeInteger(m.latestSequence) || m.latestSequence < 0 || key !== root + '/manifests/' + m.deviceId + '.json')
      throw new Error('manifest')
    through[m.deviceId] = m.latestSequence
    if (m.deviceId === config.deviceId)
      continue
    const next = cursor[m.deviceId]?.sequence ?? 1
    if (!Number.isSafeInteger(next) || next < 1 || next > m.latestSequence + 1)
      throw new Error("manifest")
    if (next <= m.latestSequence) {
      behind++
      pendingPacks += m.latestSequence - next + 1
    }
  }
  if (await store.get('yishankanban-sync/protocols/' + id + '.json') !== null)
    throw new Error('manifest')
  const latest = await store.get(root + '/bootstrap/latest.json')
  let bootstrap = null
  if (latest) {
    const pointer = JSON.parse(new TextDecoder().decode(latest))
    if (pointer.workspaceId !== id || !pointer.manifestKey.startsWith(root + '/checkpoints/'))
      throw new Error('manifest')
    const bytes = await store.get(pointer.manifestKey)
    if (!bytes)
      throw new Error('manifest')
    const m = JSON.parse(new TextDecoder().decode(bytes))
    if (m.workspaceId !== id || m.checkpointId !== pointer.checkpointId)
      throw new Error('manifest')
    bootstrap = { bytes: m.byteLength, chunks: m.chunkCount, createdAt: pointer.createdAt }
  }
  if (process.env.YISHAN_TEST_IMMUTABLE_LOG === '1') {
    const prefix = 'yishankanban-sync/probes/' + crypto.randomUUID() + '/streams/test'
    const packs = ['a', 'b'].map(value => {
      const data = new TextEncoder().encode(JSON.stringify({ version: 2, generation: 'probe', sequence: 1, operations: [{ value }] }))
      const digest = createHash('sha256').update(data).digest('hex')
      return { key: prefix + '/00000000000000000001-' + digest + '.json', data }
    })
    try {
      const puts = await Promise.allSettled(packs.map(({ key, data }) => store.put(key, data)))
      if (puts.some(r => r.status !== 'fulfilled'))
        throw new Error('manifest')
      const page = await store.list(prefix)
      for (const { key, data } of packs) {
        const saved = await store.get(key)
        if (!page.keys.includes(key) || !saved || !Buffer.from(data).equals(Buffer.from(saved)))
          throw new Error('manifest')
      }
      console.log('Both isolated immutable objects verified')
    }
    finally {
      await Promise.all(packs.map(({ key }) => store.delete(key)))
      if ((await store.list(prefix)).keys.length !== 0)
        throw new Error('manifest')
    }
  }
  if (process.env.YISHAN_TEST_CONDITIONAL_WRITE === '1') {
    const key = 'yishankanban-sync/probes/' + crypto.randomUUID() + '/cutover.txt'
    const first = new TextEncoder().encode('first')
    await store.put(key, first, { ifNoneMatch: '*' })
    try {
      let refused = false
      try {
        await store.put(key, new TextEncoder().encode('second'), { ifNoneMatch: '*' })
      }
      catch (e) {
        const status = (e as {
          $metadata?: {
            httpStatusCode?: number
          }
        }).$metadata?.httpStatusCode
        if (status !== 409 && status !== 412)
          throw e
        refused = true
      }
      const current = await store.get(key)
      const preserved = !!current && Buffer.from(first).equals(Buffer.from(current))
      console.log(JSON.stringify({ refused, preserved }))
      if (!refused || !preserved)
        throw new Error('conditional')
    }
    finally {
      await store.delete(key)
    }
  }
  const changedDuringCheck = Number(db.prepare('PRAGMA data_version').get()?.data_version) !== startVersion
  db.close()
  const blocked = Boolean(behind || changedDuringCheck || local.pendingUploads || local.pendingApply || local.conflicts)
  console.log(JSON.stringify({ streams: files.keys.length, behind, pendingPacks, bootstrap, local, changedDuringCheck, blocked }))
  if (!blocked && process.env.YISHAN_PREFLIGHT_FILE)
    writeFileSync(process.env.YISHAN_PREFLIGHT_FILE, JSON.stringify({ id, through }), { mode: 0o600, flag: 'wx' })
  app.exit(blocked ? 2 : 0)
}
app.whenReady().then(audit).catch((e: Error) => {
  console.error(e.name, (e as NodeJS.ErrnoException).code, ['provider', 'identity', 'manifest', 'conditional'].includes(e.message) ? e.message : 'Cloud preflight unavailable')
  app.exit(1)
})
