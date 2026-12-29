// Isolated device probe. Never send permanent credentials to the test app.
import { publishV2Bootstrap, downloadLatestWorkspaceBootstrap } from '../src/main/sync/logicalCheckpointTransport'
import { copyFileSync, rmSync } from 'node:fs'
import { app } from 'electron'
import { mkdtempSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { SignatureV4 } from '@smithy/signature-v4'
import { HttpRequest } from '@smithy/core/protocols'
import { S3Client } from '@aws-sdk/client-s3'
import { initializeSyncProviderStore, loadSyncProvider } from '../src/main/sync/providerConfigStore'
import { S3ObjectStore } from '../src/main/sync/s3ObjectStore'
app.setPath('userData',mkdtempSync(join(tmpdir(),'s5-test-')))
app.setName('移山看板（测试版）')
async function test(){
 const profile=join(homedir(),'Library/Application Support/移山看板')
 initializeSyncProviderStore(profile)
 const index=JSON.parse(readFileSync(join(profile,'workspaces.json'),'utf8'))
 const config=await loadSyncProvider(index.currentId)
 if (!config) throw Error()
 const store=new S3ObjectStore(config)
 const root='yishankanban-sync/probes/'
 const directory='build/native/v2qa/'
 const links=directory+'links.json'
 if(process.env.S5_FINISH){
  const id=JSON.parse(readFileSync(links,'utf8')).id
  if(!/^[a-f0-9-]{36}$/.test(id)) throw Error()
  const prefix=root+id+'/'
  try{
   if(process.env.S5_FINISH==='verify'){
    const bytes=await store.get(prefix+'phone.json')
    if(!bytes) throw Error()
    writeFileSync(directory+'phone.json',bytes)
   }
  }finally{
   for(const key of (await store.list(prefix)).keys) {
    if (!key.startsWith(prefix)) throw Error('scope')
    await store.delete(key)
   }
   if((await store.list(prefix)).keys.length) throw Error()
   unlinkSync(links)
   console.log('Isolated objects cleared')
  }
  return
 }
 const id=randomUUID()
 const prefix=root+id+'/'
 const sdk=new S3Client({region:config.region})
 const signer=new SignatureV4({region:config.region,service:'s3',credentials:{accessKeyId:config.accessKeyId,secretAccessKey:config.secretAccessKey,...(config.sessionToken?{sessionToken:config.sessionToken}:{})},sha256:sdk.config.sha256,uriEscapePath:false})
 async function sign(method:string,file:string){
  const url=new URL(config.endpoint)
  if(url.protocol!=='https:') throw Error()
  if(!config.pathStyle)url.hostname=config.bucket+'.'+url.hostname
  url.pathname='/'+[config.pathStyle?config.bucket:'',config.prefix?.replace(/^\/+|\/+$/g,''),prefix+file].filter(Boolean).join('/')
  const req=await signer.presign(new HttpRequest({method,protocol:url.protocol,hostname:url.hostname,path:url.pathname,headers:{host:url.host,'x-amz-content-sha256':'UNSIGNED-PAYLOAD'}}),{expiresIn:300})
  for(const [k,v] of Object.entries(req.query))url.searchParams.set(k,String(v))
  return url.href
 }
 const GET=await sign('GET','mac.json'),PUT=await sign('PUT','phone.json')
 writeFileSync(links,JSON.stringify({id}),{mode:0o600,flag:'wx'})
 const isolated=new S3ObjectStore({...config,prefix:[config.prefix,prefix].filter(Boolean).join('/')})
 const workspace='ea6acd31-c9b6-4375-b71f-10e1dc42381b'
 const generation='seed-test'
 const base='yishankanban-sync/v2/'+workspace+'/'+generation
 await isolated.put('yishankanban-sync/protocols/'+workspace+'.json',Buffer.from(JSON.stringify({version:2,workspaceId:workspace,generation})))
 await publishV2Bootstrap(isolated,workspace,generation,async dest=>copyFileSync(directory+'seed.sqlite',dest))
 await publishV2Bootstrap(isolated,workspace,generation,async ()=>{throw Error('duplicate seed')})
 const downloaded=await downloadLatestWorkspaceBootstrap(isolated,workspace)
 if(!downloaded)throw Error('missing')
 try {
  if(!readFileSync(downloaded.databasePath).equals(readFileSync(directory+'seed.sqlite'))) throw Error('readback')
 } finally {rmSync(downloaded.directoryPath,{recursive:true,force:true})}
 const json=async(key:string)=>JSON.parse(Buffer.from((await isolated.get(key))!).toString())
 const pointer=await json(base+'/bootstrap/latest.json')
 const meta=await json(pointer.manifestKey)
 if(meta.chunkCount!==1||!/^([a-f0-9]{32})$/.test(pointer.checkpointId))throw Error('fixture')
 const SEED=await sign('GET',base+'/checkpoints/'+pointer.checkpointId+'/bootstrap/00000000.bin')
 writeFileSync(links,JSON.stringify({GET,PUT,id,SEED,HASH:meta.sha256}),{mode:0o600})
 const bytes=readFileSync(directory+'mac.json')
 await store.put(prefix+'mac.json',bytes)
 const check=await fetch(GET)
 if(!check.ok||!Buffer.from(await check.arrayBuffer()).equals(bytes))throw Error('readback')
 console.log('Synthetic change pack ready')
}
app.whenReady().then(test).then(()=>app.exit(0)).catch(e=>{console.error(e.name,e.cause?.code,e.message==='readback'?'readback':'probe failed');app.exit(1)})
