// Run after npm run test:contracts with a YISHAN_SMOKE simulator build.
// Uses an isolated simulator, an in-memory Mac database and a loopback S3 protocol fixture.
const { execFileSync } = require('node:child_process')
const { createServer } = require('node:http')
const { DatabaseSync } = require('node:sqlite')
const { join } = require('node:path')
const { existsSync } = require('node:fs')
const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')
const { ensureSchema } = require('../.contract-test-dist/src/main/storage/schema')
const { setDatabase } = require('../.contract-test-dist/src/main/storage/connection')
const { patchCard, createCards } = require('../.contract-test-dist/src/main/storage/writer')
const { createSqliteSyncStore } = require('../.contract-test-dist/src/main/storage/sqliteSyncStore')
const { ObjectStoreSyncTransport } = require('../.contract-test-dist/src/main/sync/objectStoreSyncTransport')
const { cardFixture } = require('../.contract-test-dist/tests/contracts/cardFixture')
const objects = new Map()
const store = {
  async list(prefix) { return { keys: [...objects.keys()].filter(k => k.startsWith(prefix)), nextCursor: null } },
  async get(key) { return objects.get(key) || null },
  async put(key, bytes) { objects.set(key, Buffer.from(bytes)) }
}
const db = new DatabaseSync(':memory:')
let workspaceId, failure
async function mac(manifest) {
  workspaceId = manifest.workspaceId
  assert.match(workspaceId, /^[a-f0-9-]{36}$/)
  ensureSchema(db)
  setDatabase(db)
  db.exec("INSERT OR REPLACE INTO metadata(key,value) VALUES('sync_baseline_complete','1'),('replica_id','mac')")
  db.prepare("UPDATE metadata SET value=? WHERE key='workspace_sync_id'").run(workspaceId)
  const local = createSqliteSyncStore(db)
  const transport = new ObjectStoreSyncTransport(store, 'mac')
  const identity = { workspaceId, replicaId: 'mac' }
  const incoming = await transport.pull(identity, null, 100)
  await local.stageRemoteBatch(incoming)
  const result = await local.applyStaged(100)
  console.log('Mac applied:', result.applied, 'conflicts:', result.conflicts)
  assert.equal(result.conflicts, 0)
  const task = db.prepare("SELECT * FROM cards WHERE title='整理项目资料'").get()
  assert.ok(task)
  patchCard(task.id, { title: '整理项目资料（Mac 已确认）', flagged: true }, task.record_version)
  createCards(Array.from({length: 8}, (_, index) => cardFixture({
    id: 'fixture-' + index, boardId: task.board_id, title: '联调任务 ' + (index+1), flagged: true, sort: index+5
  })))
  const outgoing = await local.pending(100)
  const ack = await transport.push(identity, outgoing)
  assert.equal(ack.accepted.length, 9)
  for (const a of ack.accepted) await local.acknowledge(a.operationId, a.serverRevision)
}
const server = createServer(async (req,res) => {
  try {
    const url = new URL(req.url, 'http://localhost')
    const key = decodeURIComponent(url.pathname).replace(/^\/test\/?/, '')
    if (url.searchParams.has('list-type')) {
      const {keys} = await store.list(url.searchParams.get('prefix') || '')
      res.setHeader('Content-Type', 'application/xml')
      return res.end('<ListBucketResult><IsTruncated>false</IsTruncated>' + keys.map(k => '<Contents><Key>' + k + '</Key></Contents>').join('') + '</ListBucketResult>')
    }
    if (req.method === 'PUT') {
      const body = []
      for await (const chunk of req) body.push(chunk)
      const data = Buffer.concat(body)
      await store.put(key, data)
      if (key.includes('/manifests/')) await mac(JSON.parse(data))
      return res.end()
    }
    if (!objects.has(key)) res.statusCode = 404
    res.end(objects.get(key))
  } catch (error) { failure = error; res.statusCode = 500; res.end() }
})
const sim = (...args) => execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8', timeout: 180000 }).trim()
async function run() {
  const [, , app, deviceType, runtime, screenshot] = process.argv
  assert.ok(app && existsSync(app) && deviceType && runtime)
  const bundle = 'com.seanran.yishankanban.ios'
  const id = sim('create', 'Yishan-Loopback', deviceType, runtime)
  console.log('Test device:', id)
  try {
    sim('boot', id)
    sim('bootstatus', id, '-b')
    sim('install', id, app)
    await new Promise(resolve => server.listen(0,'127.0.0.1',resolve))
    process.env.SIMCTL_CHILD_YISHAN_TEST_PORT = String(server.address().port)
    sim('launch', id, bundle, '-AppleLanguages', '(zh-Hans)', '-CreateTestWorkspace')
    const container = sim('get_app_container',id,bundle,'data')
    for (let i=0; i<90; i++) {
      await delay(500)
      if (failure) throw failure
      if (!workspaceId) continue
      const path = join(container, 'Library/Application Support/YishanKanban/Workspaces',workspaceId,'data.sqlite')
      if (!existsSync(path)) continue
      const phone = new DatabaseSync(path,{readOnly:true})
      try {
        phone.exec('PRAGMA busy_timeout=2000')
        const row = phone.prepare("SELECT count(*) AS n FROM cards WHERE flagged=1").get()
        if (row.n !== 9) continue
        assert.equal(phone.prepare("SELECT count(*) AS n FROM cards WHERE title='整理项目资料（Mac 已确认）'").get().n,1)
        assert.equal(phone.prepare('SELECT count(*) AS n FROM sync_conflicts').get().n,0)
        assert.equal(phone.prepare('SELECT count(*) AS n FROM sync_inbox WHERE apply_error IS NOT NULL').get().n,0)
        console.log('iOS → Mac → iOS: 9 tasks, zero conflicts')
        await delay(1500)
        if (screenshot) {
          sim('io',id,'screenshot',screenshot)
          sim('launch','--terminate-running-process',id,bundle,'-AppleLanguages','(zh-Hans)','-yishankanban.ios.selected-section','now')
          await delay(3500)
          sim('io',id,'screenshot',screenshot + '.today.png')
          assert.equal(phone.prepare("SELECT count(*) AS n FROM cards WHERE flagged=1").get().n,9)
        }
        return
      } catch (error) {
        if (error.errcode !== 5) throw error
      } finally { phone.close() }
    }
    throw Error('No verified round trip, object count: '+objects.size)
  } finally {
    server.close()
    setDatabase(null)
    db.close()
    sim('shutdown',id)
    sim('delete',id)
  }
}
run().catch(error=>{ console.error(error); process.exitCode=1 })

