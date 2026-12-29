// Retained only for differential tests against Go maintenance.
import type { RemoteEntityChange } from '../../src/shared/types'
import { dateTimeInputValue } from '../../src/shared/utils/datetime'
import { currentDatabase, inImmediateTransaction } from '../../src/main/storage/connection'
import { expandRepeatCards } from './recurrence'
import { storedCardFromRow } from '../../src/main/storage/reader'
import type { BoardRow, CardRow } from '../../src/main/storage/types'
import type { CardLoadContext } from '../../src/shared/types'
import { applyCardMutationBatch } from '../../src/main/storage/writer'

// These checkpoints are disposable device-local hints. Bootstrap and sync
// exclude them via the app-state allowlist. A schedule or zone change invalidates them.
function checkpointFor(id: string, at: Date) {
  const db = currentDatabase()
  const key = 'local_recurrence_v1:' + id
  const rule = db.prepare(`SELECT repeat_start, ${recurrenceSignatureSql} AS signature
    FROM cards rule WHERE id=? AND repeat_enabled=1 AND repeat_paused=0`)
    .get(Intl.DateTimeFormat().resolvedOptions().timeZone, id)
  const signature = rule?.signature
  const saved = db.prepare('SELECT value_json FROM app_state WHERE key=?').get(key)
  let through: number | null = null
  const anchor = String(rule?.repeat_start || '')
  if (saved && anchor) {
    try {
      const value = JSON.parse(String(saved.value_json))
      if (value.signature === signature && Number.isSafeInteger(value.through)
        && value.through >= Date.parse(anchor) && value.through <= at.getTime()) through = value.through
    } catch { /* Rebuild missing or damaged local state from persisted triggers. */ }
  }
  const cutoff = through === null ? undefined : /(?:Z|[+-]\d\d:\d\d)$/i.test(anchor)
    ? new Date(through).toISOString() : dateTimeInputValue(new Date(through))
  return { key, signature, through, cutoff }
}

export async function maintainRecurrences(at: Date, notify: (changes: RemoteEntityChange[]) => void): Promise<void> {
  const db = currentDatabase()
  const time = at.toISOString()
  let cursor = ''
  while (currentDatabase() === db) {
    const ids = dueRecurrenceIds(time, cursor)
    const changes: RemoteEntityChange[] = []
    for (const id of ids) {
      // Yield between atomic slices and re-read the schedule after each yield.
      let remaining = 498
      while (remaining > 0) {
        const limit = Math.min(32, remaining)
        await new Promise<void>(resolve => setImmediate(resolve))
        if (currentDatabase() !== db) return
        try {
          const committed = inImmediateTransaction(db, () => {
            const checkpoint = checkpointFor(id, at)
            const progress = { ruleId: id, through: checkpoint.through, createLimit: limit }
            const context = loadDueRecurrenceContexts(time, [id], checkpoint.cutoff)[0]
            if (!context || checkpoint.signature == null) return null
            const board = { ...context.board, projectId: '' }
            const original = new Map(board.cards.map(card => [card.id, card]))
            const expanded = expandRepeatCards({ projects: [], boards: [board] }, at, undefined, progress)
            const changed = expanded.boards[0].cards.filter(card => original.get(card.id) !== card)
            const creates = changed.filter(card => !original.has(card.id))
            const patches = changed.filter(card => original.has(card.id)).map(card => ({
              cardId: card.id, expectedVersion: original.get(card.id)?.recordVersion,
              patch: card.id === id ? { repeatStart: card.repeatStart, dueAt: null }
                : { status: card.status, executionStatus: card.executionStatus, statusChangedAt: card.statusChangedAt }
            }))
            for (let i = 0; i < Math.max(creates.length, patches.length); i += 500) {
              applyCardMutationBatch({ creates: creates.slice(i, i + 500), patches: patches.slice(i, i + 500) })
            }
            if (progress.through !== null && checkpoint.through !== progress.through) {
              db.prepare(`INSERT INTO app_state(key,value_json,updated_at) VALUES(?,?,?)
                ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`)
                .run(checkpoint.key, JSON.stringify({ signature: checkpoint.signature, through: progress.through }), at.toISOString())
            }
            return { changed, created: creates.length }
          })
          if (!committed) break
          for (const card of committed.changed) changes.push({
            entityType: 'card', entityId: card.id, operation: 'upsert', boardId: card.boardId, fields: ['*']
          })
          remaining -= committed.created
          if (committed.created < limit) break
        } catch (error) {
          console.error('Recurrence maintenance failed for rule', id, error)
          break
        }
      }
    }
    if (changes.length) notify(changes)
    if (ids.length < 100) return
    cursor = ids[ids.length - 1]
  }
}

export const recurrenceSignatureSql = `json_array(rule.created_at,rule.repeat_start,
  CASE WHEN rule.repeat_unit IN ('minute','hour') THEN 'elapsed-v2:' || rule.repeat_unit ELSE rule.repeat_unit END,
  rule.repeat_interval,rule.repeat_weekdays,rule.repeat_month_days,
  CASE WHEN json_valid(rule.repeat_policy) THEN
    CASE WHEN json_extract(rule.repeat_policy, '$.missed') IN ('latest','skip')
      THEN 'backfill-all:' || rule.repeat_policy ELSE rule.repeat_policy END
    ELSE rule.repeat_policy END,?)`

/** Discover due recurrence work in SQLite instead of scanning React state. */
export function dueRecurrenceIds(atValue: unknown, afterId = ''): string[] {
  if (typeof atValue !== 'string' || !Number.isFinite(new Date(atValue).getTime())) {
    throw new TypeError('Invalid recurrence check time')
  }
  const instant = new Date(atValue)
  const local = dateTimeInputValue(instant)
  const secondPass = new Date(local).getTimezoneOffset() !== instant.getTimezoneOffset()
  const rows = currentDatabase().prepare(`
    WITH RECURSIVE rule_ancestors(rule_id, id, parent_id, path) AS (
      SELECT id, id, parent_id, ',' || id || ',' FROM cards WHERE repeat_enabled = 1 AND id > ?
      UNION ALL
      SELECT chain.rule_id, parent.id, parent.parent_id, chain.path || parent.id || ','
      FROM rule_ancestors chain JOIN cards parent ON parent.id = chain.parent_id
      WHERE instr(chain.path, ',' || parent.id || ',') = 0
    ), blocked_rules AS (
      SELECT DISTINCT chain.rule_id
      FROM rule_ancestors chain JOIN cards ancestor ON ancestor.id = chain.id
      WHERE chain.id <> chain.rule_id
        AND (ancestor.status = 'done' OR ancestor.deleted_at IS NOT NULL
          OR ancestor.lifecycle_status <> 'normal' OR ancestor.note_archived_at IS NOT NULL)
    )
    SELECT rule.id
    FROM cards rule
    JOIN boards board ON board.id = rule.board_id
    LEFT JOIN projects project ON project.id = board.project_id
    WHERE rule.repeat_enabled = 1
      AND rule.repeat_paused = 0
      AND rule.status = 'in_progress'
      AND rule.deleted_at IS NULL
      AND rule.lifecycle_status = 'normal'
      AND rule.note_archived_at IS NULL
      AND board.status = 'active'
      AND board.deleted_at IS NULL
      AND (board.project_id = '' OR (project.id IS NOT NULL AND project.deleted_at IS NULL AND project.archived_at IS NULL))
      AND NOT EXISTS (SELECT 1 FROM blocked_rules blocked WHERE blocked.rule_id = rule.id)
      AND (
        rule.repeat_start IS NULL
        OR EXISTS (
          SELECT 1 FROM app_state hint WHERE hint.key = 'local_recurrence_v1:' || rule.id
          AND CASE WHEN json_valid(hint.value_json)
            THEN json_extract(hint.value_json, '$.signature') IS NOT ${recurrenceSignatureSql}
            ELSE 1 END
        )
        OR rule.repeat_auto_abandon_enabled = 1
        OR (? = 1 AND rule.repeat_unit IN ('hour','minute'))
        OR NOT EXISTS (SELECT 1 FROM cards child
            WHERE (child.generated_by_rule_id = rule.id OR
              (child.generated_by_rule_id IS NULL AND child.repeat_instance = 1 AND child.parent_id = rule.id))
              AND child.deleted_at IS NULL
              AND child.lifecycle_status = 'normal'
              AND child.status NOT IN ('done', 'staged', 'abandoned', 'deleted') LIMIT 1 OFFSET 1)
        OR NOT EXISTS (
          SELECT 1 FROM cards future
          WHERE (future.generated_by_rule_id = rule.id OR
            (future.generated_by_rule_id IS NULL AND future.repeat_instance = 1 AND future.parent_id = rule.id))
            AND future.deleted_at IS NULL
            AND future.lifecycle_status = 'normal'
            AND future.status NOT IN ('done', 'staged', 'abandoned', 'deleted')
            AND CASE WHEN COALESCE(future.trigger_at, future.due_at) LIKE '%Z'
              THEN julianday(COALESCE(future.trigger_at, future.due_at)) > julianday(?)
              ELSE COALESCE(future.trigger_at, future.due_at) > ? END
        )
      )
    AND rule.id > ? ORDER BY rule.id LIMIT 100
  `).all(afterId, Intl.DateTimeFormat().resolvedOptions().timeZone, Number(secondPass), instant.toISOString(), local, afterId) as Array<{ id: string }>
  return rows.map(row => row.id)
}

export function loadDueRecurrenceContexts(atValue: unknown, ids = dueRecurrenceIds(atValue), through?: string): CardLoadContext[] {
  const target = currentDatabase()
  return ids.flatMap(id => {
    const boardRow = target.prepare(`
      SELECT board.id, board.project_id, board.status, board.status_changed_at, board.title,
        board.title_auto_generated, board.color, board.sort, board.height, board.execution_mode,
        board.focus_minutes, board.pomodoro_count, board.filter_pending, board.filter_staged,
        board.filter_in_progress, board.filter_done, board.filter_abandoned, board.filter_deleted
      FROM cards rule JOIN boards board ON board.id = rule.board_id
      LEFT JOIN projects project ON project.id = board.project_id
      WHERE rule.id = ? AND board.status='active' AND board.deleted_at IS NULL
        AND (board.project_id='' OR (project.id IS NOT NULL AND project.archived_at IS NULL AND project.deleted_at IS NULL))
    `).get(id) as unknown as BoardRow | undefined
    if (!boardRow) return []
    const recent = through !== undefined
    const cardRows = target.prepare(`
      WITH RECURSIVE
        ancestors(id, parent_id, path) AS (
          SELECT id, parent_id, ',' || id || ',' FROM cards WHERE id = ?
          UNION ALL
          SELECT parent.id, parent.parent_id, ancestors.path || parent.id || ','
          FROM cards parent JOIN ancestors ON parent.id = ancestors.parent_id
          WHERE instr(ancestors.path, ',' || parent.id || ',') = 0
        ),
        ${recent ? `descendants(id) AS (
          SELECT id FROM cards WHERE parent_id = ? AND (
            datetime(COALESCE(trigger_at, due_at)) >= datetime(?)
            OR (trigger_at LIKE '%Z' AND datetime(trigger_at) >= datetime(?))
            OR (status = 'in_progress' AND (SELECT repeat_auto_abandon_enabled FROM cards WHERE id = ?) = 1)
          )
          UNION SELECT id FROM (SELECT id FROM cards WHERE parent_id = ?
            AND status NOT IN ('done','staged','abandoned','deleted') LIMIT 2)
          UNION SELECT id FROM (SELECT id FROM cards WHERE parent_id = ? ORDER BY sort DESC LIMIT 1)
        )` : `
        descendants(id, path) AS (
          SELECT id, ',' || id || ',' FROM cards WHERE id = ?
          UNION ALL
          SELECT child.id, descendants.path || child.id || ','
          FROM cards child JOIN descendants ON child.parent_id = descendants.id
          WHERE instr(descendants.path, ',' || child.id || ',') = 0
        )`}, branch AS (SELECT id FROM ancestors UNION SELECT id FROM descendants)
      SELECT cards.*, (SELECT COUNT(*) FROM reminders r WHERE r.card_id = cards.id) AS reminder_count FROM branch JOIN cards ON cards.id = branch.id ORDER BY cards.sort, cards.id
    `).all(...(recent ? [id, id, through, new Date(through).toISOString(), id, id, id] : [id, id])) as unknown as CardRow[]
    const tagIdsByCard = new Map<string, string[]>()
    if (cardRows.length) {
      const tagRows = target.prepare('SELECT card_id, tag_id FROM card_tags WHERE card_id = ?').all(id) as Array<{ card_id: string; tag_id: string }>
      for (const tag of tagRows) tagIdsByCard.set(tag.card_id, [...(tagIdsByCard.get(tag.card_id) || []), tag.tag_id])
    }
    return [{ board: {
      id: boardRow.id, projectId: boardRow.project_id,
      status: boardRow.status === 'archived' || boardRow.status === 'deleted' ? boardRow.status : 'active',
      statusChangedAt: boardRow.status_changed_at || null, title: boardRow.title,
      titleAutoGenerated: Boolean(boardRow.title_auto_generated), color: boardRow.color, sort: boardRow.sort,
      height: boardRow.height, executionMode: boardRow.execution_mode === 'serial' ? 'serial' : 'parallel',
      focusMinutes: Number(boardRow.focus_minutes) || 0, pomodoroCount: Number(boardRow.pomodoro_count) || 0,
      filter: { waiting: Boolean(boardRow.filter_pending), staged: Boolean(boardRow.filter_staged),
        in_progress: Boolean(boardRow.filter_in_progress), done: Boolean(boardRow.filter_done),
        abandoned: Boolean(boardRow.filter_abandoned), deleted: Boolean(boardRow.filter_deleted) },
      cards: cardRows.map((card) => storedCardFromRow(card, tagIdsByCard.get(card.id) || [])) as CardLoadContext['board']['cards']
    } }]
  })
}
