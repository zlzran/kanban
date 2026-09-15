// Writer: persist a full StoredState + single INSERT for quick-add inbox card.
import type { DatabaseSync } from 'node:sqlite'
import { currentDatabase } from './connection'
import { isStoredState, normalizeState } from './normalizers'
import type { StoredCard, StoredFocus, StoredState } from './types'
import { mainLocalize } from '../system/localize'

export function saveStateTo(target: DatabaseSync, state: StoredState): void {
  const now = new Date().toISOString()
  const upsertProject = target.prepare(`
    INSERT INTO projects (id, title, title_auto_generated, color, sort, focus_minutes, pomodoro_count, created_at, updated_at, deleted_at, archived_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      title=excluded.title, title_auto_generated=excluded.title_auto_generated, color=excluded.color, sort=excluded.sort,
      focus_minutes=excluded.focus_minutes, pomodoro_count=excluded.pomodoro_count,
      record_version=projects.record_version + 1, updated_at=excluded.updated_at,
      deleted_at=excluded.deleted_at, archived_at=excluded.archived_at
  `)
  const upsertBoard = target.prepare(`
    INSERT INTO boards (id, project_id, status, status_changed_at, title, title_auto_generated, color, sort, height, execution_mode, focus_minutes, pomodoro_count, filter_pending, filter_staged, filter_in_progress, filter_done, filter_abandoned, filter_deleted, created_at, updated_at, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
    ON CONFLICT(id) DO UPDATE SET
      project_id=excluded.project_id, status=excluded.status, status_changed_at=excluded.status_changed_at,
      title=excluded.title, title_auto_generated=excluded.title_auto_generated, color=excluded.color, sort=excluded.sort, height=excluded.height, execution_mode=excluded.execution_mode,
      focus_minutes=excluded.focus_minutes, pomodoro_count=excluded.pomodoro_count,
      filter_pending=excluded.filter_pending,
      filter_staged=excluded.filter_staged, filter_in_progress=excluded.filter_in_progress,
      filter_done=excluded.filter_done, filter_abandoned=excluded.filter_abandoned, filter_deleted=excluded.filter_deleted,
      record_version=boards.record_version + 1, updated_at=excluded.updated_at, deleted_at=NULL
  `)
  const upsertTag = target.prepare(`
    INSERT INTO tags (id, title, title_auto_generated, parent_id, sort, created_at, updated_at, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      title=excluded.title, title_auto_generated=excluded.title_auto_generated, parent_id=excluded.parent_id, sort=excluded.sort,
      updated_at=excluded.updated_at, deleted_at=excluded.deleted_at
  `)
  const upsertCard = target.prepare(`
    INSERT INTO cards (id, board_id, parent_id, title, title_auto_generated, content, status, status_before_delete, status_changed_at, flagged, due_at, trigger_at, available_at, started_at, repeat_enabled, repeat_instance, is_directory, repeat_interval, repeat_unit, repeat_start, repeat_weekdays, repeat_month_days, repeat_auto_abandon_enabled, repeat_auto_abandon_after, repeat_due_enabled, repeat_due_interval, repeat_due_unit, repeat_cycle_interval, repeat_cycle_unit, child_mode, sort, focus_minutes, pomodoro_count, created_at, updated_at, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
    ON CONFLICT(id) DO UPDATE SET
      board_id=excluded.board_id, parent_id=excluded.parent_id, title=excluded.title, title_auto_generated=excluded.title_auto_generated,
      content=excluded.content, status=excluded.status, status_before_delete=excluded.status_before_delete,
      status_changed_at=excluded.status_changed_at, flagged=excluded.flagged,
      due_at=excluded.due_at, trigger_at=excluded.trigger_at, available_at=excluded.available_at, started_at=excluded.started_at, repeat_enabled=excluded.repeat_enabled,
      repeat_instance=excluded.repeat_instance,
      is_directory=excluded.is_directory,
      repeat_interval=excluded.repeat_interval, repeat_unit=excluded.repeat_unit,
      repeat_start=excluded.repeat_start, repeat_weekdays=excluded.repeat_weekdays,
      repeat_month_days=excluded.repeat_month_days,
      repeat_auto_abandon_enabled=excluded.repeat_auto_abandon_enabled,
      repeat_auto_abandon_after=excluded.repeat_auto_abandon_after,
      repeat_due_enabled=excluded.repeat_due_enabled, repeat_due_interval=excluded.repeat_due_interval,
      repeat_due_unit=excluded.repeat_due_unit,
      repeat_cycle_interval=excluded.repeat_cycle_interval, repeat_cycle_unit=excluded.repeat_cycle_unit,
      child_mode=excluded.child_mode,
      sort=excluded.sort, focus_minutes=excluded.focus_minutes,
      pomodoro_count=excluded.pomodoro_count, record_version=cards.record_version + 1,
      updated_at=excluded.updated_at, deleted_at=NULL
  `)
  const insertFocusRecord = target.prepare(`
    INSERT INTO focus_records (id, target_type, target_id, project_id, completed_at, minutes, pomodoros)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `)
  target.exec('BEGIN IMMEDIATE')
  try {
    const projectIds = new Set<string>()
    const tagIds = new Set<string>()
    const boardIds = new Set<string>()
    const cardIds = new Set<string>()
    for (const project of state.projects) {
      projectIds.add(project.id)
      upsertProject.run(
        project.id, project.title, Number(Boolean(project.titleAutoGenerated)), project.color || '', project.sort || 0,
        project.focusMinutes || 0, project.pomodoroCount || 0,
        project.createdAt || now, project.updatedAt || now, project.deletedAt || null, project.archivedAt || null
      )
    }
    for (const tag of state.tags || []) {
      tagIds.add(tag.id)
      upsertTag.run(tag.id, tag.title, Number(Boolean(tag.titleAutoGenerated)), tag.parentId, tag.sort || 0, tag.createdAt || now, tag.updatedAt || now, tag.deletedAt || null)
    }
    for (const board of state.boards) {
      boardIds.add(board.id)
      upsertBoard.run(
        board.id, board.projectId, board.status || 'active', board.statusChangedAt || null,
        board.title, Number(Boolean(board.titleAutoGenerated)), board.color || '', board.sort || 0, board.height || null,
        board.executionMode === 'serial' ? 'serial' : 'parallel', board.focusMinutes || 0, board.pomodoroCount || 0, Number(board.filter?.waiting ?? true),
        Number(board.filter?.staged ?? false), Number(board.filter?.in_progress ?? true),
        Number(board.filter?.done ?? false), Number(board.filter?.abandoned ?? false), Number(board.filter?.deleted ?? false), now, now
      )
      for (const card of board.cards || []) {
        cardIds.add(card.id)
        upsertCard.run(
          card.id, board.id, card.parentId, card.title || '', Number(Boolean(card.titleAutoGenerated)), card.content || '', card.status || 'in_progress',
          card.statusBeforeDelete || null, card.statusChangedAt || null,
          Number(Boolean(card.flagged)), card.isDirectory ? null : card.dueAt, card.triggerAt || null, card.isDirectory ? null : card.availableAt || null, card.startedAt || null, Number(Boolean(card.repeatEnabled)), Number(Boolean(card.repeatInstance)), Number(Boolean(card.isDirectory || card.repeatEnabled)),
          Math.max(1, card.repeatInterval || 1), card.repeatUnit || 'day', card.repeatStart || null,
          JSON.stringify(card.repeatWeekdays || []), JSON.stringify(card.repeatMonthDays || []),
          Number(Boolean(card.repeatAutoAbandonEnabled)), Math.max(1, Math.floor(Number(card.repeatAutoAbandonAfter) || 1)),
          Number(Boolean(card.repeatDueEnabled)), Math.max(1, Math.floor(Number(card.repeatDueInterval) || 1)), card.repeatDueUnit || 'hour',
          card.repeatCycleInterval, card.repeatCycleUnit,
          card.childMode === 'serial' ? 'serial' : 'parallel', card.sort || 0,
          card.focusMinutes || 0, card.pomodoroCount || 0, card.createdAt || now, card.updatedAt || now
        )
      }
    }
    const existingCards = target.prepare('SELECT id FROM cards').all() as Array<{ id: string }>
    const deleteCard = target.prepare('DELETE FROM cards WHERE id = ?')
    for (const row of existingCards) if (!cardIds.has(row.id)) deleteCard.run(row.id)
    target.exec('DELETE FROM card_tags')
    const insertCardTag = target.prepare('INSERT OR IGNORE INTO card_tags (card_id, tag_id) VALUES (?, ?)')
    for (const board of state.boards) for (const card of board.cards || []) {
      for (const tagId of card.tagIds || []) if (cardIds.has(card.id) && tagIds.has(tagId)) insertCardTag.run(card.id, tagId)
    }
    target.exec('DELETE FROM card_dependencies')
    const existingTags = target.prepare('SELECT id FROM tags').all() as Array<{ id: string }>
    const deleteTag = target.prepare('DELETE FROM tags WHERE id = ?')
    for (const row of existingTags) if (!tagIds.has(row.id)) deleteTag.run(row.id)
    const existingBoards = target.prepare('SELECT id FROM boards').all() as Array<{ id: string }>
    const deleteBoard = target.prepare('DELETE FROM boards WHERE id = ?')
    for (const row of existingBoards) if (!boardIds.has(row.id)) deleteBoard.run(row.id)
    const existingProjects = target.prepare('SELECT id FROM projects').all() as Array<{ id: string }>
    const deleteProject = target.prepare('DELETE FROM projects WHERE id = ?')
    for (const row of existingProjects) if (!projectIds.has(row.id)) deleteProject.run(row.id)
    target.exec('DELETE FROM focus_records')
    for (const record of state.focusRecords || []) {
      insertFocusRecord.run(
        record.id, record.targetType, record.targetId, record.projectId, record.completedAt,
        Math.max(0, Number(record.minutes) || 0), Math.max(0, Number(record.pomodoros) || 0)
      )
    }
    target.prepare(`
      INSERT INTO app_state (key, value_json, updated_at) VALUES ('focus', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at
    `).run(JSON.stringify(state.focus), now)
    target.prepare(`
      INSERT INTO app_state (key, value_json, updated_at) VALUES ('display_settings', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at
    `).run(JSON.stringify(state.displaySettings), now)
    target.prepare(`
      INSERT INTO app_state (key, value_json, updated_at) VALUES ('board_display_settings', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at
    `).run(JSON.stringify(state.boardDisplaySettings), now)
    target.prepare(`
      INSERT INTO app_state (key, value_json, updated_at) VALUES ('tag_view_settings', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at
    `).run(JSON.stringify(state.tagViewSettings), now)
    target.prepare(`
      INSERT INTO app_state (key, value_json, updated_at) VALUES ('theme_settings', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at
    `).run(JSON.stringify(state.themeSettings), now)
    target.prepare(`
      INSERT INTO app_state (key, value_json, updated_at) VALUES ('shortcuts', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at
    `).run(JSON.stringify(state.shortcuts), now)
    target.prepare(`
      INSERT INTO app_state (key, value_json, updated_at) VALUES ('navigation', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at
    `).run(JSON.stringify({ lastProjectId: state.lastProjectId || null, lastView: state.lastView }), now)
    target.prepare(`
      INSERT INTO app_state (key, value_json, updated_at) VALUES ('focus_settings', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at
    `).run(JSON.stringify(state.focusSettings), now)
    target.prepare(`
      INSERT INTO app_state (key, value_json, updated_at) VALUES ('inbox_settings', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at
    `).run(JSON.stringify(state.inboxSettings), now)
    target.prepare(`
      INSERT INTO app_state (key, value_json, updated_at) VALUES ('important_settings', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at
    `).run(JSON.stringify(state.importantSettings), now)
    target.prepare(`
      INSERT INTO app_state (key, value_json, updated_at) VALUES ('schedule_settings', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at
    `).run(JSON.stringify(state.scheduleSettings), now)
    target.prepare(`
      INSERT INTO app_state (key, value_json, updated_at) VALUES ('page_filter_settings', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at
    `).run(JSON.stringify(state.pageFilterSettings), now)
    target.exec('COMMIT')
  } catch (error) {
    target.exec('ROLLBACK')
    throw error
  }
}

export function saveBoardState(value: unknown): boolean {
  if (!isStoredState(value)) throw new TypeError('Invalid board state')
  saveStateTo(currentDatabase(), normalizeState(value))
  return true
}

export function saveFocusState(value: unknown): boolean {
  let focus: StoredFocus | null = null
  if (value !== null) {
    if (!value || typeof value !== 'object') return false
    const candidate = value as Partial<StoredFocus>
    if (typeof candidate.cardId !== 'string' || !candidate.cardId
      || typeof candidate.running !== 'boolean' || !Number.isFinite(candidate.startedAt)
      || !Number.isFinite(candidate.endsAt) || !Number.isFinite(candidate.remainingMs)
      || !Number.isFinite(candidate.durationMs)) return false
    focus = {
      cardId: candidate.cardId,
      targetType: candidate.targetType === 'board' || candidate.targetType === 'project' ? candidate.targetType : 'card',
      startedAt: Number(candidate.startedAt), endsAt: Number(candidate.endsAt),
      remainingMs: Number(candidate.remainingMs), durationMs: Number(candidate.durationMs), running: candidate.running
    }
  }
  const now = new Date().toISOString()
  currentDatabase().prepare(`
    INSERT INTO app_state (key, value_json, updated_at) VALUES ('focus', ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at
  `).run(JSON.stringify(focus), now)
  return true
}

export function addQuickInboxCard(titleValue: string, contentValue: string): StoredCard {
  const title = titleValue.trim()
  if (!title) throw new Error(mainLocalize('标题不能为空', 'Title cannot be empty'))
  const content = contentValue.trim()
  const target = currentDatabase()
  const now = new Date().toISOString()
  const boardId = '__cardex_inbox__'
  const cardId = crypto.randomUUID()
  target.exec('BEGIN IMMEDIATE')
  try {
    target.prepare(`
      INSERT INTO boards
        (id, project_id, title, title_auto_generated, color, sort, filter_staged, filter_in_progress, filter_done, filter_deleted, created_at, updated_at, deleted_at)
      VALUES (?, '', '__CARDEX_INBOX__', 1, '#aeb1b9', -1, 1, 1, 0, 0, ?, ?, NULL)
      ON CONFLICT(id) DO UPDATE SET title_auto_generated=1, deleted_at=NULL, updated_at=excluded.updated_at
    `).run(boardId, now, now)
    const sort = (target.prepare(
      'SELECT COALESCE(MIN(sort), 0) - 1 AS sort FROM cards WHERE board_id = ? AND deleted_at IS NULL'
    ).get(boardId) as { sort: number }).sort
    target.prepare(`
      INSERT INTO cards
        (id, board_id, parent_id, title, title_auto_generated, content, status, flagged, due_at, trigger_at,
         available_at, started_at, repeat_enabled, repeat_instance, is_directory, repeat_interval, repeat_unit,
         repeat_auto_abandon_enabled, repeat_auto_abandon_after, repeat_due_enabled, repeat_due_interval, repeat_due_unit,
         repeat_cycle_interval, repeat_cycle_unit, sort, focus_minutes,
         pomodoro_count, created_at, updated_at, deleted_at)
      VALUES (?, ?, NULL, ?, 0, ?, 'in_progress', 0, NULL, NULL, NULL, ?, 0, 0, 0, 1, 'day', 0, 1, 0, 1, 'hour', NULL, NULL, ?, 0, 0, ?, ?, NULL)
    `).run(cardId, boardId, title, content, now, sort, now, now)
    target.exec('COMMIT')
    return {
      id: cardId, boardId, parentId: null, title, titleAutoGenerated: false, content, status: 'in_progress', flagged: false,
      dueAt: null, triggerAt: null, availableAt: null, startedAt: now,
      repeatEnabled: false, repeatInstance: false, isDirectory: false, repeatInterval: 1, repeatUnit: 'day', repeatStart: null,
      repeatWeekdays: [], repeatMonthDays: [],
      repeatAutoAbandonEnabled: false, repeatAutoAbandonAfter: 1,
      repeatDueEnabled: false, repeatDueInterval: 1, repeatDueUnit: 'hour',
      repeatCycleInterval: null, repeatCycleUnit: null,
      tagIds: [],
      childMode: 'parallel', sort,
      focusMinutes: 0, pomodoroCount: 0, statusBeforeDelete: null, statusChangedAt: null, createdAt: now, updatedAt: now
    }
  } catch (error) {
    target.exec('ROLLBACK')
    throw error
  }
}
