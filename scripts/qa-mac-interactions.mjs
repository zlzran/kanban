import { _electron } from '@playwright/test'
import { constants, copyFileSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { once } from 'node:events'
import assert from 'node:assert/strict'
const source = process.argv[2]
const config = JSON.parse(readFileSync(join(source,'probe.json'),'utf8'))
const user = mkdtempSync(join(tmpdir(),'ys-mac-perf-'))
const db = join(user, 'workspaces', 'isolated')
let app
try {
  mkdirSync(db,{recursive:true})
  copyFileSync(join(source,'probe.sqlite'),join(db,'data.sqlite'),constants.COPYFILE_FICLONE)
  const t = new Date().toISOString()
  writeFileSync(join(user,'workspaces.json'),JSON.stringify({version:1,currentId:'bench',
    workspaces:[{id:'bench',name:'bench',directoryPath:db,createdAt:t,lastOpenedAt:t}]}))
  const start = performance.now()
  app = await _electron.launch({args:['.', '--user-data-dir='+user],env:{...process.env,YISHANKANBAN_E2E:'1',YISHANKANBAN_TEST_FREE:'0'},timeout:60000})
  assert.equal(realpathSync(await app.evaluate(({app})=>app.getPath('userData'))), realpathSync(user))
  await app.firstWindow()
  for(let i=0;i<300&&!app.windows().some(w=>w.url().endsWith('index.html'));i++) await new Promise(r=>setTimeout(r,100))
  const p = app.windows().find(w=>w.url().endsWith('index.html'))
  p.setDefaultTimeout(60000)
  await p.waitForSelector('.app-shell')
  const open = performance.now()-start
  assert.equal(realpathSync(await p.evaluate(async()=> (await window.api.getDatabaseInfo()).path)),realpathSync(join(db,'data.sqlite')))
  const tab = p.locator('.project-tab',{hasText:/^移山$/}).first()
  if(!await tab.isVisible())await p.getByRole('button',{name:'项目',exact:true}).first().click()
  const switching = performance.now()
  await tab.click()
  await p.locator('.board-column .card-item').first().waitFor()
  const project = performance.now()-switching
  const result = await p.evaluate(async ({board,project,count,stamp})=>{
    const a=window.api, samples={}
    const statuses=['waiting','staged','in_progress','done','abandoned']
    const q={projectIds:[],statuses:['waiting','in_progress'],now:stamp,flaggedOnly:false,mergeRepeats:false}
    const midnight=stamp.slice(0,10)+'T00:00:00.000Z'
    const date=new Date(midnight)
    const start=(n)=>new Date(+date-n*86400000).toISOString()
    const page=async()=>{
      const rows=await a.loadBoardCardPage(board,null,40,{statuses,cardTypes:['task','directory','recurrence_rule'],now:stamp})
      if(rows.rootCount!==Number(count)||new Set(rows.cards.map(r=>r.id)).size!==Math.min(40,Number(count)))throw Error('root consistency')
    }
    const measure=async(name,job)=>{
      const t=performance.now()
      try { await job() } catch { throw Error('failed '+name) }
      ;(samples[name]??=[]).push(performance.now()-t)
    }
    await measure('preflight',page)
    for(const phase of ['idle.','busy.']){
      for(let i=0;i<20;i++){
        const background=phase==='busy.'? Promise.all([a.loadSyncStatus(),a.loadImportantCards({projectIds:[],statuses:q.statuses,mergeRepeats:false,now:stamp},null,40)]):null
        await Promise.all([background,measure(phase+'board',page)])
        if(i%4)continue
        await measure(phase+'status',()=>a.loadProjectStatusCards({projectId:project,now:stamp,mergeWaitingRepeats:false,statuses},null,60))
        await measure(phase+'statistics',()=>a.loadTaskStatistics([project],stamp,midnight,start((date.getUTCDay()+6)%7),stamp.slice(0,7)+'-01T00:00:00Z',stamp.slice(0,4)+'-01-01T00:00:00Z'))
        await measure(phase+'calendar',()=>a.loadCalendarCards({projectIds:[],flaggedOnly:false,now:stamp,statuses,rangeStart:midnight,rangeEnd:start(-1)},null,60))
        await measure(phase+'search',()=>a.searchWorkspace('移山',{resultTypes:['project','board','card'],lifecycles:['active'],cardStatuses:statuses,flaggedOnly:false,mergeRepeats:false,projectId:null},null,50))
        await measure(phase+'important',()=>a.loadImportantCards({projectIds:[],statuses:q.statuses,mergeRepeats:false,now:stamp},null,40))
        await measure(phase+'overdue',()=>a.loadOverdueCards(q,null,40))
        await measure(phase+'schedule',()=>a.loadScheduleCards(q,null,40))
      }
    }
    await measure('postflight',page)
    return samples
  },config)
  const elapsed=[], ids=new Set()
  for(let i=0;i<3;i++){
    const button=p.locator('.board-column').filter({has:p.getByText('视图',{exact:true})}).first().locator('.card-item .status-check.in_progress:not(.waiting):enabled').first()
    await button.scrollIntoViewIfNeeded()
    const [ms,id]=await button.evaluate(async b=>{
      const row=b.closest('.card-item'),t=performance.now()
      b.click()
      while(row.isConnected && performance.now()-t<8000)await new Promise(requestAnimationFrame)
      if(row.isConnected)throw Error('row still visible')
      return [performance.now()-t,row.dataset.pageFocusId]
    })
    assert.ok(id && !ids.has(id))
    ids.add(id)
    elapsed.push(ms)
  }
  const verify = new DatabaseSync(join(db,'data.sqlite'),{readOnly:true})
  try {
    const completed = verify.prepare("SELECT count(*) AS n FROM workspace_items WHERE status='done' AND id IN (?,?,?)")
    for(let i=0;i<100 && completed.get(...ids).n!==3;i++) await new Promise(r=>setTimeout(r,50))
    assert.equal(completed.get(...ids).n,3)
    assert.equal(verify.prepare('PRAGMA quick_check').get().quick_check,'ok')
  } finally { verify.close() }
  console.log(JSON.stringify({state:'ok',samples:{...result,open:[open],project:[project],completion:elapsed}}))
}finally{
  if(app){
    const child=app.process()
    if(child.exitCode===null && !child.signalCode){const exited=once(child,'exit'); child.kill('SIGKILL');await exited}
  }
  rmSync(user,{recursive:true,force:true,maxRetries:5})
}
