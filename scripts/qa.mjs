import { checkBudgets, verifyVolume, verifyCoverage, verifyStability, performanceLines, performanceSummary } from './interaction-checks.mjs'
import { receiptReport } from './qa-receipts.mjs'
import { randomInt } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'

const [mode = 'quick', seed = String(randomInt(1, 2147483647)), size] = process.argv.slice(2)
const defaults = { performance: 1, sync: 1, 'sync-simulator': 1, 'sync-soak': 1440, quick: 250, fixed: 100000, mixed: 100000, storage: 100000, random: 10000, integration: 1000, ui: 0, soak: 480, release: 100000 }
const amount = Number(size ?? defaults[mode])
if (['mixed','fixed'].includes(mode) && amount%1000!==0) throw Error("混合测试次数必须是 1000 的整数倍")
if (!Object.hasOwn(defaults, mode) || !/^\d{1,10}$/.test(seed) || !Number.isSafeInteger(amount)
    || amount < (mode === 'ui' ? 0 : mode === 'storage' ? 4 : 1) || amount > (mode.endsWith('soak') ? 1440 : 1000000)) {
  throw Error('npm run qa -- performance|sync|sync-simulator|sync-soak|quick|fixed|mixed|storage|random|integration|ui|soak|release [seed] [steps or soak minutes]')
}
const root = resolve('test-results/qa')
mkdirSync(root, {recursive:true})
const output = mkdtempSync(join(root, mode + '-' + seed + '-'))
const replay = 'npm run qa -- ' + [mode, seed, amount].join(' ')
console.log(output, replay)
const git = (...args) => spawnSync('git', args, {encoding:'utf8'}).stdout.trim()
const meta = { replay, started:new Date().toISOString(), head:git('rev-parse','HEAD'), dirty:!!git('status','--porcelain'), platform:process.platform, node:process.version, results:[] }
const env = {...process.env, YS_QA_OUTPUT:output, GOCACHE:'/tmp/yishankanban-go-build-cache'}
delete env.YS_QA_STEPS
delete env.YS_QA_MINUTES
delete env.YS_QA_STORAGE_STEPS

function save() {
  writeFileSync(join(output,'results.json'), JSON.stringify(meta,null,2))
  writeFileSync(join(output,'report.md'), [
    '# 移山看板自动化测试', '',meta.started, meta.head + (meta.dirty?'（含未提交改动）':''), '', '`'+replay+'`','',
    '|检查|结果|秒|记录|','|---|---|---:|---|',
    ...meta.results.map(r=>'|'+r.name+'|'+r.status+'|'+r.seconds+'|[日志]('+r.name+'.log)|'),
    '', ...meta.results.flatMap(r => r.observations ?? []),
    '', mode === 'performance' ? 'Mac Electron、Swift、Go Kernel 与独立 iOS 模拟器。帧等待、IPC、模型操作和卡片消失时间分别统计，单位为毫秒。' :
      mode === 'sync-soak' ? '两个模拟副本使用桌面调度器和内存对象存储，按真实时间运行。' :
      mode === 'sync-simulator' ? '临时 iOS 模拟器与 Mac 内核通过本机模拟 S3 交互。' :
      mode === 'sync' ? '覆盖模拟时钟、临时数据库、内核和 Swift。模拟器和真实时间长测单独运行。' :
      '随机测试使用独立 SQLite 副本，在内核层传递操作。',
    '未验证真机和外网。运行中或中断的阶段不计通过。'
  ].join('\n'))
}
function run(name, command, args, options={}) {
  const item={name,status:'运行中',seconds:0}
  if (name === 'storage' || name === 'receipts') item.steps = Number(options.env.YS_QA_STORAGE_STEPS)
  meta.results.push(item);save()
  const log=join(output,name+'.log')
  const fd=openSync(log,'wx')
  const start=Date.now()
  console.log(name)
  const result=spawnSync(command,args,{env,stdio:['ignore',fd,fd],...options})
  closeSync(fd)
  item.seconds=(Date.now()-start)/1000
  item.status=result.status===0?'通过':'失败'
  if (name === 'mixed' || name === 'fixed') {
    item.steps = Number(options.env.YS_QA_MIXED_GROUPS) * 1000
    const lines = readFileSync(log,'utf8').split('\n').map(s=>s.match(/MIXED(?:_SETTLED)? .+/)?.[0]).filter(Boolean)
    item.observations = [name==='fixed'?'### SG-03 固定业务量混合编辑':'### SG-03 混合业务与离线重放', '', ...lines.map(s=>'- '+s)]
    if (result.status===0 && (!lines.some(s=>s.startsWith('MIXED edits='+item.steps+' ')) ||
      lines.filter(s=>s.startsWith('MIXED_SETTLED ')).length!==2)) {
      result.status=1
      item.status='采样不完整'
    }
  }
  if (name === 'storage') {
    const samples = [...readFileSync(log, 'utf8').matchAll(/QA_STORAGE (.+)/g)]
    item.samples = samples.map(([,line]) => Object.fromEntries(line.trim().split(/ +/).map(pair => {
      const [key,value] = pair.split('=')
      return [key,key === 'phase' ? value : Number(value)]
    })))
    item.observations = [
      '### 存储增长', '',
      '|阶段|次数|数据库与 WAL 字节|已用页字节|字段旧值|同步回执|',
      '|---|---:|---:|---:|---:|---:|',
      ...item.samples.map(s => `|${s.phase}|${s.steps}|${s.bytes}|${s.liveBytes}|${s.history}|${s.receipts}|`),
      '', '本阶段验证字段历史和空同步。双端回执增长见 SG-03，百万规模、离线重连和十年模拟另行验收。'
    ]
    if (result.status === 0 && !item.samples.some(s => s.phase === 'idle-end' && s.steps === item.steps)) {
      result.status = 1
      item.status = '失败'
      item.error = '缺少完整存储采样'
    }
  }
  if (name === 'receipts') {
    const report = receiptReport(readFileSync(log,'utf8'),item.steps)
    item.sg03 = report.status
    item.samples = report.samples
    item.slopes = report.slopes
    item.linear = report.linear
    item.observations = report.observations
    if (result.status === 0 && (!report.complete || report.linear.length)) {
      result.status = 1
      item.status = report.status
      item.error = 'SG-03 ' + report.status
    }
  }
  if (name === 'sync-ui' || name === 'sync-simulator') {
    const expected = name === 'sync-ui' ? 'SYNC-RECOVERY Mac failures=2 recovered=1 calls=4' :
      'SYNC-RECOVERY iOS denied=2 recovered=1 lists=3'
    const witnesses = readFileSync(log, 'utf8').split('\n').filter(line => line.trim() === expected)
    if (result.status === 0 && witnesses.length !== 1) {
      item.status = '缺少异常恢复验证'
      result.status = 1
    }
    item.observations = witnesses.map(line => '- ' + line.trim())
  }
  if (name === 'electron' || name === 'test-contracts' || name === 'sync-contracts') {
    const lines = readFileSync(log, 'utf8').split('\n')
    item.observations = lines.filter(line => /^ℹ (tests|pass|fail|skipped) |^ +\d+ (passed|failed|skipped)|^Continuous typing,/.test(line))
      .map(line => '- ' + name + ' ' + line.trim())
  }
  if (mode === 'performance' && ['interaction-kernel','electron','interaction-ios','check-ios-rich-editor','test-kernel-swift'].includes(name)) {
    const lines = performanceLines(readFileSync(log, 'utf8'))
    item.observations ??= []
    item.observations.push(...performanceSummary(lines))
    if (!lines.length && result.status === 0) {
      item.status = '采样不完整'
      result.status = 1
    }
  }
  if (name === 'sync-soak' && result.status === 0) {
    const samples = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    if (samples.length !== amount || samples.some((s, i) => s.minute !== i + 1 || !Number.isFinite(s.elapsedMs))) {
      item.status = '采样不完整'
      result.status = 1
    } else {
      item.observations = ['- 完成双向同步 ' + amount + ' 轮，最长耗时 ' +
        Math.ceil(Math.max(...samples.map(s => s.elapsedMs))) + ' 毫秒。']
    }
  }
  if(result.status!==0){
    process.exitCode=1
    item.error ??= result.error?.message||result.signal||result.status
    console.error(name,item.error,readFileSync(log,'utf8').slice(-650))
  }
  save()
  return result.status===0
}
const npm=name=>run(name.replaceAll(':','-'),'npm',['run',name])
const extended=['integration','release'].includes(mode)
const syncMode = mode === 'sync' || mode === 'sync-simulator' || mode === 'sync-soak'
if (syncMode) {
  const compiled = run('sync-compile','node_modules/.bin/tsc',['-p','tsconfig.contract-tests.json'])
  if (compiled && mode === 'sync-soak') {
    run('sync-soak','node',['scripts/sync-soak.cjs',String(amount)])
  } else if (compiled && npm('build:kernel')) {
    if (mode === 'sync') {
      const suites = ['crossPlatformBootstrap','deviceSync','focusStateSync','reminderSyncMigration',
        'remoteHierarchySync','syncIdentity','cloudAccess','syncRecovery','syncWake','v2Bootstrap','workspaceSyncBarrier','workspaceSyncControl']
      run('sync-contracts','node',['--test',...suites.map(s => '.contract-test-dist/tests/contracts/'+s+'.test.js')])
      run('sync-bridge','node',['scripts/test-sync-v2-bridge.cjs'])
      run('sync-kernel','go',['test','-count=1','./internal/syncv2','./internal/workspace','./mobilebridge',
        '-run','Sync|Concurrent|Offline|Reconnect|Replay'],{cwd:'kernel'})
      run('sync-compat','node',['scripts/run-kernel-compat-tests.mjs'])
      npm('test:kernel:swift')
      npm('check:ios:interactions')
      if (run('sync-bundle', 'node_modules/.bin/electron-vite', ['build'])) {
        run('sync-ui', 'node_modules/.bin/playwright', ['test', 'tests/e2e/sync-recovery.spec.ts',
          '--retries=0', '--workers=1', '--reporter=list', '--output='+join(output,'artifacts')],
          {env:{...env,YS_UI_TIMINGS:'1'}})
      }
    } else if (npm('check:kernel:ios')) {
      run('sync-simulator','node',['scripts/test-sync-simulator.mjs'])
    }
  }
}
if(mode==='quick'||extended||mode==='performance') {
  run('interaction-checks','node',['--test','scripts/interaction-checks.test.mjs'])
  run('interaction-kernel','go',['test','-count=1','-v','./internal/workspace',
    '-run','^Test(Interaction.*|HierarchyIncremental|HierarchyFilteredCursor|CompletionReminderBranchWithCompactSlots|StatisticsPersistence)$'],{cwd:'kernel'})
}
if(mode==='release') run('performance','node',['scripts/qa.mjs','performance',seed])
if(mode==='performance') {
  run('interaction-volume','go',['test','-count=1','-v','-timeout=20m','./internal/workspace',
    '-run','^Test(QueryAudit|QueryAuditMixed|ProjectStatusRunSummary|HierarchyConcurrentSnapshots|StatisticsIndexConcurrent|SyncV2BusinessConcurrent|NoteConcurrentDevices|StatisticsMillion|StatisticsCompactMillion)$'],
    {cwd:'kernel',env:{...env,YS_QUERY_MILLION:'1',YS_STATS_MILLION:'1'}})
  run('interaction-overlap','npm',['run','test:stress:mixed','--','--interrupt-manifest'])
  npm('check:architecture')
  npm('check:kernel-contracts')
  const contracts = npm('test:contracts')
  npm('test:kernel:swift')
  npm('check:ios:interactions')
  npm('check:ios:rich-editor')
  if (contracts && npm('build:kernel:ios') && npm('check:kernel:ios')) {
    run('interaction-ios','node',['scripts/test-sync-simulator.mjs','--performance'])
  }
}
if(mode==='quick'||extended) {
  npm('check:kernel-contracts')
  if (npm('test:contracts')) run('sync-bridge','node',['scripts/test-sync-v2-bridge.cjs'])
}
if (mode === 'storage' || mode === 'quick' || extended) {
  const steps = mode === 'storage' ? amount : mode === 'release' ? 100000 : extended ? 1000 : 100
  run('receipts','go',['test','-v','-count=1','-timeout=1h','./internal/workspace','-run','^TestQAReceiptGrowth$'],
    {cwd:'kernel',env:{...env,YS_QA_STORAGE_STEPS:String(steps)}})
  run('storage','go',['test','-v','-count=1','-timeout=1h','./internal/syncv2','-run','^TestQAStorageGrowth$'],
    {cwd:'kernel',env:{...env,YS_QA_STORAGE_STEPS:String(steps)}})
}
if (['mixed','fixed'].includes(mode) || mode==='release' || (mode==='storage' && amount>=100000)) {
  const groups = mode==='release' ? 100 : Math.floor(amount/1000)
  if (mode!=='mixed') run('fixed','go',['test','-v','-count=1','-timeout=1h','./internal/workspace','-run','^TestQAMixedFixed$'],
    {cwd:'kernel',env:{...env,YS_QA_MIXED_GROUPS:String(groups)}})
  if (mode!=='fixed') run('mixed','go',['test','-v','-count=1','-timeout=1h','./internal/workspace','-run','^TestQAMixedRetention$'],
    {cwd:'kernel',env:{...env,YS_QA_MIXED_GROUPS:String(groups)}})
}
if(!syncMode && !['soak','ui','storage','mixed','fixed','performance'].includes(mode)){
  run('random','go',['test','-v','-count=1','-timeout=12h','./internal/workspace','-run','^TestQADisconnectedEdits$'],
    {cwd:'kernel',env:{...env,YS_QA_SEED:seed,YS_QA_STEPS:String(amount)}})
}
if(extended){
  npm('test:kernel')
  npm('test:kernel:compat')
  npm('check:ios:note-recovery')
  npm('typecheck')
  npm('test:kernel:swift')
  npm('check:ios:interactions')
  if (mode === 'release' && npm('check:kernel:ios') &&
      meta.results.some(item => item.name === 'test-contracts' && item.status === '通过')) {
    run('sync-simulator','node',['scripts/test-sync-simulator.mjs'])
  }
}
if(extended||mode==='ui'||mode==='soak'||mode==='performance'){
  const files=mode==='performance'?'completion-feedback kanban-layout-stability task-content-enter required-parent-completion-choice project-typing project-statistics project-switch-stability hover-response child-overflow view-drag search-session now-view calendar-reliability note-list-save undo-redo'.split(' ').map(name=>'tests/e2e/'+name+'.spec.ts'):mode==='soak'?['qa-soak.spec.ts']:mode==='release'?[]:[
    'completion-feedback','required-parent-completion-choice','project-typing','overdue-range-startup','note-continuous-save','data-settings','cloud-provider','sync-conflict-dialog','project-switch-stability','local-execution-and-close','note-delete-safety','workspace-write-isolation']
  if(npm('build:kernel') && run('bundle','node_modules/.bin/electron-vite',['build'])){
    run('electron','node_modules/.bin/playwright',['test',...files,...(mode==='performance'?['--reporter=list','--timeout=90000','--retries=0']:[]),'--workers=1','--output='+join(output,'artifacts')],
      {env:mode==='performance'?{...env,YS_UI_TIMINGS:'1'}:mode==='soak'?{...env,YS_QA_MINUTES:String(amount)}:env})
  }
}
if (mode === 'performance') {
  const logs = ['check-ios-rich-editor','test-contracts','interaction-kernel','electron','interaction-ios','test-kernel-swift']
  try {
    const log = logs.map(name => readFileSync(join(output,name+'.log'),'utf8')).join('\n')
    verifyCoverage(log)
    verifyStability(log)
    const audit = verifyVolume(readFileSync(join(output,"interaction-volume.log"),"utf8"))
    writeFileSync(join(output,"query-audit.json"),JSON.stringify(audit,null,2))
    const comparisons = checkBudgets(log)
    writeFileSync(join(output,'budgets.json'), JSON.stringify(comparisons,null,2))
    meta.results.push({name:'budgets',status:'通过',seconds:0,observations:comparisons.map(x=>'- '+x.label+' '+x.worst.toFixed(2)+' ms / '+x.limit.toFixed(2)+' ms')})
    writeFileSync(join(output,'budgets.log'),JSON.stringify(comparisons))
    meta.results.push({name:'PERF-01–10',status:'通过',seconds:0})
  } catch (error) {
    meta.results.push({name:'PERF-01–10',status:'失败',seconds:0,error:String(error)})
    process.exitCode=1
    console.error(error)
  }
  writeFileSync(join(output,'PERF-01–10.log'),JSON.stringify(meta.results.at(-1)))
  save()
}
console.log(join(output,'report.md'))
