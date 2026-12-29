import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadDueRecurrenceContexts } from '../reference/recurrenceMaintenance'
import { migrateSchema } from '../../src/main/storage/migrations/runner'
import { DatabaseSync } from 'node:sqlite'
import { setDatabase } from '../../src/main/storage/connection'
import { ensureSchema } from '../../src/main/storage/schema'
import { maintainRecurrences } from '../reference/recurrenceMaintenance'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRepeatOccurrenceCard, expandRepeatCards } from '../reference/recurrence'
import { nextRepeatOccurrence, repeatOccurrence, repeatOccurrencesInRange, storedRecurrencePolicy } from '../../src/shared/utils/datetime'
import type { BoardState } from '../../src/shared/types'
import { childPageStatuses, recurrenceInstanceIdOf } from '../../src/shared/utils/cardModel'
import { cardFixture } from './cardFixture'

test('recurrence end dates include the last actual instant across midnight transitions', () => {
  const tz = process.env.TZ
  try {
    for (const [zone, date, last] of [
      ['America/Santiago', '2026-09-05', '2026-09-06T03:59:59.999Z'],
      ['America/Santiago', '2026-09-06', '2026-09-07T02:59:59.999Z'],
      ['America/Nuuk', '2026-03-28', '2026-03-29T00:59:59.999Z'],
      ['America/Nuuk', '2026-10-24', '2026-10-25T01:59:59.999Z']
    ]) {
      process.env.TZ = zone
      assert.equal(storedRecurrencePolicy(JSON.stringify({ date })).through?.toISOString(), last)
    }
    process.env.TZ = 'Pacific/Apia'
    assert.throws(() => storedRecurrencePolicy('{"date":"2011-12-30"}'))
    process.env.TZ = 'Pacific/Easter'
    const rule = cardFixture({ repeatUnit: 'month', repeatInterval: 1, repeatMonthDays: [2] })
    const start = new Date(2029, 7, 2, 22, 15)
    const expected = new Date(2029, 8, 2, 22, 15)
    assert.deepEqual(nextRepeatOccurrence(rule, start, start), expected)
    assert.deepEqual(repeatOccurrence(start, 1, 1, 'month'), expected)
  } finally {
    if (tz === undefined) delete process.env.TZ
    else process.env.TZ = tz
  }
})

test('two offline devices agree on rule occurrence identity across offsets and local clocks', () => {
  const rule = cardFixture({ id: 'rule-A', repeatStart: '2026-02-01T08:00', repeatEnabled: true })
  const at = new Date(2026, 1, 1, 8)
  const first = createRepeatOccurrenceCard(rule, at, 1)
  const second = createRepeatOccurrenceCard(rule, at, 22)
  assert.equal(first.id, second.id)
  assert.equal(first.id, 'occ_rule-A_20260201080000')
  assert.notEqual(first.id, createRepeatOccurrenceCard({ ...rule, id: 'rule-B' }, at, 1).id)
  const absolute = createRepeatOccurrenceCard({ ...rule, repeatStart: '2026-02-01T08:00:00+08:00' }, new Date('2026-02-01T00:00Z'), 2)
  assert.equal(absolute.id, 'occ_rule-A_20260201000000Z')
  assert.equal(Date.parse(absolute.triggerAt!), Date.parse('2026-02-01T00:00Z'))
})

test('elapsed backfill yields, respects pause and keeps both fall-back slots', async () => {
  const tz = process.env.TZ
  const db = new DatabaseSync(':memory:')
  setDatabase(db)
  try {
    process.env.TZ = 'America/New_York'
    ensureSchema(db)
    db.exec("INSERT INTO boards(id,project_id,title,color,sort,created_at,updated_at) VALUES('b','','B','',0,'2026','2026')")
    db.exec(`INSERT INTO cards(id,board_id,title,created_at,updated_at,status,card_type,repeat_enabled,repeat_start,repeat_unit,repeat_auto_abandon_enabled)
      VALUES('r','b','DST','2026','2026','in_progress','recurrence_rule',1,'2026-11-01T00:00','minute',0)`)
    migrateSchema(db, ensureSchema)
    const check = (utc: string) => maintainRecurrences(new Date('2026-11-01T' + utc + 'Z'), () => {})
    const count = () => Number(db.prepare("SELECT count(*) n FROM cards WHERE generated_by_rule_id='r'").get()?.n)
    const pending = check('05:58')
    await new Promise<void>(resolve => setImmediate(resolve))
    const first = count()
    db.exec("UPDATE cards SET repeat_paused=1 WHERE id='r'")
    await pending
    assert.ok(first > 0 && first <= 32)
    assert.equal(count(), first)
    db.exec("UPDATE cards SET repeat_paused=0 WHERE id='r'")
    for (const utc of ['05:58','06:00','06:01','08:00']) {
      await check(utc)
      if (utc.startsWith('06')) assert.ok(db.prepare('SELECT id FROM cards WHERE trigger_at=?').get('2026-11-01T' + utc + ':00Z'))
    }
    db.exec("DELETE FROM app_state WHERE key='local_recurrence_v1:r'")
    await check('08:00')
    const rows = db.prepare("SELECT id,trigger_at FROM cards WHERE generated_by_rule_id='r'").all()
    const slots = new Map(rows.map(row => [Date.parse(String(row.trigger_at)), row.id]))
    assert.equal(slots.get(Date.parse('2026-11-01T05:00Z')), 'occ_r_20261101010000')
    assert.equal(slots.get(Date.parse('2026-11-01T06:00Z')), 'occ_r_20261101060000Z')
    assert.equal(rows.length, 242)
    for (let i = 0; i < 242; i++) assert.ok(slots.has(Date.parse('2026-11-01T04:00Z') + i * 60000))
  } finally {
    setDatabase(null)
    db.close()
    if (tz === undefined) delete process.env.TZ
    else process.env.TZ = tz
  }
})

test('monthly recurrence clamps the anchor day to the last day of a short month', () => {
  const result = repeatOccurrence(new Date(2025, 0, 31, 8), 1, 1, 'month')
  assert.deepEqual(
    [result.getFullYear(), result.getMonth(), result.getDate(), result.getHours()],
    [2025, 1, 28, 8]
  )
})

test('hour recurrence returns the first occurrence strictly after the cursor', () => {
  const rule = cardFixture({ cardType: 'recurrence_rule', repeatEnabled: true, repeatUnit: 'hour', repeatInterval: 2 })
  const start = new Date(2026, 4, 10, 8, 15)
  const result = nextRepeatOccurrence(rule, start, new Date(2026, 4, 10, 10, 15))
  assert.equal(result.getTime(), new Date(2026, 4, 10, 12, 15).getTime())
})

test('weekly recurrence honors selected weekdays and interval weeks', () => {
  const rule = cardFixture({
    cardType: 'recurrence_rule', repeatEnabled: true, repeatUnit: 'week', repeatInterval: 2,
    repeatWeekdays: [1, 3]
  })
  const start = new Date(2026, 0, 5, 8) // Monday
  const occurrences = repeatOccurrencesInRange(rule, start, start, new Date(2026, 0, 21, 23, 59))
  assert.deepEqual(occurrences.map((date) => date.getDate()), [5, 7, 19, 21])
})

test('monthly recurrence skips a selected date that does not exist', () => {
  const rule = cardFixture({
    cardType: 'recurrence_rule', repeatEnabled: true, repeatUnit: 'month', repeatInterval: 1,
    repeatMonthDays: [31]
  })
  const start = new Date(2026, 0, 31, 8)
  const occurrences = repeatOccurrencesInRange(rule, start, start, new Date(2026, 3, 30, 23, 59))
  assert.deepEqual(occurrences.map((date) => [date.getMonth(), date.getDate()]), [[0, 31], [2, 31]])
})

test('a generated recurrence instance does not inherit rule content', () => {
  const rule = cardFixture({
    id: 'rule', cardType: 'recurrence_rule', repeatEnabled: true,
    title: 'Daily review', content: 'Instructions kept only on the recurrence rule'
  })
  const instance = createRepeatOccurrenceCard(rule, new Date(2026, 0, 2, 8), 1)

  assert.equal(instance.title, rule.title)
  assert.equal(instance.content, '')
  assert.equal(instance.generatedByRuleId, rule.id)
})

test('renderer fallback auto-abandons expired instances without deleting them', () => {
  const rule = cardFixture({
    id: 'rule', boardId: 'kanban-1', cardType: 'recurrence_rule', repeatEnabled: true,
    isDirectory: true, repeatStart: '2026-01-01T08:00', repeatAutoAbandonEnabled: true,
    repeatAutoAbandonAfter: 1
  })
  const instance = cardFixture({
    id: 'instance', boardId: 'kanban-1', parentId: rule.id, generatedByRuleId: rule.id,
    repeatInstance: true, triggerAt: '2026-01-01T08:00', repeatCycleInterval: 1,
    repeatCycleUnit: 'day'
  })
  const state = {
    projects: [{ id: 'project-1', archivedAt: null, deletedAt: null }],
    boards: [{
      id: 'kanban-1', projectId: 'project-1', status: 'active', cards: [rule, instance],
      executionMode: 'parallel', filter: {}, title: 'Kanban', titleAutoGenerated: false,
      color: '#000', sort: 0, height: null, focusMinutes: 0, pomodoroCount: 0,
      statusChangedAt: null
    }]
  } as unknown as BoardState

  const expanded = expandRepeatCards(state, new Date('2026-01-03T08:00:00'))
  const expired = expanded.boards[0].cards.find((card) => card.id === instance.id)
  assert.equal(expired?.status, 'abandoned')
  assert.equal(expired?.executionStatus, 'paused')
  assert.equal(expired?.lifecycleStatus, 'normal')
  assert.equal(expired?.statusBeforeDelete, null)
})

test('recurring instance identity uses its trigger and cycle granularity', () => {
  assert.equal(recurrenceInstanceIdOf(cardFixture({
    triggerAt: '2026-10-16T08:00:00', repeatCycleUnit: 'day'
  })), '20261016')
})

test('recurring child pages retain waiting candidates when only in-progress is visible', () => {
  const rule = cardFixture({ cardType: 'recurrence_rule', repeatEnabled: true, isDirectory: true })
  const filter = { waiting: false, staged: false, in_progress: true, done: false, abandoned: false, deleted: false }

  assert.deepEqual(childPageStatuses(filter, rule), ['waiting', 'in_progress'])
  const paused = { ...rule, status: 'abandoned' as const, executionStatus: 'paused' as const }
  assert.deepEqual(childPageStatuses(filter, paused), [])
  assert.deepEqual(childPageStatuses({ ...filter, done: true }, paused), ['done'])
  assert.deepEqual(childPageStatuses({ ...filter, waiting: true }, paused), ['waiting', 'in_progress'])
  assert.deepEqual(childPageStatuses(filter, cardFixture({ cardType: 'directory', isDirectory: true })), ['in_progress'])
})

test('an impossible annual February date is bounded', () => {
  const rule = cardFixture({ repeatUnit: 'month', repeatInterval: 12, repeatMonthDays: [31] })
  const start = new Date(2026, 1, 1)
  assert.equal(Number.isNaN(nextRepeatOccurrence(rule, start, start).getTime()), true)
  assert.deepEqual(repeatOccurrencesInRange(rule, start, start, new Date(2050, 0, 1)), [])
})

test('elapsed hourly slots progress across both New York clock changes', () => {
  const tz = process.env.TZ
  try {
    process.env.TZ = 'America/New_York'
    const rule = cardFixture({ repeatUnit: 'hour', repeatInterval: 1 })
    for (const day of ['2026-03-08', '2026-11-01']) {
      const cursor = new Date(day + 'T03:00')
      const next = nextRepeatOccurrence(rule, new Date(day + 'T00:00'), cursor)
      assert.equal(next.getTime() - cursor.getTime(), 3600000)
    }
  } finally {
    if (tz === undefined) delete process.env.TZ
    else process.env.TZ = tz
  }
})

test('maintenance covers the second page and fills a full day of missed minutes without duplicates', async () => {
  const db = new DatabaseSync(':memory:')
  setDatabase(db)
  try {
    ensureSchema(db)
    db.exec("INSERT INTO boards(id,project_id,title,color,sort,created_at,updated_at) VALUES('b','','B','',0,'2026','2026')")
    const add = db.prepare("INSERT INTO cards(id,board_id,title,created_at,updated_at,status,card_type,repeat_enabled,repeat_start,repeat_unit,repeat_auto_abandon_enabled) VALUES(?,'b','Test','2026','2026','in_progress','recurrence_rule',1,'2026-01-01T00:00',?,?)")
    for (let i = 0; i < 105; i++) add.run('rule' + i, 'day', 1)
    add.run('z', 'minute', 0)
    migrateSchema(db, ensureSchema)
    const check = () => maintainRecurrences(new Date('2026-01-02T00:00'), () => {})
    await check()
    assert.equal(db.prepare("SELECT COUNT(DISTINCT generated_by_rule_id) AS n FROM cards").get()?.n, 106)
    await check()
    await check()
    await check()
    const at = '2026-01-02T00:00'
    const saved = db.prepare("SELECT value_json FROM app_state WHERE key='local_recurrence_v1:z'")
    assert.equal(JSON.parse(String(saved.get()?.value_json)).through, Date.parse(at))
    assert.ok(loadDueRecurrenceContexts(at, ['z'], at)[0].board.cards.length <= 6)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM cards WHERE generated_by_rule_id='z'").get()?.n, 1442)
  } finally { setDatabase(null); db.close() }
})

test('one failing occurrence rolls back its siblings and does not block another rule', async () => {
  const db = new DatabaseSync(':memory:')
  setDatabase(db)
  try {
    ensureSchema(db)
    db.exec(`INSERT INTO boards(id,project_id,title,color,sort,created_at,updated_at) VALUES('b','','B','',0,'2026','2026');
      INSERT INTO cards(id,board_id,title,created_at,updated_at,status,card_type,repeat_enabled,repeat_start,repeat_unit)
        VALUES('bad','b','Test','2026','2026','in_progress','recurrence_rule',1,'2026-01-01T00:00','day'),
              ('good','b','Test','2026','2026','in_progress','recurrence_rule',1,'2026-01-01T00:00','day');
      CREATE TRIGGER fail_second BEFORE INSERT ON cards WHEN NEW.generated_by_rule_id='bad' AND NEW.trigger_at LIKE '2026-01-02%'
        BEGIN SELECT RAISE(ABORT,'test failure'); END;`)
    const count = db.prepare('SELECT COUNT(*) AS n FROM cards WHERE generated_by_rule_id=?')
    const run = () => maintainRecurrences(new Date('2026-01-02T00:00'), () => {})
    await run()
    const checkpoint = db.prepare("SELECT value_json FROM app_state WHERE key='local_recurrence_v1:bad'")
    assert.equal(checkpoint.get(), undefined)
    assert.equal(count.get('bad')?.n, 0)
    assert.equal(count.get('good')?.n, 3)
    db.exec('DROP TRIGGER fail_second')
    await run()
    assert.equal(count.get('bad')?.n, 3)
    assert.equal(JSON.parse(String(checkpoint.get()?.value_json)).through, Date.parse('2026-01-02T00:00'))
    db.exec("UPDATE cards SET repeat_start='2026-01-01T03:00' WHERE id='bad'")
    await run()
    assert.equal(JSON.parse(String(checkpoint.get()?.value_json)).through, Date.parse('2026-01-01T03:00'))
    assert.equal(count.get('bad')?.n, 4)
    assert.equal(count.get('good')?.n, 3)
  } finally { setDatabase(null); db.close() }
})

test('a skipped occurrence still occupies its trigger and leaves the next task active', () => {
  const start = new Date('2026-01-01T08:00')
  const rule = cardFixture({ id: 'rule', cardType: 'recurrence_rule', repeatEnabled: true,
    repeatStart: '2026-01-01T08:00', repeatUnit: 'day', isDirectory: true })
  const skipped = { ...createRepeatOccurrenceCard(rule, start, 1),
    status: 'deleted' as const, lifecycleStatus: 'deleted' as const, deletedAt: start.toISOString() }
  const state = { projects: [], boards: [{ id: rule.boardId, projectId: '', status: 'active',
    cards: [rule, skipped] }] } as unknown as BoardState
  const result = expandRepeatCards(expandRepeatCards(state, start), start).boards[0].cards
  assert.deepEqual(result.map(c => [c.id, c.status]), [
    ['rule', 'in_progress'], [skipped.id, 'deleted'],
    ['occ_rule_20260102080000', 'in_progress'], ['occ_rule_20260103080000', 'in_progress']
  ])
})

test('recurrence limits count valid dates and cap both history and future generation', () => {
  const start = new Date('2026-01-31T08:00')
  const rule = cardFixture({ id: 'rule', cardType: 'recurrence_rule', repeatEnabled: true,
    repeatStart: '2026-01-31T08:00', repeatUnit: 'month', repeatMonthDays: [31], isDirectory: true })
  const state = { projects: [], boards: [{ id: rule.boardId, projectId: '', status: 'active',
    cards: [rule] }] } as unknown as BoardState
  const run = (at: string, count: number, through?: Date) =>
    expandRepeatCards(state, new Date(at), undefined, undefined,
      new Map([[rule.id, { count, through }]])).boards[0].cards.slice(1).map(c => c.triggerAt)
  const first = '2026-01-31T08:00'
  const second = '2026-03-31T08:00'
  const later = '2026-08-01T00:00'
  assert.deepEqual(run('2026-01-01', 1), [first])
  assert.deepEqual(run(later, 2), [first, second])
  assert.deepEqual(run(later, 4, new Date(second)), [first, second])
  assert.deepEqual(run(later, 2, new Date(start.getTime() - 1)), [])
  assert.deepEqual(repeatOccurrencesInRange(rule, start, new Date(second), new Date(later), 50,
    { count: 2 }), [new Date(second)])
  assert.throws(() => run(later, 0), RangeError)
})

test('legacy skip catches up ten million minutes in bounded batches', () => {
  const start = new Date('2026-01-04T08:00')
  const at = new Date(start.getTime() + 10000000 * 60000)
  const rule = cardFixture({ id: 'rule', cardType: 'recurrence_rule', repeatEnabled: true,
    repeatStart: '2026-01-04T08:00', repeatPolicy: JSON.stringify({ missed: 'skip' }), repeatUnit: 'minute', isDirectory: true })
  const skipped = { ...createRepeatOccurrenceCard(rule, start, 1), status: 'deleted', lifecycleStatus: 'deleted' }
  const state = { projects: [], boards: [{ id: rule.boardId, projectId: '', status: 'active',
    cards: [rule, skipped] }] } as unknown as BoardState
  const progress = { ruleId: rule.id, through: null }
  const result = expandRepeatCards(state, at, undefined, progress)
  const generated = result.boards[0].cards.slice(2)
  assert.equal(generated.length, 498)
  assert.equal(Date.parse(generated[0].triggerAt!), start.getTime() + 60000)
  assert.equal(progress.through, start.getTime() + 498 * 60000)
})

test('stored recurrence limits survive migration and repeated maintenance', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'recurrence-'))
  const path = join(dir, 'workspace.sqlite')
  let db = new DatabaseSync(path)
  setDatabase(db)
  try {
    ensureSchema(db)
    db.exec(`ALTER TABLE cards DROP COLUMN repeat_policy;
      INSERT INTO metadata(key,value) VALUES('schema_version','2') ON CONFLICT(key) DO UPDATE SET value='2';
      INSERT INTO boards(id,project_id,title,color,sort,created_at,updated_at) VALUES('b','','B','',0,'2026','2026');
      INSERT INTO cards(id,board_id,title,created_at,updated_at,status,card_type,repeat_enabled,repeat_start,repeat_unit)
      VALUES('r','b','Test','2026','2026','in_progress','recurrence_rule',1,'2026-01-01T08:00','day')`)
    migrateSchema(db, ensureSchema)
    assert.equal(db.prepare("SELECT repeat_policy FROM cards WHERE id='r'").get()?.repeat_policy, null)
    db.prepare("UPDATE cards SET repeat_policy=? WHERE id='r'").run(JSON.stringify({ date: '2026-01-03', count: 4, missed: 'latest' }))
    // A previous build already advanced its cursor after selectively filling the last slot.
    const old = db.prepare(`SELECT json_array(created_at,repeat_start,repeat_unit,repeat_interval,
      repeat_weekdays,repeat_month_days,repeat_policy,?) AS signature FROM cards WHERE id='r'`)
      .get(Intl.DateTimeFormat().resolvedOptions().timeZone)
    db.prepare("INSERT INTO app_state(key,value_json,updated_at) VALUES('local_recurrence_v1:r',?,'2026')")
      .run(JSON.stringify({ signature: old?.signature, through: Date.parse('2026-01-03T08:00') }))
    db.close()
    db = new DatabaseSync(path)
    setDatabase(db)
    migrateSchema(db, ensureSchema)
    for (let i = 0; i < 2; i++) await maintainRecurrences(new Date('2026-01-06T08:00'), () => {})
    assert.deepEqual(db.prepare("SELECT trigger_at FROM cards WHERE generated_by_rule_id='r' ORDER BY trigger_at").all().map(row => row.trigger_at),
      ['2026-01-01T08:00', '2026-01-02T08:00', '2026-01-03T08:00'])
  } finally { setDatabase(null); db.close(); rmSync(dir, { recursive: true }) }
})
