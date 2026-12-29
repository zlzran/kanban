// Offline coordinator. Only the final action changes the workspace marker.
import { app } from 'electron'
import { createHash,randomUUID } from 'node:crypto'
import { copyFileSync,readFileSync,writeFileSync,mkdtempSync } from 'node:fs'
import { homedir,tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { initializeSyncProviderStore, loadSyncProvider } from '../src/main/sync/providerConfigStore'
import { S3ObjectStore } from '../src/main/sync/s3ObjectStore'
import { publishV2Bootstrap } from '../src/main/sync/logicalCheckpointTransport'
import type { SyncObjectStore } from '../src/main/sync/objectStore'
app.setPath('userData',mkdtempSync(join(tmpdir(),'ys-coordinator-')))
app.setName('移山看板（测试版）')
function requireState(ok:unknown,reason:string):asserts ok { if(!ok) throw Error('check-'+reason) }
async function run(){
 const profile=join(homedir(),'Library/Application Support/移山看板')
 const dir=process.env.YS_PAIR!
 const index=JSON.parse(readFileSync(join(profile,'workspaces.json'),'utf8'))
 const entry=index.workspaces.find((x:{id:string})=>x.id===index.currentId)
 const db=new DatabaseSync(join(entry.directoryPath,'data.sqlite'),{readOnly:true})
 const meta=(key:string)=>String(db.prepare('SELECT value FROM metadata WHERE key=?').get(key)?.value)
 const id=meta('workspace_sync_id'),old=meta('sync_v2_generation')
 requireState(/^[\w-]+$/.test(id)&&/^[\w-]+$/.test(old),'identity')
 initializeSyncProviderStore(profile)
 const config=await loadSyncProvider(index.currentId)
 requireState(config,'provider')
 const store=new S3ObjectStore(config)
 const key='yishankanban-sync/protocols/'+id+'.json'
 const {bytes,etag}=await store.readVersion(key)
 const source=JSON.parse(bytes.toString())
 requireState(source.version===2&&source.workspaceId===id&&source.generation===old&&meta('sync_protocol')==='2','marker')
 const root='yishankanban-sync/v2/'+id+'/'
 async function heads(){
   const prefix=root+old+'/streams/'
   const latest:Record<string,number>={}
   let cursor:string|null=null
   do{
     const page=await store.list(prefix,cursor,1000)
     for(const name of page.keys){
       const m=name.slice(prefix.length).match(/^([\w-]+)\/(?:\d{20}~)?(\d{20})-[0-9a-f]{64}\.json$/)
       requireState(m,'stream')
       latest[m[1]]=Math.max(latest[m[1]]||0,Number(m[2]))
     }
     cursor=page.nextCursor
   }while(cursor)
   return latest
 }
 const action=process.env.YS_ACTION||'check'
 const pos=String(db.prepare('SELECT cursor FROM v2_progress').get()?.cursor)
 const prior=JSON.parse(pos)
 const verify=async()=>{
   const remote=await heads()
   const exact=prior.generation===old&&Object.keys(remote).length===2&&Object.keys(prior.through).length===2&&Object.entries(remote).every(([k,n])=>prior.through[k]===n)
   console.log('streams',Object.keys(remote).length,'aligned',exact)
   requireState(exact,'heads')
 }
 await verify()
 if(action==='check'){
   const test='yishankanban-sync/probes/'+randomUUID()+'/etag'
   await store.put(test,Buffer.from('1'),{ifNoneMatch:'*'})
   try{
     const v=await store.readVersion(test)
     try{await store.put(test,Buffer.from('2'),{ifMatch:'"00000000000000000000000000000000"'})}catch{}
     console.log('conditional write enforced',Buffer.from((await store.get(test))!).equals(v.bytes))
   }finally{await store.delete(test)}
   return
 }
 const permit=(name:string)=>JSON.parse(readFileSync(join(dir,name+'.copy.slots-v2'),'utf8'))
 const mac=permit('mac'),phone=permit('ios'),generation=mac.generation
 requireState(/^slots2-[0-9a-f-]{36}$/.test(generation)&&mac.replica!==phone.replica&&meta('replica_id')===mac.replica,'replicas')
 for(const p of [mac,phone])requireState(p.workspace===id&&p.previous===old&&p.generation===generation&&p.cursorHash===createHash('sha256').update(pos).digest('hex')&&p.replica in prior.through,'permit')
 requireState(!db.prepare('SELECT 1 FROM v2_outbox UNION ALL SELECT 1 FROM v2_inbox LIMIT 1').get(),'pending')
 const next=Buffer.from(JSON.stringify({...source,version:3,generation}))
 const target=root+generation+'/'
 const fence:SyncObjectStore={
  get:async k=>k===key?next:store.get(k),
  put:async(k,v,opt)=>{requireState(k.startsWith(target),'scope');await store.put(k,v,opt)},
  delete:async k=>{requireState(k.startsWith(target),'scope');await store.delete(k)},
  list:(...args)=>store.list(...args)
 }
 const backup=join(dir,'previous-marker.json')
 if(action==='stage'){
   writeFileSync(backup,bytes,{mode:0o600,flag:'wx'})
   await publishV2Bootstrap(fence,id,generation,async path=>copyFileSync(join(dir,'seed.sqlite'),path))
   console.log('seed verified')
   return
 }
 requireState(action==='publish'&&process.env.YS_ACTIVATE===generation&&readFileSync(backup).equals(bytes),'approval')
 // Some S3-compatible providers accept a stale If-Match. Keep both apps
 // stopped from the final local snapshot through marker readback.
 requireState(readFileSync(join(entry.directoryPath,'data.sqlite.slots-v2')).equals(readFileSync(join(dir,'mac.copy.slots-v2'))),'mac-install')
 requireState(readFileSync(join(dir,'phone-readback')).equals(readFileSync(join(dir,'ios.copy.slots-v2'))),'phone-install')
 requireState(await store.get(target+'bootstrap/latest.json'),'missing-seed')
 requireState((await store.list(target+'streams/')).keys.length===0,'nonempty')
 await verify()
 requireState((await store.readVersion(key)).bytes.equals(bytes),'drift')
 await store.put(key,next,{ifMatch:etag})
 requireState((await store.readVersion(key)).bytes.equals(next),'readback')
 console.log('marker verified')
}
app.whenReady().then(run).then(()=>app.exit(0)).catch(e=>{console.error(e.message?.startsWith('check-')?e.message:e.name);app.exit(1)})
