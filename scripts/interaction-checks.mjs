// Each constraint is backed by behavior tests. A renamed, disabled or skipped
// witness must be replaced explicitly instead of turning into an empty suite.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
export const witnesses = {
  'PERF-01': ['TestInteractionQueryPlan', 'exact execution evaluation never traverses unrelated resident cards'],
  'PERF-02': ['TestHierarchyIncremental', 'incremental replacement matches a full rebuild'],
  'PERF-03': ['local create targets one mounted kanban', 'testScopedRemoteRefresh'],
  'PERF-04': ['foreground FIFO overtakes queued maintenance', 'testRemoteBurstTakesPriorityOverIdle'],
  'PERF-05': ['project typing preserves IME drafts', 'maxTickMS='],
  'PERF-06': ['TestHierarchyFilteredCursor', 'testSlowKanbanCannotAppendAfterNavigation'],
  'PERF-07': ['TestCompletionReminderBranchWithCompactSlots', 'testCardConflictReloadsOnlyLatestAffectedCard'],
  'PERF-08': ['TestStatisticsPersistence', 'testTodayDiscardsLateWorkspace'],
  'PERF-09': ['one idle dispatcher coalesces requests', 'testLateProjectFailureCannotReplaceNewerSelection'],
  'PERF-10': ['slow completion hides a filtered leaf', 'testCompletionFeedbackStartsAfterWriteAndClears',
    'continuous completion keeps adjacent rows mounted on every sampled frame',
    'project switching never commits an empty kanban frame',
    'page appends do not cancel pending execution checks or flash earlier rows',
    'execution rechecks and retry keep the task card height stable',
    'kanban visibility changes do not reset the viewport scroll',
    'task details accept Shift+Enter, ignore IME confirmation and save on Enter',
    'testInlineSelectionTogglesOneRowAndClearsWhenLeavingWorkspace',
    'testFailedRefreshKeepsVisibleKanbanAndChildren',
    'testRapidCompletionPublishesOnceWithoutBlankRefresh',
    'testCompletionRefreshKeepsVisibleStatusRowsUntilReplacement',
    'testGlobalCardListIgnoresSupersededPageAndPreservesCountOnRetry']
}
export function verifyCoverage(log) {
  const passed = log.split('\n').filter(line => /✔|✓|--- PASS:|^Test Case .* passed |^PERF ios\.|^ok [0-9]+ - /.test(line)
    && !/# skip|# todo/i.test(line)).join('\n').toLowerCase()
  for (const [id, checks] of Object.entries(witnesses)) {
    for (const check of checks) assert.ok(passed.includes(check.toLowerCase()), id + ' missing ' + check)
  }
}

// Only parse emitted metrics, never Xcode build lines containing -D YISHAN_PERF.
export function performanceLines(log) {
  return log.split('\n').flatMap(line => {
    const match = line.match(/(?:^|:\s+)(PERF (?:mac|ios|kernel|editor)\..+)$/)
    return match ? [match[1]] : []
  })
}

export function performanceSummary(lines) {
  const notes = []
  for (const line of lines) {
    if (line.startsWith('PERF ios.ui.')) {
      notes.push('### iOS 模拟器', '', '|操作|模型耗时（毫秒）|','|---|---:|')
      for (const [,op,time] of line.matchAll(/ui\.(\w+)=(\d+)/g)) notes.push('|'+op+'|'+time+'|')
      notes.push('', '- 看板刷新 ' + line.slice(line.indexOf('rows=')))
      if (line.includes('statusFrames=')) notes.push('- 状态列表 ' + line.slice(line.indexOf('statusFrames='), line.indexOf(' open=')))
    } else if (!/^PERF mac\.(?:ipc|kernel|queue|longtask|frame|feedback)\./.test(line)) {
      notes.push('- ' + line)
    }
  }
  return notes
}

// P0–P2 reference run. Each row specifies workload, measurement,
// minimum sample count, reference ms, noise allowance ms and absolute ceiling.
export const budgets = [
  ['kernel.completion','p95',20,5.27,5,25],
  ['mac.completion','max',3,322,35,400],
  ['mac.search','ms',1,99.1,55,200],
  ...['title','content','new title'].flatMap(field => [
    ['mac.typing','p95',40,0.2,2,8,field],
    ['mac.typing','frame95',40,9.5,10,40,field]
  ]),
  ['editor.input','p95',40,0.30,2,8],
  ['ios.ui','p95MS',40,35.49,20,100],
  ['ios.ui','maxTickMS',40,81.03,35,200],
  ['ios.ui','ui.toggleVisibleCard',40,329,35,400],
  ['ios.ui','ui.loadProjectStatistics',40,56,40,200]
]

export function checkBudgets(log, rules = budgets) {
  const lines = performanceLines(log)
  const values = (line, key) => line.split(/\s+/).filter(s=>s.startsWith(key+'='))
    .map(s => s.slice(key.length+1)).map(v=>/^\d+(?:\.\d+)?(?:ms)?$/.test(v)?Number(v.replace(/ms$/,'')):NaN)
  return rules.map(([name,key,n,ref,noise,hard,field])=>{
    const label = [name,field,key].filter(Boolean).join(' ')
    const rows = lines.filter(s => (name==='ios.ui'?s.startsWith('PERF ios.ui.'):s.startsWith('PERF '+name+' '))
      && (!field || s.includes(' field='+field+' ')))
    assert.ok(rows.length,label+' missing')
    let worst=0
    for(const row of rows){
      const size=values(row,'n')
      assert.ok(size.length===1 && Number.isInteger(size[0]) && size[0]>=n,label+' incomplete')
      if(name==='ios.ui') assert.deepEqual(values(row,'rows'),[1000])
      const samples=values(row,key)
      assert.ok(samples.length && samples.every(Number.isFinite),label+' invalid')
      worst=Math.max(worst,...samples)
    }
    const limit=Math.min(hard,ref*1.5+noise)
    assert.ok(worst<=limit,label+' regression '+worst+' ms > '+limit+' ms')
    return {label,worst,ref,limit}
  })
}

export function verifyVolume(log) {
  const runs=log.split('\n').filter(l=>l.startsWith('--- PASS: ')).map(l=>l.split(' ')[2])
  for(const test of ['QueryAudit','QueryAuditMixed','ProjectStatusRunSummary','HierarchyConcurrentSnapshots',
    'StatisticsIndexConcurrent','SyncV2BusinessConcurrent','NoteConcurrentDevices','StatisticsMillion','StatisticsCompactMillion']){
    assert.ok(runs.includes('Test'+test),'missing volume test '+test)
  }
  assert.match(log,/generated 1000000 /)
  const results=[...log.matchAll(/qa_query_audit_test\.go:\d+: (\S+) (\S+) ([a-f0-9]{64})$/gm)]
  const manifest=JSON.parse(readFileSync(new URL('../tests/fixtures/performance/query-million-v1.json',import.meta.url),'utf8'))
  const names=new Set(results.map(m=>m[1]))
  assert.equal(names.size,results.length,'duplicate query samples')
  const actual=new Map(results.map(m=>[m[1],m[3]]))
  for(const [name,digest] of Object.entries(manifest)) assert.equal(actual.get(name),digest,'query result drift '+name)
  assert.ok(names.size>=56,'incomplete query audit')
  for(const name of ['project-status.cards.list','schedule.cards.list','overdue.cards.list','statistics.tasks','search.query','calendar.cards.list']){
    assert.ok(names.has(name),'missing '+name)
  }
  // First post-optimization million-slot references, in milliseconds.
  const baseline = {'project-status.cards.list':263,'cards.root.list':186,'statistics.tasks':2700,'tags.cards.count':218}
  return results.map(([,name,time])=>{
    const match=/^(\d+(?:\.\d+)?)(ns|µs|ms|s)$/.exec(time)
    assert.ok(match,'invalid query duration '+name)
    const ms=Number(match[1])*({ns:1e-6,'µs':1e-3,ms:1,s:1000})[match[2]]
    assert.ok(Number.isFinite(ms))
    if(Object.hasOwn(baseline,name)){
      const limit=baseline[name]*1.5+100
      assert.ok(ms<=limit,name+' regression '+ms+' ms > '+limit+' ms')
      return {name,ms,reference:baseline[name],limit}
    }
    return {name,ms}
  })
}

// Require evidence from the rendered lists and the independent Swift model run.
// A successful test title alone cannot prove the sampler was enabled.
export function verifyStability(log) {
  const lines = performanceLines(log)
  function sample(prefix) {
    const rows = lines.filter(line => line.startsWith('PERF ' + prefix))
    assert.equal(rows.length, 1, prefix + ' requires one stability sample')
    return key => {
      const values = rows[0].split(/\s+/).filter(part => part.startsWith(key + '='))
      assert.equal(values.length, 1, prefix + ' missing or duplicate ' + key)
      const text = values[0].slice(key.length + 1)
      assert.match(text, /^\d+(?:\.\d+)?$/, prefix + ' invalid ' + key)
      return Number(text)
    }
  }
  const mac = sample('mac.stability ')
  assert.equal(mac('n'), 3)
  assert.ok(mac('frames') > 3 && mac('drift') <= 1)
  for (const key of ['blank', 'busy', 'remount', 'pages']) assert.equal(mac(key), 0, 'mac.' + key)
  assert.equal(mac('writes'), 3)
  const model = sample('ios.model.stability ')
  for (const key of ['n', 'writes', 'contexts', 'pageReads']) assert.equal(model(key), 1, 'ios.model.' + key)
  assert.equal(model('snapshots'), 2)
  assert.equal(model('spinners'), 0)
  assert.ok(model('feedbackMS') <= 100 && model('settledMS') <= 400)
  const ios = sample('ios.ui.')
  assert.ok(ios('statusFrames') >= 3 && ios('drift') <= 1)
  assert.equal(ios('missing'), 0)
  assert.equal(ios('removed'), 1)
  assert.equal(ios('reappeared'), 0)
}
