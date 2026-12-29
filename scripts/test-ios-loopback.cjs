// Run after npm run test:contracts with a YISHAN_SMOKE simulator build.
// Uses an isolated simulator, a disposable Mac database and a loopback S3 protocol fixture.
const { execFile, execFileSync } = require('node:child_process')
const launch = require('node:util').promisify(execFile)
const { createServer } = require('node:http')
const { DatabaseSync } = require('node:sqlite')
const { join } = require('node:path')
const { existsSync, mkdtempSync, rmSync } = require('node:fs')
const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')
const { ensureSchema } = require('../.contract-test-dist/src/main/storage/schema')
const { startKernel } = require('../.contract-test-dist/src/main/kernel/kernelProcess')
const { migrateSchema } = require('../.contract-test-dist/src/main/storage/migrations/runner')
const { randomUUID } = require('node:crypto')
const { tmpdir } = require('node:os')
const { ObjectStoreSyncTransport } = require('../.contract-test-dist/src/main/sync/objectStoreSyncTransport')
const { cardFixture } = require('../.contract-test-dist/tests/contracts/cardFixture')
const objects = new Map()
const store = {
  async list(prefix) { return { keys: [...objects.keys()].filter(k => k.startsWith(prefix)), nextCursor: null } },
  async get(key) { return objects.get(key) || null },
  async put(key, bytes) { objects.set(key, Buffer.from(bytes)) }
}
const directory = mkdtempSync(join(tmpdir(), 'yishan-mac-loopback-'))
const file = join(directory, 'data.sqlite')
const db = new DatabaseSync(file)
let kernel
async function checked(promise) {
  const response = await promise
  assert.equal(response.ok, true, JSON.stringify(response.error))
  return response.data
}
const habits = process.argv.includes('--habits')
const languages = process.argv.includes('--english') ? '(en)' : '(zh-Hans)'
let workspaceId, failure, verifyHabitReturn
async function mac(manifest) {
  workspaceId = manifest.workspaceId
  assert.match(workspaceId, /^[a-f0-9-]{36}$/)
  migrateSchema(db, ensureSchema)
  db.exec("INSERT OR REPLACE INTO metadata(key,value) VALUES('sync_baseline_complete','1'),('replica_id','mac')")
  db.prepare("UPDATE metadata SET value=? WHERE key='workspace_sync_id'").run(workspaceId)
  kernel = await startKernel(join(__dirname, '../build/native/yishankanban-kernel'), file, true)
  const local = kernel.client
  const transport = new ObjectStoreSyncTransport(store, 'mac')
  const identity = { workspaceId, replicaId: 'mac' }
  const incoming = await transport.pull(identity, null, 100)
  await checked(local.stageRemoteSyncBatch(incoming))
  const result = await checked(local.applyStagedCoreSync(100))
  console.log('Mac applied:', result.applied, 'conflicts:', result.conflicts)
  assert.equal(result.conflicts, 0)
  const task = db.prepare("SELECT * FROM cards WHERE title='整理项目资料'").get()
  assert.ok(task)
  await checked(local.patchTaskCard(randomUUID(), task.id, task.record_version, { title: '整理项目资料（Mac 已确认）', flagged: true }))
  await checked(local.createTaskCards(randomUUID(), Array.from({length: 8}, (_, index) => cardFixture({
    id: 'fixture-' + index, boardId: task.board_id, title: '联调任务 ' + (index+1), flagged: true, sort: index+5
  }))))
  if (habits) {
    const { habit } = await checked(local.createHabit(randomUUID(), {
      title: '联调阅读', kind: 'count', targetValue: 10, unit: '页', color: '#4f9688',
      weekdays: [0,1,2,3,4,5,6], monthDays: [], startDate: '2024-02-01', endDate: null, projectId: null
    }))
    await checked(local.setHabitCheckin(randomUUID(), habit.id, '2024-02-29', 4, '初始记录'))
    verifyHabitReturn = async () => {
      const back = await transport.pull(identity, incoming.nextCursor, 100)
      await checked(local.stageRemoteSyncBatch(back))
      const applied = await checked(local.applyStagedCoreSync(100))
      assert.equal(applied.conflicts, 0)
      assert.equal(db.prepare('SELECT target_value FROM habits WHERE id=?').get(habit.id).target_value, 20)
      const results = db.prepare('SELECT date,value,completed,target_at_checkin,note FROM habit_checkins WHERE habit_id=? ORDER BY date')
        .all(habit.id).map(row => Object.values(row))
      assert.deepEqual(results, [['2024-02-29',12,1,10,'闰日补打'], ['2024-03-01',12,0,20,'新目标']])
      console.log('Mac → iOS → Mac: leap-day correction, new target, completion and notes verified')
    }
  }
  const outgoing = await checked(local.claimSyncOperations(100))
  const ack = await transport.push(identity, outgoing)
  assert.equal(ack.accepted.length, habits ? 11 : 9)
  for (const a of ack.accepted) await checked(local.acknowledgeSyncOperation(a.operationId, a.serverRevision))
}
let denials = 0, retryLists = 0, armed = false
// Keep each denied list in flight until iOS has exercised the second tap.
// A slow or suspended simulator must not miss the notice between two polls.
const gates = [1, 2].map(() => ({
  received: Promise.withResolvers(), release: Promise.withResolvers()
}))
async function waitForGate(signal, stage) {
  const timer = setTimeout(() => signal.reject(Error('Sync recovery stalled: ' + stage)), 30000)
  try { await signal.promise } finally { clearTimeout(timer) }
}
const server = createServer(async (req,res) => {
  try {
    const url = new URL(req.url, 'http://localhost')
    if (url.pathname === '/qa-deny-two') {
      assert.ok(!armed && workspaceId)
      armed = true
      res.statusCode = 204
      return res.end()
    }
    const control = /^\/qa-(received|release)-([12])$/.exec(url.pathname)
    if (control) {
      assert.ok(armed)
      const gate = gates[Number(control[2]) - 1]
      if (control[1] === 'received') await waitForGate(gate.received, url.pathname)
      else {
        assert.equal(denials, Number(control[2]))
        gate.release.resolve()
      }
      res.statusCode = 204
      return res.end()
    }
    const key = decodeURIComponent(url.pathname).replace(/^\/test\/?/, '')
    if (url.searchParams.has('list-type')) {
      if (armed && url.searchParams.get('prefix')?.endsWith('/manifests')) {
        retryLists++
        if (denials < 2) {
          const gate = gates[denials++]
          gate.received.resolve()
          await waitForGate(gate.release, 'release denial ' + denials)
          res.statusCode = 403
          return res.end()
        }
      }
      const {keys} = await store.list(url.searchParams.get('prefix') || '')
      res.setHeader('Content-Type', 'application/xml')
      return res.end('<ListBucketResult><IsTruncated>false</IsTruncated>' + keys.map(k => '<Contents><Key>' + k + '</Key></Contents>').join('') + '</ListBucketResult>')
    }
    if (req.method === 'PUT') {
      const body = []
      for await (const chunk of req) body.push(chunk)
      const data = Buffer.concat(body)
      await store.put(key, data)
      // A second iOS manifest may follow when local preferences change. Seed the Mac reply once.
      if (!workspaceId && key.includes('/manifests/')) await mac(JSON.parse(data))
      return res.end()
    }
    if (!objects.has(key)) res.statusCode = 404
    res.end(objects.get(key))
  } catch (error) { failure = error; res.statusCode = 500; res.end() }
})
const sim = (...args) => execFileSync('xcrun', ['simctl', ...args], {
  encoding: 'utf8', timeout: args[0] === 'bootstatus' ? 600000 : 180000
}).trim()
async function run() {
  const [, , app, deviceType, runtime, screenshot] = process.argv
  assert.ok(app && existsSync(app) && deviceType && runtime)
  const bundle = 'com.seanran.yishankanban.ios'
  const id = sim('create', 'Yishan-Loopback', deviceType, runtime)
  console.log('Test device:', id)
  try {
    const bootStart = performance.now()
    // -b starts a shutdown simulator and waits for readiness under one deadline.
    sim('bootstatus', id, '-b')
    console.log('Simulator boot seconds:', ((performance.now() - bootStart) / 1000).toFixed(1))
    sim('install', id, app)
    if (process.argv.includes('--performance')) {
      sim('launch', id, bundle, '-PerformanceCheck')
      const file = sim('get_app_container', id, bundle, 'data') + '/tmp/ios-timing.txt'
      let report = ''
      for (let i = 0; i < 180; i++) {
        await new Promise(resolve => setTimeout(resolve, 500))
        if (!existsSync(file)) continue
        report = require('node:fs').readFileSync(file, 'utf8')
        if (report.includes(' ok ')) break
        if (!/ (create|project|seed|read|mutations|status|child-window)$/.test(report)) throw Error(report)
      }
      assert.match(report, / ok /)
      console.log('PERF ios.' + report.split(' ok ')[1])
      const values = Object.fromEntries(Array.from(report.matchAll(/(ui\.\w+)=(\d+)/g), m => [m[1], Number(m[2])]))
      for (const op of ['addTask','deleteCard','updateCard','moveCard','toggleVisibleCard','loadNoteDocument','loadCalendarPage','loadProjectStatistics','resolveToday','searchPage']) {
        assert.ok(Number.isFinite(values['ui.' + op]), 'missing sample ' + op)
      }
      const stability = Object.fromEntries(Array.from(report.matchAll(/(childFrames|childDrift|statusFrames|missing|drift|removed|reappeared)=([0-9.]+)/g),
        match => [match[1], Number(match[2])]))
      assert.ok(stability.statusFrames >= 3, 'missing live status frames')
      assert.ok(stability.childFrames >= 3 && stability.childDrift <= 1, 'unstable child window')
      assert.equal(stability.missing, 0, 'neighbor disappeared')
      assert.ok(stability.drift <= 1, 'neighbor moved')
      assert.equal(stability.removed, 1, 'completed row remained')
      assert.equal(stability.reappeared, 0, 'completed row returned')
      assert.ok(values['ui.toggleVisibleCard'] <= 400, 'completion > 400ms')
      return
    }
    await new Promise(resolve => server.listen(0,'127.0.0.1',resolve))
    process.env.SIMCTL_CHILD_YISHAN_TEST_PORT = String(server.address().port)
    const recovery = process.argv.includes('--sync-recovery')
    const rules = process.argv.includes('--rules')
    const columns = process.argv.includes('--columns')
    const batch = process.argv.includes('--batch')
    const pages = process.argv.includes('--pages')
    const management = process.argv.includes('--management')
    const dense = process.argv.includes('--dense')
    const transfer = process.argv.includes('--transfer')
    const coldFocus = process.argv.includes('--cold-focus')
    const resilience = coldFocus || process.argv.includes('--resilience')
    const hierarchy = resilience || transfer || dense || management || pages || batch || columns || rules || process.argv.includes('--hierarchy')
    // Keep the loopback server responsive during app startup.
    await launch('xcrun', ['simctl', 'launch', id, bundle, '-AppleLanguages', languages, '-CreateTestWorkspace',
      ...(recovery ? ['-TestSyncRecovery'] : []), ...(coldFocus ? ['-TestColdFocus'] : []), ...(resilience ? ['-TestResilience'] : []), ...(transfer ? ['-TestTransfer'] : []),
      ...(pages ? ['-TestPlanningPages'] : []),
      ...(management ? ['-TestManagementPages'] : []),
      ...(dense ? ['-TestDenseCalendar'] : []),
      ...(batch ? ['-TestBatchHistory'] : []), ...(habits ? ['-TestHabitHistory'] : []), ...(hierarchy ? ['-TestHierarchy'] : []),
      ...(columns ? ['-TestColumns'] : []), ...(rules ? ['-TestRules'] : [])], { timeout: 300000 })
    const container = sim('get_app_container',id,bundle,'data')
    // Combined scenarios perform multiple SQLite round trips after the initial sync.
    const deadline = performance.now() + (recovery || resilience || transfer || dense || management || pages || batch ? 120000 : 45000)
    const marker = name => join(container, 'tmp', name)
    let stage = 'waiting for workspace'
    let appStage = ''
    while (performance.now() < deadline) {
      await delay(500)
      if (failure) throw failure
      if (recovery && existsSync(marker('sync-stage'))) {
        const state = require('node:fs').readFileSync(marker('sync-stage'),'utf8')
        if (state.startsWith('failed')) throw Error(state)
        if (appStage !== state) console.log('iOS sync stage:', state)
        appStage = state
      }
      if (habits && existsSync(marker('habit-failure'))) throw Error('Habit history check failed on iOS')
      if (hierarchy && existsSync(marker('column-failure'))) {
        throw Error('Workspace check failed at ' + require('node:fs').readFileSync(marker('column-failure'), 'utf8'))
      }
      if (!workspaceId) continue
      stage = 'opening workspace database'
      const path = join(container, 'Library/Application Support/YishanKanban/Workspaces',workspaceId,'data.sqlite')
      if (!existsSync(path)) continue
      const phone = new DatabaseSync(path,{readOnly:true})
      try {
        phone.exec('PRAGMA busy_timeout=2000')
        const row = phone.prepare("SELECT count(*) AS n FROM cards WHERE flagged=1").get()
        stage = 'syncing flagged cards (' + row.n + '/9)'
        if (row.n !== 9) continue
        if (recovery && !existsSync(marker('sync-recovered'))) {
          stage = appStage === 'recovering' ? 'recovering closed embedded kernel' : 'waiting for iOS to finish applying changes'
          continue
        }
        if (recovery) {
          assert.equal(denials, 2, 'both denied requests must reach the store')
          assert.equal(retryLists, 3, 'two failures and one recovery, no duplicate sync')
          assert.equal(phone.prepare("SELECT count(*) n FROM metadata WHERE key='sync_runtime_error'").get().n, 0)
          console.log('SYNC-RECOVERY iOS denied=2 recovered=1 lists=3')
          const signal = objects.get('yishankanban-sync/workspaces/' + workspaceId + '/signal.json')
          assert.match(JSON.parse(signal).token, /^[a-f0-9-]{36}$/)
          console.log('iOS embedded kernel reopened and signal published')
        }
        if (habits && !existsSync(marker('habit-ok'))) {
          stage = 'checking habit history'
          continue
        }
        if (hierarchy) {
          stage = 'checking hierarchy and calendar'
          if (!existsSync(marker('hierarchy-ok'))) continue
          if (transfer) {
            const bound = phone.prepare(`SELECT t.title, t.content, t.lifecycle_status AS lifecycle, t.record_version AS version
              FROM cards t JOIN cards n ON t.source_note_id=n.id
              JOIN entity_references r ON r.source_note_id=n.id AND r.source_id=t.source_note_block_id
              AND r.target_id=t.id AND r.reference_kind='task_binding'
              WHERE n.title='移动导入' AND n.lifecycle_status='normal' AND t.source_note_missing=0`).all()
            assert.equal(bound.length, 1, 'import replay must keep exactly one task binding')
            assert.equal(bound[0].title, '同步待办')
            assert.equal(bound[0].content, '保留绑定')
            assert.equal(bound[0].lifecycle, 'normal')
            assert.equal(bound[0].version, 3)
            assert.equal(phone.prepare("SELECT count(*) AS n FROM boards WHERE title='更名看板' AND status='deleted'").get().n, 1)
            for (const ext of ['md', 'html', 'pdf']) {
              const zip = marker('export-' + ext + '.zip')
              const list = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).split('\n')
              assert.ok(list.some(file => file.endsWith('.png')))
              assert.ok(list.some(file => file.endsWith('.' + ext)))
              const bytes = execFileSync('unzip', ['-p', zip, '*.' + ext])
              if (ext === 'pdf') assert.equal(bytes.subarray(0, 4).toString(), '%PDF')
              else assert.ok(bytes.toString().includes('images/'))
            }
            console.log('Tag, project, kanban, batch note replay, restart, Markdown bound task replay and three exports passed')
          }
          if (dense) {
            const count = Number(require('node:fs').readFileSync(join(container, 'tmp', 'dense-ok'), 'utf8'))
            assert.ok(count > 0)
            assert.equal(phone.prepare("SELECT count(*) AS n FROM cards WHERE id LIKE 'preview:%'").get().n, 0)
            console.log('Day view accounted for', count, 'minute slots including the midnight deadline')
          }
          if (management) {
            assert.ok(existsSync(join(container, 'tmp', 'management-ok')))
            const count = phone.prepare("SELECT count(*) AS n FROM cards WHERE title LIKE '回收站分页 %' AND lifecycle_status='deleted'").get().n
            assert.equal(count, 64)
            console.log('Trash pagination and exact location survived restoration of the cursor record')
          }
          if (pages) {
            assert.ok(existsSync(join(container, 'tmp', 'planning-ok')))
            assert.equal(phone.prepare("SELECT count(*) AS n FROM cards WHERE title LIKE '同一时刻 %'").get().n, 7)
            console.log('Calendar, month detail, schedule and overdue paged seven tasks at the same time')
          }
          if (batch) {
            const records = phone.prepare("SELECT title,content,lifecycle_status FROM cards WHERE board_id='__yishankanban_inbox__' ORDER BY sort").all()
            assert.equal(records.length, resilience ? 304 : 2)
            const batchRows = resilience ? records.filter(row => row.title.startsWith('批量联调 ')) : records
            assert.deepEqual(batchRows.map(row => Object.values(row)), [['批量联调 A','内容 A','normal'], ['批量联调 B','内容 B','normal']])
            console.log('Batch undo and redo preserved task identities, content and order')
          }
          if (columns) console.log('Child filters, execution mode, project move, location and history passed')
          if (resilience) {
            assert.ok(existsSync(marker('resilience-ok')))
            assert.equal(phone.prepare("SELECT count(*) AS n FROM cards WHERE parent_id IN (SELECT id FROM cards WHERE title='长列表联调') AND title LIKE '分页子项 %'").get().n, 301)
            console.log('301 child rows across four pages and focus queue restart verified')
          }
          assert.equal(phone.prepare('SELECT count(*) AS n FROM cards WHERE parent_id IS NOT NULL AND repeat_instance=0').get().n, resilience ? 302 : 1)
          console.log('Hierarchy move, undo and redo verified')
          if (rules) {
            const rule = phone.prepare("SELECT * FROM cards WHERE card_type='recurrence_rule' AND repeat_unit='week'").get()
            assert.equal(rule.repeat_paused, 0)
            assert.equal(rule.repeat_paused_at, null)
            assert.equal(rule.status, 'in_progress')
            assert.deepEqual(JSON.parse(rule.repeat_weekdays), [1, 4])
            assert.ok(Date.parse(rule.repeat_start) > Date.now())
            assert.deepEqual(JSON.parse(rule.repeat_policy), { count: 8, date: '2099-12-31' })
            console.log('Weekly rule creation, policy edit, pause and resume verified')
          }
        }
        assert.equal(phone.prepare("SELECT count(*) AS n FROM cards WHERE title='整理项目资料（Mac 已确认）'").get().n,1)
        assert.equal(phone.prepare('SELECT count(*) AS n FROM sync_conflicts').get().n,0)
        assert.equal(phone.prepare('SELECT count(*) AS n FROM sync_inbox WHERE apply_error IS NOT NULL').get().n,0)
        if (habits) await verifyHabitReturn()
        console.log('iOS → Mac → iOS: 9 tasks, zero conflicts')
        await delay(1500)
        if (coldFocus) {
          const state = JSON.parse(phone.prepare("SELECT value_json FROM app_state WHERE key='focus'").get().value_json)
          assert.equal(state.durationMs, 60000)
          assert.equal(state.running, true)
          assert.ok(state.endsAt > Date.now())
          sim('terminate', id, bundle)
          console.log('Terminated isolated simulator app before one-minute focus deadline')
          await delay(Math.max(0, state.endsAt - Date.now()) + 2500)
          const credits = phone.prepare("SELECT completed_at,minutes FROM focus_records WHERE target_type='global'")
          assert.equal(credits.all().length, 0)
          for (let attempt = 0; attempt < 2; attempt++) {
            sim('launch', '--terminate-running-process', id, bundle, '-AppleLanguages', languages)
            for (let wait = 0; wait < 60 && !credits.all().length; wait++) await delay(500)
            await delay(2500)
            const rows = credits.all()
            assert.equal(rows.length, 1)
            assert.equal(rows[0].minutes, 1)
            assert.equal(Date.parse(rows[0].completed_at), state.endsAt)
          }
          console.log('Two cold launches credited exactly one minute once at the original deadline')
        }
        if (screenshot) {
          sim('io',id,'screenshot',screenshot)
          sim('launch','--terminate-running-process',id,bundle,'-AppleLanguages',languages,'-yishankanban.ios.selected-section','now')
          await delay(3500)
          sim('io',id,'screenshot',screenshot + '.today.png')
          if (process.argv.includes('--planning')) {
            for (const section of ['planning', 'habits']) {
              sim('launch', '--terminate-running-process', id, bundle, '-AppleLanguages', languages,
                '-yishankanban.ios.selected-section', section)
              await delay(4000)
              sim('io', id, 'screenshot', screenshot + '.' + section + '.png')
            }
          }
          assert.equal(phone.prepare("SELECT count(*) AS n FROM cards WHERE flagged=1").get().n,9)
        }
        return
      } catch (error) {
        if (error.errcode !== 5) throw error
      } finally { phone.close() }
    }
    const passed = ['habit', 'planning', 'management', 'dense', 'hierarchy'].filter(name => existsSync(marker(name + '-ok')))
    throw Error(`Round trip timed out while ${stage}. iOS stage: ${appStage || 'unknown'}. Completed checks: ${passed.join(', ') || 'none'}. Objects: ${objects.size}`)
  } finally {
    server.close()
    await kernel?.stop()
    db.close()
    rmSync(directory, { recursive: true, force: true })
    try { sim('shutdown',id) } finally { sim('delete',id) }
  }
}
run().catch(error=>{ console.error(error); process.exitCode=1 })
