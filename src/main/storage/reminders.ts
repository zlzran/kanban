import { notificationPreferences } from '../../shared/types'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  calculateReminderTriggerAt,
  normalizeCardReminderSpecs, normalizeReminderDefault, MAX_CARD_REMINDER_SPECS,
  reminderAnchorValue,
  type CardReminder,
  type CardReminderAnchor,
  type CardReminderSpec,
  type ReminderActivityKind,
  type ReminderActivityPage, type UpcomingReminderPage, type ReminderCursor, type ReminderDelay, type ReminderHistoryScope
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

// Reminders reference persisted items. Only the final title needs the
// inheritance projection. Never expand every compact slot for each receipt.
function reminderItems(target: DatabaseSync = currentDatabase()): 'ys_owned_items' | 'workspace_items' | 'cards' {
  if (target.prepare("SELECT 1 FROM sqlite_schema WHERE name='ys_owned_items'").get()) return 'ys_owned_items'
  return target.prepare("SELECT 1 FROM sqlite_schema WHERE name='workspace_items'").get() ? 'workspace_items' : 'cards'
}

const reminderTitle = '(SELECT title FROM cards WHERE id=r.card_id) AS title'
const activeTargetPredicate = (table: string) => `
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
    SELECT 1 FROM ${table} owner WHERE owner.id=c.generated_by_rule_id
      AND (owner.lifecycle_status<>'normal' OR owner.deleted_at IS NOT NULL OR owner.status='deleted'
        OR owner.execution_status='done' OR owner.status='done')
  )
  AND NOT EXISTS (
    WITH RECURSIVE ancestors(id,parent_id,execution_status,lifecycle_status,status,deleted_at) AS (
      SELECT parent.id,parent.parent_id,parent.execution_status,parent.lifecycle_status,parent.status,parent.deleted_at
      FROM ${table} parent WHERE parent.id=c.parent_id
      UNION
      SELECT parent.id,parent.parent_id,parent.execution_status,parent.lifecycle_status,parent.status,parent.deleted_at
      FROM ${table} parent JOIN ancestors child ON child.parent_id=parent.id
    )
    SELECT 1 FROM ancestors
    WHERE lifecycle_status<>'normal' OR deleted_at IS NOT NULL OR status='deleted'
      OR execution_status='done' OR status='done'
  )`

function readReminderCard(target: DatabaseSync, cardId: string): ReminderCardRow | undefined {
  return target.prepare(`SELECT c.id,c.card_type,c.repeat_instance,c.available_at,c.due_at,c.trigger_at,c.generated_by_rule_id,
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
    WHERE c.id=? AND ${activeTargetPredicate(reminderItems(target))}`).get(cardId))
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
  const existingRows = target.prepare(`SELECT id,anchor,offset_minutes,trigger_at,original_trigger_at,status,delivered_at,created_at
    FROM reminders WHERE card_id=?`).all(cardId) as Array<Record<string, unknown>>
  const existing = new Map(existingRows.map((row) => [
    reminderIdentity(String(row.anchor), Number(row.offset_minutes), row.original_trigger_at ?? row.trigger_at), row
  ]))
  target.prepare('DELETE FROM reminders WHERE card_id=?').run(cardId)
  if (!card.specs_json || card.card_type !== 'task') return
  const specs = normalizeCardReminderSpecs(JSON.parse(card.specs_json))
  const active = reminderTargetIsActive(target, cardId)
  const now = new Date().toISOString()
  const insert = target.prepare(`INSERT INTO reminders(id,card_id,anchor,offset_minutes,trigger_at,status,delivered_at,created_at,updated_at,original_trigger_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`)
  for (const spec of specs) {
    const anchorValue = spec.anchor === 'at' ? spec.at : reminderAnchorValue(spec.anchor, {
      availableAt: card.available_at,
      dueAt: card.due_at,
      triggerAt: card.trigger_at,
      generatedByRuleId: card.generated_by_rule_id
    })
    const at = calculateReminderTriggerAt(anchorValue, spec.offsetMinutes)
    if (!at) continue
    const previous = existing.get(reminderIdentity(spec.anchor, spec.offsetMinutes, at))
    const effectiveAt = previous?.original_trigger_at ? String(previous.trigger_at) : at
    const delivered = previous?.status === 'delivered'
    const status = delivered ? 'delivered' : active && (effectiveAt > now || previous?.status === 'pending') ? 'pending' : 'cancelled'
    const deliveredAt = delivered ? String(previous?.delivered_at || updatedAt) : null
    const createdAt = String(previous?.created_at || updatedAt)
    insert.run(String(previous?.id ?? randomUUID()), cardId, spec.anchor, spec.offsetMinutes, effectiveAt, status,
      deliveredAt, createdAt, updatedAt, previous?.original_trigger_at ? at : null)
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
    return normalizeCardReminderSpecs(JSON.parse(card.specs_json))
  }
  return normalizeCardReminderSpecs(currentDatabase().prepare(`SELECT anchor,offset_minutes AS offsetMinutes
    FROM reminders WHERE card_id=? ORDER BY anchor,offset_minutes`).all(cardIdValue))
}

/** Called inside the owning write, after the card's sync operation has been queued. */
function writeReminderSpecs(target: DatabaseSync, cardId: string, specs: CardReminderSpec[], now: string): void {
  target.prepare(`INSERT INTO card_reminder_settings(card_id,specs_json,updated_at,record_version)
    VALUES(?,?,?,1) ON CONFLICT(card_id) DO UPDATE SET specs_json=excluded.specs_json,
    updated_at=excluded.updated_at,record_version=card_reminder_settings.record_version+1`)
    .run(cardId, JSON.stringify(specs), now)
  enqueueSyncChange(target, 'reminder_settings', cardId, 'upsert', { specs, updatedAt: now })
}

/** Only local creation and empty-to-set transitions opt into defaults. Never called on pull or rebuild. */
export function applyReminderDefaults(target: DatabaseSync, cardId: string, startAdded: boolean, dueAdded: boolean, now: string): void {
  if (!startAdded && !dueAdded) return
  const row = target.prepare("SELECT value_json FROM app_state WHERE key='schedule_settings'").get()
  if (!row) return
  let settings: Record<string, unknown>
  try { settings = JSON.parse(String(row.value_json)) } catch { return }
  const start = startAdded ? normalizeReminderDefault(settings?.defaultStartReminderMinutes) : -1
  const due = dueAdded ? normalizeReminderDefault(settings?.defaultDueReminderMinutes) : -1
  if (start < 0 && due < 0) return
  const card = readReminderCard(target, cardId)
  if (!card || card.card_type !== 'task' || card.generated_by_rule_id || card.repeat_instance) return
  const specs = card.specs_json ? normalizeCardReminderSpecs(JSON.parse(card.specs_json)) : []
  const count = specs.length
  for (const [anchor, offsetMinutes, time] of [['start', start, card.available_at], ['due', due, card.due_at]] as const) {
    if (offsetMinutes < 0 || specs.length >= MAX_CARD_REMINDER_SPECS || specs.some((item) => item.anchor === anchor)) continue
    const trigger = calculateReminderTriggerAt(time, offsetMinutes)
    if (trigger && trigger > now) specs.push({ anchor, offsetMinutes })
  }
  if (count !== specs.length) writeReminderSpecs(target, cardId, normalizeCardReminderSpecs(specs), now)
}

export function saveCardReminderSettings(cardIdValue: unknown, value: unknown): CardReminderSpec[] {
  if (typeof cardIdValue !== 'string' || !cardIdValue) throw new TypeError('Invalid card id')
  const specs = normalizeCardReminderSpecs(value)
  const target = currentDatabase()
  const card = readReminderCard(target, cardIdValue)
  if (!card) throw new Error('Card not found')
  if (card.card_type === 'recurrence_rule' && specs.some((spec) => spec.anchor === 'at')) throw new TypeError('Fixed reminder requires a task')
  if (card.card_type !== 'task' && card.card_type !== 'recurrence_rule') throw new TypeError('This card does not support reminders')
  const now = new Date().toISOString()
  target.exec('BEGIN IMMEDIATE')
  try {
    writeReminderSpecs(target, cardIdValue, specs, now)
    rebuildCardRemindersFromSettings(target, cardIdValue, now)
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
    JOIN ${reminderItems()} c ON c.id=r.card_id
    JOIN boards b ON b.id=c.board_id
    LEFT JOIN projects p ON p.id=b.project_id
    WHERE r.status='pending' AND NOT (${activeTargetPredicate(reminderItems())})`).all() as Array<{ id: string }>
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
  return target.prepare(`SELECT r.id,r.card_id,b.project_id,${reminderTitle},r.anchor,r.trigger_at
    FROM reminders r JOIN ${reminderItems(target)} c ON c.id=r.card_id JOIN boards b ON b.id=c.board_id
    WHERE r.id=?`).get(id) as ReminderActivitySource | undefined
}

export function loadNextPendingReminder(): (CardReminder & { title: string }) | null {
  const hidden = lockedPrivateProjectIds()
  const hiddenPredicate = hidden.length ? `AND (b.project_id IS NULL OR b.project_id NOT IN (${hidden.map(() => '?').join(',')}))` : ''
  const row = currentDatabase().prepare(`SELECT r.*,${reminderTitle} FROM reminders r
    JOIN ${reminderItems()} c ON c.id=r.card_id JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
    WHERE r.status='pending' AND ${activeTargetPredicate(reminderItems())} ${hiddenPredicate}
    ORDER BY r.trigger_at,r.id LIMIT 1`).get(...hidden) as Record<string, unknown> | undefined
  return row ? reminderFromRow(row) : null
}

export function loadDuePendingReminders(now: string, limit = 20): Array<CardReminder & { title: string }> {
  const hidden = lockedPrivateProjectIds()
  const hiddenPredicate = hidden.length ? `AND (b.project_id IS NULL OR b.project_id NOT IN (${hidden.map(() => '?').join(',')}))` : ''
  return (currentDatabase().prepare(`SELECT r.*,${reminderTitle} FROM reminders r
    JOIN ${reminderItems()} c ON c.id=r.card_id JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
    WHERE r.status='pending' AND r.trigger_at<=? AND ${activeTargetPredicate(reminderItems())} ${hiddenPredicate}
    ORDER BY r.trigger_at,r.id LIMIT ?`).all(now, ...hidden, limit) as Array<Record<string, unknown>>).map(reminderFromRow)
}

/** Consume stale reminders before filling the native pending queue. */
export function markMissedPendingReminders(before: string, deliveredAt: string, excludeIds: readonly string[] = []): number {
  const hidden = lockedPrivateProjectIds()
  const hiddenPredicate = hidden.length ? `AND (b.project_id IS NULL OR b.project_id NOT IN (${hidden.map(() => '?').join(',')}))` : ''
  const excludePredicate = excludeIds.length ? `AND r.id NOT IN (${excludeIds.map(() => '?').join(',')})` : ''
  const rows = currentDatabase().prepare(`SELECT r.id,r.card_id,b.project_id,${reminderTitle},r.anchor,r.trigger_at FROM reminders r
    JOIN ${reminderItems()} c ON c.id=r.card_id JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
    WHERE r.status='pending' AND r.trigger_at<? AND ${activeTargetPredicate(reminderItems())} ${hiddenPredicate} ${excludePredicate}`)
    .all(before, ...hidden, ...excludeIds) as unknown as ReminderActivitySource[]
  if (!rows.length) return 0
  const target = currentDatabase()
  const update = target.prepare("UPDATE reminders SET status='delivered',delivered_at=?,updated_at=? WHERE id=? AND trigger_at=? AND status='pending'")
  let marked = 0
  target.exec('BEGIN IMMEDIATE')
  try {
    for (const row of rows) {
      if (update.run(deliveredAt, deliveredAt, row.id, row.trigger_at).changes === 1) {
        marked++
        insertReminderActivity(target, row, 'missed', deliveredAt)
      }
    }
    target.exec('COMMIT')
  } catch (error) {
    try { target.exec('ROLLBACK') } catch { /* already rolled back */ }
    throw error
  }
  return marked
}

export function loadPendingReminders(limit = 64): Array<CardReminder & { title: string }> {
  const hidden = lockedPrivateProjectIds()
  const hiddenPredicate = hidden.length ? `AND (b.project_id IS NULL OR b.project_id NOT IN (${hidden.map(() => '?').join(',')}))` : ''
  return (currentDatabase().prepare(`SELECT r.*,${reminderTitle} FROM reminders r
    JOIN ${reminderItems()} c ON c.id=r.card_id JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
    WHERE r.status='pending' AND ${activeTargetPredicate(reminderItems())} ${hiddenPredicate}
    ORDER BY r.trigger_at,r.id LIMIT ?`).all(...hidden, Math.max(1, Math.min(64, Math.floor(limit)))) as Array<Record<string, unknown>>)
    .map(reminderFromRow)
}

/** The center pages through all future occurrences independently of the native queue. */
export function loadUpcomingReminders(cursor?: ReminderCursor): UpcomingReminderPage {
  if (cursor && (typeof cursor.triggerAt !== 'string' || typeof cursor.id !== 'string')) throw new TypeError('Invalid reminder cursor')
  const hidden = lockedPrivateProjectIds()
  const visible = hidden.length ? `AND (b.project_id IS NULL OR b.project_id NOT IN (${hidden.map(() => '?').join(',')}))` : ''
  const rows = currentDatabase().prepare(`SELECT r.*,${reminderTitle},p.title AS project,b.title AS kanban FROM reminders r
    JOIN ${reminderItems()} c ON c.id=r.card_id JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
    WHERE r.status='pending' AND r.trigger_at>? AND ${activeTargetPredicate(reminderItems())} ${visible}
      ${cursor ? 'AND (r.trigger_at,r.id)>(?,?)' : ''}
    ORDER BY r.trigger_at,r.id LIMIT 51`).all(new Date().toISOString(), ...hidden,
    ...(cursor ? [cursor.triggerAt, cursor.id] : []))
  const items = rows.slice(0, 50).map((row) => ({
    ...reminderFromRow(row), project: String(row.project || ''), kanban: String(row.kanban || ''),
    snoozed: Boolean(row.original_trigger_at)
  }))
  const last = items.at(-1)
  return { items, nextCursor: rows.length > 50 && last ? { triggerAt: last.triggerAt, id: last.id } : null }
}

// Privacy lives on this device. The Kernel rechecks lifecycle and the exact trigger in its write transaction.
export function canDelayReminder(input: ReminderDelay): boolean {
  if (!input || typeof input.id !== 'string' || typeof input.triggerAt !== 'string'
    || ![5, 10, 30, 60].includes(input.minutes)) return false
  const source = readActivitySource(currentDatabase(), input.id)
  return !!source && source.trigger_at === input.triggerAt &&
    (!source.project_id || !lockedPrivateProjectIds().includes(source.project_id))
}

export function markReminderDelivered(id: string, deliveredAt: string, expectedTrigger?: string): boolean {
  const target = currentDatabase()
  target.exec('BEGIN IMMEDIATE')
  try {
    const source = readActivitySource(target, id)
    if (!source || (expectedTrigger !== undefined && expectedTrigger !== source.trigger_at)) {
      target.exec('ROLLBACK')
      return false
    }
    const result = target.prepare("UPDATE reminders SET status='delivered',delivered_at=?,updated_at=? WHERE id=? AND status='pending' AND trigger_at=?")
      .run(deliveredAt, deliveredAt, id, source.trigger_at)
    if (result.changes === 1) insertReminderActivity(target, source, 'delivered', deliveredAt)
    target.exec('COMMIT')
    return result.changes === 1
  } catch (error) {
    try { target.exec('ROLLBACK') } catch { /* already rolled back */ }
    throw error
  }
}

export function loadReminderActivity(limitValue: unknown = 50,
  receipts: readonly { id: string; triggerAt: string }[] = []): ReminderActivityPage {
  // Snoozing reuses the id. A receipt for the original occurrence must not confirm the next one.
  const confirmed = new Set(receipts.map((item) => JSON.stringify([item.id, item.triggerAt])))
  const limit = Math.max(1, Math.min(500, Math.floor(Number(limitValue) || 50)))
  const hidden = lockedPrivateProjectIds()
  const visible = hidden.length ? `(project_id IS NULL OR project_id NOT IN (${hidden.map(() => '?').join(',')}))` : '1=1'
  const target = currentDatabase()
  const rows = target.prepare(`SELECT id,reminder_id,card_id,title,anchor,scheduled_at,occurred_at,kind,read_at,
    EXISTS(SELECT 1 FROM reminders r JOIN ${reminderItems()} c ON c.id=r.card_id
      JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
      WHERE r.id=a.reminder_id AND r.card_id=a.card_id AND r.trigger_at=a.scheduled_at
        AND r.status='delivered' AND ${activeTargetPredicate(reminderItems())}) AS can_delay
    FROM reminder_activity a WHERE ${visible} ORDER BY occurred_at DESC,id DESC LIMIT ?`)
    .all(...hidden, limit) as Array<Record<string, unknown>>
  const unread = target.prepare(`SELECT COUNT(*) AS count FROM reminder_activity WHERE read_at IS NULL AND ${visible}`)
    .get(...hidden) as { count: number }
  return {
    items: rows.map((row) => ({
      id: String(row.id), reminderId: String(row.reminder_id), cardId: String(row.card_id),
      title: String(row.title || ''), anchor: row.anchor as CardReminderAnchor,
      scheduledAt: String(row.scheduled_at), occurredAt: String(row.occurred_at),
      canDelay: Boolean(row.can_delay),
      deliveryConfirmed: row.kind === 'delivered' && confirmed.has(JSON.stringify([row.reminder_id, row.scheduled_at])),
      kind: row.kind as ReminderActivityKind, read: Boolean(row.read_at)
    })),
    unreadCount: Number(unread.count) || 0
  }
}

function historyFilter(scope?: ReminderHistoryScope): string {
  if (scope === 'missed') return " AND kind='missed'"
  if (scope === 'history') return " AND kind<>'missed'"
  if (scope !== undefined) throw new TypeError('Invalid reminder history scope')
  return ''
}

export function markReminderActivityRead(scope?: ReminderHistoryScope): number {
  const hidden = lockedPrivateProjectIds()
  const visible = hidden.length ? `(project_id IS NULL OR project_id NOT IN (${hidden.map(() => '?').join(',')}))` : '1=1'
  return Number(currentDatabase().prepare(`UPDATE reminder_activity SET read_at=? WHERE read_at IS NULL AND ${visible}${historyFilter(scope)}`)
    .run(new Date().toISOString(), ...hidden).changes)
}

export function clearReminderActivity(scope?: ReminderHistoryScope): number {
  const hidden = lockedPrivateProjectIds()
  const visible = hidden.length ? `(project_id IS NULL OR project_id NOT IN (${hidden.map(() => '?').join(',')}))` : '1=1'
  return Number(currentDatabase().prepare(`DELETE FROM reminder_activity WHERE ${visible}${historyFilter(scope)}`).run(...hidden).changes)
}

export function loadNotificationPreferences(): ReturnType<typeof notificationPreferences> {
  const row = currentDatabase().prepare("SELECT value_json FROM app_state WHERE key='display_settings'").get()
  try { return notificationPreferences(JSON.parse(String(row?.value_json ?? '{}'))?.notificationPreferences) }
  catch { return notificationPreferences() }
}

export function isCurrentReminderAction(id: string, cardId: string, triggerAt?: string): boolean {
  const db = currentDatabase()
  const source = readActivitySource(db, id)
  return Boolean(source && source.card_id === cardId && source.trigger_at === triggerAt
    && (!source.project_id || !lockedPrivateProjectIds().includes(source.project_id))
    && reminderTargetIsActive(db, cardId)
    && db.prepare("SELECT 1 FROM reminders WHERE id=? AND status IN ('pending','delivered')").get(id))
}
