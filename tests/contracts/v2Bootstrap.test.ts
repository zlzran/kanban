import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { rm } from 'node:fs/promises'
import { downloadLatestWorkspaceBootstrap, publishV2Bootstrap } from '../../src/main/sync/logicalCheckpointTransport'

const marker = 'yishankanban-sync/protocols/space.json'
const prefix = 'yishankanban-sync/v2/space/g1/'
function fixture() {
  const data = new Map<string, Uint8Array>()
  const switchTo = (generation: string) => data.set(marker, Buffer.from(JSON.stringify({version:2, workspaceId:'space', generation})))
  switchTo('g1')
  return {
    data, switchTo,
    async get(key: string) { return data.get(key) ?? null },
    async delete(key: string) { data.delete(key) },
    async list() { return {keys: [...data.keys()], nextCursor: null} },
    async put(key: string, bytes: Uint8Array, options?: {ifNoneMatch?: '*'}) {
      if (data.has(key) && options?.ifNoneMatch) throw Error('precondition')
      data.set(key, bytes)
    }
  }
}
async function seed(path: string) {
  const db = new DatabaseSync(path)
  try {
    db.exec("CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT); INSERT INTO metadata VALUES ('workspace_sync_id','space'),('sync_protocol','2'),('sync_v2_generation','g1')")
  } finally { db.close() }
}

test('concurrent publishers keep one V2 seed and repeated sync does not re-export', async () => {
  const store = fixture()
  const publish = () => publishV2Bootstrap(store, 'space', 'g1', seed)
  await Promise.allSettled([publish(),publish()])
  await publishV2Bootstrap(store, 'space', 'g1', async () => assert.fail('unexpected export'))
  assert.equal(store.data.size, 4)
  const copy = await downloadLatestWorkspaceBootstrap(store,'space')
  assert.ok(copy)
  await rm(copy.directoryPath,{recursive:true,force:true})
  const key = [...store.data.keys()].find(k=>k.endsWith('.bin'))!
  store.data.get(key)![0] ^= 1
  await assert.rejects(downloadLatestWorkspaceBootstrap(store,'space'), /integrity/)
})

test('never restore an old generation or fall back to V1 after cutover', async () => {
  const store = fixture()
  store.data.set('yishankanban-sync/workspaces/space/bootstrap/latest.json',Buffer.from('{}'))
  await assert.rejects(downloadLatestWorkspaceBootstrap(store,'space'),/SEED_PENDING/)
  await assert.rejects(publishV2Bootstrap(store,'space','g1',async path=>{
    await seed(path)
    store.switchTo('g2')
  }))
  assert.equal([...store.data.keys()].filter(k=>k.startsWith(prefix)).length,0)
  await assert.rejects(publishV2Bootstrap(store,'space','g2',seed))
  store.switchTo('../wrong')
  await assert.rejects(downloadLatestWorkspaceBootstrap(store,'space'),/V2_INVALID/)
})

test('failed chunk readback cleans staging and permits retry without overwriting a seed', async () => {
  const store = fixture()
  const get = store.get
  store.get = async key => key.endsWith('.bin') ? null : get(key)
  await assert.rejects(publishV2Bootstrap(store,'space','g1',seed))
  assert.equal(store.data.size,1)
  store.get = get
  await publishV2Bootstrap(store,'space','g1',seed)
  assert.equal(store.data.size,4)
})
