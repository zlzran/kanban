// Single-workspace, offline S5 publication. Never replace a marker or a V1 object.
import { app } from 'electron'
import { mkdtempSync, readFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { initializeSyncProviderStore, loadSyncProvider } from '../src/main/sync/providerConfigStore'
import { S3ObjectStore } from '../src/main/sync/s3ObjectStore'
app.setPath('userData', mkdtempSync(join(tmpdir(), 'ys-s5-')))
app.setName('移山看板（测试版）')
async function publish() {
  const root = process.env.YISHAN_V2_PAIR
  if (!root) throw Error('pair')
  const profile = join(homedir(),'Library/Application Support/移山看板')
  const index = JSON.parse(readFileSync(join(profile,'workspaces.json'),'utf8'))
  const entry = index.workspaces.find((row: { id: string }) => row.id === index.currentId)
  const bytes = readFileSync(join(root,'final','marker.json'))
  const marker = JSON.parse(bytes.toString())
  const id = marker.workspaceId
  const expected = JSON.parse(readFileSync(join(root,'start.json'),'utf8'))
  if (expected.id !== id || !/^[a-zA-Z0-9_-]{1,128}$/.test(id) || marker.version !== 2 ||
      readFileSync(join(root,'phone-verified'),'utf8').trim() !== 'installed') throw Error('identity')
  const db = new DatabaseSync(join(entry.directoryPath,'data.sqlite'), {readOnly:true})
  const meta = (key:string) => db.prepare('SELECT value FROM metadata WHERE key=?').get(key)?.value
  if (meta('workspace_sync_id') !== id || meta('sync_protocol') !== '2' || meta('sync_v2_generation') !== marker.generation) throw Error('identity')
  db.close()
  initializeSyncProviderStore(profile)
  const config = await loadSyncProvider(index.currentId)
  if (!config) throw Error('provider')
  const store = new S3ObjectStore(config)
  const manifests = 'yishankanban-sync/workspaces/'+id+'/manifests'
  const key = 'yishankanban-sync/protocols/'+id+'.json'
  const list = await store.list(manifests,null,1000)
  if (list.nextCursor || list.keys.length !== Object.keys(expected.through).length) throw Error('count')
  for(const name of list.keys){
    const data = await store.get(name)
    const m = data && JSON.parse(Buffer.from(data).toString())
    if (!m || m.workspaceId !== id || name !== manifests+'/'+m.deviceId+'.json' || expected.through[m.deviceId] !== m.latestSequence) throw Error('drift')
  }
  const previous = await store.get(key)
  if (previous && !bytes.equals(Buffer.from(previous))) throw Error('marker')
  if (!previous) {
    if (process.env.YISHAN_PUBLISH !== marker.generation) throw Error('approval')
    await store.put(key,bytes,{ifNoneMatch:'*'})
  }
  const actual = await store.get(key)
  if (!actual || !bytes.equals(Buffer.from(actual))) throw Error('readback')
  const segments = await store.list('yishankanban-sync/v2/'+id+'/'+marker.generation+'/streams/')
  console.log(JSON.stringify({version:2, markerVerified:true, segments:segments.keys.length}))
  app.exit(0)
}
app.whenReady().then(publish).catch(e=>{
  console.error('Publication stopped', ['pair','identity','provider','count','drift','marker','approval','readback'].includes(e.message)?e.message:e.name)
  app.exit(1)
})
