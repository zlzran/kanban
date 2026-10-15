import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { setDatabase } from '../../src/main/storage/connection'
import {
  loadCardReminderSettings,
  loadPendingReminders,
  loadReminderActivity,
  markReminderDelivered,
  rebuildCardRemindersFromSettings,
  reconcileCardReminders,
  saveCardReminderSettings,
  snoozeReminder
} from '../../src/main/storage/reminders'
import { ensureSchema } from '../../src/main/storage/schema'

function reminderDatabase(): DatabaseSync {
  const database = new DatabaseSync(':memory:')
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
    assert.equal(loadReminderActivity().items[0]?.kind, 'delivered')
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
    assert.equal(snoozeReminder(row.id, '2099-01-01T08:10:00.000Z'), true)
    const snoozed = database.prepare('SELECT trigger_at,status,delivered_at FROM reminders WHERE id=?').get(row.id) as Record<string, unknown>
    assert.deepEqual({ ...snoozed }, {
      trigger_at: '2099-01-01T08:10:00.000Z', status: 'pending', delivered_at: null
    })
    assert.deepEqual(loadReminderActivity().items.map((item) => item.kind).sort(), ['delivered', 'snoozed'])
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

    const scheduled = loadPendingReminders(100)
    assert.equal(scheduled.length, 64)
    assert.equal(scheduled[0]?.cardId, 'queued-card-00')
    assert.equal(scheduled[63]?.cardId, 'queued-card-63')
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM reminders WHERE status='pending'").get()?.count, 70)
  } finally {
    closeReminderDatabase(database)
  }
})
