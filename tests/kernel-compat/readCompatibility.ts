import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { closeStorage, openDatabase, setDatabase } from '../../src/main/storage/connection'
import { loadBoardCardPage, loadFocusStatistics, loadProjectBoardShells, loadTaskStatistics } from '../../src/main/storage/reader'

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
  const cards = page.cards.map((value) => {
    const { reminderCount: _kernelOnlyReminderCount, ...card } = value as Record<string, unknown>
    return card
  })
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
