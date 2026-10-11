import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { CardReminder, CardReminderAnchor, CardReminderSpec } from '../../shared/types'
import { currentDatabase } from './connection'
import { enqueueSyncChange } from './syncOutbox'

const ALLOWED_OFFSETS = new Set([0, 5, 10, 30, 60, 1440])

function parseSpecs(value: unknown): CardReminderSpec[] {
  if (!Array.isArray(value) || value.length > 12) throw new TypeError('Invalid reminder settings')
  const result = new Map<string, CardReminderSpec>()
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new TypeError('Invalid reminder setting')
    const anchor = (item as CardReminderSpec).anchor
    const offsetMinutes = Number((item as CardReminderSpec).offsetMinutes)
    if ((anchor !== 'start' && anchor !== 'due') || !ALLOWED_OFFSETS.has(offsetMinutes)) throw new TypeError('Invalid reminder setting')
    result.set(`${anchor}:${offsetMinutes}`, { anchor, offsetMinutes })
  }
  return [...result.values()]
}

function triggerAt(anchorValue: unknown, offsetMinutes: number): string | null {
  if (typeof anchorValue !== 'string' || !anchorValue) return null
  const timestamp = new Date(anchorValue).getTime() - offsetMinutes * 60_000
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null
}

export function reconcileCardReminders(target: DatabaseSync, cardId: string): void {
  const card = target.prepare('SELECT available_at, due_at, execution_status, lifecycle_status, status FROM cards WHERE id=?').get(cardId) as Record<string, unknown> | undefined
  if (!card) return
  const inactive = card.lifecycle_status !== 'normal' || card.status === 'deleted' || card.execution_status === 'done' || card.status === 'done'
  const rows = target.prepare('SELECT id, anchor, offset_minutes, trigger_at, status FROM reminders WHERE card_id=?').all(cardId) as Array<Record<string, unknown>>
  const now = new Date().toISOString()
  const update = target.prepare('UPDATE reminders SET trigger_at=?, status=?, delivered_at=NULL, updated_at=? WHERE id=?')
  for (const row of rows) {
    const anchor = row.anchor as CardReminderAnchor
    const nextTrigger = triggerAt(anchor === 'start' ? card.available_at : card.due_at, Number(row.offset_minutes))
    const nextStatus = inactive || !nextTrigger || nextTrigger <= now ? 'cancelled' : nextTrigger === row.trigger_at && row.status === 'delivered' ? 'delivered' : 'pending'
    update.run(nextTrigger || now, nextStatus, now, String(row.id))
  }
}

export function rebuildCardRemindersFromSettings(target: DatabaseSync, cardId: string, updatedAt: string): void {
  const setting = target.prepare('SELECT specs_json FROM card_reminder_settings WHERE card_id=?').get(cardId) as { specs_json?: string } | undefined
  const card = target.prepare('SELECT available_at,due_at,execution_status,lifecycle_status,status FROM cards WHERE id=?').get(cardId) as Record<string, unknown> | undefined
  if (!setting?.specs_json || !card) return
  const specs = parseSpecs(JSON.parse(setting.specs_json))
  const inactive = card.lifecycle_status !== 'normal' || card.status === 'deleted' || card.execution_status === 'done' || card.status === 'done'
  const now = new Date().toISOString()
  target.prepare('DELETE FROM reminders WHERE card_id=?').run(cardId)
  const insert = target.prepare(`INSERT INTO reminders(id,card_id,anchor,offset_minutes,trigger_at,status,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?)`)
  for (const spec of specs) {
    const at = triggerAt(spec.anchor === 'start' ? card.available_at : card.due_at, spec.offsetMinutes)
    if (!at) continue
    insert.run(randomUUID(), cardId, spec.anchor, spec.offsetMinutes, at,
      !inactive && at > now ? 'pending' : 'cancelled', updatedAt, updatedAt)
  }
}

export function reconcileCurrentCardReminders(cardId: string): void {
  const target = currentDatabase()
  target.exec('BEGIN IMMEDIATE')
  try {
    reconcileCardReminders(target, cardId)
    target.exec('COMMIT')
  } catch (error) {
    try { target.exec('ROLLBACK') } catch { /* already rolled back */ }
    throw error
  }
}

export function loadCardReminderSettings(cardIdValue: unknown): CardReminderSpec[] {
  if (typeof cardIdValue !== 'string' || !cardIdValue) throw new TypeError('Invalid card id')
  const row = currentDatabase().prepare('SELECT specs_json FROM card_reminder_settings WHERE card_id=?').get(cardIdValue) as { specs_json?: string } | undefined
  if (row?.specs_json) {
    try { return parseSpecs(JSON.parse(row.specs_json)) } catch { /* fall through for a damaged legacy row */ }
  }
  return parseSpecs((currentDatabase().prepare('SELECT anchor, offset_minutes AS offsetMinutes FROM reminders WHERE card_id=? ORDER BY anchor, offset_minutes').all(cardIdValue) as Array<Record<string, unknown>>))
}

export function saveCardReminderSettings(cardIdValue: unknown, value: unknown): CardReminderSpec[] {
  if (typeof cardIdValue !== 'string' || !cardIdValue) throw new TypeError('Invalid card id')
  const specs = parseSpecs(value)
  const target = currentDatabase()
  const card = target.prepare('SELECT available_at, due_at FROM cards WHERE id=?').get(cardIdValue) as Record<string, unknown> | undefined
  if (!card) throw new Error('Card not found')
  const now = new Date().toISOString()
  target.exec('BEGIN IMMEDIATE')
  try {
    target.prepare(`INSERT INTO card_reminder_settings(card_id,specs_json,updated_at,record_version)
      VALUES(?,?,?,1) ON CONFLICT(card_id) DO UPDATE SET specs_json=excluded.specs_json,
      updated_at=excluded.updated_at,record_version=card_reminder_settings.record_version+1`)
      .run(cardIdValue, JSON.stringify(specs), now)
    target.prepare('DELETE FROM reminders WHERE card_id=?').run(cardIdValue)
    const insert = target.prepare(`INSERT INTO reminders(id,card_id,anchor,offset_minutes,trigger_at,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?)`)
    for (const spec of specs) {
      const at = triggerAt(spec.anchor === 'start' ? card.available_at : card.due_at, spec.offsetMinutes)
      if (!at) continue
      insert.run(randomUUID(), cardIdValue, spec.anchor, spec.offsetMinutes, at, at > now ? 'pending' : 'cancelled', now, now)
    }
    enqueueSyncChange(target, 'reminder_settings', cardIdValue, 'upsert', { specs, updatedAt: now })
    target.exec('COMMIT')
  } catch (error) {
    try { target.exec('ROLLBACK') } catch { /* already rolled back */ }
    throw error
  }
  return loadCardReminderSettings(cardIdValue)
}

export function loadNextPendingReminder(): (CardReminder & { title: string }) | null {
  const row = currentDatabase().prepare(`SELECT r.*, c.title FROM reminders r JOIN cards c ON c.id=r.card_id
    WHERE r.status='pending' ORDER BY r.trigger_at, r.id LIMIT 1`).get() as Record<string, unknown> | undefined
  return row ? { id: String(row.id), cardId: String(row.card_id), anchor: row.anchor as CardReminderAnchor,
    offsetMinutes: Number(row.offset_minutes), triggerAt: String(row.trigger_at), status: row.status as CardReminder['status'], title: String(row.title || '') } : null
}

export function loadDuePendingReminders(now: string, limit = 20): Array<CardReminder & { title: string }> {
  return (currentDatabase().prepare(`SELECT r.*, c.title FROM reminders r JOIN cards c ON c.id=r.card_id
    WHERE r.status='pending' AND r.trigger_at<=? ORDER BY r.trigger_at, r.id LIMIT ?`).all(now, limit) as Array<Record<string, unknown>>).map((row) => ({
      id: String(row.id), cardId: String(row.card_id), anchor: row.anchor as CardReminderAnchor,
      offsetMinutes: Number(row.offset_minutes), triggerAt: String(row.trigger_at), status: row.status as CardReminder['status'], title: String(row.title || '')
    }))
}

export function markReminderDelivered(id: string, deliveredAt: string): void {
  currentDatabase().prepare("UPDATE reminders SET status='delivered', delivered_at=?, updated_at=? WHERE id=? AND status='pending'").run(deliveredAt, deliveredAt, id)
}
