import assert from 'node:assert/strict'
import { KernelHttpClient } from '../../src/main/kernel/kernelHttpClient'
import { loadDataManagementPage } from '../../src/main/storage/reader'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { closeStorage, openDatabase, setDatabase } from '../../src/main/storage/connection'
import { loadNowCards, loadOverdueCards, loadCalendarCards, loadBoardCardPage, loadFocusStatistics, loadProjectBoardShells, loadTaskStatistics } from '../../src/main/storage/reader'

const temporaryDirectory = mkdtempSync(join(tmpdir(), 'yishankanban-kernel-compat-'))
const workspacePath = join(temporaryDirectory, 'compat.sqlite')
const token = 'compatibility-test-token'
const now = '2026-02-02T12:00:00.000Z'
let child: ReturnType<typeof spawn> | null = null

function jsonValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function electronCardPageShape(value: unknown): unknown {
  const page = value as { kanbanId: string; cards: unknown[]; rootCount: number; nextCursor: unknown }
  const cards = page.cards
  return { boardId: page.kanbanId, cards, rootCount: page.rootCount, nextCursor: page.nextCursor }
}

async function main(): Promise<void> {
  const database = openDatabase(workspacePath)
  setDatabase(database)
  database.exec(`
    INSERT INTO projects (id,title,title_auto_generated,color,sort,created_at,updated_at)
      VALUES ('project-1','Project',0,'#123456',1,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z');
    INSERT INTO boards (id,project_id,status,title,title_auto_generated,color,sort,height,execution_mode,
      filter_pending,filter_staged,filter_in_progress,filter_done,filter_abandoned,filter_deleted,created_at,updated_at)
      VALUES ('kanban-1','project-1','active','Inbox',1,'#abcdef',1,320,'serial',1,0,1,0,0,0,
      '2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z');
    INSERT INTO cards (id,board_id,parent_id,title,title_auto_generated,content,status,execution_status,sort,
      created_at,updated_at) VALUES
      ('root-a','kanban-1',NULL,'First',0,'A','in_progress','in_progress',1,
       '2026-01-01T08:00:00.000Z','2026-01-01T08:00:00.000Z'),
      ('root-b','kanban-1',NULL,'Second',0,'B','in_progress','in_progress',1,
       '2026-01-01T09:00:00.000Z','2026-01-01T09:00:00.000Z'),
      ('child-a','kanban-1','root-a','Child',0,'C','in_progress','in_progress',1,
       '2026-01-01T08:10:00.000Z','2026-01-01T08:10:00.000Z');
    INSERT INTO tags (id,title,title_auto_generated,parent_id,sort,created_at,updated_at)
      VALUES ('tag-a','Tag',0,NULL,1,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z');
    INSERT INTO card_tags (card_id,tag_id) VALUES ('root-a','tag-a');
    UPDATE cards SET flagged=1,due_at='2026-02-01T10:00:00.000Z' WHERE id='root-a';
    INSERT INTO cards (id,board_id,parent_id,title,status,execution_status,card_type,is_directory,sort,
      status_changed_at,created_at,updated_at) VALUES
      ('done-a','kanban-1',NULL,'Done','done','done','task',0,4,
       '2026-02-02T09:00:00.000Z','2026-01-01T00:00:00.000Z','2026-02-02T09:00:00.000Z');
    INSERT INTO cards (id,board_id,parent_id,title,kind,card_type,status,execution_status,sort,created_at,updated_at)
      VALUES ('note-a','kanban-1',NULL,'Note','note','note','in_progress','in_progress',5,
      '2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z');
    INSERT INTO focus_records (id,target_type,target_id,project_id,completed_at,minutes,pomodoros) VALUES
      ('focus-task','card','root-a','project-1','2026-02-02T10:00:00.000Z',25,0.5),
      ('focus-project','project','project-1','project-1','2026-01-15T10:00:00.000Z',50,1),
      ('focus-note','card','note-a','project-1','2026-02-02T11:00:00.000Z',100,2);
  `)

  database.prepare(`INSERT INTO reminders(id,card_id,anchor,offset_minutes,trigger_at,status,created_at,updated_at)
    VALUES('fixed','root-a','at',0,'2099-01-01T09:00:00.000Z','pending',?,?)`).run(now, now)
  const executable = resolve('build/native/yishankanban-kernel')
  child = spawn(executable, ['--workspace', workspacePath], {
    env: { ...process.env, YISHANKANBAN_KERNEL_TOKEN: token },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const ready = await new Promise<{ address: string }>((resolveReady, reject) => {
    if (!child?.stdout || !child.stderr) return reject(new Error('Kernel streams unavailable'))
    const lines = createInterface({ input: child.stdout })
    const errors: Buffer[] = []
    child.stderr.on('data', (chunk: Buffer) => errors.push(chunk))
    child.once('exit', (code) => reject(new Error(`Kernel exited before ready (${code}): ${Buffer.concat(errors).toString()}`)))
    lines.once('line', (line) => {
      try { resolveReady(JSON.parse(line) as { address: string }) } catch (error) { reject(error) }
    })
  })
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }

  const electronShells = jsonValue(loadProjectBoardShells('project-1'))
  const kernelShellResponse = await fetch(`http://${ready.address}/v1/projects/project-1/kanbans`, { headers })
  assert.equal(kernelShellResponse.status, 200)
  const kernelShells = await kernelShellResponse.json() as { ok: true; data: { projectId: string; kanbans: unknown[] } }
  assert.deepEqual(kernelShells.data.kanbans, electronShells)

  const query = {
    statuses: ['waiting', 'in_progress'] as Array<'waiting' | 'in_progress'>,
    cardTypes: ['task'] as const,
    now
  }
  const electronPage = jsonValue(loadBoardCardPage('kanban-1', null, 1, query))
  const kernelPageResponse = await fetch(`http://${ready.address}/v1/kanbans/kanban-1/root-cards/query`, {
    method: 'POST', headers, body: JSON.stringify({ cursor: null, limit: 1, ...query })
  })
  assert.equal(kernelPageResponse.status, 200)
  const kernelPage = await kernelPageResponse.json() as { ok: true; data: unknown }
  assert.deepEqual(electronCardPageShape(kernelPage.data), electronPage)

  const electronSecondPage = jsonValue(loadBoardCardPage('kanban-1', electronPage.nextCursor, 1, query))
  const kernelSecondResponse = await fetch(`http://${ready.address}/v1/kanbans/kanban-1/root-cards/query`, {
    method: 'POST', headers, body: JSON.stringify({ cursor: electronPage.nextCursor, limit: 1, ...query })
  })
  const kernelSecond = await kernelSecondResponse.json() as { ok: true; data: unknown }
  assert.deepEqual(electronCardPageShape(kernelSecond.data), electronSecondPage)

  const statisticsRequest = {
    projectIds: ['project-1'], now,
    todayStart: '2026-02-02T00:00:00.000Z', weekStart: '2026-02-01T00:00:00.000Z',
    monthStart: '2026-02-01T00:00:00.000Z', yearStart: '2026-01-01T00:00:00.000Z'
  }
  const electronStatistics = jsonValue(loadTaskStatistics(
    statisticsRequest.projectIds, statisticsRequest.now, statisticsRequest.todayStart,
    statisticsRequest.weekStart, statisticsRequest.monthStart, statisticsRequest.yearStart
  ))
  const kernelStatisticsResponse = await fetch(`http://${ready.address}/v1/statistics/tasks/query`, {
    method: 'POST', headers, body: JSON.stringify(statisticsRequest)
  })
  assert.equal(kernelStatisticsResponse.status, 200)
  const kernelStatistics = await kernelStatisticsResponse.json() as { ok: true; data: unknown }
  assert.deepEqual(kernelStatistics.data, electronStatistics)

  const electronFocusStatistics = jsonValue(loadFocusStatistics(
    statisticsRequest.projectIds, statisticsRequest.todayStart, statisticsRequest.weekStart,
    statisticsRequest.monthStart, statisticsRequest.yearStart
  ))
  const kernelFocusResponse = await fetch(`http://${ready.address}/v1/statistics/focus/query`, {
    method: 'POST', headers, body: JSON.stringify({
      projectIds: statisticsRequest.projectIds, todayStart: statisticsRequest.todayStart,
      weekStart: statisticsRequest.weekStart, monthStart: statisticsRequest.monthStart,
      yearStart: statisticsRequest.yearStart
    })
  })
  assert.equal(kernelFocusResponse.status, 200)
  const kernelFocus = await kernelFocusResponse.json() as { ok: true; data: unknown }
  assert.deepEqual(kernelFocus.data, electronFocusStatistics)

  // A local day can straddle two UTC dates. Read the same Mac records
  // through both engines, including the final millisecond before midnight.
  database.prepare("UPDATE cards SET available_at=?, due_at=NULL WHERE id='root-a'").run(new Date(2026, 1, 2, 0, 5).toISOString())
  database.exec("UPDATE cards SET due_at='2026-02-02T23:59:59.999' WHERE id='root-b'; UPDATE cards SET due_at='2026-02-03T00:00' WHERE id='child-a'")
  for (const mergeRepeats of [false, true]) {
    const range = { projectIds: [], statuses: ['waiting', 'in_progress'], flaggedOnly: false, mergeRepeats,
      now: '2026-02-04T12:00', dueFrom: '2026-02-02', dueThrough: '2026-02-02' }
    const mac = loadOverdueCards(range, null, 60)
    const response = await fetch(`http://${ready.address}/v1/overdue/cards/query`, {
      method: 'POST', headers, body: JSON.stringify({ ...range, limit: 60 })
    })
    assert.equal(response.status, 200)
    const result = await response.json() as { data: { cards: { id: string }[]; total: number } }
    assert.deepEqual(mac.cards.map(card => card.id), ['root-b'])
    assert.equal(mac.total, 1)
    assert.equal(result.data.total, mac.total)
    assert.deepEqual(result.data.cards.map(card => card.id), ['root-b'])
    assert.deepEqual(loadOverdueCards(range, null, 60).cards, mac.cards)
  }
  for (const clock of ['2026-02-02T00:01', '2026-02-02T00:01:35', new Date(2026, 1, 2, 0, 1).toISOString()]) {
    const calendar = { projectIds: [], statuses: ['waiting', 'in_progress'], flaggedOnly: false,
      now: clock, rangeStart: '2026-02-02T00:00', rangeEnd: '2026-02-02T23:59:59.999' }
    const mac = loadCalendarCards(calendar, null, 120)
    const response = await fetch(`http://${ready.address}/v1/calendar/cards/query`, {
      method: 'POST', headers, body: JSON.stringify({ ...calendar, limit: 120 })
    })
    const result = await response.json() as { data: { cards: { id: string }[]; calendarDayCounts: Record<string, number> } }
    assert.equal(response.status, 200)
    assert.deepEqual(mac.cards.map(card => card.id).sort(), ['root-a', 'root-b'])
    assert.deepEqual(result.data.cards.map(card => card.id), mac.cards.map(card => card.id))
    assert.deepEqual(result.data.calendarDayCounts, { '2026-02-02': 2 })
    assert.deepEqual(loadCalendarCards(calendar, null, 120).cards, mac.cards)
  }

  database.exec("UPDATE cards SET available_at=NULL, due_at=NULL WHERE id='root-a'")
  const backlog = { projectIds: [], statuses: ['waiting', 'in_progress'], flaggedOnly: false, unscheduled: true,
    now: '2026-02-02T00:01', rangeStart: '2026-02-02T00:00', rangeEnd: '2026-02-02T23:59' }
  const pending = loadCalendarCards(backlog, null, 120)
  const reply = await fetch(`http://${ready.address}/v1/calendar/cards/query`, {
    method: 'POST', headers, body: JSON.stringify({ ...backlog, limit: 120 })
  })
  assert.equal(reply.status, 200)
  const result = await reply.json() as { data: { cards: { id: string }[] } }
  assert.ok(pending.cards.some(c => c.id === 'root-a'))
  assert.ok(pending.cards.every(c => !c.availableAt && !c.dueAt && c.status !== 'done'))
  assert.deepEqual(result.data.cards.map(c => c.id), pending.cards.map(c => c.id))

  // Compare the bounded Kernel scan with the Mac window query on queues
  // larger than the shortlist, including both sides of the due-time boundary.
  database.exec(`
    UPDATE boards SET execution_mode='parallel' WHERE id='kanban-1';
    WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<320)
    INSERT INTO cards(id,board_id,title,status,execution_status,sort,created_at,updated_at,due_at,flagged)
    SELECT 'pool-'||i,'kanban-1','Task '||i,'in_progress','in_progress',i+10,
      '2026-01-01T00:00:00Z',CASE WHEN i%3=0 THEN '2026-01-01T01:00:00Z' ELSE '2026-02-02T01:00:00Z' END,
      CASE WHEN i<=160 THEN strftime('%Y-%m-%dT%H:%M','2026-02-02 12:00', (i-80)||' minutes') END,
      i%2 FROM seq;
  `)
  const nowQuery = { projectIds: ['project-1'], now: '2026-02-02T12:00', smartVisible: false,
    focusCardId: 'pool-318', todayCardIds: ['pool-80'], skippedCardIds: ['pool-79', 'pool-78'] }
  const baseline = loadNowCards(nowQuery, 36)
  const nowReply = await fetch(`http://${ready.address}/v1/now/cards/query`, {
    method: 'POST', headers, body: JSON.stringify({ ...nowQuery, limit: 36 })
  })
  assert.equal(nowReply.status, 200)
  const nowResult = await nowReply.json() as { data: typeof baseline }
  assert.equal(baseline.smartIds?.length, 6)
  assert.deepEqual(nowResult.data.smartIds, baseline.smartIds)
  const queueIds = (page: typeof baseline) => page.candidates.map(c => [c.queue, c.cardId])
  assert.deepEqual(queueIds(nowResult.data), queueIds(baseline))
  assert.deepEqual(queueIds(loadNowCards(nowQuery, 36)), queueIds(baseline))

  for (const [slotMode, detailSlot] of [['month', ''], ['time', ''], ['time', '2026-02-02/24']]) {
    const query = { projectIds: ['project-1'], now: nowQuery.now, statuses: ['in_progress', 'waiting'], flaggedOnly: false,
      rangeStart: '2026-02-02T00:00', rangeEnd: '2026-02-02T23:59:59.999', slotMode, slotLimit: 2, detailSlot }
    const mac = loadCalendarCards(query, null, 120)
    const reply = await fetch(`http://${ready.address}/v1/calendar/cards/query`, {
      method: 'POST', headers, body: JSON.stringify({ ...query, limit: 120 })
    })
    assert.equal(reply.status, 200)
    const { data } = await reply.json() as { data: typeof mac }
    assert.deepEqual(data.cards.map(c => c.id), mac.cards.map(c => c.id))
    assert.deepEqual(data.calendarSlotCounts, mac.calendarSlotCounts)
    if (slotMode === 'month') {
      assert.equal(mac.cards.length, 2)
      assert.ok(Number(mac.calendarSlotCounts?.['2026-02-02']) >= 160)
    } else if (detailSlot) assert.equal(mac.cards.length, 30)
    else assert.ok(mac.cards.length < 20 && mac.cards.length > 2)
  }
  database.exec(`UPDATE cards SET lifecycle_status='deleted',status='deleted',deleted_at='2026-03-01T08:00:00Z'
    WHERE id LIKE 'pool-%'`)
  const macTrash = loadDataManagementPage('deleted', 500, null)
  const client = new KernelHttpClient(`http://${ready.address}`, token)
  const found: string[] = []
  let after: import('../../src/shared/types').DataManagementCursor | undefined
  for (let i = 0; i < 40; i++) {
    const result = await client.loadDataManagementPage('deleted', 13, { type: 'card', id: 'pool-99' }, after)
    assert.ok(result.ok)
    assert.equal(result.data.located?.id, 'pool-99')
    const last = result.data.records.at(-1)
    if (!last) break
    found.push(...result.data.records.map(row => row.type + ':' + row.id))
    after = { id: last.id, type: last.type, changedAt: last.changedAt }
    // A record leaving the preceding page must not shift the next page.
    if (i === 0) database.prepare(`UPDATE cards SET status='in_progress',lifecycle_status='normal',deleted_at=NULL
      WHERE id=?`).run(last.id)
  }
  assert.ok(found.length >= 320)
  assert.deepEqual(found, macTrash.records.map(row => row.type + ':' + row.id))
  process.stdout.write('Kernel read compatibility checks passed.\n')
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
}).finally(() => {
  child?.kill('SIGTERM')
  closeStorage()
  rmSync(temporaryDirectory, { recursive: true, force: true })
})
