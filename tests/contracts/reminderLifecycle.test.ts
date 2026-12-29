import { delayReminder, snoozeReminder } from '../reference/reminderDelay'
import { applyStagedRemoteChanges } from '../../src/main/storage/remoteSyncApply'
import { createCards, patchAppSetting, patchCard } from '../../src/main/storage/writer'
import { cardFixture } from './cardFixture'
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setDatabase } from '../../src/main/storage/connection'
import {
  isCurrentReminderAction,
  clearReminderActivity,
  loadUpcomingReminders,
  markMissedPendingReminders,
  markReminderActivityRead,
  loadCardReminderSettings,
  loadPendingReminders,
  loadDuePendingReminders,
  loadReminderActivity,
  markReminderDelivered,
  rebuildCardRemindersFromSettings,
  reconcileCardReminders,
  saveCardReminderSettings,
} from '../../src/main/storage/reminders'
import { ensureSchema } from '../../src/main/storage/schema'

function reminderDatabase(path = ':memory:'): DatabaseSync {
  const database = new DatabaseSync(path)
  ensureSchema(database)
  const now = '2026-10-15T00:00:00.000Z'
  database.prepare(`INSERT INTO projects(id,title,color,sort,created_at,updated_at)
    VALUES('project','Project','',0,?,?)`).run(now, now)
  database.prepare(`INSERT INTO boards(id,project_id,title,color,sort,created_at,updated_at)
    VALUES('kanban','project','Kanban','',0,?,?)`).run(now, now)
  database.prepare(`INSERT INTO cards(id,board_id,title,available_at,due_at,created_at,updated_at)
    VALUES('parent','kanban','Parent','2099-01-01T08:00:00.000Z','2099-01-01T09:00:00.000Z',?,?)`).run(now, now)
  database.prepare(`INSERT INTO cards(id,board_id,parent_id,title,available_at,due_at,created_at,updated_at)
    VALUES('child','kanban','parent','Child','2099-01-02T08:00:00.000Z','2099-01-02T09:00:00.000Z',?,?)`).run(now, now)
  setDatabase(database)
  return database
}

function closeReminderDatabase(database: DatabaseSync): void {
  setDatabase(null)
  database.close()
}

test('card reminder settings create stable pending rows and preserve delivered reminders', () => {
  const database = reminderDatabase()
  try {
    const specs = saveCardReminderSettings('parent', [
      { anchor: 'due', offsetMinutes: 30 },
      { anchor: 'start', offsetMinutes: 10 }
    ])
    assert.deepEqual(specs, [
      { anchor: 'due', offsetMinutes: 30 },
      { anchor: 'start', offsetMinutes: 10 }
    ])
    assert.deepEqual(loadCardReminderSettings('parent'), specs)

    const rows = database.prepare(`SELECT id,anchor,offset_minutes,trigger_at,status FROM reminders
      WHERE card_id='parent' ORDER BY anchor`).all() as Array<Record<string, unknown>>
    assert.deepEqual(rows.map(({ anchor, offset_minutes, trigger_at, status }) => ({ anchor, offset_minutes, trigger_at, status })), [
      { anchor: 'due', offset_minutes: 30, trigger_at: '2099-01-01T08:30:00.000Z', status: 'pending' },
      { anchor: 'start', offset_minutes: 10, trigger_at: '2099-01-01T07:50:00.000Z', status: 'pending' }
    ])

    const delivered = rows[0]
    assert.equal(markReminderDelivered(String(delivered.id), '2099-01-01T08:30:00.000Z'), true)
    rebuildCardRemindersFromSettings(database, 'parent', '2099-01-01T08:31:00.000Z')
    assert.equal(database.prepare('SELECT status FROM reminders WHERE card_id=? AND anchor=?')
      .get('parent', 'due')?.status, 'delivered')
    const activity = loadReminderActivity().items[0]
    assert.equal(activity.kind, 'delivered')
    assert.equal(activity.deliveryConfirmed, false)
    const receipt = { id: activity.reminderId, triggerAt: activity.scheduledAt }
    assert.equal(loadReminderActivity(50, [receipt]).items[0].deliveryConfirmed, true)
    assert.equal(loadReminderActivity(50, [{ ...receipt, triggerAt: '2099-01-01T08:40:00.000Z' }]).items[0].deliveryConfirmed, false)
  } finally {
    closeReminderDatabase(database)
  }
})

test('snooze returns a delivered reminder to pending and records local activity', () => {
  const database = reminderDatabase()
  try {
    saveCardReminderSettings('parent', [{ anchor: 'start', offsetMinutes: 0 }])
    const row = database.prepare(`SELECT id FROM reminders WHERE card_id='parent'`).get() as { id: string }
    assert.equal(markReminderDelivered(row.id, '2099-01-01T08:00:00.000Z'), true)
    const trigger = String(database.prepare('SELECT trigger_at FROM reminders WHERE id=?').get(row.id)?.trigger_at)
    assert.equal(isCurrentReminderAction(row.id, 'parent', trigger), true)
    assert.equal(isCurrentReminderAction(row.id, 'other', trigger), false)
    assert.equal(snoozeReminder(row.id, '2099-01-01T08:10:00.000Z'), true)
    assert.equal(isCurrentReminderAction(row.id, 'parent', trigger), false)
    assert.equal(markReminderDelivered(row.id, '2099-01-01T08:00:01.000Z', trigger), false)
    assert.equal(loadPendingReminders()[0].triggerAt, '2099-01-01T08:10:00.000Z')
    assert.deepEqual(loadReminderActivity().items.map((item) => item.kind).sort(), ['delivered', 'snoozed'])
    assert.equal(snoozeReminder(row.id, '2099-01-01T08:20:00.000Z'), true)
    database.exec('DELETE FROM reminder_activity')
    reconcileCardReminders(database, 'parent')
    const snoozed = database.prepare('SELECT trigger_at,status,delivered_at FROM reminders WHERE id=?').get(row.id) as Record<string, unknown>
    assert.deepEqual({ ...snoozed }, {
      trigger_at: '2099-01-01T08:20:00.000Z', status: 'pending', delivered_at: null
    })
    database.exec("UPDATE cards SET available_at='2099-01-01T10:00:00.000Z' WHERE id='parent'")
    reconcileCardReminders(database, 'parent')
    assert.notEqual(loadPendingReminders()[0]?.id, row.id)
    assert.equal(loadPendingReminders()[0]?.triggerAt, '2099-01-01T10:00:00.000Z')
  } finally {
    closeReminderDatabase(database)
  }
})

test('completing a parent cancels pending reminders throughout its descendant branch', () => {
  const database = reminderDatabase()
  try {
    saveCardReminderSettings('parent', [{ anchor: 'start', offsetMinutes: 0 }])
    saveCardReminderSettings('child', [{ anchor: 'start', offsetMinutes: 0 }])
    database.prepare(`UPDATE cards SET execution_status='done',status='done' WHERE id='parent'`).run()
    reconcileCardReminders(database, 'parent')
    const reminders = database.prepare(`SELECT card_id,status FROM reminders ORDER BY card_id`).all() as Array<Record<string, unknown>>
    assert.deepEqual(reminders.map((row) => ({ ...row })), [
      { card_id: 'child', status: 'cancelled' },
      { card_id: 'parent', status: 'cancelled' }
    ])
  } finally {
    closeReminderDatabase(database)
  }
})

test('the native notification queue takes the earliest 64 reminders without discarding overflow', () => {
  const database = reminderDatabase()
  try {
    const insertCard = database.prepare(`INSERT INTO cards(id,board_id,title,available_at,created_at,updated_at)
      VALUES(?,?,?,?,?,?)`)
    const insertReminder = database.prepare(`INSERT INTO reminders(
      id,card_id,anchor,offset_minutes,trigger_at,status,created_at,updated_at
    ) VALUES(?,?,?,?,?,'pending',?,?)`)
    const createdAt = '2026-10-15T00:00:00.000Z'
    for (let index = 0; index < 70; index += 1) {
      const cardId = `queued-card-${String(index).padStart(2, '0')}`
      const triggerAt = new Date(Date.UTC(2099, 0, 1, 0, index)).toISOString()
      insertCard.run(cardId, 'kanban', cardId, triggerAt, createdAt, createdAt)
      insertReminder.run(`queued-reminder-${index}`, cardId, 'start', 0, triggerAt, createdAt, createdAt)
    }

    const first = loadUpcomingReminders()
    assert.equal(first.items.length, 50)
    assert.ok(first.nextCursor)
    const rest = loadUpcomingReminders(first.nextCursor)
    assert.equal(rest.items.length, 20)
    assert.equal(rest.nextCursor, null)
    assert.equal(new Set([...first.items, ...rest.items].map((row) => row.id)).size, 70)
    const scheduled = loadPendingReminders(100)
    assert.equal(scheduled.length, 64)
    assert.equal(scheduled[0]?.cardId, 'queued-card-00')
    assert.equal(scheduled[63]?.cardId, 'queued-card-63')
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM reminders WHERE status='pending'").get()?.count, 70)
  } finally {
    closeReminderDatabase(database)
  }
})

test('fixed reminders work without a schedule and stay fixed when relative reminders move', () => {
  const db = reminderDatabase()
  try {
    const at = '2099-05-10T09:00:00.000Z'
    db.exec("UPDATE cards SET available_at=NULL,due_at=NULL WHERE id='parent'")
    const fixed = { anchor: 'at', offsetMinutes: 0, at }
    saveCardReminderSettings('parent', [fixed])
    const first = loadPendingReminders()[0]
    assert.equal(first.triggerAt, at)
    assert.equal(db.prepare("SELECT due_at FROM cards WHERE id='parent'").get()?.due_at, null)
    db.exec("UPDATE cards SET due_at='2099-05-10T12:00:00.000Z' WHERE id='parent'")
    saveCardReminderSettings('parent', [fixed, { anchor: 'due', offsetMinutes: 90 }])
    assert.equal(loadPendingReminders()[0].id, first.id)
    assert.equal(loadPendingReminders()[1].triggerAt, '2099-05-10T10:30:00.000Z')
    assert.equal(markReminderDelivered(first.id, at), true)
    assert.equal(loadReminderActivity().items[0].anchor, 'at')
    assert.deepEqual(loadCardReminderSettings('parent')[0], fixed)
  } finally { closeReminderDatabase(db) }
})

test('center delays only the current occurrence and scopes read and clear by tab', () => {
  const db = reminderDatabase()
  try {
    saveCardReminderSettings('parent', [{ anchor: 'start', offsetMinutes: 0 }])
    const first = loadUpcomingReminders().items[0]
    assert.equal(delayReminder({ ...first, minutes: 30 }), true)
    assert.equal(delayReminder({ ...first, minutes: 30 }), false)
    assert.equal(loadUpcomingReminders().items[0].triggerAt, '2099-01-01T08:30:00.000Z')
    db.exec("UPDATE reminders SET trigger_at='2020-01-01T08:00:00.000Z'")
    assert.equal(markMissedPendingReminders('2021-01-01T00:00:00Z', new Date().toISOString()), 1)
    const missed = loadReminderActivity().items.find((item) => item.kind === 'missed')
    assert.ok(missed?.canDelay)
    assert.equal(markReminderActivityRead('history'), 1)
    assert.equal(loadReminderActivity().unreadCount, 1)
    assert.equal(clearReminderActivity('history'), 1)
    assert.equal(loadReminderActivity().items[0].kind, 'missed')
    const before = Date.now()
    assert.equal(delayReminder({ id: missed.reminderId, triggerAt: missed.scheduledAt, minutes: 5 }), true)
    assert.ok(Date.parse(loadUpcomingReminders().items[0].triggerAt) >= before + 300000)
    assert.equal(loadReminderActivity().items.find((item) => item.kind === 'missed')?.canDelay, false)
    db.exec("UPDATE cards SET status='done',execution_status='done' WHERE id='parent'")
    assert.equal(loadUpcomingReminders().items.length, 0)
    assert.equal(delayReminder({ id: first.id, triggerAt: String(db.prepare('SELECT trigger_at FROM reminders').get()?.trigger_at), minutes: 10 }), false)
  } finally { closeReminderDatabase(db) }
})

test('defaults apply once on local endpoint creation and preserve independent and manual settings', () => {
  const db = reminderDatabase()
  try {
    const future = '2099-06-01T12:00:00.000Z'
    const fixed = { anchor: 'at', at: future, offsetMinutes: 0 }
    db.exec("UPDATE cards SET available_at=NULL,due_at=NULL WHERE id='parent'")
    saveCardReminderSettings('parent', [fixed, { anchor: 'due', offsetMinutes: 90 }])
    patchAppSetting('schedule_settings', { defaultStartReminderMinutes: 0, defaultDueReminderMinutes: 30 })
    assert.deepEqual(loadCardReminderSettings('child'), [])
    const saved = patchCard('parent', { availableAt: future, dueAt: '2099-06-01T14:00:00.000Z' }, null)
    assert.equal(saved.card.reminderCount, 3)
    assert.deepEqual(loadCardReminderSettings('parent'), [fixed, { anchor: 'due', offsetMinutes: 90 }, { anchor: 'start', offsetMinutes: 0 }])
    saveCardReminderSettings('parent', [fixed])
    patchCard('parent', { dueAt: '2099-06-02T14:00:00.000Z' }, null)
    assert.deepEqual(loadCardReminderSettings('parent'), [fixed])
    patchCard('child', { title: 'Renamed', dueAt: '2099-06-03T14:00:00.000Z' }, null)
    assert.deepEqual(loadCardReminderSettings('child'), [])
    createCards([cardFixture({ id: 'added', boardId: 'kanban', dueAt: future })])
    assert.deepEqual(loadCardReminderSettings('added'), [{ anchor: 'due', offsetMinutes: 30 }])
    const ops = db.prepare("SELECT entity_type FROM sync_outbox WHERE entity_id='added' ORDER BY rowid").all()
    assert.deepEqual(ops.map((row) => row.entity_type), ['card', 'reminder_settings'])
    patchAppSetting('schedule_settings', { defaultStartReminderMinutes: -1, defaultDueReminderMinutes: 99 })
    createCards([cardFixture({ id: 'disabled', boardId: 'kanban', availableAt: future, dueAt: future })])
    assert.deepEqual(loadCardReminderSettings('disabled'), [])
  } finally { closeReminderDatabase(db) }
})

test('a failed default reminder write rolls back the schedule and sync operation', () => {
  const db = reminderDatabase()
  try {
    db.exec("UPDATE cards SET due_at=NULL WHERE id='parent'")
    patchAppSetting('schedule_settings', { defaultDueReminderMinutes: 10 })
    db.exec("CREATE TRIGGER reject_reminder BEFORE INSERT ON reminders BEGIN SELECT RAISE(ABORT, 'fixture'); END")
    assert.throws(() => patchCard('parent', { dueAt: '2099-06-01T12:00:00.000Z' }, null))
    assert.equal(db.prepare("SELECT due_at FROM cards WHERE id='parent'").get()?.due_at, null)
    assert.equal(db.prepare("SELECT COUNT(*) n FROM sync_outbox WHERE entity_id='parent'").get()?.n, 0)
  } finally { closeReminderDatabase(db) }
})

test('remote schedules, elapsed offsets and generated tasks do not synthesize local defaults', () => {
  const db = reminderDatabase()
  try {
    patchAppSetting('schedule_settings', { defaultStartReminderMinutes: 10, defaultDueReminderMinutes: 30 })
    db.exec(`UPDATE cards SET due_at=NULL WHERE id='parent';
      INSERT INTO sync_inbox(change_id,revision,entity_type,entity_id,operation,payload_json,changed_at)
      VALUES('schedule',1,'card','parent','patch','{"dueAt":"2099-06-01T12:00:00.000Z"}',datetime('now'))`)
    assert.equal(applyStagedRemoteChanges(db, 10).applied, 1)
    assert.deepEqual(loadCardReminderSettings('parent'), [])
    createCards([cardFixture({ id: 'past', boardId: 'kanban', availableAt: '2020-01-01T12:00:00.000Z' })])
    assert.deepEqual(loadCardReminderSettings('past'), [])
    db.exec(`UPDATE cards SET card_type='recurrence_rule',repeat_enabled=1,is_directory=1 WHERE id='parent';
      UPDATE cards SET repeat_instance=1,generated_by_rule_id='parent',due_at=NULL WHERE id='child'`)
    patchCard('child', { dueAt: '2099-02-02T12:00:00.000Z' }, null)
    assert.deepEqual(loadCardReminderSettings('child'), [])
  } finally { closeReminderDatabase(db) }
})

test('remote reminders survive restarts, reschedule and reject an old delivery after cancellation', () => {
  const folder = mkdtempSync(join(tmpdir(), 'reminder-sync-'))
  const file = join(folder, 'test.sqlite')
  let db = reminderDatabase(file)
  function sync(revision: number, type: string, payload: object, base = revision - 1, conflicts = 0) {
    db.prepare(`INSERT INTO sync_inbox(change_id,revision,entity_type,entity_id,operation,payload_json,changed_at,base_revision,device_id)
      VALUES(?,?,?,'parent','patch',?,datetime('now'),?,'ios')`).run(String(revision), revision, type, JSON.stringify(payload), base)
    const result = applyStagedRemoteChanges(db, 10)
    assert.equal(result.conflicts, conflicts)
    assert.equal(result.applied, 1)
    closeReminderDatabase(db)
    db = new DatabaseSync(file)
    ensureSchema(db)
    setDatabase(db)
  }
  try {
    sync(1, 'reminder_settings', { specs: [{ anchor: 'due', offsetMinutes: 10 }] })
    const [first] = loadPendingReminders()
    assert.equal(first.triggerAt, '2099-01-01T08:50:00.000Z')
    sync(2, 'card', { dueAt: '2099-01-01T11:00:00.000Z' })
    assert.deepEqual(loadPendingReminders().map(row => row.triggerAt), ['2099-01-01T10:50:00.000Z'])
    assert.equal(markReminderDelivered(first.id, first.triggerAt, first.triggerAt), false)
    sync(3, 'reminder_settings', { specs: [] })
    assert.deepEqual(loadPendingReminders(), [])
    // A delayed edit based on revision 1 cannot silently undo the cancellation.
    sync(4, 'reminder_settings', { specs: [{ anchor: 'due', offsetMinutes: 20 }] }, 1, 1)
    assert.deepEqual(loadCardReminderSettings('parent'), [])
    assert.deepEqual(loadPendingReminders(), [])
    assert.equal(markReminderDelivered(first.id, first.triggerAt, first.triggerAt), false)
    assert.equal(loadReminderActivity().items.length, 0)
  } finally {
    closeReminderDatabase(db)
    rmSync(folder, { recursive: true, force: true })
  }
})

test('resume after a clock jump consumes stale reminders once and preserves the boundary and native registrations', () => {
  const db = reminderDatabase()
  try {
    saveCardReminderSettings('parent', [
      { anchor: 'start', offsetMinutes: 0 },
      { anchor: 'due', offsetMinutes: 10 },
      { anchor: 'due', offsetMinutes: 0 }
    ])
    saveCardReminderSettings('child', [{ anchor: 'start', offsetMinutes: 0 }])
    const [registered, stale, boundary, future] = loadPendingReminders()
    const wake = '2099-01-01T11:00:00.000Z'
    assert.equal(markMissedPendingReminders(boundary.triggerAt, wake, [registered.id]), 1)
    assert.equal(markMissedPendingReminders(boundary.triggerAt, wake, [registered.id]), 0)
    assert.equal(loadReminderActivity().items[0].reminderId, stale.id)
    assert.deepEqual(loadDuePendingReminders(wake).map(r => r.id), [registered.id, boundary.id])
    for (const row of [registered, boundary]) {
      assert.ok(markReminderDelivered(row.id, wake, row.triggerAt))
      assert.equal(markReminderDelivered(row.id, wake, row.triggerAt), false)
    }
    assert.deepEqual(loadPendingReminders().map(r => r.id), [future.id])
    assert.equal(loadReminderActivity().items.length, 3)
  } finally { closeReminderDatabase(db) }
})
