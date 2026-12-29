// Pre-migration reference for the in-memory legacy reminder lifecycle fixtures.
import { currentDatabase } from '../../src/main/storage/connection'
import { isCurrentReminderAction } from '../../src/main/storage/reminders'
import type { ReminderDelay } from '../../src/shared/types'
import { randomUUID } from 'node:crypto'
function readActivitySource(db: ReturnType<typeof currentDatabase>, id: string) {
  return db.prepare("SELECT card_id,trigger_at FROM reminders WHERE id=?").get(id) as {card_id:string; trigger_at:string}|undefined
}
/** Delay future alerts from their scheduled time and past alerts from now. */
export function delayReminder(input: ReminderDelay): boolean {
  if (!input || typeof input.id !== 'string' || typeof input.triggerAt !== 'string'
    || ![5, 10, 30, 60].includes(input.minutes)) return false
  const source = readActivitySource(currentDatabase(), input.id)
  if (!source || source.trigger_at !== input.triggerAt) return false
  const base = Math.max(Date.now(), Date.parse(source.trigger_at))
  return Number.isFinite(base) && snoozeReminder(input.id, new Date(base + input.minutes * 60_000).toISOString())
}

export function snoozeReminder(id: string, triggerAt: string): boolean {
  if (!id || !Number.isFinite(new Date(triggerAt).getTime())) return false
  const updatedAt = new Date().toISOString()
  const target = currentDatabase()
  const source = readActivitySource(target, id)
  if (!source || !isCurrentReminderAction(id, source.card_id, source.trigger_at)) return false
  target.exec('BEGIN IMMEDIATE')
  try {
    const result = target.prepare(`UPDATE reminders SET original_trigger_at=COALESCE(original_trigger_at,trigger_at),trigger_at=?,status='pending',delivered_at=NULL,updated_at=?
      WHERE id=? AND status IN ('pending','delivered')`).run(triggerAt, updatedAt, id)
    if (result.changes === 1) target.prepare(`INSERT INTO reminder_activity(id,reminder_id,card_id,project_id,title,anchor,scheduled_at,occurred_at,kind,read_at)
      SELECT ?,r.id,r.card_id,b.project_id,c.title,r.anchor,?,?,'snoozed',NULL FROM reminders r JOIN cards c ON c.id=r.card_id JOIN boards b ON b.id=c.board_id WHERE r.id=?`).run(randomUUID(),source.trigger_at,updatedAt,id)
    target.exec('COMMIT')
    return result.changes === 1
  } catch (error) {
    try { target.exec('ROLLBACK') } catch { /* already rolled back */ }
    throw error
  }
}
