import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  calculateReminderTriggerAt,
  normalizeCardReminderSpecs,
  reminderAnchorValue,
  type CardReminder,
  type CardReminderAnchor,
  type CardReminderSpec,
  type ReminderActivityKind,
  type ReminderActivityPage
} from '../../shared/types'
import { currentDatabase } from './connection'
import { enqueueSyncChange } from './syncOutbox'
import { lockedPrivateProjectIds } from '../privacy/projectPrivacy'

interface ReminderCardRow extends Record<string, unknown> {
  id: string
  card_type: string
  available_at: string | null
  due_at: string | null
  trigger_at: string | null
  generated_by_rule_id: string | null
  execution_status: string
  lifecycle_status: string
  status: string
  deleted_at: string | null
  specs_json: string | null
}

const ACTIVE_TARGET_PREDICATE = `
  c.card_type='task'
  AND c.lifecycle_status='normal'
  AND c.deleted_at IS NULL
  AND c.status<>'deleted'
  AND c.execution_status<>'done'
  AND c.status<>'done'
  AND b.deleted_at IS NULL
  AND b.status='active'
  AND (b.project_id IS NULL OR b.project_id='' OR (p.id IS NOT NULL AND p.deleted_at IS NULL AND p.archived_at IS NULL))
  AND NOT EXISTS (
    SELECT 1 FROM cards owner WHERE owner.id=c.generated_by_rule_id
      AND (owner.lifecycle_status<>'normal' OR owner.deleted_at IS NOT NULL OR owner.status='deleted'
        OR owner.execution_status='done' OR owner.status='done')
  )
  AND NOT EXISTS (
    WITH RECURSIVE ancestors(id,parent_id,execution_status,lifecycle_status,status,deleted_at) AS (
      SELECT parent.id,parent.parent_id,parent.execution_status,parent.lifecycle_status,parent.status,parent.deleted_at
      FROM cards parent WHERE parent.id=c.parent_id
      UNION
      SELECT parent.id,parent.parent_id,parent.execution_status,parent.lifecycle_status,parent.status,parent.deleted_at
      FROM cards parent JOIN ancestors child ON child.parent_id=parent.id
    )
    SELECT 1 FROM ancestors
    WHERE lifecycle_status<>'normal' OR deleted_at IS NOT NULL OR status='deleted'
      OR execution_status='done' OR status='done'
  )`

function readReminderCard(target: DatabaseSync, cardId: string): ReminderCardRow | undefined {
  return target.prepare(`SELECT c.id,c.card_type,c.available_at,c.due_at,c.trigger_at,c.generated_by_rule_id,
      c.execution_status,c.lifecycle_status,c.status,c.deleted_at,
      COALESCE(own.specs_json,inherited.specs_json) AS specs_json
    FROM cards c
    LEFT JOIN card_reminder_settings own ON own.card_id=c.id
    LEFT JOIN card_reminder_settings inherited ON inherited.card_id=c.generated_by_rule_id
    WHERE c.id=?`).get(cardId) as ReminderCardRow | undefined
}

function reminderTargetIsActive(target: DatabaseSync, cardId: string): boolean {
  return Boolean(target.prepare(`SELECT 1 FROM cards c
    JOIN boards b ON b.id=c.board_id
    LEFT JOIN projects p ON p.id=b.project_id
    WHERE c.id=? AND ${ACTIVE_TARGET_PREDICATE}`).get(cardId))
}

function descendantIds(target: DatabaseSync, cardId: string): string[] {
  return (target.prepare(`WITH RECURSIVE descendants(id) AS (
      SELECT id FROM cards WHERE id=?
      UNION SELECT child.id FROM cards child JOIN descendants parent
        ON child.parent_id=parent.id OR child.generated_by_rule_id=parent.id
    ) SELECT id FROM descendants`).all(cardId) as Array<{ id: string }>).map((row) => row.id)
}

function reminderIdentity(anchor: string, offsetMinutes: number, triggerAt: unknown): string {
  const raw = String(triggerAt || '')
  const parsed = new Date(raw).getTime()
  return `${anchor}:${offsetMinutes}:${Number.isFinite(parsed) ? parsed : raw}`
}

function rebuildOneCard(target: DatabaseSync, cardId: string, updatedAt: string): void {
  const card = readReminderCard(target, cardId)
  if (!card) return
  const existingRows = target.prepare(`SELECT anchor,offset_minutes,trigger_at,status,delivered_at,created_at
    FROM reminders WHERE card_id=?`).all(cardId) as Array<Record<string, unknown>>
  const existing = new Map(existingRows.map((row) => [
    reminderIdentity(String(row.anchor), Number(row.offset_minutes), row.trigger_at), row
  ]))
  target.prepare('DELETE FROM reminders WHERE card_id=?').run(cardId)
  if (!card.specs_json || card.card_type !== 'task') return
  const specs = normalizeCardReminderSpecs(JSON.parse(card.specs_json))
  const active = reminderTargetIsActive(target, cardId)
  const now = new Date().toISOString()
  const insert = target.prepare(`INSERT INTO reminders(id,card_id,anchor,offset_minutes,trigger_at,status,delivered_at,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)`)
  for (const spec of specs) {
    const anchorValue = reminderAnchorValue(spec.anchor, {
      availableAt: card.available_at,
      dueAt: card.due_at,
      triggerAt: card.trigger_at,
      generatedByRuleId: card.generated_by_rule_id
    })
    const at = calculateReminderTriggerAt(anchorValue, spec.offsetMinutes)
    if (!at) continue
    const previous = existing.get(reminderIdentity(spec.anchor, spec.offsetMinutes, at))
    const delivered = previous?.status === 'delivered'
    const status = delivered ? 'delivered' : active && at > now ? 'pending' : 'cancelled'
    const deliveredAt = delivered ? String(previous?.delivered_at || updatedAt) : null
    const createdAt = String(previous?.created_at || updatedAt)
    insert.run(randomUUID(), cardId, spec.anchor, spec.offsetMinutes, at, status,
      deliveredAt, createdAt, updatedAt)
  }
}

/** Rebuild a card and descendants so parent lifecycle changes immediately cancel or restore future reminders. */
export function reconcileCardReminders(target: DatabaseSync, cardId: string): void {
  const now = new Date().toISOString()
  for (const id of descendantIds(target, cardId)) rebuildOneCard(target, id, now)
}

/** Rebuild effective rows after local or remote desired settings change. */
export function rebuildCardRemindersFromSettings(target: DatabaseSync, cardId: string, updatedAt: string): void {
  for (const id of descendantIds(target, cardId)) rebuildOneCard(target, id, updatedAt)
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
  const card = readReminderCard(currentDatabase(), cardIdValue)
  if (!card) throw new Error('Card not found')
  if (card.specs_json) {
    try { return normalizeCardReminderSpecs(JSON.parse(card.specs_json)) } catch { /* damaged legacy row */ }
  }
  return normalizeCardReminderSpecs(currentDatabase().prepare(`SELECT anchor,offset_minutes AS offsetMinutes
    FROM reminders WHERE card_id=? ORDER BY anchor,offset_minutes`).all(cardIdValue))
}

export function saveCardReminderSettings(cardIdValue: unknown, value: unknown): CardReminderSpec[] {
  if (typeof cardIdValue !== 'string' || !cardIdValue) throw new TypeError('Invalid card id')
  const specs = normalizeCardReminderSpecs(value)
  const target = currentDatabase()
  const card = readReminderCard(target, cardIdValue)
  if (!card) throw new Error('Card not found')
  if (card.card_type !== 'task' && card.card_type !== 'recurrence_rule') throw new TypeError('This card does not support reminders')
  const now = new Date().toISOString()
  target.exec('BEGIN IMMEDIATE')
  try {
    target.prepare(`INSERT INTO card_reminder_settings(card_id,specs_json,updated_at,record_version)
      VALUES(?,?,?,1) ON CONFLICT(card_id) DO UPDATE SET specs_json=excluded.specs_json,
      updated_at=excluded.updated_at,record_version=card_reminder_settings.record_version+1`)
      .run(cardIdValue, JSON.stringify(specs), now)
    rebuildCardRemindersFromSettings(target, cardIdValue, now)
    enqueueSyncChange(target, 'reminder_settings', cardIdValue, 'upsert', { specs, updatedAt: now })
    target.exec('COMMIT')
  } catch (error) {
    try { target.exec('ROLLBACK') } catch { /* already rolled back */ }
    throw error
  }
  return specs
}

/** Permanently discard pending rows that became ineligible while a project or kanban was inactive. */
export function cancelInactivePendingReminders(cancelledAt: string): number {
  const target = currentDatabase()
  const rows = target.prepare(`SELECT r.id FROM reminders r
    JOIN cards c ON c.id=r.card_id
    JOIN boards b ON b.id=c.board_id
    LEFT JOIN projects p ON p.id=b.project_id
    WHERE r.status='pending' AND NOT (${ACTIVE_TARGET_PREDICATE})`).all() as Array<{ id: string }>
  if (!rows.length) return 0
  const update = target.prepare("UPDATE reminders SET status='cancelled',updated_at=? WHERE id=? AND status='pending'")
  target.exec('BEGIN IMMEDIATE')
  try {
    for (const row of rows) update.run(cancelledAt, row.id)
    target.exec('COMMIT')
  } catch (error) {
    try { target.exec('ROLLBACK') } catch { /* already rolled back */ }
    throw error
  }
  return rows.length
}

function reminderFromRow(row: Record<string, unknown>): CardReminder & { title: string } {
  return { id: String(row.id), cardId: String(row.card_id), anchor: row.anchor as CardReminderAnchor,
    offsetMinutes: Number(row.offset_minutes), triggerAt: String(row.trigger_at), status: row.status as CardReminder['status'],
    title: String(row.title || '') }
}

interface ReminderActivitySource {
  id: string
  card_id: string
  project_id: string | null
  title: string
  anchor: CardReminderAnchor
  trigger_at: string
}

function insertReminderActivity(target: DatabaseSync, source: ReminderActivitySource,
  kind: ReminderActivityKind, occurredAt: string): void {
  target.prepare(`INSERT INTO reminder_activity(
      id,reminder_id,card_id,project_id,title,anchor,scheduled_at,occurred_at,kind,read_at
    ) VALUES(?,?,?,?,?,?,?,?,?,NULL)`).run(randomUUID(), source.id, source.card_id, source.project_id,
    source.title || '', source.anchor, source.trigger_at, occurredAt, kind)
  // Delivery history is diagnostic/navigation data, not an unbounded event log.
  target.prepare(`DELETE FROM reminder_activity WHERE id IN (
    SELECT id FROM reminder_activity ORDER BY occurred_at DESC,id DESC LIMIT -1 OFFSET 500
  )`).run()
}

function readActivitySource(target: DatabaseSync, id: string): ReminderActivitySource | undefined {
  return target.prepare(`SELECT r.id,r.card_id,b.project_id,c.title,r.anchor,r.trigger_at
    FROM reminders r JOIN cards c ON c.id=r.card_id JOIN boards b ON b.id=c.board_id
    WHERE r.id=?`).get(id) as ReminderActivitySource | undefined
}

export function loadNextPendingReminder(): (CardReminder & { title: string }) | null {
  const hidden = lockedPrivateProjectIds()
  const hiddenPredicate = hidden.length ? `AND b.project_id NOT IN (${hidden.map(() => '?').join(',')})` : ''
  const row = currentDatabase().prepare(`SELECT r.*,c.title FROM reminders r
    JOIN cards c ON c.id=r.card_id JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
    WHERE r.status='pending' AND ${ACTIVE_TARGET_PREDICATE} ${hiddenPredicate}
    ORDER BY r.trigger_at,r.id LIMIT 1`).get(...hidden) as Record<string, unknown> | undefined
  return row ? reminderFromRow(row) : null
}

export function loadDuePendingReminders(now: string, limit = 20): Array<CardReminder & { title: string }> {
  const hidden = lockedPrivateProjectIds()
  const hiddenPredicate = hidden.length ? `AND b.project_id NOT IN (${hidden.map(() => '?').join(',')})` : ''
  return (currentDatabase().prepare(`SELECT r.*,c.title FROM reminders r
    JOIN cards c ON c.id=r.card_id JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
    WHERE r.status='pending' AND r.trigger_at<=? AND ${ACTIVE_TARGET_PREDICATE} ${hiddenPredicate}
    ORDER BY r.trigger_at,r.id LIMIT ?`).all(now, ...hidden, limit) as Array<Record<string, unknown>>).map(reminderFromRow)
}

/** Consume stale reminders before filling the native pending queue. */
export function markMissedPendingReminders(before: string, deliveredAt: string, excludeIds: readonly string[] = []): number {
  const hidden = lockedPrivateProjectIds()
  const hiddenPredicate = hidden.length ? `AND b.project_id NOT IN (${hidden.map(() => '?').join(',')})` : ''
  const excludePredicate = excludeIds.length ? `AND r.id NOT IN (${excludeIds.map(() => '?').join(',')})` : ''
  const rows = currentDatabase().prepare(`SELECT r.id,r.card_id,b.project_id,c.title,r.anchor,r.trigger_at FROM reminders r
    JOIN cards c ON c.id=r.card_id JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
    WHERE r.status='pending' AND r.trigger_at<? AND ${ACTIVE_TARGET_PREDICATE} ${hiddenPredicate} ${excludePredicate}`)
    .all(before, ...hidden, ...excludeIds) as unknown as ReminderActivitySource[]
  if (!rows.length) return 0
  const target = currentDatabase()
  const update = target.prepare("UPDATE reminders SET status='delivered',delivered_at=?,updated_at=? WHERE id=? AND status='pending'")
  target.exec('BEGIN IMMEDIATE')
  try {
    for (const row of rows) {
      if (update.run(deliveredAt, deliveredAt, row.id).changes === 1) {
        insertReminderActivity(target, row, 'missed', deliveredAt)
      }
    }
    target.exec('COMMIT')
  } catch (error) {
    try { target.exec('ROLLBACK') } catch { /* already rolled back */ }
    throw error
  }
  return rows.length
}

export function loadPendingReminders(limit = 64): Array<CardReminder & { title: string }> {
  const hidden = lockedPrivateProjectIds()
  const hiddenPredicate = hidden.length ? `AND b.project_id NOT IN (${hidden.map(() => '?').join(',')})` : ''
  return (currentDatabase().prepare(`SELECT r.*,c.title FROM reminders r
    JOIN cards c ON c.id=r.card_id JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
    WHERE r.status='pending' AND ${ACTIVE_TARGET_PREDICATE} ${hiddenPredicate}
    ORDER BY r.trigger_at,r.id LIMIT ?`).all(...hidden, Math.max(1, Math.min(64, Math.floor(limit)))) as Array<Record<string, unknown>>)
    .map(reminderFromRow)
}

export function snoozeReminder(id: string, triggerAt: string): boolean {
  if (!id || !Number.isFinite(new Date(triggerAt).getTime())) return false
  const updatedAt = new Date().toISOString()
  const target = currentDatabase()
  const source = readActivitySource(target, id)
  if (!source) return false
  target.exec('BEGIN IMMEDIATE')
  try {
    const result = target.prepare(`UPDATE reminders SET trigger_at=?,status='pending',delivered_at=NULL,updated_at=?
      WHERE id=? AND status IN ('pending','delivered')`).run(triggerAt, updatedAt, id)
    if (result.changes === 1) insertReminderActivity(target, source, 'snoozed', updatedAt)
    target.exec('COMMIT')
    return result.changes === 1
  } catch (error) {
    try { target.exec('ROLLBACK') } catch { /* already rolled back */ }
    throw error
  }
}

export function markReminderDelivered(id: string, deliveredAt: string): boolean {
  const target = currentDatabase()
  const source = readActivitySource(target, id)
  if (!source) return false
  target.exec('BEGIN IMMEDIATE')
  try {
    const result = target.prepare("UPDATE reminders SET status='delivered',delivered_at=?,updated_at=? WHERE id=? AND status='pending'")
      .run(deliveredAt, deliveredAt, id)
    if (result.changes === 1) insertReminderActivity(target, source, 'delivered', deliveredAt)
    target.exec('COMMIT')
    return result.changes === 1
  } catch (error) {
    try { target.exec('ROLLBACK') } catch { /* already rolled back */ }
    throw error
  }
}

export function loadReminderActivity(limitValue: unknown = 50): ReminderActivityPage {
  const limit = Math.max(1, Math.min(100, Math.floor(Number(limitValue) || 50)))
  const hidden = lockedPrivateProjectIds()
  const visible = hidden.length ? `(project_id IS NULL OR project_id NOT IN (${hidden.map(() => '?').join(',')}))` : '1=1'
  const target = currentDatabase()
  const rows = target.prepare(`SELECT id,reminder_id,card_id,title,anchor,scheduled_at,occurred_at,kind,read_at
    FROM reminder_activity WHERE ${visible} ORDER BY occurred_at DESC,id DESC LIMIT ?`)
    .all(...hidden, limit) as Array<Record<string, unknown>>
  const unread = target.prepare(`SELECT COUNT(*) AS count FROM reminder_activity WHERE read_at IS NULL AND ${visible}`)
    .get(...hidden) as { count: number }
  return {
    items: rows.map((row) => ({
      id: String(row.id), reminderId: String(row.reminder_id), cardId: String(row.card_id),
      title: String(row.title || ''), anchor: row.anchor as CardReminderAnchor,
      scheduledAt: String(row.scheduled_at), occurredAt: String(row.occurred_at),
      kind: row.kind as ReminderActivityKind, read: Boolean(row.read_at)
    })),
    unreadCount: Number(unread.count) || 0
  }
}

export function markReminderActivityRead(): number {
  const hidden = lockedPrivateProjectIds()
  const visible = hidden.length ? `(project_id IS NULL OR project_id NOT IN (${hidden.map(() => '?').join(',')}))` : '1=1'
  return Number(currentDatabase().prepare(`UPDATE reminder_activity SET read_at=? WHERE read_at IS NULL AND ${visible}`)
    .run(new Date().toISOString(), ...hidden).changes)
}

export function clearReminderActivity(): number {
  const hidden = lockedPrivateProjectIds()
  const visible = hidden.length ? `(project_id IS NULL OR project_id NOT IN (${hidden.map(() => '?').join(',')}))` : '1=1'
  return Number(currentDatabase().prepare(`DELETE FROM reminder_activity WHERE ${visible}`).run(...hidden).changes)
}
