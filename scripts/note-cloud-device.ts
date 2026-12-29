// Short-lived, per-object permissions for the notecloud test binary only.
import { app } from 'electron'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { SignatureV4 } from '@smithy/signature-v4'
import { HttpRequest } from '@smithy/core/protocols'
import { S3Client } from '@aws-sdk/client-s3'
import { initializeSyncProviderStore, loadGlobalSyncProvider } from '../src/main/sync/providerConfigStore'
import { S3ObjectStore } from '../src/main/sync/s3ObjectStore'
const temp = mkdtempSync(join(tmpdir(),'note-probe-'))
app.setPath('userData',temp)
app.setName('Yishan Kanban')
async function run() {
 const dir=process.env.NOTE_CLOUD_DIR
 if (!dir) throw Error()
 initializeSyncProviderStore(join(homedir(),'Library/Application Support/Yishan Kanban'))
 const config=await loadGlobalSyncProvider()
 if (!config || !config.endpoint.startsWith('https://')) throw Error()
 const finish=process.argv.includes('--finish')
 const marker=join(dir,'session')
 const id=finish?readFileSync(marker,'utf8'):randomUUID()
 if(!/^[0-9a-f-]{36}$/.test(id)) throw Error()
 const prefix='yishankanban-sync/probes/'+id+'/'
 const store=new S3ObjectStore(config)
 const files=['seed','ready','start','mac','ios','macResult','iosResult']
 try {
  const keys=(await store.list(prefix)).keys
  if(finish) {
   for(const key of keys){
    if(!files.some(name=>key===prefix+name)) throw Error()
    await store.delete(key)
   }
   if((await store.list(prefix)).keys.length)throw Error()
   for(const name of ['mac.links','ios.links','session'])rmSync(join(dir,name),{force:true})
   console.log('Cleaned and verified',keys.length)
   return
  }
  if(keys.length)throw Error()
  writeFileSync(marker,id,{flag:'wx',mode:0o600})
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

 for(const peer of ['mac','ios']){
  const links:Record<string,string>={}
  for(const file of files){
   const mac=['seed','start','mac','macResult'].includes(file)
   const method=mac===(peer==='mac')?'PUT':'GET'
   links[method+file]=await sign(method,file)
  }
  writeFileSync(join(dir,peer+'.links'),JSON.stringify(links),{flag:'wx',mode:0o600})
 }
 sdk.destroy()
 console.log('Isolated links ready')
 } finally { store.destroy() }
}
app.whenReady().then(run).then(()=>app.exit(0)).catch(()=>{console.error('Probe configuration or cleanup failed');app.exit(1)})
