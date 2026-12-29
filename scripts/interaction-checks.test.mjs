import { test } from 'node:test'
import assert from 'node:assert/strict'
import { performanceLines, performanceSummary, verifyCoverage, verifyStability, witnesses } from './interaction-checks.mjs'

test('architecture checks fail closed on missing, failed or skipped cases', () => {
  const cases = Object.values(witnesses).flat()
  const report = cases.map(name => '✓ ' + name)
  verifyCoverage(report.join('\n'))
  for (const [index, name] of cases.entries()) {
    for (const replacement of ['', '✘ ' + name, 'ok 1 - ' + name + ' # SKIP']) {
      const lines = report.slice()
      lines[index] = replacement
      assert.throws(() => verifyCoverage(lines.join('\n')), /missing/)
    }
  }
})

test('extract only structured samples, preserving repeated measurements', () => {
  const samples = performanceLines([
    'swiftc -D YISHAN_PERF -sdk /tmp/SDK',
    '    file.go:42: PERF kernel.completion n=20 p95=7ms',
    'PERF ios.ui.updateCard=13 ui.updateCard=30 statusFrames=24 missing=0 open=1 rows=1000 n=40 maxTickMS=42',
    'PERF mac.frame.click n=3 p95=4 p99=8',
    'PERF ios.model.stability n=1 feedbackMS=4 settledMS=325',
    'PERF editor.input n=40 p95=1 max=2'
  ].join('\n'))
  assert.equal(samples.length, 5)
  const report = performanceSummary(samples)
  assert.ok(report.includes('|updateCard|13|') && report.includes('|updateCard|30|'))
  assert.equal(report.some(line => line.includes('/tmp/SDK')), false)
  assert.ok(report.includes('- 状态列表 statusFrames=24 missing=0'))
  assert.ok(report.includes('- PERF ios.model.stability n=1 feedbackMS=4 settledMS=325'))
})

import { checkBudgets } from './interaction-checks.mjs'
test('latency gates reject absent, undersampled, malformed or regressed runs',()=>{
  const rules=[['mac.completion','max',3,100,5,200]]
  const good='PERF mac.completion n=3 max=120'
  assert.equal(checkBudgets(good,rules)[0].limit,155)
  for(const bad of ['',good.replace('=3','=2'),good.replace('120','NaN'),good.replace('120','156'),good+'\n'+good.replace('120','201')]){
    assert.throws(()=>checkBudgets(bad,rules))
  }
  assert.throws(()=>checkBudgets(good,[['mac.completion','max',3,100,5,110]]))
})

import { verifyVolume } from './interaction-checks.mjs'
import { readFileSync } from 'node:fs'
test('million-query guard requires exact results and bounded first reads',()=>{
  const expected=JSON.parse(readFileSync(new URL('../tests/fixtures/performance/query-million-v1.json',import.meta.url),'utf8'))
  const runs=['QueryAudit','QueryAuditMixed','ProjectStatusRunSummary','HierarchyConcurrentSnapshots','StatisticsIndexConcurrent','SyncV2BusinessConcurrent','NoteConcurrentDevices','StatisticsMillion','StatisticsCompactMillion']
  const log=['generated 1000000 1s',...runs.map(n=>'--- PASS: Test'+n+' (1s)'),
    ...Object.entries(expected).map(([op,digest])=>'qa_query_audit_test.go:1: '+op+' 12ms '+digest)].join('\n')
  assert.equal(verifyVolume(log).length,Object.keys(expected).length)
  assert.throws(()=>verifyVolume(log.replace('project-status.cards.list 12ms','project-status.cards.list 4.5s')),/regression/)
  assert.throws(()=>verifyVolume(log.replace(expected['search.query'],'0'.repeat(64))),/result drift/)
  assert.throws(()=>verifyVolume(log.replace('PASS: TestQueryAudit ','SKIP: TestQueryAudit ')),/missing/)
})

test('stability requires measured frames, one write per intent and no transient blank or stale rows', () => {
  const log = [
    'PERF mac.stability n=3 frames=140 drift=0 blank=0 busy=0 remount=0 writes=3 pages=0',
    'PERF ios.model.stability n=1 writes=1 contexts=1 pageReads=1 spinners=0 snapshots=2 feedbackMS=4 settledMS=325',
    'PERF ios.ui.updateCard=20 statusFrames=36 drift=0.5 missing=0 removed=1 reappeared=0'
  ].join('\n')
  verifyStability(log)
  for (const [key, bad] of [['frames=140','frames=0'], ['drift=0.5','drift=1.2'], ['missing=0',''],
    ['writes=1','writes=2'], ['removed=1','removed=0'], ['blank=0','blank=1'], ['spinners=0','spinners=1'],
    ['reappeared=0','reappeared=1'], ['statusFrames=36','statusFrames=NaN'], ['pages=0','pages=1']]) {
    assert.throws(() => verifyStability(log.replace(key, bad)))
  }
  assert.throws(() => verifyStability(log.split('\n').slice(1).join('\n')))
})
