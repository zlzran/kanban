// Run after test:contracts. Only temporary databases and an in-memory object store.
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { startKernel } = require('../.contract-test-dist/src/main/kernel/kernelProcess')
const { ensureSchema } = require('../.contract-test-dist/src/main/storage/schema')
const { migrateSchema } = require('../.contract-test-dist/src/main/storage/migrations/runner')
const { exchangeV2Objects } = require('../.contract-test-dist/src/main/sync/objectStore')
const objects = new Map()
let lost = true
const store = {
  async list(prefix, cursor) {
    const keys = [...objects.keys()].filter(k => k.startsWith(prefix)).sort()
    const i = Number(cursor)
    return { keys: keys.slice(i,i+1), nextCursor: i+1 < keys.length ? String(i+1) : null }
  },
  async put(key, bytes) {
    objects.set(key, bytes)
    if (lost) { lost = false; throw Error('lost reply') }
  },
  async get(key) { return objects.get(key) }
}
async function run() {
  const dir = mkdtempSync(join(tmpdir(),'ys-v2-bridge-'))
  const kernels = []
  try {
    for (const replica of ['alpha','beta']) {
      const file = join(dir, replica+'.sqlite')
      const db = new DatabaseSync(file)
      try {
        migrateSchema(db,ensureSchema)
        db.prepare("INSERT OR REPLACE INTO metadata(key,value) VALUES('replica_id',?),('workspace_sync_id','space')").run(replica)
      } finally { db.close() }
      kernels.push(await startKernel(join(__dirname,'../build/native/yishankanban-kernel'),file,true))
    }
    const send = async (i, Cursor, id, workspace='space') => {
      const replica = ['alpha','beta'][i]
      const Identity = { workspace, device: replica, replica }
      const Upload = id ? [{version:2,origin:Identity,operationId:id,at:{wall:1800000000000},
        target:{kind:'card',key:'task'},fields:{title:id}}] : []
      return JSON.parse(await exchangeV2Objects(store,kernels[i].client,'gen',JSON.stringify({Identity,Cursor,Upload})))
    }
    await assert.rejects(send(0,'','wrong','other'), /SYNC_V2_INVALID/)
    assert.equal(objects.size,0)
    await assert.rejects(send(0,'','first'),/lost reply/)
    const a = await send(0,'','first')
    assert.equal(a.Accepted,1)
    await send(0,a.Cursor,'second')
    assert.equal(objects.size,2)
    const b = await send(1,'')
    assert.equal(b.Download[0].operationId,'first')
    assert.equal(b.More,true)
    const last = await send(1,b.Cursor)
    assert.equal(last.Download[0].operationId,'second')
    assert.equal(last.More,false)
    console.log('V2 bridge passed')
  } finally {
    for (const k of kernels) await k.stop()
    rmSync(dir,{recursive:true,force:true})
  }
}
run().catch(e=>{console.error(e);process.exitCode=1})
