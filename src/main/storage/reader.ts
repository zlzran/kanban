import { deferPick, isStale, rankChoices, recommendationHistory, rememberBatch, type Choice } from './nowRecommendations'
// Reader: load a full StoredState out of the currently-open SQLite DB.
import { currentDatabase, parseStoredNumberArray } from './connection'
import { normalizeShortcuts, normalizeStoredThemeSettings } from './normalizers'
import { DEFAULT_PAGE_FILTER_SETTINGS, DEFAULT_SCHEDULE_SETTINGS, INBOX_BOARD_ID, NOTES_VIEW_ID, PROJECT_INBOX_BOARD_PREFIX, STATUS_VIEW_ID, isPersistedAppView } from '../../shared/constants'
import type {
  BoardRow,
  CardRow,
  ProjectRow,
  StoredCard,
  StoredFocus,
  StoredState,
  TagRow
} from './types'
import { DEFAULT_CUSTOM_BOARD_LAYOUT } from '../../shared/types'
import type { ActiveWorkspaceCounts, BoardCardPage, BoardCardPageCursor, BoardCardPageQuery, BoardShell, BoardStatistics, CalendarCardQuery, CardExecutionContext, CardHierarchyStatistics, CardHierarchySummary, CardLoadContext, CardReference, DataManagementPage, DataManagementRecord, EntityBacklink, FocusAllocationTarget, FocusStatisticsSummary, GlobalCardPage, GlobalCardPageCursor, ImportantCardQuery, NoteReferenceTarget, NoteTaskGroup, NoteTaskGroupPage, NowCandidate, NowCardPage, NowCardQuery, OverdueCardQuery, PermanentDeletionImpact, ProjectStatusCardQuery, ReferenceTargetLocation, ScheduleCardQuery, SearchFilterSettings, SearchPage, SearchPageCursor, SearchResult, SearchResultType, StoredNoteDocument, TagCardQuery, TaskStatisticsSummary } from '../../shared/types'
import { parseNoteBlockDocument } from '../../shared/utils/noteBlocks'
import { normalizeVisitHistory } from './visitHistory'

export function loadNoteDocument(noteId: unknown): StoredNoteDocument {
  if (typeof noteId !== 'string' || !noteId) throw new TypeError('Invalid note id')
  const target = currentDatabase()
  const card = target.prepare('SELECT content, updated_at, card_type, kind FROM cards WHERE id = ?').get(noteId) as {
    content: string; updated_at: string; card_type: string; kind: string
  } | undefined
  if (!card || card.card_type !== 'note' && card.kind !== 'note') {
    throw new Error('The note could not be found')
  }
  const row = target.prepare(`SELECT format, schema_version, document_json, markdown_projection,
    plain_text_projection, revision, updated_at FROM note_documents WHERE note_id = ?`).get(noteId) as {
      format: string; schema_version: number; document_json: string | null; markdown_projection: string
      plain_text_projection: string; revision: number; updated_at: string
    } | undefined
  if (!row || row.format !== 'blocks_v1' || !row.document_json) throw new Error('The block note document could not be found')
  return {
    noteId,
    format: 'blocks_v1',
    schemaVersion: 1,
    document: parseNoteBlockDocument(JSON.parse(row.document_json) as unknown),
    markdownProjection: row.markdown_projection,
    plainTextProjection: row.plain_text_projection,
    revision: Math.max(0, Number(row.revision) || 0),
    updatedAt: row.updated_at
  }
}

export function searchNoteReferenceTargets(queryValue: unknown, limitValue: unknown): NoteReferenceTarget[] {
  if (typeof queryValue !== 'string') throw new TypeError('Invalid reference query')
  const query = queryValue.trim()
  const limit = Math.min(30, Math.max(1, Math.floor(Number(limitValue) || 12)))
  const blockLimit = Math.max(1, Math.ceil(limit / 2))
  if (!query) return []
  const target = currentDatabase()
  const blocks = query.length >= 3 ? target.prepare(`
    SELECT f.block_id, f.note_id, nb.text_preview, nb.block_name, c.title,
      trim(COALESCE(p.title || ' / ', '') || kb.title || ' / ' || c.title) AS path
    FROM note_blocks_fts f
    JOIN note_blocks nb ON nb.block_id = f.block_id
    JOIN cards c ON c.id = f.note_id
    JOIN boards kb ON kb.id = c.board_id
    LEFT JOIN projects p ON p.id = kb.project_id
    WHERE note_blocks_fts MATCH ?
      AND c.deleted_at IS NULL AND c.lifecycle_status = 'normal' AND c.note_archived_at IS NULL
    ORDER BY rank LIMIT ?
  `).all(`"${query.replaceAll('"', '""')}"`, blockLimit) as unknown as Array<{
    block_id: string; note_id: string; text_preview: string; block_name: string; title: string; path: string
  }> : target.prepare(`
    SELECT nb.block_id, nb.note_id, nb.text_preview, nb.block_name, c.title,
      trim(COALESCE(p.title || ' / ', '') || kb.title || ' / ' || c.title) AS path
    FROM note_blocks nb JOIN cards c ON c.id = nb.note_id
    JOIN boards kb ON kb.id = c.board_id
    LEFT JOIN projects p ON p.id = kb.project_id
    WHERE (nb.text_preview LIKE ? ESCAPE '\\' OR nb.block_name LIKE ? ESCAPE '\\'
      OR nb.aliases_json LIKE ? ESCAPE '\\' OR nb.memo LIKE ? ESCAPE '\\')
      AND c.deleted_at IS NULL AND c.lifecycle_status = 'normal' AND c.note_archived_at IS NULL
    ORDER BY c.updated_at DESC, nb.note_id, nb.sort LIMIT ?
  `).all(...Array(4).fill(`%${query.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')}%`), blockLimit) as unknown as Array<{
    block_id: string; note_id: string; text_preview: string; block_name: string; title: string; path: string
  }>
  const results: NoteReferenceTarget[] = blocks.map((row) => ({
    targetType: 'note_block', targetId: row.block_id, noteId: row.note_id,
    title: row.block_name || row.title, preview: row.text_preview, path: row.path
  }))
  if (results.length < limit) {
    const cards = target.prepare(`
      SELECT c.id, c.title, c.content, c.card_type,
        trim(COALESCE(p.title || ' / ', '') || kb.title || ' / ' || c.title) AS path
      FROM cards_fts f JOIN cards c ON c.rowid = f.rowid
      JOIN boards kb ON kb.id = c.board_id
      LEFT JOIN projects p ON p.id = kb.project_id
      WHERE cards_fts MATCH ? AND c.deleted_at IS NULL AND c.lifecycle_status = 'normal'
        AND c.note_archived_at IS NULL AND c.status <> 'deleted'
      ORDER BY c.updated_at DESC LIMIT ?
    `).all(`"${query.replaceAll('"', '""')}"`, limit - results.length) as unknown as Array<{
      id: string; title: string; content: string; card_type: string; path: string
    }>
    results.push(...cards.map((row) => ({
      targetType: row.card_type === 'note' ? 'note' as const : 'card' as const,
      targetId: row.id,
      noteId: row.card_type === 'note' ? row.id : null,
      title: row.title,
      preview: row.content.slice(0, 180), path: row.path
    })))
  }
  return results
}

export function loadEntityBacklinks(targetTypeValue: unknown, targetIdValue: unknown): EntityBacklink[] {
  if (targetTypeValue !== 'note' && targetTypeValue !== 'note_block' && targetTypeValue !== 'card'
    || typeof targetIdValue !== 'string' || !targetIdValue) throw new TypeError('Invalid backlink target')
  const noteAggregate = targetTypeValue === 'note'
  return currentDatabase().prepare(`SELECT r.source_type, r.source_id, r.source_note_id, r.target_type, r.target_id,
      r.reference_kind, COALESCE(note.title, source_card.title, '') AS source_title,
      COALESCE(source_block.text_preview, source_card.content, '') AS source_preview,
      source_board.title AS source_board_title, source_project.title AS source_project_title
    FROM entity_references r
    LEFT JOIN note_blocks source_block ON r.source_type = 'note_block' AND source_block.block_id = r.source_id
    LEFT JOIN cards note ON note.id = r.source_note_id
    LEFT JOIN cards source_card ON r.source_type = 'card' AND source_card.id = r.source_id
    LEFT JOIN boards source_board ON source_board.id = COALESCE(note.board_id, source_card.board_id)
    LEFT JOIN projects source_project ON source_project.id = source_board.project_id
    WHERE (r.target_type = ? AND r.target_id = ?)
      OR (? = 1 AND r.target_type = 'note_block' AND r.target_id IN (SELECT block_id FROM note_blocks WHERE note_id = ?))
    ORDER BY r.created_at DESC LIMIT 200`)
    .all(targetTypeValue, targetIdValue, noteAggregate ? 1 : 0, targetIdValue).map((value) => {
      const row = value as Record<string, unknown>
      return {
        sourceType: row.source_type === 'card' ? 'card' : 'note_block',
        sourceId: String(row.source_id),
        sourceNoteId: typeof row.source_note_id === 'string' ? row.source_note_id : null,
        targetType: targetTypeValue,
        targetId: targetIdValue,
        kind: row.reference_kind === 'task_binding' || row.reference_kind === 'embed'
          || row.reference_kind === 'supporting_note' || row.reference_kind === 'outcome_note'
          || row.reference_kind === 'related' ? row.reference_kind : 'inline',
        sourceTitle: String(row.source_title || ''),
        sourcePreview: String(row.source_preview || ''),
        sourcePath: [row.source_project_title, row.source_board_title, row.source_title]
          .filter((value) => typeof value === 'string' && value).join(' / ')
      }
    })
}

export function storedCardFromRow(row: CardRow & { direct_child_count?: number }, tagIds: string[]): StoredCard {
  return {
    id: row.id, boardId: row.board_id, parentId: row.parent_id, title: row.title, titleAutoGenerated: Boolean(row.title_auto_generated),
    content: row.content, status: row.status === 'pending' ? 'in_progress' : row.status,
    kind: row.kind === 'note' ? 'note' : 'task', noteArchivedAt: row.kind === 'note' ? row.note_archived_at || null : null,
    cardType: row.card_type === 'note' || row.card_type === 'directory' || row.card_type === 'recurrence_rule' ? row.card_type : 'task',
    contentMode: row.content_mode === 'note' ? 'note' : 'standard',
    executionStatus: row.execution_status === 'paused' ? 'paused' : row.execution_status === 'staged' || row.execution_status === 'done' ? row.execution_status : 'in_progress',
    lifecycleStatus: row.lifecycle_status === 'archived' || row.lifecycle_status === 'deleted' ? row.lifecycle_status : 'normal',
    generatedByRuleId: row.generated_by_rule_id || null,
    sourceNoteId: row.source_note_id || null,
    sourceNoteBlockId: row.source_note_block_id || null,
    sourceNoteMissing: Boolean(row.source_note_missing),
    statusBeforeDelete: row.status_before_delete === 'staged' || row.status_before_delete === 'done' || row.status_before_delete === 'abandoned' ? row.status_before_delete : row.status === 'deleted' ? 'in_progress' : null,
    statusChangedAt: row.status_changed_at || (row.status === 'deleted' ? row.updated_at : null),
    flagged: Boolean(row.flagged),
    dueAt: Boolean(row.repeat_enabled) ? null : row.due_at,
    triggerAt: row.trigger_at || (row.repeat_instance ? row.due_at : null),
    availableAt: Boolean(row.repeat_enabled) ? null : row.available_at,
    startedAt: row.started_at || (row.status === 'in_progress' ? row.created_at : null),
    repeatEnabled: Boolean(row.repeat_enabled),
    repeatPaused: Boolean(row.repeat_enabled) && Boolean(row.repeat_paused),
    repeatPausedAt: Boolean(row.repeat_enabled) && row.repeat_paused ? row.repeat_paused_at : null,
    repeatInstance: Boolean(row.repeat_instance),
    isDirectory: Boolean(row.is_directory) || Boolean(row.repeat_enabled), repeatInterval: row.repeat_interval,
    repeatUnit: row.repeat_unit, repeatStart: row.repeat_start,
    repeatWeekdays: parseStoredNumberArray(row.repeat_weekdays, 0, 6),
    repeatMonthDays: parseStoredNumberArray(row.repeat_month_days, 1, 31),
    repeatAutoAbandonEnabled: Boolean(row.repeat_auto_abandon_enabled),
    repeatAutoAbandonAfter: Math.max(1, Math.floor(Number(row.repeat_auto_abandon_after) || 1)),
    repeatDueEnabled: Boolean(row.repeat_due_enabled),
    repeatDueInterval: Math.max(1, Math.floor(Number(row.repeat_due_interval) || 1)),
    repeatDueUnit: ['second', 'minute', 'hour', 'day', 'week', 'month'].includes(row.repeat_due_unit) ? row.repeat_due_unit : 'hour',
    repeatCycleInterval: row.repeat_instance ? Math.max(1, Math.floor(Number(row.repeat_cycle_interval) || 1)) : null,
    repeatCycleUnit: row.repeat_instance && ['minute', 'hour', 'day', 'week', 'month'].includes(row.repeat_cycle_unit || '')
      ? row.repeat_cycle_unit
      : null,
    tagIds,
    childMode: row.child_mode === 'serial' ? 'serial' : 'parallel',
    sort: row.sort, focusMinutes: row.focus_minutes,
    pomodoroCount: row.pomodoro_count, createdAt: row.created_at, updatedAt: row.updated_at,
    recordVersion: Math.max(1, Number(row.record_version) || 1),
    syncRevision: Math.max(0, Number(row.sync_revision) || 0),
    referenceCount: Math.max(0, Number(row.reference_count) || 0),
    ...(row.direct_child_count === undefined ? {} : { directChildCount: Math.max(0, Number(row.direct_child_count) || 0) })
  }
}

export function loadCardReferences(cardIdValue: unknown): CardReference[] {
  if (typeof cardIdValue !== 'string' || !cardIdValue) throw new TypeError('Invalid card reference source')
  return currentDatabase().prepare(`SELECT r.target_type, r.target_id, r.reference_kind,
      target_card.title AS card_title, target_card.content AS card_content,
      target_block.note_id, target_block.text_preview, note.title AS note_title
    FROM entity_references r
    LEFT JOIN note_blocks target_block ON r.target_type = 'note_block' AND target_block.block_id = r.target_id
    LEFT JOIN cards note ON note.id = target_block.note_id
    LEFT JOIN cards target_card ON r.target_type IN ('note', 'card') AND target_card.id = r.target_id
    WHERE r.source_type = 'card' AND r.source_id = ? ORDER BY r.created_at, r.target_id LIMIT 200`)
    .all(cardIdValue).flatMap((value) => {
      const row = value as Record<string, unknown>
      const targetType = row.target_type === 'note' || row.target_type === 'card' ? row.target_type : 'note_block'
      return [{
        cardId: cardIdValue,
        targetType,
        targetId: String(row.target_id),
        noteId: targetType === 'note_block' ? String(row.note_id) : targetType === 'note' ? String(row.target_id) : null,
        title: targetType === 'note_block' ? String(row.note_title || '') : String(row.card_title || ''),
        preview: targetType === 'note_block' ? String(row.text_preview || '') : String(row.card_content || '').slice(0, 180),
        kind: row.reference_kind === 'embed' || row.reference_kind === 'task_binding'
          || row.reference_kind === 'supporting_note' || row.reference_kind === 'outcome_note'
          || row.reference_kind === 'related' ? row.reference_kind : 'inline'
      } satisfies CardReference]
    })
}

export function resolveReferenceTarget(targetTypeValue: unknown, targetIdValue: unknown): ReferenceTargetLocation | null {
  if (targetTypeValue !== 'note' && targetTypeValue !== 'note_block' && targetTypeValue !== 'card'
    || typeof targetIdValue !== 'string' || !targetIdValue) throw new TypeError('Invalid reference target')
  const targetType = targetTypeValue
  const row = currentDatabase().prepare(`SELECT c.id, c.title, c.content, c.card_type, c.lifecycle_status,
      c.deleted_at, c.note_archived_at, b.id AS board_id, b.project_id, b.status AS board_status,
      p.title AS project_title, b.title AS board_title,
      p.archived_at AS project_archived_at, p.deleted_at AS project_deleted_at,
      nb.block_id, nb.text_preview AS block_preview
    FROM cards c
    JOIN boards b ON b.id = c.board_id
    LEFT JOIN projects p ON p.id = b.project_id
    LEFT JOIN note_blocks nb ON ? = 'note_block' AND nb.note_id = c.id AND nb.block_id = ?
    WHERE c.id = CASE WHEN ? = 'note_block' THEN nb.note_id ELSE ? END
      AND (? <> 'note_block' OR nb.block_id IS NOT NULL)
    LIMIT 1`).get(targetType, targetIdValue, targetType, targetIdValue, targetType) as Record<string, unknown> | undefined
  if (!row) return null
  const deleted = Boolean(row.deleted_at || row.project_deleted_at) || row.lifecycle_status === 'deleted' || row.board_status === 'deleted'
  const archived = !deleted && (Boolean(row.note_archived_at || row.project_archived_at) || row.lifecycle_status === 'archived' || row.board_status === 'archived')
  const cardKind = row.card_type === 'note' ? 'note' : 'task'
  return {
    targetType, targetId: targetIdValue, cardId: String(row.id), noteId: cardKind === 'note' ? String(row.id) : null,
    blockId: targetType === 'note_block' ? targetIdValue : null, title: String(row.title || ''),
    content: targetType === 'note_block' ? String(row.block_preview || '') : String(row.content || ''),
    path: [row.project_title, row.board_title, row.title].filter((value) => typeof value === 'string' && value).join(' / '),
    projectId: row.project_id == null ? null : String(row.project_id), boardId: String(row.board_id), cardKind,
    lifecycle: deleted ? 'deleted' : archived ? 'archived' : 'active', navigable: !deleted && !archived
  }
}

export interface StartupState {
  focus: StoredFocus | null
  displaySettings: {
    language: 'zh-CN' | 'en'
    dockTimerEnabled: boolean
    statusBarTimerEnabled: boolean
  }
  shortcuts: ReturnType<typeof normalizeShortcuts>
}

/**
 * Read only the settings required before the first window is shown. Keeping
 * this separate prevents startup from materializing every card just to learn
 * the language, shortcut and focus-timer state.
 */
export function loadStartupState(): StartupState {
  const target = currentDatabase()
  const rows = target.prepare(`
    SELECT key, value_json FROM app_state
    WHERE key IN ('focus', 'display_settings', 'shortcuts')
  `).all() as Array<{ key: string; value_json: string }>
  const values = new Map(rows.map((row) => [row.key, row.value_json]))
  let focus: StoredFocus | null = null
  let language: 'zh-CN' | 'en' = 'zh-CN'
  let dockTimerEnabled = true
  let statusBarTimerEnabled = true
  let shortcuts = normalizeShortcuts(null)
  try { focus = values.has('focus') ? JSON.parse(values.get('focus') as string) as StoredFocus : null } catch { focus = null }
  try {
    const stored = values.has('display_settings')
      ? JSON.parse(values.get('display_settings') as string) as { language?: unknown; dockTimerEnabled?: unknown; statusBarTimerEnabled?: unknown }
      : null
    language = stored?.language === 'en' ? 'en' : 'zh-CN'
    dockTimerEnabled = stored?.dockTimerEnabled !== false
    statusBarTimerEnabled = stored?.statusBarTimerEnabled !== false
  } catch { /* defaults are safe for the startup shell */ }
  try { shortcuts = normalizeShortcuts(values.has('shortcuts') ? JSON.parse(values.get('shortcuts') as string) : null) } catch { shortcuts = normalizeShortcuts(null) }
  return { focus, displaySettings: { language, dockTimerEnabled, statusBarTimerEnabled }, shortcuts }
}

function loadWorkspaceShellState(): StoredState {
  const target = currentDatabase()
  const projectRows = target.prepare(`
    SELECT id, title, title_auto_generated, color, sort, focus_minutes, pomodoro_count, record_version, sync_revision, created_at, updated_at, deleted_at, archived_at
    FROM projects ORDER BY sort, id
  `).all() as unknown as ProjectRow[]
  const tagRows = target.prepare(`
    SELECT id, title, title_auto_generated, parent_id, sort, record_version, sync_revision, created_at, updated_at, deleted_at FROM tags ORDER BY parent_id, sort, id
  `).all() as unknown as TagRow[]
  const deferredProjectIds = projectRows.filter((row) => Boolean(row.archived_at || row.deleted_at)).map((row) => row.id)
  const focusRow = target.prepare("SELECT value_json FROM app_state WHERE key = 'focus'").get() as { value_json: string } | undefined
  const displaySettingsRow = target.prepare("SELECT value_json FROM app_state WHERE key = 'display_settings'").get() as { value_json: string } | undefined
  const boardDisplaySettingsRow = target.prepare("SELECT value_json FROM app_state WHERE key = 'board_display_settings'").get() as { value_json: string } | undefined
  const tagViewSettingsRow = target.prepare("SELECT value_json FROM app_state WHERE key = 'tag_view_settings'").get() as { value_json: string } | undefined
  const themeSettingsRow = target.prepare("SELECT value_json FROM app_state WHERE key = 'theme_settings'").get() as { value_json: string } | undefined
  const shortcutsRow = target.prepare("SELECT value_json FROM app_state WHERE key = 'shortcuts'").get() as { value_json: string } | undefined
  const navigationRow = target.prepare("SELECT value_json FROM app_state WHERE key = 'navigation'").get() as { value_json: string } | undefined
  const focusSettingsRow = target.prepare("SELECT value_json FROM app_state WHERE key = 'focus_settings'").get() as { value_json: string } | undefined
  const inboxSettingsRow = target.prepare("SELECT value_json FROM app_state WHERE key = 'inbox_settings'").get() as { value_json: string } | undefined
  const importantSettingsRow = target.prepare("SELECT value_json FROM app_state WHERE key = 'important_settings'").get() as { value_json: string } | undefined
  const scheduleSettingsRow = target.prepare("SELECT value_json FROM app_state WHERE key = 'schedule_settings'").get() as { value_json: string } | undefined
  const noteTaskDestinationRow = target.prepare("SELECT value_json FROM app_state WHERE key = 'note_task_destination'").get() as { value_json: string } | undefined
  const assignmentDestinationsRow = target.prepare("SELECT value_json FROM app_state WHERE key = 'assignment_destinations'").get() as { value_json: string } | undefined
  const pageFilterSettingsRow = target.prepare("SELECT value_json FROM app_state WHERE key = 'page_filter_settings'").get() as { value_json: string } | undefined
  const visitHistoryRow = target.prepare("SELECT value_json FROM app_state WHERE key = 'visit_history'").get() as { value_json: string } | undefined
  let focus: StoredFocus | null = null
  let boardColumns: number | 'auto' = 4
  let boardWidth: 'auto' | 'narrow' | 'medium' | 'wide' | 'extra-wide' = 'medium'
  let customBoardLayoutEnabled = false
  let customBoardLayout = { ...DEFAULT_CUSTOM_BOARD_LAYOUT }
  let boardHeight: 'small' | 'medium' | 'large' | 'extra-large' = 'medium'
  let fontSize: 'small' | 'medium' | 'large' | 'extra-large' = 'medium'
  let dockTimerEnabled = true
  let statusBarTimerEnabled = true
  let inAppFocusBannerEnabled = true
  let language: StoredState['displaySettings']['language'] = 'zh-CN'
  let boardDisplaySettings: StoredState['boardDisplaySettings'] = {}
  let tagViewSettings: StoredState['tagViewSettings'] = {}
  let themeSettings = normalizeStoredThemeSettings(null)
  let shortcuts = normalizeShortcuts(null)
  let lastProjectId: string | null = navigationRow ? null : projectRows.find((row) => !row.deleted_at)?.id || null
  let lastView: StoredState['lastView'] = 'boards'
  let focusDurationMinutes = 60
  let scheduleSettings: StoredState['scheduleSettings'] = { ...DEFAULT_SCHEDULE_SETTINGS }
  let pageFilterSettings: StoredState['pageFilterSettings'] = { ...DEFAULT_PAGE_FILTER_SETTINGS }
  let noteTaskDestination: StoredState['noteTaskDestination']
  let assignmentDestinations: StoredState['assignmentDestinations']
  try { focus = focusRow ? JSON.parse(focusRow.value_json) as StoredFocus : null } catch { focus = null }
  try {
    const stored = noteTaskDestinationRow ? JSON.parse(noteTaskDestinationRow.value_json) as { projectId?: unknown; boardId?: unknown } : null
    if (typeof stored?.projectId === 'string' && typeof stored.boardId === 'string') {
      noteTaskDestination = { projectId: stored.projectId, boardId: stored.boardId }
    }
  } catch { noteTaskDestination = undefined }
  try {
    const stored = assignmentDestinationsRow ? JSON.parse(assignmentDestinationsRow.value_json) as {
      systemInbox?: { projectId?: unknown; boardId?: unknown }; projects?: unknown
    } : null
    const systemInbox = typeof stored?.systemInbox?.projectId === 'string' && typeof stored.systemInbox.boardId === 'string'
      ? { projectId: stored.systemInbox.projectId, boardId: stored.systemInbox.boardId } : undefined
    const projects = stored?.projects && typeof stored.projects === 'object' && !Array.isArray(stored.projects)
      ? Object.fromEntries(Object.entries(stored.projects).filter(([projectId, boardId]) => projectId
        && typeof boardId === 'string' && boardId)) : {}
    assignmentDestinations = { ...(systemInbox ? { systemInbox } : {}), projects }
  } catch { assignmentDestinations = undefined }
  try {
    const stored = displaySettingsRow ? JSON.parse(displaySettingsRow.value_json) as { language?: unknown; boardColumns?: unknown; boardWidth?: unknown; customBoardLayoutEnabled?: unknown; customBoardLayout?: Partial<typeof DEFAULT_CUSTOM_BOARD_LAYOUT>; boardHeight?: unknown; fontSize?: unknown; dockTimerEnabled?: unknown; statusBarTimerEnabled?: unknown; inAppFocusBannerEnabled?: unknown } : null
    language = stored?.language === 'en' ? 'en' : 'zh-CN'
    boardColumns = stored?.boardColumns === 'auto' ? 'auto' : Math.min(8, Math.max(3, Number(stored?.boardColumns) || 4))
    const width = (stored as { boardWidth?: unknown } | null)?.boardWidth
    if (width === 'auto' || width === 'narrow' || width === 'medium' || width === 'wide' || width === 'extra-wide') boardWidth = width
    if (boardColumns === 'auto' && boardWidth === 'auto') boardWidth = 'medium'
    customBoardLayoutEnabled = stored?.customBoardLayoutEnabled === true
    customBoardLayout = {
      boardWidth: Math.min(480, Math.max(180, Number(stored?.customBoardLayout?.boardWidth) || DEFAULT_CUSTOM_BOARD_LAYOUT.boardWidth)),
      boardGap: Math.min(40, Math.max(0, Number(stored?.customBoardLayout?.boardGap) || DEFAULT_CUSTOM_BOARD_LAYOUT.boardGap)),
      cardInset: Math.min(24, Math.max(0, Number(stored?.customBoardLayout?.cardInset) || DEFAULT_CUSTOM_BOARD_LAYOUT.cardInset)),
      cardGap: Math.min(24, Math.max(0, Number(stored?.customBoardLayout?.cardGap) || DEFAULT_CUSTOM_BOARD_LAYOUT.cardGap)),
      boardHeaderHeight: Math.min(80, Math.max(36, Number(stored?.customBoardLayout?.boardHeaderHeight) || DEFAULT_CUSTOM_BOARD_LAYOUT.boardHeaderHeight))
    }
    const height = stored?.boardHeight
    if (height === 'unlimited') boardHeight = 'extra-large'
    else if (height === 'small' || height === 'medium' || height === 'large' || height === 'extra-large') boardHeight = height
    const size = stored?.fontSize
    if (size === 'small' || size === 'medium' || size === 'large' || size === 'extra-large') fontSize = size
    dockTimerEnabled = stored?.dockTimerEnabled !== false
    statusBarTimerEnabled = stored?.statusBarTimerEnabled !== false
    inAppFocusBannerEnabled = stored?.inAppFocusBannerEnabled !== false
  } catch { boardColumns = 4 }
  try {
    shortcuts = normalizeShortcuts(shortcutsRow ? JSON.parse(shortcutsRow.value_json) : null)
  } catch { shortcuts = normalizeShortcuts(null) }
  try {
    const stored = boardDisplaySettingsRow ? JSON.parse(boardDisplaySettingsRow.value_json) as Record<string, unknown> : null
    if (stored) boardDisplaySettings = Object.fromEntries(Object.entries(stored).flatMap(([key, raw]) => {
      const value = raw === 'pending' ? 'waiting' : raw === 'all' || raw === 'active' ? 'in_progress' : raw
      return value === 'waiting' || value === 'in_progress' || value === 'staged' || value === 'done' ? [[key, value]] : []
    }))
  } catch { boardDisplaySettings = {} }
  try {
    const stored = tagViewSettingsRow ? JSON.parse(tagViewSettingsRow.value_json) as Record<string, unknown> : null
    if (stored) tagViewSettings = Object.fromEntries(Object.entries(stored).flatMap(([projectId, raw]) => {
      if (!raw || typeof raw !== 'object') return []
      const value = raw as {
        activeViewId?: unknown
        projectInboxVisible?: unknown
        notesViewPinned?: unknown
        taskViewPinned?: unknown
        statusViewPinned?: unknown
        notesShowArchived?: unknown
        notesHideEmptyContainers?: unknown
        views?: unknown
        enabled?: unknown
        categoryTagId?: unknown
        categoryTagIds?: unknown
        statuses?: Partial<Record<'pending' | 'waiting' | 'staged' | 'in_progress' | 'done' | 'abandoned' | 'deleted', unknown>>
        statusViewBoardOrder?: unknown
        statusViewBoardHeights?: unknown
        statusViewWaitingMergeRepeats?: unknown
      }
      const normalizeView = (candidate: unknown, fallbackId: string): StoredState['tagViewSettings'][string]['views'][number] | null => {
        if (!candidate || typeof candidate !== 'object') return null
        const view = candidate as { id?: unknown; title?: unknown; titleAutoGenerated?: unknown; pinned?: unknown; categoryTagId?: unknown; categoryTagIds?: unknown; statuses?: Partial<Record<'pending' | 'waiting' | 'staged' | 'in_progress' | 'done' | 'abandoned' | 'deleted', unknown>>; mergeRepeats?: unknown; statusMappings?: unknown; boardHeights?: unknown; boardOrder?: unknown }
        const categoryTagIds = [...new Set([
          ...(Array.isArray(view.categoryTagIds) ? view.categoryTagIds : []),
          ...(typeof view.categoryTagId === 'string' ? [view.categoryTagId] : [])
        ].filter((id): id is string => typeof id === 'string' && Boolean(id)))]
        if (!categoryTagIds.length) return null
        return {
          id: typeof view.id === 'string' && view.id ? view.id : fallbackId,
          title: typeof view.title === 'string' ? view.title.trim().slice(0, 40) : '',
          titleAutoGenerated: view.titleAutoGenerated === true,
          pinned: view.pinned === true,
          categoryTagIds,
          mergeRepeats: false,
          statusMappings: view.statusMappings && typeof view.statusMappings === 'object'
            ? Object.fromEntries(Object.entries(view.statusMappings).filter((entry): entry is [string, 'staged' | 'in_progress' | 'done' | 'abandoned'] =>
                Boolean(entry[0]) && (entry[1] === 'staged' || entry[1] === 'in_progress' || entry[1] === 'done' || entry[1] === 'abandoned')))
            : {},
          boardHeights: view.boardHeights && typeof view.boardHeights === 'object'
            ? Object.fromEntries(Object.entries(view.boardHeights).flatMap(([boardId, height]) =>
                typeof height === 'number' && Number.isFinite(height) ? [[boardId, Math.max(160, Math.round(height))]] : []
              ))
            : {},
          boardOrder: Array.isArray(view.boardOrder)
            ? [...new Set(view.boardOrder.filter((boardId): boardId is string => typeof boardId === 'string' && Boolean(boardId)))]
            : [],
          statuses: {
            waiting: view.statuses?.waiting !== false && view.statuses?.pending !== false,
            staged: view.statuses?.staged === true,
            in_progress: view.statuses?.in_progress !== false,
            done: view.statuses?.done === true,
            abandoned: view.statuses?.abandoned === true,
            deleted: view.statuses?.deleted === true
          }
        }
      }
      const views = Array.isArray(value.views)
        ? value.views.map((view, index) => normalizeView(view, `view-${projectId}-${index}`)).filter((view): view is NonNullable<typeof view> => Boolean(view))
        : []
      if (!views.length) {
        const legacy = normalizeView(value, `view-${projectId}-legacy`)
        if (legacy) views.push(legacy)
      }
      const statusViewBoardOrder = Array.isArray(value.statusViewBoardOrder)
        ? [...new Set(value.statusViewBoardOrder.filter((boardId): boardId is string => typeof boardId === 'string' && Boolean(boardId)))]
        : []
      const statusViewBoardHeights = value.statusViewBoardHeights && typeof value.statusViewBoardHeights === 'object'
        ? Object.fromEntries(Object.entries(value.statusViewBoardHeights).flatMap(([boardId, height]) =>
          typeof height === 'number' && Number.isFinite(height) ? [[boardId, Math.max(160, Math.round(height))]] : []
        ))
        : {}
      const requestedActiveId = typeof value.activeViewId === 'string' ? value.activeViewId : value.enabled === true ? views[0]?.id || null : null
      let taskViewPinned = value.taskViewPinned !== false
      const statusViewPinned = value.statusViewPinned !== false
      const notesViewPinned = value.notesViewPinned !== false
      if (!taskViewPinned && !statusViewPinned && !notesViewPinned) taskViewPinned = true
      if (!views.length && requestedActiveId !== STATUS_VIEW_ID && requestedActiveId !== NOTES_VIEW_ID && value.projectInboxVisible !== false && taskViewPinned && statusViewPinned && notesViewPinned && value.notesHideEmptyContainers !== true && !statusViewBoardOrder.length && !Object.keys(statusViewBoardHeights).length) return []
      return [[projectId, {
        activeViewId: requestedActiveId === STATUS_VIEW_ID || requestedActiveId === NOTES_VIEW_ID || views.some((view) => view.id === requestedActiveId) ? requestedActiveId : null,
        projectInboxVisible: value.projectInboxVisible !== false,
        taskViewPinned,
        statusViewPinned,
        notesViewPinned,
        notesShowArchived: value.notesShowArchived === true,
        notesHideEmptyContainers: value.notesHideEmptyContainers === true,
        views,
        statusViewBoardOrder,
        statusViewBoardHeights,
        statusViewWaitingMergeRepeats: value.statusViewWaitingMergeRepeats !== false
      }]]
    }))
  } catch { tagViewSettings = {} }
  try {
    themeSettings = normalizeStoredThemeSettings(themeSettingsRow ? JSON.parse(themeSettingsRow.value_json) : null)
  } catch { themeSettings = normalizeStoredThemeSettings(null) }
  try {
    const stored = navigationRow ? JSON.parse(navigationRow.value_json) as { lastProjectId?: unknown; lastView?: unknown } : null
    if (typeof stored?.lastProjectId === 'string' && stored.lastProjectId) lastProjectId = stored.lastProjectId
    if (isPersistedAppView(stored?.lastView)) lastView = stored.lastView
  } catch { lastProjectId = null; lastView = 'boards' }
  try {
    const stored = focusSettingsRow ? JSON.parse(focusSettingsRow.value_json) as { durationMinutes?: unknown } : null
    focusDurationMinutes = Math.min(120, Math.max(10, Number(stored?.durationMinutes) || 60))
  } catch { focusDurationMinutes = 60 }
  try {
    const stored = scheduleSettingsRow ? JSON.parse(scheduleSettingsRow.value_json) as Partial<StoredState['scheduleSettings']> : null
    const normalizeTime = (candidate: unknown, fallback: string): string =>
      typeof candidate === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(candidate) ? candidate : fallback
    const requestedRepeatEarlyCompletionLimit = Number(stored?.repeatEarlyCompletionLimit)
    scheduleSettings = {
      defaultStartTime: normalizeTime(stored?.defaultStartTime, DEFAULT_SCHEDULE_SETTINGS.defaultStartTime),
      defaultDueTime: normalizeTime(stored?.defaultDueTime, DEFAULT_SCHEDULE_SETTINGS.defaultDueTime),
      repeatDefaultStartTime: normalizeTime(stored?.repeatDefaultStartTime, DEFAULT_SCHEDULE_SETTINGS.repeatDefaultStartTime),
      repeatHourlyStartMinute: Math.min(59, Math.max(0, Math.floor(Number(stored?.repeatHourlyStartMinute) || 0))),
      repeatHourlyDurationMinutes: Math.max(1, Math.floor(Number(stored?.repeatHourlyDurationMinutes) || DEFAULT_SCHEDULE_SETTINGS.repeatHourlyDurationMinutes)),
      repeatLongDurationHours: Math.max(1, Math.floor(Number(stored?.repeatLongDurationHours) || DEFAULT_SCHEDULE_SETTINGS.repeatLongDurationHours)),
      repeatEarlyCompletionLimit: Number.isFinite(requestedRepeatEarlyCompletionLimit)
        ? Math.min(100, Math.max(0, Math.floor(requestedRepeatEarlyCompletionLimit)))
        : DEFAULT_SCHEDULE_SETTINGS.repeatEarlyCompletionLimit
    }
  } catch { scheduleSettings = { ...DEFAULT_SCHEDULE_SETTINGS } }
  try {
    const stored = pageFilterSettingsRow ? JSON.parse(pageFilterSettingsRow.value_json) as Partial<StoredState['pageFilterSettings']> : null
    const normalizeIds = (candidate: unknown): string[] => Array.isArray(candidate)
      ? [...new Set(candidate.filter((id): id is string => typeof id === 'string' && Boolean(id)))]
      : []
    const scheduleTab = stored?.scheduleTab === 'calendar' || stored?.scheduleTab === 'schedule' || stored?.scheduleTab === 'overdue'
      ? stored.scheduleTab
      : DEFAULT_PAGE_FILTER_SETTINGS.scheduleTab
    const calendarView = stored?.calendarView === 'today' || stored?.calendarView === 'week' || stored?.calendarView === 'month'
      ? stored.calendarView
      : DEFAULT_PAGE_FILTER_SETTINGS.calendarView
    const rawSettingsLocation = stored?.settingsLocation
    const settingsTab = rawSettingsLocation?.tab === 'data' || rawSettingsLocation?.tab === 'sync'
      || rawSettingsLocation?.tab === 'display' || rawSettingsLocation?.tab === 'shortcuts'
      || rawSettingsLocation?.tab === 'card' || rawSettingsLocation?.tab === 'system'
      ? rawSettingsLocation.tab : 'data'
    const settingsLocation: StoredState['pageFilterSettings']['settingsLocation'] = {
      tab: settingsTab,
      ...(settingsTab === 'data' ? {
        dataTab: rawSettingsLocation?.dataTab === 'deleted' ? 'deleted' : 'archived'
      } : {})
    }
    const legacyTagStatus = (stored as (typeof stored & { tagCardStatus?: unknown }))?.tagCardStatus
    const rawTagFilter = stored?.tagFilter
    const legacyTagFilter = legacyTagStatus === 'all'
      ? { waiting: true, staged: true, in_progress: true, done: true, abandoned: true }
      : { waiting: legacyTagStatus === 'waiting', staged: legacyTagStatus === 'staged', in_progress: legacyTagStatus === 'active' || legacyTagStatus === 'in_progress', done: legacyTagStatus === 'done', abandoned: legacyTagStatus === 'abandoned' }
    const tagFilter = rawTagFilter && typeof rawTagFilter === 'object' ? {
      waiting: rawTagFilter.waiting === true, staged: rawTagFilter.staged === true,
      in_progress: rawTagFilter.in_progress === true, done: rawTagFilter.done === true,
      abandoned: rawTagFilter.abandoned === true, deleted: false
    } : legacyTagStatus ? { ...legacyTagFilter, deleted: false } : { ...DEFAULT_PAGE_FILTER_SETTINGS.tagFilter }
    const sidebarIds = ['boards', 'inbox', 'now', 'overdue', 'habits', 'tags', 'statistics'] as const
    const storedSidebarOrder = Array.isArray(stored?.sidebarOrder)
      ? stored.sidebarOrder.filter((id): id is typeof sidebarIds[number] => sidebarIds.includes(id as typeof sidebarIds[number]))
      : []
    const sidebarOrder = [...new Set([...storedSidebarOrder, ...sidebarIds])]
    const sidebarPinned = Array.isArray(stored?.sidebarPinned)
      ? [...new Set(stored.sidebarPinned.filter((id): id is typeof sidebarIds[number] => sidebarIds.includes(id as typeof sidebarIds[number])))]
      : [...DEFAULT_PAGE_FILTER_SETTINGS.sidebarPinned]
    pageFilterSettings = {
      sidebarOrder,
      sidebarPinned,
      projectFocusEnabled: stored?.projectFocusEnabled === true,
      projectFocusIds: normalizeIds(stored?.projectFocusIds),
      focusedProjectFilters: stored?.focusedProjectFilters && typeof stored.focusedProjectFilters === 'object'
        ? Object.fromEntries(Object.entries(stored.focusedProjectFilters).map(([key, ids]) => [key, normalizeIds(ids)])) : {},
      pageFocusTargets: stored?.pageFocusTargets && typeof stored.pageFocusTargets === 'object'
        ? Object.fromEntries(Object.entries(stored.pageFocusTargets).flatMap(([pageKey, target]) => {
            if (!pageKey || !target || typeof target !== 'object') return []
            const candidate = target as { type?: unknown; id?: unknown }
            return (candidate.type === 'board' || candidate.type === 'card') && typeof candidate.id === 'string' && candidate.id
              ? [[pageKey, { type: candidate.type, id: candidate.id }]]
              : []
          }))
        : {},
      collapsedCardIds: normalizeIds(stored?.collapsedCardIds).slice(0, 10000),
      nowSkippedUntil: stored?.nowSkippedUntil && typeof stored.nowSkippedUntil === 'object'
        ? Object.fromEntries(Object.entries(stored.nowSkippedUntil).flatMap(([cardId, until]) =>
          cardId && typeof until === 'string' && Number.isFinite(new Date(until).getTime()) ? [[cardId, until]] : []).slice(0, 1000))
        : {},
      nowTodayDate: typeof stored?.nowTodayDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(stored.nowTodayDate)
        ? stored.nowTodayDate : null,
      nowTodayCardIds: normalizeIds(stored?.nowTodayCardIds).slice(0, 100),
      nowBoardOrder: normalizeIds(stored?.nowBoardOrder).slice(0, 20),
      nowBoardHeights: stored?.nowBoardHeights && typeof stored.nowBoardHeights === 'object' && !Array.isArray(stored.nowBoardHeights)
        ? Object.fromEntries(Object.entries(stored.nowBoardHeights).flatMap(([boardId, height]) =>
          boardId && boardId.length <= 64 && Number.isFinite(height) && Number(height) >= 160 && Number(height) <= 10000
            ? [[boardId, Math.round(Number(height))]] : []).slice(0, 20))
        : {},
      nowPrimaryCardId: typeof stored?.nowPrimaryCardId === 'string' && stored.nowPrimaryCardId ? stored.nowPrimaryCardId : null,
      nowPrimaryExpiresAt: typeof stored?.nowPrimaryExpiresAt === 'string' && Number.isFinite(new Date(stored.nowPrimaryExpiresAt).getTime())
        ? stored.nowPrimaryExpiresAt
        : null,
      habitView: stored?.habitView === 'month' ? 'month' : 'week',
      habitStatisticsRange: stored?.habitStatisticsRange === '7d' || stored?.habitStatisticsRange === '30d' || stored?.habitStatisticsRange === '90d' || stored?.habitStatisticsRange === '1y' ? stored.habitStatisticsRange : 'all',
      settingsLocation,
      scheduleTab,
      calendarView,
      calendarProjectIds: normalizeIds(stored?.calendarProjectIds),
      scheduleProjectIds: normalizeIds(stored?.scheduleProjectIds),
      overdueProjectIds: normalizeIds(stored?.overdueProjectIds),
      statisticsProjectIds: normalizeIds(stored?.statisticsProjectIds),
      habitProjectIds: normalizeIds(stored?.habitProjectIds),
      calendarFilter: {
        waiting: stored?.calendarFilter?.waiting !== false,
        staged: stored?.calendarFilter?.staged !== false,
        in_progress: stored?.calendarFilter?.in_progress !== false,
        done: stored?.calendarFilter?.done !== false,
        abandoned: stored?.calendarFilter?.abandoned !== false,
        deleted: false
      },
      scheduleFilter: {
        waiting: stored?.scheduleFilter?.waiting !== false,
        staged: stored?.scheduleFilter?.staged !== false,
        in_progress: stored?.scheduleFilter?.in_progress !== false,
        done: stored?.scheduleFilter?.done !== false,
        abandoned: stored?.scheduleFilter?.abandoned === true,
        deleted: false
      },
      overdueFilter: {
        waiting: stored?.overdueFilter?.waiting !== false,
        staged: stored?.overdueFilter?.staged === true,
        in_progress: stored?.overdueFilter?.in_progress !== false,
        done: stored?.overdueFilter?.done === true,
        abandoned: stored?.overdueFilter?.abandoned === true,
        deleted: false
      },
      calendarFlaggedOnly: stored?.calendarFlaggedOnly === true,
      scheduleFlaggedOnly: stored?.scheduleFlaggedOnly === true,
      overdueFlaggedOnly: stored?.overdueFlaggedOnly === true,
      importantProjectIds: normalizeIds(stored?.importantProjectIds),
      selectedTagId: typeof stored?.selectedTagId === 'string' && stored.selectedTagId ? stored.selectedTagId : null,
      tagProjectIds: normalizeIds(stored?.tagProjectIds),
      tagFilter,
      childDisplaySettings: Object.fromEntries(Object.entries(stored?.childDisplaySettings || {}).flatMap(([cardId, raw]) => {
        if (!raw || typeof raw !== 'object') return []
        return [[cardId, {
          waiting: raw.waiting !== false,
          staged: raw.staged === true,
          in_progress: raw.in_progress !== false,
          done: raw.done === true,
          abandoned: raw.abandoned === true,
          deleted: false
        }]]
      })),
      mergeRepeats: {
        important: stored?.mergeRepeats?.important === true,
        overdue: stored?.mergeRepeats?.overdue === true,
        tags: stored?.mergeRepeats?.tags === true,
        calendar: stored?.mergeRepeats?.calendar === true,
        schedule: stored?.mergeRepeats?.schedule === true
      },
      search: {
        resultTypes: Array.isArray(stored?.search?.resultTypes)
          ? [...new Set(stored.search.resultTypes.filter((value) => value === 'project' || value === 'board' || value === 'card'))]
          : [],
        lifecycles: Array.isArray(stored?.search?.lifecycles)
          ? [...new Set(stored.search.lifecycles.filter((value) => value === 'active' || value === 'archived' || value === 'deleted'))]
          : [],
        cardStatuses: Array.isArray(stored?.search?.cardStatuses)
          ? [...new Set(stored.search.cardStatuses.filter((value) => value === 'waiting' || value === 'in_progress' || value === 'staged' || value === 'done' || value === 'abandoned'))]
          : [],
        flaggedOnly: stored?.search?.flaggedOnly === true,
        mergeRepeats: stored?.search?.mergeRepeats !== false,
        projectId: typeof stored?.search?.projectId === 'string' && stored.search.projectId ? stored.search.projectId : null
      }
    }
  } catch { pageFilterSettings = { ...DEFAULT_PAGE_FILTER_SETTINGS } }
  let inboxSettings = { waiting: true, staged: false, in_progress: true, done: false, abandoned: false, deleted: false }
  try {
    const stored = inboxSettingsRow ? JSON.parse(inboxSettingsRow.value_json) as { pending?: unknown; waiting?: unknown; staged?: unknown; in_progress?: unknown; done?: unknown; abandoned?: unknown; deleted?: unknown } : null
    if (stored) inboxSettings = {
      waiting: stored.waiting !== false && stored.pending !== false,
      staged: stored.staged === true,
      in_progress: stored.in_progress !== false,
      done: stored.done === true,
      abandoned: stored.abandoned === true,
      deleted: false
    }
  } catch { inboxSettings = { waiting: true, staged: false, in_progress: true, done: false, abandoned: false, deleted: false } }
  let importantSettings = { waiting: true, staged: false, in_progress: true, done: false, abandoned: false, deleted: false }
  try {
    const stored = importantSettingsRow ? JSON.parse(importantSettingsRow.value_json) as { waiting?: unknown; staged?: unknown; in_progress?: unknown; done?: unknown; abandoned?: unknown } : null
    if (stored) importantSettings = {
      waiting: stored.waiting !== false,
      staged: stored.staged === true,
      in_progress: stored.in_progress !== false,
      done: stored.done === true,
      abandoned: stored.abandoned === true,
      deleted: false
    }
  } catch { importantSettings = { waiting: true, staged: false, in_progress: true, done: false, abandoned: false, deleted: false } }
  return {
    version: 1,
    deferredProjectIds,
    backgroundProjectIds: [],
    deferredBoardIds: [],
    deferredHydrationVersion: 0,
    focus,
    focusRecords: [],
    lastProjectId,
    lastView,
    boardDisplaySettings,
    tagViewSettings,
    themeSettings,
    displaySettings: { language, boardColumns, boardWidth, customBoardLayoutEnabled, customBoardLayout, boardHeight, fontSize, dockTimerEnabled, statusBarTimerEnabled, inAppFocusBannerEnabled },
    inboxSettings,
    importantSettings,
    pageFilterSettings,
    focusSettings: { durationMinutes: focusDurationMinutes },
    scheduleSettings,
    shortcuts,
    noteTaskDestination,
    assignmentDestinations,
    visitHistory: normalizeVisitHistory(visitHistoryRow ? (() => { try { return JSON.parse(visitHistoryRow.value_json) as unknown } catch { return [] } })() : []),
    projects: projectRows.map((row) => ({
      id: row.id, title: row.title, titleAutoGenerated: Boolean(row.title_auto_generated), color: row.color, sort: row.sort,
      focusMinutes: Number(row.focus_minutes) || 0, pomodoroCount: Number(row.pomodoro_count) || 0,
      createdAt: row.created_at, updatedAt: row.updated_at, deletedAt: row.deleted_at, archivedAt: row.archived_at,
      recordVersion: Math.max(1, Number(row.record_version) || 1), syncRevision: Math.max(0, Number(row.sync_revision) || 0)
    })),
    tags: tagRows.map((row) => ({
      id: row.id, title: row.title, titleAutoGenerated: Boolean(row.title_auto_generated), parentId: row.parent_id, sort: row.sort, createdAt: row.created_at, updatedAt: row.updated_at, deletedAt: row.deleted_at,
      recordVersion: Math.max(1, Number(row.record_version) || 1), syncRevision: Math.max(0, Number(row.sync_revision) || 0)
    })),
    boards: []
  }
}

export function loadProjectBoardShells(projectId: unknown): BoardShell[] {
  // The system inbox deliberately uses an empty project id. Reject non-string
  // input, but keep '' as a valid, explicit scope rather than treating it as
  // a missing project identifier.
  if (typeof projectId !== 'string') throw new TypeError('Invalid project id')
  const rows = currentDatabase().prepare(`
    SELECT b.id, b.project_id, b.status, b.status_changed_at, b.title, b.title_auto_generated,
      b.color, b.sort, b.height, b.execution_mode, b.focus_minutes, b.pomodoro_count,
      b.filter_pending, b.filter_staged, b.filter_in_progress, b.filter_done, b.filter_abandoned, b.filter_deleted,
      b.record_version, b.sync_revision, b.created_at, b.updated_at, b.deleted_at,
      COALESCE(m.active_card_count, 0) AS card_count,
      COALESCE(m.active_root_count, 0) AS root_card_count
    FROM boards b
    LEFT JOIN board_card_metrics m ON m.board_id = b.id
    WHERE b.project_id = ? AND b.status = 'active'
    ORDER BY b.sort, b.id
  `).all(projectId) as unknown as Array<BoardRow & { card_count: number; root_card_count: number }>
  return rows.map((row) => ({
    id: row.id,
    projectId: row.project_id,
    status: 'active',
    statusChangedAt: row.status_changed_at || null,
    title: row.title,
    titleAutoGenerated: Boolean(row.title_auto_generated),
    color: row.color,
    sort: row.sort,
    height: row.height,
    executionMode: row.execution_mode === 'serial' ? 'serial' : 'parallel',
    focusMinutes: Number(row.focus_minutes) || 0,
    pomodoroCount: Number(row.pomodoro_count) || 0,
    recordVersion: Math.max(1, Number(row.record_version) || 1),
    syncRevision: Math.max(0, Number(row.sync_revision) || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
    filter: {
      waiting: Boolean(row.filter_pending),
      staged: Boolean(row.filter_staged),
      in_progress: Boolean(row.filter_in_progress),
      done: Boolean(row.filter_done),
      abandoned: Boolean(row.filter_abandoned),
      deleted: Boolean(row.filter_deleted)
    },
    cardCount: Math.max(0, Number(row.card_count) || 0),
    rootCardCount: Math.max(0, Number(row.root_card_count) || 0)
  }))
}

/** Narrow authoritative version lookup used by optimistic Kernel commands. */
export function loadTagRecordVersion(tagId: unknown): number | null {
  if (typeof tagId !== 'string' || !tagId) return null
  const row = currentDatabase().prepare('SELECT record_version FROM tags WHERE id = ?').get(tagId) as { record_version: number } | undefined
  return row ? Math.max(1, Number(row.record_version) || 1) : null
}

/** Narrow authoritative version lookup used by optimistic Kernel commands. */
export function loadProjectRecordVersion(projectId: unknown): number | null {
  if (typeof projectId !== 'string' || !projectId) return null
  const row = currentDatabase().prepare('SELECT record_version FROM projects WHERE id = ?').get(projectId) as { record_version: number } | undefined
  return row ? Math.max(1, Number(row.record_version) || 1) : null
}

export function loadKanbanRecordVersion(kanbanId: unknown): number | null {
  if (typeof kanbanId !== 'string' || !kanbanId) return null
  const row = currentDatabase().prepare('SELECT record_version FROM boards WHERE id = ?').get(kanbanId) as { record_version: number } | undefined
  return row ? Math.max(1, Number(row.record_version) || 1) : null
}

export interface CardKernelMutationMetadata {
  recordVersion: number
  ordinaryTask: boolean
  hierarchyMovable: boolean
  recurrenceRule: boolean
  recurrenceInstance: boolean
  restorable: boolean
  permanentlyDeletable: boolean
  boardId: string
  parentId: string | null
  sort: number
}

/** Narrow routing lookup; avoids hydrating a card merely to choose its mutation implementation. */
export function loadCardKernelMutationMetadata(cardId: unknown): CardKernelMutationMetadata | null {
  if (typeof cardId !== 'string' || !cardId) return null
  const row = currentDatabase().prepare(`
    SELECT record_version, kind, card_type, repeat_enabled, repeat_instance, is_directory, generated_by_rule_id,
      board_id, parent_id, sort, status, lifecycle_status, deleted_at,
      NOT EXISTS (
        WITH RECURSIVE branch(id,path) AS (
          SELECT id,','||id||',' FROM cards WHERE id = ?
          UNION ALL
          SELECT child.id,branch.path||child.id||',' FROM cards child JOIN branch
            ON child.parent_id=branch.id OR child.generated_by_rule_id=branch.id
          WHERE instr(branch.path,','||child.id||',')=0
        )
        SELECT 1 FROM cards descendant JOIN branch ON branch.id=descendant.id
        WHERE COALESCE(descendant.card_type, CASE WHEN descendant.kind='note' THEN 'note' ELSE 'task' END)
          NOT IN ('task','note','directory','recurrence_rule')
      ) AS permanently_deletable
    FROM cards WHERE id = ?
  `).get(cardId, cardId) as {
    record_version: number; kind: string; card_type: string | null; repeat_enabled: number
    repeat_instance: number; is_directory: number; generated_by_rule_id: string | null
    board_id: string; parent_id: string | null; sort: number; status: string; lifecycle_status: string; deleted_at: string | null
    permanently_deletable: number
  } | undefined
  if (!row) return null
  return {
    recordVersion: Math.max(1, Number(row.record_version) || 1),
    boardId: row.board_id,
    parentId: row.parent_id,
    sort: Number(row.sort),
    ordinaryTask: row.kind !== 'note' && (!row.card_type || row.card_type === 'task')
      && !row.repeat_enabled && !row.repeat_instance && !row.is_directory && !row.generated_by_rule_id,
    hierarchyMovable: row.kind !== 'note' && (!row.card_type || row.card_type === 'task' || row.card_type === 'directory')
      && !row.repeat_enabled && !row.repeat_instance && !row.generated_by_rule_id,
    recurrenceRule: row.kind !== 'note' && row.card_type === 'recurrence_rule' && Boolean(row.repeat_enabled)
      && !row.repeat_instance && !row.generated_by_rule_id,
    recurrenceInstance: row.kind !== 'note' && row.card_type === 'task' && !row.repeat_enabled
      && Boolean(row.repeat_instance) && Boolean(row.generated_by_rule_id),
    restorable: (!row.card_type || row.card_type === 'task' || row.card_type === 'note'
      || row.card_type === 'directory' || row.card_type === 'recurrence_rule')
      && (row.status === 'deleted' || row.lifecycle_status === 'deleted' || Boolean(row.deleted_at)),
    permanentlyDeletable: Boolean(row.permanently_deletable)
      && (row.status === 'deleted' || row.lifecycle_status === 'deleted' || Boolean(row.deleted_at))
  }
}

function parseBoardCardPageQuery(value: unknown): BoardCardPageQuery | null {
  if (value == null) return null
  if (typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid card page query')
  const candidate = value as Partial<BoardCardPageQuery>
  const allowedStatuses = new Set(['waiting', 'staged', 'in_progress', 'done', 'abandoned'])
  const allowedTypes = new Set(['task', 'note', 'directory', 'recurrence_rule'])
  const statuses = Array.isArray(candidate.statuses)
    ? [...new Set(candidate.statuses.filter((status): status is BoardCardPageQuery['statuses'][number] => allowedStatuses.has(status)))] : []
  const cardTypes = Array.isArray(candidate.cardTypes)
    ? [...new Set(candidate.cardTypes.filter((type): type is BoardCardPageQuery['cardTypes'][number] => allowedTypes.has(type)))] : []
  if (typeof candidate.now !== 'string' || !Number.isFinite(new Date(candidate.now).getTime())) throw new TypeError('Invalid card page timestamp')
  return { statuses, cardTypes, now: candidate.now }
}

const visibleCardAncestryPredicate = `AND NOT EXISTS (
  WITH RECURSIVE parents(id, parent_id, status, lifecycle_status, note_archived_at, card_type, path) AS (
    SELECT parent.id, parent.parent_id, parent.status, parent.lifecycle_status, parent.note_archived_at, parent.card_type,
      ',' || c.id || ',' || parent.id || ',' FROM cards parent WHERE parent.id = c.parent_id
    UNION ALL
    SELECT parent.id, parent.parent_id, parent.status, parent.lifecycle_status, parent.note_archived_at, parent.card_type,
      parents.path || parent.id || ',' FROM parents JOIN cards parent ON parent.id = parents.parent_id
    WHERE instr(parents.path, ',' || parent.id || ',') = 0
  ) SELECT 1 FROM parents WHERE status = 'deleted'
    OR (status = 'done' AND card_type IN ('task', 'recurrence_rule')) OR lifecycle_status <> 'normal'
    OR note_archived_at IS NOT NULL LIMIT 1
)`

function cardPageQualification(query: BoardCardPageQuery | null, cardAlias: string, boardAlias: string): { sql: string; params: string[] } {
  if (!query) return { sql: '', params: [] }
  if (!query.statuses.length || !query.cardTypes.length) return { sql: 'AND 0', params: [] }
  const waiting = `(${cardAlias}.card_type = 'task' AND (${cardAlias}.available_at IS NOT NULL AND ${cardAlias}.available_at > ?
    OR EXISTS (
      WITH RECURSIVE parents(id, parent_id, status, available_at, path) AS (
        SELECT parent.id, parent.parent_id, parent.status, parent.available_at, ',' || ${cardAlias}.id || ',' || parent.id || ','
        FROM cards parent WHERE parent.id = ${cardAlias}.parent_id AND parent.card_type IN ('task', 'recurrence_rule')
        UNION ALL
        SELECT parent.id, parent.parent_id, parent.status, parent.available_at, parents.path || parent.id || ','
        FROM parents JOIN cards parent ON parent.id = parents.parent_id
        WHERE parent.card_type IN ('task', 'recurrence_rule') AND instr(parents.path, ',' || parent.id || ',') = 0
      ) SELECT 1 FROM parents WHERE status IN ('staged', 'done', 'abandoned', 'deleted')
        OR (available_at IS NOT NULL AND available_at > ?) LIMIT 1
    )
    OR (${cardAlias}.parent_id IS NULL AND ${boardAlias}.execution_mode = 'serial' AND EXISTS (
      SELECT 1 FROM cards preceding WHERE preceding.board_id = ${cardAlias}.board_id AND preceding.parent_id IS NULL
        AND preceding.card_type = 'task'
        AND preceding.deleted_at IS NULL AND preceding.lifecycle_status = 'normal' AND preceding.note_archived_at IS NULL
        AND preceding.status NOT IN ('staged', 'done', 'abandoned', 'deleted')
        AND (preceding.sort < ${cardAlias}.sort OR (preceding.sort = ${cardAlias}.sort AND preceding.created_at < ${cardAlias}.created_at))
    ))
    OR (${cardAlias}.parent_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM cards parent WHERE parent.id = ${cardAlias}.parent_id
        AND parent.card_type IN ('task', 'recurrence_rule') AND parent.child_mode = 'serial'
        AND EXISTS (SELECT 1 FROM cards preceding WHERE preceding.parent_id = ${cardAlias}.parent_id
          AND preceding.card_type = 'task'
          AND preceding.deleted_at IS NULL AND preceding.lifecycle_status = 'normal' AND preceding.note_archived_at IS NULL
          AND preceding.status NOT IN ('staged', 'done', 'abandoned', 'deleted')
          AND (preceding.sort < ${cardAlias}.sort OR (preceding.sort = ${cardAlias}.sort AND preceding.created_at < ${cardAlias}.created_at)))
    ))
    OR EXISTS (SELECT 1 FROM card_dependencies dependency JOIN cards prerequisite ON prerequisite.id = dependency.prerequisite_card_id
      WHERE dependency.card_id = ${cardAlias}.id AND prerequisite.card_type = 'task'
        AND prerequisite.lifecycle_status = 'normal' AND prerequisite.deleted_at IS NULL
        AND prerequisite.note_archived_at IS NULL AND prerequisite.status NOT IN ('done', 'deleted'))))`
  const clauses = query.statuses.filter((status) => status !== 'waiting' && status !== 'in_progress')
    .map((status) => `${cardAlias}.status = '${status}'`)
  const includesWaiting = query.statuses.includes('waiting')
  const includesInProgress = query.statuses.includes('in_progress')
  const params: string[] = []
  if (includesWaiting && includesInProgress) clauses.push(`${cardAlias}.status = 'in_progress'`)
  else if (includesWaiting) { clauses.push(`(${cardAlias}.status = 'in_progress' AND ${waiting})`); params.push(query.now, query.now) }
  else if (includesInProgress) { clauses.push(`(${cardAlias}.status = 'in_progress' AND NOT ${waiting})`); params.push(query.now, query.now) }
  return {
    sql: `AND ${cardAlias}.card_type IN (${query.cardTypes.map(() => '?').join(', ')}) AND (${clauses.join(' OR ') || '0'})`,
    params: [...query.cardTypes, ...params]
  }
}

export function loadBoardCardPage(boardId: unknown, cursorValue: unknown, limitValue: unknown, queryValue?: unknown): BoardCardPage {
  if (typeof boardId !== 'string' || !boardId) throw new TypeError('Invalid kanban id')
  const candidate = cursorValue as Partial<BoardCardPageCursor> | null
  const cursor = candidate && typeof candidate.id === 'string' && Number.isFinite(candidate.sort)
    ? { id: candidate.id, sort: Number(candidate.sort) }
    : null
  if (cursorValue != null && !cursor) throw new TypeError('Invalid card page cursor')
  const limit = Math.min(100, Math.max(1, Math.floor(Number(limitValue) || 30)))
  const query = parseBoardCardPageQuery(queryValue)
  const qualification = cardPageQualification(query, 'c', 'b')
  const childQualification = cardPageQualification(query, 'child', 'b')
  const activePredicate = "c.deleted_at IS NULL AND c.lifecycle_status = 'normal' AND c.status <> 'deleted' AND c.note_archived_at IS NULL"
  const rootRows = currentDatabase().prepare(`
    SELECT c.id, c.sort FROM cards c JOIN boards b ON b.id = c.board_id
    WHERE c.board_id = ? AND c.parent_id IS NULL AND ${activePredicate}
      ${qualification.sql}
      ${cursor ? 'AND (c.sort > ? OR (c.sort = ? AND c.id > ?))' : ''}
    ORDER BY c.sort, c.id
    LIMIT ?
  `).all(boardId, ...qualification.params, ...(cursor
    ? [cursor.sort, cursor.sort, cursor.id, limit + 1]
    : [limit + 1])) as Array<{ id: string; sort: number }>
  const hasMore = rootRows.length > limit
  const pageRoots = rootRows.slice(0, limit)
  const rootCountRow = query ? currentDatabase().prepare(`
    SELECT COUNT(*) AS count FROM cards c JOIN boards b ON b.id = c.board_id
    WHERE c.board_id = ? AND c.parent_id IS NULL AND ${activePredicate} ${qualification.sql}
  `).get(boardId, ...qualification.params) as { count: number } | undefined : currentDatabase().prepare(`
    SELECT active_root_count AS count FROM board_card_metrics WHERE board_id = ?
  `).get(boardId) as { count: number } | undefined
  if (!pageRoots.length) return { boardId, cards: [], rootCount: Number(rootCountRow?.count) || 0, nextCursor: null }

  const placeholders = pageRoots.map(() => '?').join(', ')
  const cardRows = currentDatabase().prepare(`
    SELECT c.*,
      (SELECT COUNT(*) FROM cards child WHERE child.parent_id = c.id
        AND child.deleted_at IS NULL AND child.lifecycle_status = 'normal'
        AND child.status <> 'deleted' AND child.note_archived_at IS NULL
        ${childQualification.sql}) AS direct_child_count
    FROM cards c JOIN boards b ON b.id = c.board_id WHERE c.id IN (${placeholders})
    ORDER BY c.sort, c.id
  `).all(...childQualification.params, ...pageRoots.map((row) => row.id)) as unknown as CardRow[]
  const tagIdsByCard = new Map<string, string[]>()
  for (let offset = 0; offset < cardRows.length; offset += 400) {
    const ids = cardRows.slice(offset, offset + 400).map((row) => row.id)
    const tagRows = currentDatabase().prepare(`
      SELECT card_id, tag_id FROM card_tags WHERE card_id IN (${ids.map(() => '?').join(', ')})
    `).all(...ids) as Array<{ card_id: string; tag_id: string }>
    for (const row of tagRows) tagIdsByCard.set(row.card_id, [...(tagIdsByCard.get(row.card_id) || []), row.tag_id])
  }
  const lastRoot = pageRoots[pageRoots.length - 1]
  return {
    boardId,
    cards: cardRows.map((row) => storedCardFromRow(row, tagIdsByCard.get(row.id) || [])) as BoardCardPage['cards'],
    rootCount: Number(rootCountRow?.count) || 0,
    nextCursor: hasMore ? { sort: lastRoot.sort, id: lastRoot.id } : null
  }
}

export function loadNoteTaskGroups(boardIdValue: unknown, nowValue: unknown): NoteTaskGroup[] {
  if (typeof boardIdValue !== 'string' || !boardIdValue) throw new TypeError('Invalid kanban id')
  const now = typeof nowValue === 'string' && !Number.isNaN(Date.parse(nowValue)) ? nowValue : new Date().toISOString()
  const db = currentDatabase()
  // Older workspaces can share the current schema version without this optional index.
  const indexHint = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='index' AND tbl_name='cards' AND name='idx_cards_notes_by_board'").get()
    ? 'INDEXED BY idx_cards_notes_by_board' : ''
  return (db.prepare(`
    WITH RECURSIVE bound_roots AS (
      SELECT task.id AS root_id, task.id, task.source_note_id AS note_id
      FROM cards note ${indexHint}
      CROSS JOIN cards task ON task.source_note_id = note.id
      WHERE note.board_id = ? AND (note.card_type = 'note' OR note.kind = 'note')
        AND task.source_note_missing = 0
        AND task.deleted_at IS NULL AND task.lifecycle_status = 'normal'
        AND task.status <> 'deleted' AND task.note_archived_at IS NULL
        AND note.deleted_at IS NULL AND note.lifecycle_status = 'normal'
        AND note.status <> 'deleted' AND note.note_archived_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM cards parent
          WHERE parent.id = task.parent_id AND parent.source_note_id = task.source_note_id
            AND parent.source_note_missing = 0 AND parent.deleted_at IS NULL
            AND parent.lifecycle_status = 'normal' AND parent.status <> 'deleted'
            AND parent.note_archived_at IS NULL
        )
    ), branch(root_id, id, note_id, path) AS (
      SELECT root_id, id, note_id, ',' || id || ',' FROM bound_roots
      UNION ALL
      SELECT branch.root_id, child.id, branch.note_id, branch.path || child.id || ','
      FROM branch JOIN cards child ON child.parent_id = branch.id
      WHERE child.deleted_at IS NULL AND child.lifecycle_status = 'normal'
        AND child.status <> 'deleted' AND child.note_archived_at IS NULL
        AND instr(branch.path, ',' || child.id || ',') = 0
    )
    SELECT note.id AS note_id, note.board_id, note.title, note.title_auto_generated,
      COUNT(DISTINCT branch.root_id) AS direct_child_count,
      COUNT(DISTINCT branch.id) AS descendant_count,
      COUNT(DISTINCT CASE WHEN entity.status = 'done' THEN branch.id END) AS completed_count,
      COUNT(DISTINCT CASE WHEN entity.status NOT IN ('done','abandoned','deleted')
        AND entity.due_at IS NOT NULL AND entity.due_at < ? THEN branch.id END) AS overdue_count
    FROM branch
    CROSS JOIN cards note ON note.id = branch.note_id
    CROSS JOIN cards entity ON entity.id = branch.id
    GROUP BY note.id, note.board_id, note.title, note.title_auto_generated, note.sort
    HAVING COUNT(DISTINCT CASE WHEN entity.status NOT IN ('done','abandoned','deleted') THEN branch.id END) > 0
    ORDER BY note.sort, note.id
  `).all(boardIdValue, now) as Array<{
    note_id: string; board_id: string; title: string; title_auto_generated: number
    direct_child_count: number; descendant_count: number; completed_count: number; overdue_count: number
  }>).map((row) => ({
    noteId: row.note_id, boardId: row.board_id, title: row.title,
    titleAutoGenerated: Boolean(row.title_auto_generated),
    directChildCount: Math.max(0, Number(row.direct_child_count) || 0),
    descendantCount: Math.max(0, Number(row.descendant_count) || 0),
    completedDescendantCount: Math.max(0, Number(row.completed_count) || 0),
    overdueDescendantCount: Math.max(0, Number(row.overdue_count) || 0)
  }))
}

export function loadNoteTaskGroupCards(noteIdValue: unknown, boardIdValue: unknown, cursorValue: unknown,
  limitValue: unknown, queryValue?: unknown): NoteTaskGroupPage {
  if (typeof noteIdValue !== 'string' || !noteIdValue || typeof boardIdValue !== 'string' || !boardIdValue) {
    throw new TypeError('Invalid note task group')
  }
  const candidate = cursorValue as Partial<BoardCardPageCursor> | null
  const cursor = candidate && typeof candidate.id === 'string' && Number.isFinite(candidate.sort)
    ? { id: candidate.id, sort: Number(candidate.sort) } : null
  if (cursorValue != null && !cursor) throw new TypeError('Invalid note task group cursor')
  const limit = Math.min(100, Math.max(1, Math.floor(Number(limitValue) || 40)))
  const query = parseBoardCardPageQuery(queryValue)
  const qualification = cardPageQualification(query, 'task', 'b')
  const childQualification = cardPageQualification(query, 'child', 'b')
  const active = "task.deleted_at IS NULL AND task.lifecycle_status = 'normal' AND task.status <> 'deleted' AND task.note_archived_at IS NULL"
  const target = currentDatabase()
  const rows = target.prepare(`
    SELECT task.*,
      (SELECT COUNT(*) FROM cards child WHERE child.parent_id = task.id
        AND child.deleted_at IS NULL AND child.lifecycle_status = 'normal'
        AND child.status <> 'deleted' AND child.note_archived_at IS NULL
        ${childQualification.sql}) AS direct_child_count
    FROM cards task JOIN boards b ON b.id = task.board_id JOIN cards note ON note.id = task.source_note_id
    WHERE task.source_note_id = ? AND task.source_note_missing = 0 AND note.board_id = ? AND ${active}
      AND NOT EXISTS (
        SELECT 1 FROM cards parent
        WHERE parent.id = task.parent_id AND parent.source_note_id = task.source_note_id
          AND parent.source_note_missing = 0 AND parent.deleted_at IS NULL
          AND parent.lifecycle_status = 'normal' AND parent.status <> 'deleted'
          AND parent.note_archived_at IS NULL
      )
      ${qualification.sql}
      ${cursor ? 'AND (task.sort > ? OR (task.sort = ? AND task.id > ?))' : ''}
    ORDER BY task.sort, task.id LIMIT ?
  `).all(...childQualification.params, noteIdValue, boardIdValue, ...qualification.params, ...(cursor
    ? [cursor.sort, cursor.sort, cursor.id, limit + 1] : [limit + 1])) as unknown as Array<CardRow & { direct_child_count: number }>
  const hasMore = rows.length > limit
  const pageRows = rows.slice(0, limit)
  const total = target.prepare(`SELECT COUNT(*) AS count FROM cards task JOIN boards b ON b.id = task.board_id JOIN cards note ON note.id = task.source_note_id
    WHERE task.source_note_id = ? AND task.source_note_missing = 0 AND note.board_id = ? AND ${active}
      AND NOT EXISTS (
        SELECT 1 FROM cards parent
        WHERE parent.id = task.parent_id AND parent.source_note_id = task.source_note_id
          AND parent.source_note_missing = 0 AND parent.deleted_at IS NULL
          AND parent.lifecycle_status = 'normal' AND parent.status <> 'deleted'
          AND parent.note_archived_at IS NULL
      ) ${qualification.sql}`)
    .get(noteIdValue, boardIdValue, ...qualification.params) as { count: number }
  const tagsByCard = new Map<string, string[]>()
  if (pageRows.length) {
    const tagRows = target.prepare(`SELECT card_id, tag_id FROM card_tags WHERE card_id IN (${pageRows.map(() => '?').join(', ')})`)
      .all(...pageRows.map((row) => row.id)) as Array<{ card_id: string; tag_id: string }>
    for (const row of tagRows) tagsByCard.set(row.card_id, [...(tagsByCard.get(row.card_id) || []), row.tag_id])
  }
  const last = pageRows[pageRows.length - 1]
  return {
    boardId: boardIdValue,
    cards: pageRows.map((row) => storedCardFromRow(row, tagsByCard.get(row.id) || [])) as NoteTaskGroupPage['cards'],
    total: Math.max(0, Number(total.count) || 0),
    nextCursor: hasMore && last ? { sort: last.sort, id: last.id } : null
  }
}

export function loadCardChildren(parentId: unknown, cursorValue: unknown, limitValue: unknown, queryValue?: unknown): BoardCardPage {
  if (typeof parentId !== 'string' || !parentId) throw new TypeError('Invalid parent card id')
  const candidate = cursorValue as Partial<BoardCardPageCursor> | null
  const cursor = candidate && typeof candidate.id === 'string' && Number.isFinite(candidate.sort)
    ? { id: candidate.id, sort: Number(candidate.sort) } : null
  if (cursorValue != null && !cursor) throw new TypeError('Invalid child card cursor')
  const limit = Math.min(100, Math.max(1, Math.floor(Number(limitValue) || 40)))
  const target = currentDatabase()
  const parent = target.prepare('SELECT board_id FROM cards WHERE id = ?').get(parentId) as { board_id: string } | undefined
  if (!parent) throw new TypeError('Invalid parent card id')
  const query = parseBoardCardPageQuery(queryValue)
  const qualification = cardPageQualification(query, 'child', 'b')
  const grandchildQualification = cardPageQualification(query, 'grandchild', 'b')
  const activePredicate = "child.deleted_at IS NULL AND child.lifecycle_status = 'normal' AND child.status <> 'deleted' AND child.note_archived_at IS NULL"
  const rows = target.prepare(`
    SELECT child.*,
      (SELECT COUNT(*) FROM cards grandchild WHERE grandchild.parent_id = child.id
        AND grandchild.deleted_at IS NULL AND grandchild.lifecycle_status = 'normal'
        AND grandchild.status <> 'deleted' AND grandchild.note_archived_at IS NULL
        ${grandchildQualification.sql}) AS direct_child_count
    FROM cards child JOIN boards b ON b.id = child.board_id
    WHERE child.parent_id = ? AND ${activePredicate}
      ${qualification.sql}
      ${cursor ? 'AND (child.sort > ? OR (child.sort = ? AND child.id > ?))' : ''}
    ORDER BY child.sort, child.id LIMIT ?
  `).all(...grandchildQualification.params, parentId, ...qualification.params, ...(cursor
    ? [cursor.sort, cursor.sort, cursor.id, limit + 1]
    : [limit + 1])) as unknown as Array<CardRow & { direct_child_count: number }>
  const hasMore = rows.length > limit
  const pageRows = rows.slice(0, limit)
  const total = target.prepare(`SELECT COUNT(*) AS count FROM cards child JOIN boards b ON b.id = child.board_id
    WHERE child.parent_id = ? AND ${activePredicate} ${qualification.sql}`)
    .get(parentId, ...qualification.params) as { count: number }
  const tagsByCard = new Map<string, string[]>()
  if (pageRows.length) {
    const tagRows = target.prepare(`SELECT card_id, tag_id FROM card_tags WHERE card_id IN (${pageRows.map(() => '?').join(', ')})`)
      .all(...pageRows.map((row) => row.id)) as Array<{ card_id: string; tag_id: string }>
    for (const row of tagRows) tagsByCard.set(row.card_id, [...(tagsByCard.get(row.card_id) || []), row.tag_id])
  }
  const last = pageRows[pageRows.length - 1]
  return {
    boardId: parent.board_id,
    cards: pageRows.map((row) => storedCardFromRow(row, tagsByCard.get(row.id) || [])) as BoardCardPage['cards'],
    rootCount: Math.max(0, Number(total.count) || 0),
    nextCursor: hasMore && last ? { sort: last.sort, id: last.id } : null
  }
}

export function loadCardHierarchySummary(cardId: unknown): CardHierarchySummary {
  if (typeof cardId !== 'string' || !cardId) throw new TypeError('Invalid card id')
  const target = currentDatabase()
  if (!target.prepare('SELECT 1 FROM cards WHERE id = ?').get(cardId)) throw new TypeError('Invalid card id')
  const row = target.prepare(`
    WITH RECURSIVE descendants(id, parent_id, status, path) AS (
      SELECT child.id, child.parent_id, child.status, ',' || child.id || ','
      FROM cards child
      WHERE child.parent_id = ? AND child.deleted_at IS NULL
        AND child.lifecycle_status = 'normal' AND child.status <> 'deleted' AND child.note_archived_at IS NULL
      UNION ALL
      SELECT child.id, child.parent_id, child.status, descendants.path || child.id || ','
      FROM cards child JOIN descendants ON child.parent_id = descendants.id
      WHERE child.deleted_at IS NULL AND child.lifecycle_status = 'normal'
        AND child.status <> 'deleted' AND child.note_archived_at IS NULL
        AND instr(descendants.path, ',' || child.id || ',') = 0
    )
    SELECT COUNT(*) AS descendant_count,
      COALESCE(SUM(CASE WHEN status <> 'done' THEN 1 ELSE 0 END), 0) AS unfinished_descendant_count,
      COALESCE(SUM(CASE WHEN parent_id = ? THEN 1 ELSE 0 END), 0) AS direct_child_count,
      COALESCE(SUM(CASE WHEN parent_id = ? AND status <> 'done' THEN 1 ELSE 0 END), 0) AS unfinished_direct_child_count
    FROM descendants
  `).get(cardId, cardId, cardId) as { descendant_count: number; unfinished_descendant_count: number; direct_child_count: number; unfinished_direct_child_count: number }
  return {
    directChildCount: Number(row.direct_child_count) || 0,
    unfinishedDirectChildCount: Number(row.unfinished_direct_child_count) || 0,
    descendantCount: Number(row.descendant_count) || 0,
    unfinishedDescendantCount: Number(row.unfinished_descendant_count) || 0
  }
}

export function loadCardExecutionContext(cardIdValue: unknown, includeHierarchy = true): CardExecutionContext | null {
  if (typeof cardIdValue !== 'string' || !cardIdValue) throw new TypeError('Invalid card id')
  const target = currentDatabase()
  const location = target.prepare('SELECT board_id FROM cards WHERE id = ?').get(cardIdValue) as { board_id: string } | undefined
  if (!location) return null
  const boardRow = target.prepare(`
    SELECT id, project_id, status, status_changed_at, title, title_auto_generated, color, sort, height, execution_mode,
      focus_minutes, pomodoro_count, filter_pending, filter_staged, filter_in_progress, filter_done, filter_abandoned, filter_deleted
    FROM boards WHERE id = ?
  `).get(location.board_id) as unknown as BoardRow | undefined
  if (!boardRow) return null
  const chainRows = target.prepare(`
    WITH RECURSIVE chain(id, parent_id, path) AS (
      SELECT id, parent_id, ',' || id || ',' FROM cards WHERE id = ?
      UNION ALL
      SELECT parent.id, parent.parent_id, chain.path || parent.id || ','
      FROM chain JOIN cards parent ON parent.id = chain.parent_id
      WHERE instr(chain.path, ',' || parent.id || ',') = 0
    )
    SELECT cards.* FROM chain JOIN cards ON cards.id = chain.id
  `).all(cardIdValue) as unknown as CardRow[]
  const rowsById = new Map(chainRows.map((row) => [row.id, row]))
  const blockerRows = new Map<string, CardRow>()
  const firstUnfinished = target.prepare(`
    SELECT * FROM cards
    WHERE board_id = ? AND parent_id IS ? AND deleted_at IS NULL
      AND card_type = 'task'
      AND lifecycle_status = 'normal' AND note_archived_at IS NULL
      AND status NOT IN ('staged', 'done', 'abandoned', 'deleted')
    ORDER BY CASE WHEN ? THEN COALESCE(due_at, '9999-12-31T23:59:59.999Z') ELSE '' END,
      sort, created_at, id LIMIT 1
  `)
  const compareOrder = (left: CardRow, right: CardRow, recurrenceOrder: boolean): number => {
    if (recurrenceOrder) {
      const leftDue = left.due_at || '9999-12-31T23:59:59.999Z'
      const rightDue = right.due_at || '9999-12-31T23:59:59.999Z'
      if (leftDue !== rightDue) return leftDue.localeCompare(rightDue)
    }
    return left.sort - right.sort || left.created_at.localeCompare(right.created_at) || left.id.localeCompare(right.id)
  }
  for (const row of chainRows) {
    const parent = row.parent_id ? rowsById.get(row.parent_id) : undefined
    const sequential = parent ? parent.child_mode === 'serial' : boardRow.execution_mode === 'serial'
    if (!sequential) continue
    const recurrenceOrder = Boolean(parent && (parent.repeat_enabled || row.repeat_instance))
    const preceding = firstUnfinished.get(row.board_id, row.parent_id, recurrenceOrder ? 1 : 0) as unknown as CardRow | undefined
    if (preceding && preceding.id !== row.id && compareOrder(preceding, row, recurrenceOrder) < 0) blockerRows.set(preceding.id, preceding)
  }
  const cardRows = [...chainRows, ...blockerRows.values()]
  const tagIdsByCard = new Map<string, string[]>()
  if (cardRows.length) {
    const tagRows = target.prepare(`SELECT card_id, tag_id FROM card_tags WHERE card_id IN (${cardRows.map(() => '?').join(', ')})`)
      .all(...cardRows.map((row) => row.id)) as Array<{ card_id: string; tag_id: string }>
    for (const tag of tagRows) tagIdsByCard.set(tag.card_id, [...(tagIdsByCard.get(tag.card_id) || []), tag.tag_id])
  }
  const hierarchy = includeHierarchy
    ? loadCardHierarchySummary(cardIdValue)
    : { directChildCount: 0, unfinishedDirectChildCount: 0, descendantCount: 0, unfinishedDescendantCount: 0 }
  const manualRow = includeHierarchy ? target.prepare(`
      SELECT 1 FROM cards WHERE parent_id = ? AND deleted_at IS NULL
        AND lifecycle_status = 'normal' AND note_archived_at IS NULL AND status <> 'deleted'
        AND repeat_instance = 0 LIMIT 1
    `).get(cardIdValue) : undefined
  const dependencyRows = target.prepare(`
    SELECT prerequisite.id, prerequisite.title, prerequisite.title_auto_generated,
      prerequisite.repeat_instance, prerequisite.generated_by_rule_id,
      prerequisite.trigger_at, prerequisite.repeat_cycle_unit
    FROM card_dependencies dependency JOIN cards prerequisite ON prerequisite.id = dependency.prerequisite_card_id
    WHERE dependency.card_id = ? AND prerequisite.card_type = 'task'
      AND prerequisite.lifecycle_status = 'normal' AND prerequisite.deleted_at IS NULL
      AND prerequisite.note_archived_at IS NULL AND prerequisite.status NOT IN ('done', 'deleted')
    ORDER BY prerequisite.updated_at, prerequisite.id
  `).all(cardIdValue) as Array<{ id: string; title: string; title_auto_generated: number; repeat_instance: number; generated_by_rule_id: string | null; trigger_at: string | null; repeat_cycle_unit: import('../../shared/types').RepeatUnit | null }>
  return {
    board: {
      id: boardRow.id, projectId: boardRow.project_id,
      status: boardRow.status === 'archived' || boardRow.status === 'deleted' ? boardRow.status : 'active',
      statusChangedAt: boardRow.status_changed_at || null, title: boardRow.title,
      titleAutoGenerated: Boolean(boardRow.title_auto_generated), color: boardRow.color, sort: boardRow.sort,
      height: boardRow.height, executionMode: boardRow.execution_mode === 'serial' ? 'serial' : 'parallel',
      focusMinutes: Number(boardRow.focus_minutes) || 0, pomodoroCount: Number(boardRow.pomodoro_count) || 0,
      filter: { waiting: Boolean(boardRow.filter_pending), staged: Boolean(boardRow.filter_staged), in_progress: Boolean(boardRow.filter_in_progress), done: Boolean(boardRow.filter_done), abandoned: Boolean(boardRow.filter_abandoned), deleted: Boolean(boardRow.filter_deleted) },
      cards: cardRows.map((row) => storedCardFromRow(row, tagIdsByCard.get(row.id) || [])) as CardExecutionContext['board']['cards']
    },
    hierarchy,
    hasManualChildren: Boolean(manualRow),
    unfinishedDependencies: dependencyRows.map((row) => ({
      id: row.id, title: row.title, titleAutoGenerated: Boolean(row.title_auto_generated),
      repeatInstance: Boolean(row.repeat_instance), generatedByRuleId: row.generated_by_rule_id || null,
      triggerAt: row.trigger_at || null, repeatCycleUnit: row.repeat_cycle_unit || null
    }))
  }
}

export function loadCardExecutionContexts(cardIdsValue: unknown): Record<string, CardExecutionContext> {
  if (!Array.isArray(cardIdsValue) || !cardIdsValue.every((id) => typeof id === 'string' && id)) throw new TypeError('Invalid card ids')
  const result: Record<string, CardExecutionContext> = {}
  const ids = [...new Set(cardIdsValue)].slice(0, 120)
  if (!ids.length) return result
  const placeholders = ids.map(() => '?').join(', ')
  const candidateRows = currentDatabase().prepare(`
    SELECT card.id FROM cards card JOIN boards board ON board.id = card.board_id
    WHERE card.id IN (${placeholders}) AND (
      card.parent_id IS NOT NULL OR card.available_at IS NOT NULL OR board.execution_mode = 'serial'
      OR EXISTS (SELECT 1 FROM card_dependencies dependency JOIN cards prerequisite ON prerequisite.id = dependency.prerequisite_card_id
        WHERE dependency.card_id = card.id AND prerequisite.card_type = 'task'
          AND prerequisite.lifecycle_status = 'normal' AND prerequisite.deleted_at IS NULL
          AND prerequisite.note_archived_at IS NULL AND prerequisite.status NOT IN ('done', 'deleted'))
    )
  `).all(...ids) as Array<{ id: string }>
  for (const { id } of candidateRows) {
    // Paged-list classification needs blockers only. Avoid recursive
    // descendant summaries for every row; menus/details request those on demand.
    const context = loadCardExecutionContext(id, false)
    if (context) result[id] = context
  }
  return result
}

export function loadCardEntities(cardIdsValue: unknown): BoardCardPage['cards'] {
  if (!Array.isArray(cardIdsValue) || !cardIdsValue.every((id) => typeof id === 'string' && id)) throw new TypeError('Invalid card ids')
  const ids = [...new Set(cardIdsValue)].slice(0, 500)
  if (!ids.length) return []
  const placeholders = ids.map(() => '?').join(', ')
  const rows = currentDatabase().prepare(`
    SELECT card.*,
      (SELECT COUNT(*) FROM cards child WHERE child.parent_id = card.id
        AND child.deleted_at IS NULL AND child.lifecycle_status = 'normal'
        AND child.status <> 'deleted' AND child.note_archived_at IS NULL) AS direct_child_count
    FROM cards card WHERE card.id IN (${placeholders})
  `).all(...ids) as unknown as Array<CardRow & { direct_child_count: number }>
  const tagsByCard = new Map<string, string[]>()
  if (rows.length) {
    const tagRows = currentDatabase().prepare(`SELECT card_id, tag_id FROM card_tags WHERE card_id IN (${rows.map(() => '?').join(', ')})`)
      .all(...rows.map((row) => row.id)) as Array<{ card_id: string; tag_id: string }>
    for (const row of tagRows) tagsByCard.set(row.card_id, [...(tagsByCard.get(row.card_id) || []), row.tag_id])
  }
  return rows.map((row) => storedCardFromRow(row, tagsByCard.get(row.id) || [])) as BoardCardPage['cards']
}

export function loadCardHierarchyStatistics(cardIdsValue: unknown, nowValue: unknown): Record<string, CardHierarchyStatistics> {
  if (!Array.isArray(cardIdsValue) || !cardIdsValue.every((id) => typeof id === 'string' && id)) throw new TypeError('Invalid card ids')
  if (typeof nowValue !== 'string' || !Number.isFinite(new Date(nowValue).getTime())) throw new TypeError('Invalid hierarchy statistics time')
  const cardIds = [...new Set(cardIdsValue)].slice(0, 500)
  if (!cardIds.length) return {}
  const placeholders = cardIds.map(() => '?').join(', ')
  const rows = currentDatabase().prepare(`
    WITH RECURSIVE descendants(root_id, id, parent_id, status, due_at, path) AS (
      SELECT parent.id, child.id, child.parent_id, child.status, child.due_at, ',' || parent.id || ',' || child.id || ','
      FROM cards parent JOIN cards child ON child.parent_id = parent.id
      WHERE parent.id IN (${placeholders}) AND child.deleted_at IS NULL
        AND child.lifecycle_status = 'normal' AND child.status <> 'deleted' AND child.note_archived_at IS NULL
      UNION ALL
      SELECT descendants.root_id, child.id, child.parent_id, child.status, child.due_at, descendants.path || child.id || ','
      FROM descendants JOIN cards child ON child.parent_id = descendants.id
      WHERE child.deleted_at IS NULL AND child.lifecycle_status = 'normal'
        AND child.status <> 'deleted' AND child.note_archived_at IS NULL
        AND instr(descendants.path, ',' || child.id || ',') = 0
    )
    SELECT root_id,
      COALESCE(SUM(CASE WHEN parent_id = root_id THEN 1 ELSE 0 END), 0) AS direct_child_count,
      COUNT(*) AS descendant_count,
      COALESCE(SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END), 0) AS completed_count,
      COALESCE(SUM(CASE WHEN status NOT IN ('done', 'abandoned', 'deleted') AND due_at IS NOT NULL AND due_at < ? THEN 1 ELSE 0 END), 0) AS overdue_count
    FROM descendants GROUP BY root_id
  `).all(...cardIds, nowValue) as Array<{ root_id: string; direct_child_count: number; descendant_count: number; completed_count: number; overdue_count: number }>
  const result: Record<string, CardHierarchyStatistics> = Object.fromEntries(cardIds.map((id) => [id, {
    directChildCount: 0, descendantCount: 0, completedDescendantCount: 0, overdueDescendantCount: 0
  }]))
  for (const row of rows) result[row.root_id] = {
    directChildCount: Math.max(0, Number(row.direct_child_count) || 0),
    descendantCount: Math.max(0, Number(row.descendant_count) || 0),
    completedDescendantCount: Math.max(0, Number(row.completed_count) || 0),
    overdueDescendantCount: Math.max(0, Number(row.overdue_count) || 0)
  }
  return result
}

export function loadBoardStatistics(boardIdsValue: unknown): Record<string, BoardStatistics> {
  if (!Array.isArray(boardIdsValue) || !boardIdsValue.every((id) => typeof id === 'string' && id)) throw new TypeError('Invalid kanban ids')
  const boardIds = [...new Set(boardIdsValue)].slice(0, 500)
  if (!boardIds.length) return {}
  const placeholders = boardIds.map(() => '?').join(', ')
  const rows = currentDatabase().prepare(`
    SELECT b.id AS board_id, COALESCE(m.active_card_count, 0) AS card_count,
      COALESCE(SUM(CASE WHEN c.deleted_at IS NULL AND c.lifecycle_status = 'normal' AND c.status <> 'deleted'
        AND c.note_archived_at IS NULL AND (c.card_type = 'note' OR c.kind = 'note') THEN 1 ELSE 0 END), 0) AS note_card_count,
      COALESCE(SUM(CASE WHEN c.deleted_at IS NULL AND c.lifecycle_status = 'normal' AND c.status <> 'deleted'
        AND c.note_archived_at IS NULL THEN c.focus_minutes ELSE 0 END), 0) AS focus_minutes,
      COALESCE(SUM(CASE WHEN c.deleted_at IS NULL AND c.lifecycle_status = 'normal' AND c.status <> 'deleted'
        AND c.note_archived_at IS NULL THEN CASE WHEN c.pomodoro_count > 0 THEN c.pomodoro_count ELSE c.focus_minutes / 50.0 END ELSE 0 END), 0) AS pomodoro_count
    FROM boards b LEFT JOIN board_card_metrics m ON m.board_id = b.id LEFT JOIN cards c ON c.board_id = b.id
    WHERE b.id IN (${placeholders}) GROUP BY b.id
  `).all(...boardIds) as Array<{ board_id: string; card_count: number; note_card_count: number; focus_minutes: number; pomodoro_count: number }>
  return Object.fromEntries(rows.map((row) => [row.board_id, {
    cardCount: Math.max(0, Number(row.card_count) || 0),
    noteCardCount: Math.max(0, Number(row.note_card_count) || 0),
    cardFocusMinutes: Math.max(0, Number(row.focus_minutes) || 0),
    cardPomodoroCount: Math.max(0, Number(row.pomodoro_count) || 0)
  }]))
}

export function loadCardContext(cardId: unknown): CardLoadContext | null {
  if (typeof cardId !== 'string' || !cardId) throw new TypeError('Invalid card id')
  const target = currentDatabase()
  const location = target.prepare('SELECT board_id FROM cards WHERE id = ?').get(cardId) as { board_id: string } | undefined
  if (!location) return null
  const row = target.prepare(`
    SELECT id, project_id, status, status_changed_at, title, title_auto_generated, color, sort, height, execution_mode,
      focus_minutes, pomodoro_count, filter_pending, filter_staged, filter_in_progress, filter_done, filter_abandoned, filter_deleted
    FROM boards WHERE id = ?
  `).get(location.board_id) as unknown as BoardRow | undefined
  if (!row) return null
  const cardRows = target.prepare(`
    WITH RECURSIVE
      ancestors(id, parent_id, path) AS (
        SELECT id, parent_id, ',' || id || ',' FROM cards WHERE id = ?
        UNION ALL
        SELECT parent.id, parent.parent_id, ancestors.path || parent.id || ','
        FROM cards parent JOIN ancestors ON parent.id = ancestors.parent_id
        WHERE instr(ancestors.path, ',' || parent.id || ',') = 0
      ),
      target_root AS (
        SELECT card.id, card.sort FROM ancestors JOIN cards card ON card.id = ancestors.id
        WHERE card.parent_id IS NULL ORDER BY card.sort, card.id LIMIT 1
      ),
      preceding_roots AS (
        SELECT card.id FROM cards card, target_root root
        WHERE card.board_id = ? AND card.parent_id IS NULL
          AND (card.sort < root.sort OR (card.sort = root.sort AND card.id < root.id))
        ORDER BY card.sort DESC, card.id DESC LIMIT 20
      ),
      following_roots AS (
        SELECT card.id FROM cards card, target_root root
        WHERE card.board_id = ? AND card.parent_id IS NULL
          AND (card.sort > root.sort OR (card.sort = root.sort AND card.id > root.id))
        ORDER BY card.sort, card.id LIMIT 20
      ),
      window_roots(id) AS (
        SELECT id FROM target_root UNION SELECT id FROM preceding_roots UNION SELECT id FROM following_roots
      ),
      descendants(id, path) AS (
        SELECT id, ',' || id || ',' FROM window_roots
        UNION ALL
        SELECT child.id, descendants.path || child.id || ','
        FROM cards child JOIN descendants ON child.parent_id = descendants.id
        WHERE instr(descendants.path, ',' || child.id || ',') = 0
      ), branch AS (SELECT id FROM ancestors UNION SELECT id FROM descendants)
    SELECT cards.* FROM branch JOIN cards ON cards.id = branch.id ORDER BY cards.sort, cards.id
  `).all(cardId, location.board_id, location.board_id) as unknown as CardRow[]
  const tagIdsByCard = new Map<string, string[]>()
  if (cardRows.length) {
    const tagRows = target.prepare(`SELECT card_id, tag_id FROM card_tags WHERE card_id IN (${cardRows.map(() => '?').join(', ')})`)
      .all(...cardRows.map((card) => card.id)) as Array<{ card_id: string; tag_id: string }>
    for (const tag of tagRows) tagIdsByCard.set(tag.card_id, [...(tagIdsByCard.get(tag.card_id) || []), tag.tag_id])
  }
  return { board: {
    id: row.id, projectId: row.project_id, status: row.status === 'archived' || row.status === 'deleted' ? row.status : 'active',
    statusChangedAt: row.status_changed_at || null, title: row.title, titleAutoGenerated: Boolean(row.title_auto_generated),
    color: row.color, sort: row.sort, height: row.height, executionMode: row.execution_mode === 'serial' ? 'serial' : 'parallel',
    focusMinutes: Number(row.focus_minutes) || 0, pomodoroCount: Number(row.pomodoro_count) || 0,
    filter: { waiting: Boolean(row.filter_pending), staged: Boolean(row.filter_staged), in_progress: Boolean(row.filter_in_progress),
      done: Boolean(row.filter_done), abandoned: Boolean(row.filter_abandoned), deleted: Boolean(row.filter_deleted) },
    cards: cardRows.map((card) => storedCardFromRow(card, tagIdsByCard.get(card.id) || [])) as CardLoadContext['board']['cards']
  } }
}

/** Discover due recurrence work in SQLite instead of scanning React state. */
export function loadDueRecurrenceContexts(atValue: unknown): CardLoadContext[] {
  if (typeof atValue !== 'string' || !Number.isFinite(new Date(atValue).getTime())) {
    throw new TypeError('Invalid recurrence check time')
  }
  const rows = currentDatabase().prepare(`
    WITH RECURSIVE rule_ancestors(rule_id, id, parent_id, path) AS (
      SELECT id, id, parent_id, ',' || id || ',' FROM cards WHERE repeat_enabled = 1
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
        OR rule.repeat_auto_abandon_enabled = 1
        OR (SELECT COUNT(*) FROM cards child
            WHERE COALESCE(child.generated_by_rule_id,
              CASE WHEN child.repeat_instance = 1 THEN child.parent_id END) = rule.id
              AND child.deleted_at IS NULL
              AND child.lifecycle_status = 'normal'
              AND child.status NOT IN ('done', 'staged', 'abandoned', 'deleted')) < 2
        OR NOT EXISTS (
          SELECT 1 FROM cards future
          WHERE COALESCE(future.generated_by_rule_id,
            CASE WHEN future.repeat_instance = 1 THEN future.parent_id END) = rule.id
            AND future.deleted_at IS NULL
            AND future.lifecycle_status = 'normal'
            AND future.status NOT IN ('done', 'staged', 'abandoned', 'deleted')
            AND COALESCE(future.trigger_at, future.due_at) > ?
        )
      )
    ORDER BY rule.repeat_start, rule.id
    LIMIT 100
  `).all(atValue) as Array<{ id: string }>
  const target = currentDatabase()
  return rows.flatMap(({ id }) => {
    const boardRow = target.prepare(`
      SELECT board.id, board.project_id, board.status, board.status_changed_at, board.title,
        board.title_auto_generated, board.color, board.sort, board.height, board.execution_mode,
        board.focus_minutes, board.pomodoro_count, board.filter_pending, board.filter_staged,
        board.filter_in_progress, board.filter_done, board.filter_abandoned, board.filter_deleted
      FROM cards rule JOIN boards board ON board.id = rule.board_id WHERE rule.id = ?
    `).get(id) as unknown as BoardRow | undefined
    if (!boardRow) return []
    const cardRows = target.prepare(`
      WITH RECURSIVE
        ancestors(id, parent_id, path) AS (
          SELECT id, parent_id, ',' || id || ',' FROM cards WHERE id = ?
          UNION ALL
          SELECT parent.id, parent.parent_id, ancestors.path || parent.id || ','
          FROM cards parent JOIN ancestors ON parent.id = ancestors.parent_id
          WHERE instr(ancestors.path, ',' || parent.id || ',') = 0
        ),
        descendants(id, path) AS (
          SELECT id, ',' || id || ',' FROM cards WHERE id = ?
          UNION ALL
          SELECT child.id, descendants.path || child.id || ','
          FROM cards child JOIN descendants ON child.parent_id = descendants.id
          WHERE instr(descendants.path, ',' || child.id || ',') = 0
        ), branch AS (SELECT id FROM ancestors UNION SELECT id FROM descendants)
      SELECT cards.* FROM branch JOIN cards ON cards.id = branch.id ORDER BY cards.sort, cards.id
    `).all(id, id) as unknown as CardRow[]
    const tagIdsByCard = new Map<string, string[]>()
    if (cardRows.length) {
      const tagRows = target.prepare(`SELECT card_id, tag_id FROM card_tags WHERE card_id IN (${cardRows.map(() => '?').join(', ')})`)
        .all(...cardRows.map((card) => card.id)) as Array<{ card_id: string; tag_id: string }>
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

function searchLifecycle(value: unknown): value is SearchFilterSettings['lifecycles'][number] {
  return value === 'active' || value === 'archived' || value === 'deleted'
}

/**
 * Query search results directly from SQLite. Search must not hydrate projects
 * or copy Markdown for unrelated cards into React merely to build an index.
 */
export function searchWorkspace(queryValue: unknown, filtersValue: unknown, cursorValue: unknown, limitValue: unknown): SearchPage {
  if (typeof queryValue !== 'string') throw new TypeError('Invalid search query')
  const candidate = filtersValue as Partial<SearchFilterSettings> | null
  if (!candidate || typeof candidate !== 'object') throw new TypeError('Invalid search filters')
  const resultTypes = new Set((Array.isArray(candidate.resultTypes) ? candidate.resultTypes : [])
    .filter((value): value is SearchFilterSettings['resultTypes'][number] => value === 'project' || value === 'board' || value === 'card'))
  const lifecycles = (Array.isArray(candidate.lifecycles) ? candidate.lifecycles : []).filter(searchLifecycle)
  const statuses = (Array.isArray(candidate.cardStatuses) ? candidate.cardStatuses : [])
    .filter((value): value is SearchFilterSettings['cardStatuses'][number] =>
      value === 'waiting' || value === 'in_progress' || value === 'staged' || value === 'done' || value === 'abandoned')
  const projectId = typeof candidate.projectId === 'string' && candidate.projectId ? candidate.projectId : null
  const projectIds = projectId ? [projectId] : Array.isArray(candidate.projectIds)
    ? [...new Set(candidate.projectIds.filter((id): id is string => typeof id === 'string' && Boolean(id)))].slice(0, 1_000)
    : []
  const projectPredicate = projectIds.length ? `IN (${projectIds.map(() => '?').join(', ')})` : null
  const flaggedOnly = candidate.flaggedOnly === true
  const mergeRepeats = candidate.mergeRepeats === true
  const rawCursor = cursorValue && typeof cursorValue === 'object' && !Array.isArray(cursorValue)
    ? cursorValue as Partial<SearchPageCursor>
    : null
  const parseCursor = (value: unknown): GlobalCardPageCursor | null => {
    if (value == null) return null
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid search cursor')
    const candidateCursor = value as Partial<GlobalCardPageCursor>
    if (typeof candidateCursor.time !== 'string' || typeof candidateCursor.id !== 'string') throw new TypeError('Invalid search cursor')
    return { time: candidateCursor.time, id: candidateCursor.id }
  }
  const cursor: SearchPageCursor = {
    project: parseCursor(rawCursor?.project),
    board: parseCursor(rawCursor?.board),
    card: parseCursor(rawCursor?.card)
  }
  const limit = Math.min(2_000, Math.max(1, Math.floor(Number(limitValue) || 150)))
  const needle = queryValue.trim()
  const like = `%${needle.replace(/[\\%_]/g, '\\$&')}%`
  const useCardFts = needle.length >= 3
  const cardFtsQuery = `"${needle.replace(/"/g, '""')}"`
  const target = currentDatabase()
  const results: SearchResult[] = []
  let total = 0
  const typeEnabled = (type: SearchFilterSettings['resultTypes'][number]): boolean => !resultTypes.size || resultTypes.has(type)
  const hasMoreByType = new Map<SearchResultType, boolean>()
  const addRows = (type: SearchResultType, rows: Array<SearchResult & { total_count: number }>): void => {
    if (rows.length) total += Number(rows[0].total_count) || 0
    const hasMore = rows.length > limit
    const pageRows = rows.slice(0, limit)
    hasMoreByType.set(type, hasMore)
    results.push(...pageRows.map(({ total_count: _totalCount, ...row }) => ({
      ...row,
      titleAutoGenerated: Boolean(row.titleAutoGenerated),
      navigable: Boolean(row.navigable)
    })))
  }
  const lifecycleFilter = lifecycles.length ? `AND lifecycle IN (${lifecycles.map(() => '?').join(', ')})` : ''
  const textFilter = needle ? "AND title LIKE ? ESCAPE '\\'" : ''
  const cursorPredicate = (value: GlobalCardPageCursor | null, timeColumn: string): string => value
    ? `AND (${timeColumn} < ? OR (${timeColumn} = ? AND id > ?))`
    : ''
  const cursorParams = (value: GlobalCardPageCursor | null): string[] => value ? [value.time, value.time, value.id] : []

  if (typeEnabled('project') && !flaggedOnly) {
    addRows('project', target.prepare(`
      WITH eligible AS (
        SELECT id, 'project' AS type, title, title_auto_generated AS titleAutoGenerated, '' AS content, lifecycle, id AS projectId,
          NULL AS boardId, NULL AS cardStatus, NULL AS cardKind, updated_at AS updatedAt,
          lifecycle = 'active' AS navigable, COUNT(*) OVER() AS total_count
        FROM (
        SELECT id, title, title_auto_generated, updated_at,
          CASE WHEN deleted_at IS NOT NULL THEN 'deleted' WHEN archived_at IS NOT NULL THEN 'archived' ELSE 'active' END AS lifecycle
        FROM projects
        )
        WHERE 1=1 ${textFilter} ${lifecycleFilter} ${projectPredicate ? `AND id ${projectPredicate}` : ''}
      )
      SELECT * FROM eligible WHERE 1=1 ${cursorPredicate(cursor.project, 'updatedAt')}
      ORDER BY updatedAt DESC, id LIMIT ?
    `).all(...(needle ? [like] : []), ...lifecycles, ...projectIds,
      ...cursorParams(cursor.project), limit + 1) as unknown as Array<SearchResult & { total_count: number }>)
  }

  if (typeEnabled('board') && !flaggedOnly) {
    addRows('board', target.prepare(`
      WITH eligible AS (
        SELECT id, 'board' AS type, title, titleAutoGenerated, '' AS content, lifecycle, projectId,
          id AS boardId, NULL AS cardStatus, NULL AS cardKind, updatedAt,
          lifecycle = 'active' AS navigable, COUNT(*) OVER() AS total_count
        FROM (
        SELECT b.id, b.title, b.title_auto_generated AS titleAutoGenerated, b.project_id AS projectId, b.updated_at AS updatedAt,
          CASE WHEN p.deleted_at IS NOT NULL OR b.status = 'deleted' OR b.deleted_at IS NOT NULL THEN 'deleted'
            WHEN p.archived_at IS NOT NULL OR b.status = 'archived' THEN 'archived' ELSE 'active' END AS lifecycle
        FROM boards b LEFT JOIN projects p ON p.id = b.project_id
        WHERE b.id <> ?
        )
        WHERE 1=1 ${textFilter} ${lifecycleFilter} ${projectPredicate ? `AND projectId ${projectPredicate}` : ''}
      )
      SELECT * FROM eligible WHERE 1=1 ${cursorPredicate(cursor.board, 'updatedAt')}
      ORDER BY updatedAt DESC, id LIMIT ?
    `).all(INBOX_BOARD_ID, ...(needle ? [like] : []), ...lifecycles, ...projectIds,
      ...cursorParams(cursor.board), limit + 1) as unknown as Array<SearchResult & { total_count: number }>)
  }

  if (typeEnabled('card')) {
    const statusFilter = statuses.length ? `AND cardStatus IN (${statuses.map(() => '?').join(', ')})` : "AND (cardKind = 'note' OR cardStatus <> 'abandoned')"
    const noteStatusFilter = statuses.length ? "AND cardKind <> 'note'" : ''
    const cardCandidateTextFilter = useCardFts
      ? 'AND c.rowid IN (SELECT rowid FROM cards_fts WHERE cards_fts MATCH ?)'
      : needle ? "AND (c.title LIKE ? ESCAPE '\\' OR c.content LIKE ? ESCAPE '\\')" : ''
    const cardTextParams = useCardFts ? [cardFtsQuery] : needle ? [like, like] : []
    addRows('card', target.prepare(`
      WITH RECURSIVE ancestry(card_id, id, parent_id, lifecycle_status, status, note_archived_at, deleted_at, available_at, path) AS (
        SELECT c.id, p.id, p.parent_id, p.lifecycle_status, p.status, p.note_archived_at, p.deleted_at, p.available_at, ',' || p.id || ','
        FROM cards c JOIN cards p ON p.id = c.parent_id
        WHERE 1=1 ${cardCandidateTextFilter}
        UNION ALL
        SELECT ancestry.card_id, p.id, p.parent_id, p.lifecycle_status, p.status, p.note_archived_at, p.deleted_at, p.available_at,
          ancestry.path || p.id || ','
        FROM ancestry JOIN cards p ON p.id = ancestry.parent_id
        WHERE instr(ancestry.path, ',' || p.id || ',') = 0
      ), ancestor_flags AS (
        SELECT card_id,
          MAX(lifecycle_status = 'deleted' OR status = 'deleted' OR deleted_at IS NOT NULL) AS has_deleted,
          MAX(lifecycle_status = 'archived' OR note_archived_at IS NOT NULL) AS has_archived,
          MAX(status <> 'in_progress' OR (available_at IS NOT NULL AND available_at > strftime('%Y-%m-%dT%H:%M', 'now', 'localtime'))) AS has_blocker
        FROM ancestry GROUP BY card_id
      ), candidates AS (
        SELECT c.id, c.title, c.title_auto_generated AS titleAutoGenerated, c.content, b.project_id AS projectId, c.board_id AS boardId,
          CASE WHEN c.kind = 'note' THEN 'note' ELSE 'task' END AS cardKind,
          c.source_note_block_id AS sourceNoteBlockId, c.source_note_missing AS sourceNoteMissing,
          (SELECT note.title FROM cards note WHERE note.id = c.source_note_id) AS sourceNoteTitle,
          (SELECT block.text_preview FROM note_blocks block WHERE block.block_id = c.source_note_block_id) AS sourceNotePreview,
          CASE WHEN c.status <> 'in_progress' THEN c.status
            WHEN c.available_at IS NOT NULL AND c.available_at > strftime('%Y-%m-%dT%H:%M', 'now', 'localtime') THEN 'waiting'
            WHEN COALESCE(af.has_blocker, 0) = 1 THEN 'waiting'
            WHEN EXISTS (SELECT 1 FROM card_dependencies d JOIN cards prerequisite ON prerequisite.id = d.prerequisite_card_id
              WHERE d.card_id = c.id AND prerequisite.status <> 'done') THEN 'waiting'
            ELSE 'in_progress' END AS cardStatus,
          CASE WHEN p.deleted_at IS NOT NULL OR b.status = 'deleted' OR b.deleted_at IS NOT NULL
              OR c.lifecycle_status = 'deleted' OR c.status = 'deleted' OR c.deleted_at IS NOT NULL OR COALESCE(af.has_deleted, 0) = 1 THEN 'deleted'
            WHEN p.archived_at IS NOT NULL OR b.status = 'archived' OR c.lifecycle_status = 'archived'
              OR c.note_archived_at IS NOT NULL OR COALESCE(af.has_archived, 0) = 1 THEN 'archived' ELSE 'active' END AS lifecycle,
          c.updated_at AS updatedAt,
          ROW_NUMBER() OVER (PARTITION BY CASE WHEN c.repeat_instance = 1
            THEN COALESCE(c.generated_by_rule_id, c.parent_id, c.id) ELSE c.id END ORDER BY c.updated_at DESC, c.id) AS repeat_rank
        FROM cards c JOIN boards b ON b.id = c.board_id LEFT JOIN projects p ON p.id = b.project_id
        LEFT JOIN ancestor_flags af ON af.card_id = c.id
        WHERE 1=1 ${cardCandidateTextFilter}
      )
      , eligible AS (
        SELECT id, 'card' AS type, title, titleAutoGenerated, content, lifecycle, projectId, boardId, cardStatus, cardKind,
          sourceNoteBlockId, sourceNoteMissing, sourceNoteTitle, sourceNotePreview, updatedAt,
          lifecycle = 'active' AS navigable, COUNT(*) OVER() AS total_count
        FROM candidates WHERE 1=1 ${lifecycleFilter}
          ${projectPredicate ? `AND projectId ${projectPredicate}` : ''} ${flaggedOnly ? 'AND id IN (SELECT id FROM cards WHERE flagged = 1)' : ''}
          ${noteStatusFilter} ${statusFilter} ${mergeRepeats ? 'AND repeat_rank = 1' : ''}
      )
      SELECT * FROM eligible WHERE 1=1 ${cursorPredicate(cursor.card, 'updatedAt')}
      ORDER BY updatedAt DESC, id LIMIT ?
    `).all(...cardTextParams, ...cardTextParams, ...lifecycles, ...projectIds, ...statuses,
      ...cursorParams(cursor.card), limit + 1) as unknown as Array<SearchResult & { total_count: number }>)
  }
  results.sort((left, right) => (right.updatedAt || '').localeCompare(left.updatedAt || '')
    || left.type.localeCompare(right.type) || left.id.localeCompare(right.id))
  const pageResults = results.slice(0, limit)
  const nextCursor: SearchPageCursor = { ...cursor }
  for (const result of pageResults) {
    nextCursor[result.type] = { time: result.updatedAt || '', id: result.id }
  }
  const hasMore = results.length > limit || [...hasMoreByType.values()].some(Boolean)
  return { results: pageResults, total, nextCursor: hasMore ? nextCursor : null }
}

export function loadDataManagementPage(lifecycleValue: unknown, limitValue: unknown, locateValue: unknown): DataManagementPage {
  if (lifecycleValue !== 'archived' && lifecycleValue !== 'deleted') throw new TypeError('Invalid data lifecycle')
  const limit = Math.min(2_000, Math.max(1, Math.floor(Number(limitValue) || 120)))
  const locateCandidate = locateValue as { type?: unknown; id?: unknown } | null
  const locate = locateCandidate && (locateCandidate.type === 'project' || locateCandidate.type === 'board' || locateCandidate.type === 'card' || locateCandidate.type === 'tag')
    && typeof locateCandidate.id === 'string' && locateCandidate.id
    ? { type: locateCandidate.type as DataManagementRecord['type'], id: locateCandidate.id } : null
  const target = currentDatabase()
  type Row = DataManagementRecord & { total_count: number }
  const run = (type: DataManagementRecord['type'], exactId?: string): Row[] => {
    const exact = exactId ? 'AND entity_id = ?' : ''
    const params = exactId ? [exactId, 1] : [limit]
    if (type === 'project') return target.prepare(`
      SELECT entity_id AS id, 'project' AS type, title, title_auto_generated AS titleAutoGenerated,
        ? AS lifecycle, changed_at AS changedAt, entity_id AS projectId, title AS projectName,
        title_auto_generated AS projectNameAutoGenerated, ? AS projectLifecycle,
        NULL AS boardId, '' AS boardName, 0 AS boardNameAutoGenerated, 'active' AS boardLifecycle,
        '' AS parentTitle, 0 AS parentDeleted, COUNT(*) OVER() AS total_count
      FROM (SELECT id AS entity_id, title, title_auto_generated,
        COALESCE(${lifecycleValue === 'archived' ? 'archived_at' : 'deleted_at'}, updated_at, created_at) AS changed_at
        FROM projects WHERE ${lifecycleValue === 'archived' ? 'archived_at IS NOT NULL' : 'deleted_at IS NOT NULL'})
      WHERE 1=1 ${exact} ORDER BY changed_at DESC, entity_id LIMIT ?
    `).all(lifecycleValue, lifecycleValue, ...params) as unknown as Row[]
    if (type === 'board') return target.prepare(`
      SELECT entity_id AS id, 'board' AS type, title, titleAutoGenerated, ? AS lifecycle, changedAt,
        projectId, projectName, projectNameAutoGenerated, projectLifecycle,
        entity_id AS boardId, title AS boardName, titleAutoGenerated AS boardNameAutoGenerated, ? AS boardLifecycle,
        '' AS parentTitle, 0 AS parentDeleted, COUNT(*) OVER() AS total_count
      FROM (SELECT b.id AS entity_id, b.title, b.title_auto_generated AS titleAutoGenerated,
        COALESCE(${lifecycleValue === 'deleted' ? 'b.deleted_at,' : ''} b.status_changed_at, b.updated_at, b.created_at) AS changedAt,
        b.project_id AS projectId, COALESCE(p.title, '') AS projectName,
        COALESCE(p.title_auto_generated, 0) AS projectNameAutoGenerated,
        CASE WHEN p.deleted_at IS NOT NULL THEN 'deleted' WHEN p.archived_at IS NOT NULL THEN 'archived' ELSE 'active' END AS projectLifecycle
        FROM boards b LEFT JOIN projects p ON p.id = b.project_id WHERE b.status = ? AND b.id <> ?)
      WHERE 1=1 ${exact} ORDER BY changedAt DESC, entity_id LIMIT ?
    `).all(lifecycleValue, lifecycleValue, lifecycleValue, INBOX_BOARD_ID, ...params) as unknown as Row[]
    if (type === 'card') return target.prepare(`
      WITH RECURSIVE source AS (
        SELECT c.id AS entity_id, c.parent_id AS parentId, c.title, c.title_auto_generated AS titleAutoGenerated,
          COALESCE(${lifecycleValue === 'archived' ? 'c.note_archived_at, c.status_changed_at' : 'c.deleted_at, c.status_changed_at'}, c.updated_at, c.created_at) AS changedAt,
          b.project_id AS projectId,
          COALESCE(p.title, '') AS projectName, COALESCE(p.title_auto_generated, 0) AS projectNameAutoGenerated,
          CASE WHEN p.deleted_at IS NOT NULL THEN 'deleted' WHEN p.archived_at IS NOT NULL THEN 'archived' ELSE 'active' END AS projectLifecycle,
          b.id AS boardId, b.title AS boardName, b.title_auto_generated AS boardNameAutoGenerated,
          CASE WHEN b.status = 'deleted' THEN 'deleted' WHEN b.status = 'archived' THEN 'archived' ELSE 'active' END AS boardLifecycle
        FROM cards c JOIN boards b ON b.id = c.board_id LEFT JOIN projects p ON p.id = b.project_id
        WHERE ${lifecycleValue === 'archived'
          ? "c.lifecycle_status = 'archived' OR c.note_archived_at IS NOT NULL"
          : "c.lifecycle_status = 'deleted' OR c.status = 'deleted' OR c.deleted_at IS NOT NULL"}
      ), page AS (
        SELECT *, COUNT(*) OVER() AS total_count FROM source WHERE 1=1 ${exact}
        ORDER BY changedAt DESC, entity_id LIMIT ?
      ), ancestors(cardId, ancestorId, title, parentId, isDeleted, depth, path) AS (
        SELECT page.entity_id, parent.id, parent.title, parent.parent_id,
          parent.status = 'deleted' OR parent.lifecycle_status = 'deleted' OR parent.deleted_at IS NOT NULL,
          1, ',' || page.entity_id || ',' || parent.id || ','
        FROM page JOIN cards parent ON parent.id = page.parentId
        UNION ALL
        SELECT ancestors.cardId, parent.id, parent.title, parent.parent_id,
          parent.status = 'deleted' OR parent.lifecycle_status = 'deleted' OR parent.deleted_at IS NOT NULL,
          ancestors.depth + 1, ancestors.path || parent.id || ','
        FROM ancestors JOIN cards parent ON parent.id = ancestors.parentId
        WHERE instr(ancestors.path, ',' || parent.id || ',') = 0
      )
      SELECT entity_id AS id, 'card' AS type, title, titleAutoGenerated, ? AS lifecycle, changedAt,
        projectId, projectName, projectNameAutoGenerated, projectLifecycle,
        boardId, boardName, boardNameAutoGenerated, boardLifecycle,
        COALESCE((SELECT title FROM ancestors WHERE cardId = page.entity_id AND isDeleted ORDER BY depth LIMIT 1), '') AS parentTitle,
        EXISTS(SELECT 1 FROM ancestors WHERE cardId = page.entity_id AND isDeleted) AS parentDeleted,
        total_count FROM page
    `).all(...params, lifecycleValue) as unknown as Row[]
    if (type === 'habit') {
      const habitExact = exactId ? 'AND h.id = ?' : ''
      return target.prepare(`
        SELECT h.id, 'habit' AS type, h.title, 0 AS titleAutoGenerated,
          ? AS lifecycle, COALESCE(${lifecycleValue === 'archived' ? 'h.archived_at' : 'h.deleted_at'}, h.updated_at, h.created_at) AS changedAt,
          h.project_id AS projectId, COALESCE(p.title, '') AS projectName,
          COALESCE(p.title_auto_generated, 0) AS projectNameAutoGenerated,
          CASE WHEN p.deleted_at IS NOT NULL THEN 'deleted' WHEN p.archived_at IS NOT NULL THEN 'archived' ELSE 'active' END AS projectLifecycle,
          NULL AS boardId, '' AS boardName, 0 AS boardNameAutoGenerated, 'active' AS boardLifecycle,
          '' AS parentTitle, 0 AS parentDeleted, COUNT(*) OVER() AS total_count
        FROM habits h LEFT JOIN projects p ON p.id = h.project_id
        WHERE ${lifecycleValue === 'archived' ? 'h.archived_at IS NOT NULL AND h.deleted_at IS NULL' : 'h.deleted_at IS NOT NULL'} ${habitExact}
        ORDER BY changedAt DESC, h.id LIMIT ?
      `).all(lifecycleValue, ...params) as unknown as Row[]
    }
    if (lifecycleValue === 'archived') return []
    return target.prepare(`
      SELECT entity_id AS id, 'tag' AS type, title, titleAutoGenerated, 'deleted' AS lifecycle, changedAt,
        NULL AS projectId, '' AS projectName, 0 AS projectNameAutoGenerated, 'active' AS projectLifecycle,
        NULL AS boardId, '' AS boardName, 0 AS boardNameAutoGenerated, 'active' AS boardLifecycle,
        parentTitle, parentDeleted, COUNT(*) OVER() AS total_count
      FROM (SELECT t.id AS entity_id, t.title, t.title_auto_generated AS titleAutoGenerated, COALESCE(t.deleted_at, t.updated_at, t.created_at) AS changedAt,
        COALESCE(parent.title, '') AS parentTitle, COALESCE(parent.deleted_at IS NOT NULL, 0) AS parentDeleted
        FROM tags t LEFT JOIN tags parent ON parent.id = t.parent_id WHERE t.deleted_at IS NOT NULL)
      WHERE 1=1 ${exact} ORDER BY changedAt DESC, entity_id LIMIT ?
    `).all(...params) as unknown as Row[]
  }
  const types: DataManagementRecord['type'][] = lifecycleValue === 'archived'
    ? ['project', 'board', 'card', 'habit'] : ['tag', 'project', 'board', 'card', 'habit']
  const batches = types.map((type) => run(type))
  const total = batches.reduce((sum, rows) => sum + (Number(rows[0]?.total_count) || 0), 0)
  const normalize = ({ total_count: _totalCount, ...row }: Row): DataManagementRecord => ({
    ...row,
    titleAutoGenerated: Boolean(row.titleAutoGenerated), projectNameAutoGenerated: Boolean(row.projectNameAutoGenerated),
    boardNameAutoGenerated: Boolean(row.boardNameAutoGenerated), parentDeleted: Boolean(row.parentDeleted)
  })
  const records = batches.flat().map(normalize)
    .sort((left, right) => (right.changedAt || '').localeCompare(left.changedAt || '') || left.id.localeCompare(right.id))
    .slice(0, limit)
  const existingLocated = locate ? records.find((record) => record.type === locate.type && record.id === locate.id) || null : null
  const exactLocated = locate && !existingLocated && types.includes(locate.type) ? run(locate.type, locate.id)[0] : undefined
  return { records, total, located: existingLocated || (exactLocated ? normalize(exactLocated) : null) }
}

/**
 * Calculate destructive impact only when the confirmation UI is opened.
 * Archived/deleted descendants intentionally stay out of renderer memory, so
 * this query must remain authoritative and target-scoped.
 */
export function loadPermanentDeletionImpact(typeValue: unknown, idValue: unknown): PermanentDeletionImpact {
  if ((typeValue !== 'project' && typeValue !== 'board' && typeValue !== 'card' && typeValue !== 'habit' && typeValue !== 'tag')
    || typeof idValue !== 'string' || !idValue) throw new TypeError('Invalid permanent deletion target')
  const type = typeValue
  const id = idValue
  const target = currentDatabase()
  type CountRow = { board_count?: number; total_card_count?: number; unique_card_count?: number }
  type NameRow = { title: string }
  const uniqueCardExpression = `CASE
    WHEN c.repeat_enabled = 1 THEN 'repeat:' || c.id
    WHEN c.repeat_instance = 1 THEN 'repeat:' || COALESCE(c.generated_by_rule_id, c.parent_id, c.id)
    ELSE 'card:' || c.id END`
  let counts: CountRow = {}
  let names: NameRow[] = []
  if (type === 'project') {
    counts = target.prepare(`
      SELECT COUNT(DISTINCT b.id) AS board_count, COUNT(c.id) AS total_card_count,
        COUNT(DISTINCT ${uniqueCardExpression}) AS unique_card_count
      FROM boards b LEFT JOIN cards c ON c.board_id = b.id WHERE b.project_id = ?
    `).get(id) as CountRow
    names = target.prepare('SELECT title FROM boards WHERE project_id = ? ORDER BY sort, id LIMIT 12').all(id) as NameRow[]
  } else if (type === 'board') {
    counts = target.prepare(`
      SELECT CASE WHEN EXISTS (SELECT 1 FROM boards WHERE id = ?) THEN 1 ELSE 0 END AS board_count,
        COUNT(c.id) AS total_card_count, COUNT(DISTINCT ${uniqueCardExpression}) AS unique_card_count
      FROM cards c WHERE c.board_id = ?
    `).get(id, id) as CountRow
    names = target.prepare('SELECT title FROM boards WHERE id = ? LIMIT 1').all(id) as NameRow[]
  } else if (type === 'habit') {
    counts = { board_count: 0, total_card_count: 0, unique_card_count: 0 }
  } else if (type === 'tag') {
    counts = target.prepare(`
      SELECT COUNT(DISTINCT c.board_id) AS board_count, COUNT(c.id) AS total_card_count,
        COUNT(DISTINCT ${uniqueCardExpression}) AS unique_card_count
      FROM card_tags ct JOIN cards c ON c.id = ct.card_id WHERE ct.tag_id = ?
    `).get(id) as CountRow
    names = target.prepare(`
      SELECT DISTINCT b.title FROM card_tags ct JOIN cards c ON c.id = ct.card_id
      JOIN boards b ON b.id = c.board_id WHERE ct.tag_id = ? ORDER BY b.sort, b.id LIMIT 12
    `).all(id) as NameRow[]
  } else {
    counts = target.prepare(`
      WITH RECURSIVE branch(id, board_id, repeat_enabled, repeat_instance, generated_by_rule_id, parent_id, path) AS (
        SELECT id, board_id, repeat_enabled, repeat_instance, generated_by_rule_id, parent_id, ',' || id || ',' FROM cards WHERE id = ?
        UNION ALL
        SELECT child.id, child.board_id, child.repeat_enabled, child.repeat_instance, child.generated_by_rule_id,
          child.parent_id, branch.path || child.id || ','
        FROM cards child JOIN branch ON child.parent_id = branch.id
        WHERE instr(branch.path, ',' || child.id || ',') = 0
      )
      SELECT COUNT(DISTINCT board_id) AS board_count, COUNT(*) AS total_card_count,
        COUNT(DISTINCT CASE WHEN repeat_enabled = 1 THEN 'repeat:' || id
          WHEN repeat_instance = 1 THEN 'repeat:' || COALESCE(generated_by_rule_id, parent_id, id)
          ELSE 'card:' || id END) AS unique_card_count FROM branch
    `).get(id) as CountRow
    names = target.prepare(`
      WITH RECURSIVE branch(id, board_id, path) AS (
        SELECT id, board_id, ',' || id || ',' FROM cards WHERE id = ?
        UNION ALL SELECT child.id, child.board_id, branch.path || child.id || ','
        FROM cards child JOIN branch ON child.parent_id = branch.id
        WHERE instr(branch.path, ',' || child.id || ',') = 0
      )
      SELECT DISTINCT b.title FROM branch JOIN boards b ON b.id = branch.board_id ORDER BY b.sort, b.id LIMIT 12
    `).all(id) as NameRow[]
  }
  return {
    boardCount: Math.max(0, Number(counts.board_count) || 0),
    boardNames: names.map((row) => row.title),
    totalCardCount: Math.max(0, Number(counts.total_card_count) || 0),
    uniqueCardCount: Math.max(0, Number(counts.unique_card_count) || 0)
  }
}

export function searchFocusAllocationTargets(queryValue: unknown, projectIdsValue: unknown, limitValue: unknown, boardIdValue?: unknown, offsetValue?: unknown): FocusAllocationTarget[] {
  if (typeof queryValue !== 'string' || !Array.isArray(projectIdsValue)
    || !projectIdsValue.every((id) => typeof id === 'string')) throw new TypeError('Invalid focus allocation search')
  if (boardIdValue != null && typeof boardIdValue !== 'string') throw new TypeError('Invalid focus allocation board')
  const projectIds = [...new Set(projectIdsValue as string[])].slice(0, 1_000)
  const limit = Math.min(200, Math.max(1, Math.floor(Number(limitValue) || 30)))
  const offset = Math.max(0, Math.floor(Number(offsetValue) || 0))
  const boardId = typeof boardIdValue === 'string' && boardIdValue ? boardIdValue : null
  const needle = queryValue.trim()
  const like = `%${needle.replace(/[\\%_]/g, '\\$&')}%`
  const textFilter = needle ? "AND title LIKE ? ESCAPE '\\'" : ''
  const projectFilter = projectIds.length ? `IN (${projectIds.map(() => '?').join(', ')})` : null
  const target = currentDatabase()
  const rows: FocusAllocationTarget[] = []
  if (projectFilter && !boardId) rows.push(...target.prepare(`
    SELECT id, 'project' AS type, title, title_auto_generated AS titleAutoGenerated,
      id AS projectId, title AS projectTitle, NULL AS boardId, NULL AS boardTitle, updated_at AS updatedAt
    FROM projects WHERE deleted_at IS NULL AND archived_at IS NULL AND id ${projectFilter} ${textFilter}
    ORDER BY updated_at DESC, id LIMIT ?
  `).all(...projectIds, ...(needle ? [like] : []), limit) as unknown as FocusAllocationTarget[])
  if (projectFilter && !boardId) rows.push(...target.prepare(`
    SELECT b.id, 'board' AS type, b.title, b.title_auto_generated AS titleAutoGenerated,
      b.project_id AS projectId, p.title AS projectTitle, b.id AS boardId, b.title AS boardTitle, b.updated_at AS updatedAt
    FROM boards b JOIN projects p ON p.id = b.project_id
    WHERE b.id <> ? AND b.deleted_at IS NULL AND b.status NOT IN ('archived', 'deleted')
      AND p.deleted_at IS NULL AND p.archived_at IS NULL AND b.project_id ${projectFilter} ${needle ? "AND b.title LIKE ? ESCAPE '\\'" : ''}
    ORDER BY b.updated_at DESC, b.id LIMIT ?
  `).all(INBOX_BOARD_ID, ...projectIds, ...(needle ? [like] : []), limit) as unknown as FocusAllocationTarget[])
  // The first request populates only the project/kanban selectors. Card choices
  // are an optional drill-down and must stay behind an explicit kanban id: the
  // recurrence eligibility predicate below is intentionally exact, but can be
  // expensive across a large workspace and used to block the main process just
  // as the user confirmed the end of a focus session.
  if (boardId) rows.push(...target.prepare(`
    SELECT c.id, 'card' AS type, c.title, c.title_auto_generated AS titleAutoGenerated,
      NULLIF(b.project_id, '') AS projectId, p.title AS projectTitle, c.board_id AS boardId, b.title AS boardTitle, c.updated_at AS updatedAt
    FROM cards c JOIN boards b ON b.id = c.board_id LEFT JOIN projects p ON p.id = b.project_id
    WHERE c.deleted_at IS NULL AND c.lifecycle_status = 'normal' AND c.status <> 'deleted'
      AND (
        (c.generated_by_rule_id IS NULL AND c.repeat_instance = 0)
        OR (
          (c.generated_by_rule_id IS NOT NULL OR c.repeat_instance = 1)
          AND c.status = 'in_progress'
          AND NOT EXISTS (
            SELECT 1 FROM cards earlier
            WHERE COALESCE(earlier.generated_by_rule_id,
                    CASE WHEN earlier.repeat_instance = 1 THEN earlier.parent_id END)
                = COALESCE(c.generated_by_rule_id,
                    CASE WHEN c.repeat_instance = 1 THEN c.parent_id END)
              AND earlier.id <> c.id
              AND earlier.deleted_at IS NULL AND earlier.lifecycle_status = 'normal'
              AND earlier.note_archived_at IS NULL AND earlier.status = 'in_progress'
              AND (
                COALESCE(earlier.trigger_at, earlier.due_at, earlier.created_at)
                  < COALESCE(c.trigger_at, c.due_at, c.created_at)
                OR (
                  COALESCE(earlier.trigger_at, earlier.due_at, earlier.created_at)
                    = COALESCE(c.trigger_at, c.due_at, c.created_at)
                  AND earlier.id < c.id
                )
              )
          )
        )
      )
      AND COALESCE(c.card_type, CASE WHEN c.is_directory = 1 THEN 'directory' WHEN c.repeat_enabled = 1 THEN 'recurrence_rule'
        WHEN c.kind = 'note' THEN 'note' ELSE 'task' END) = 'task'
      AND b.deleted_at IS NULL AND b.status NOT IN ('archived', 'deleted')
      AND (b.project_id = '' ${projectFilter ? `OR (b.project_id ${projectFilter} AND p.deleted_at IS NULL AND p.archived_at IS NULL)` : ''})
      AND c.board_id = ?
      ${needle ? "AND c.title LIKE ? ESCAPE '\\'" : ''}
    ORDER BY c.updated_at DESC, c.id LIMIT ? OFFSET ?
  `).all(...(projectFilter ? projectIds : []), boardId, ...(needle ? [like] : []), limit, offset) as unknown as FocusAllocationTarget[])
  const normalized = rows.map((row) => ({ ...row, titleAutoGenerated: Boolean(row.titleAutoGenerated) }))
  if (!needle) {
    // The empty query also powers the hierarchical assignment selectors. Keep
    // containers ahead of cards so a project with many recent tasks cannot
    // crowd its kanbans out of the bounded response.
    const typeOrder: Record<FocusAllocationTarget['type'], number> = { project: 0, board: 1, card: 2 }
    return normalized
      .sort((left, right) => typeOrder[left.type] - typeOrder[right.type]
        || right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id))
      .slice(0, limit)
  }
  return normalized
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.type.localeCompare(right.type) || left.id.localeCompare(right.id))
    .slice(0, limit)
}

export function loadFocusStatistics(projectIdsValue: unknown, todayStartValue: unknown, weekStartValue: unknown, monthStartValue: unknown, yearStartValue: unknown): FocusStatisticsSummary {
  if (!Array.isArray(projectIdsValue) || !projectIdsValue.every((id) => typeof id === 'string')) throw new TypeError('Invalid statistics project ids')
  if ([todayStartValue, weekStartValue, monthStartValue, yearStartValue].some((value) => typeof value !== 'string' || !Number.isFinite(new Date(value as string).getTime()))) throw new TypeError('Invalid statistics period')
  const todayStart = todayStartValue as string
  const weekStart = weekStartValue as string
  const monthStart = monthStartValue as string
  const yearStart = yearStartValue as string
  const projectIds = [...new Set(projectIdsValue)].slice(0, 1_000)
  const projectFilter = projectIds.length ? `AND fr.project_id IN (${projectIds.map(() => '?').join(', ')})` : ''
  const row = currentDatabase().prepare(`
    SELECT
      COALESCE(SUM(fr.pomodoros), 0) AS total_pomodoros,
      COALESCE(SUM(fr.minutes), 0) AS total_minutes,
      COALESCE(SUM(CASE WHEN fr.completed_at >= ? THEN fr.pomodoros ELSE 0 END), 0) AS today_pomodoros,
      COALESCE(SUM(CASE WHEN fr.completed_at >= ? THEN fr.minutes ELSE 0 END), 0) AS today_minutes,
      COALESCE(SUM(CASE WHEN fr.completed_at >= ? THEN fr.pomodoros ELSE 0 END), 0) AS week_pomodoros,
      COALESCE(SUM(CASE WHEN fr.completed_at >= ? THEN fr.minutes ELSE 0 END), 0) AS week_minutes,
      COALESCE(SUM(CASE WHEN fr.completed_at >= ? THEN fr.pomodoros ELSE 0 END), 0) AS month_pomodoros,
      COALESCE(SUM(CASE WHEN fr.completed_at >= ? THEN fr.minutes ELSE 0 END), 0) AS month_minutes
      ,COALESCE(SUM(CASE WHEN fr.completed_at >= ? THEN fr.pomodoros ELSE 0 END), 0) AS year_pomodoros
      ,COALESCE(SUM(CASE WHEN fr.completed_at >= ? THEN fr.minutes ELSE 0 END), 0) AS year_minutes
    FROM focus_records fr
    WHERE NOT (fr.target_type = 'card' AND EXISTS (
      SELECT 1 FROM cards c WHERE c.id = fr.target_id AND (c.card_type = 'note' OR c.kind = 'note')
    )) ${projectFilter}
  `).get(todayStart, todayStart, weekStart, weekStart, monthStart, monthStart, yearStart, yearStart, ...projectIds) as Record<string, number>
  return {
    totalPomodoros: Number(row.total_pomodoros) || 0,
    totalMinutes: Number(row.total_minutes) || 0,
    todayPomodoros: Number(row.today_pomodoros) || 0,
    todayMinutes: Number(row.today_minutes) || 0,
    weekPomodoros: Number(row.week_pomodoros) || 0,
    weekMinutes: Number(row.week_minutes) || 0,
    monthPomodoros: Number(row.month_pomodoros) || 0,
    monthMinutes: Number(row.month_minutes) || 0,
    yearPomodoros: Number(row.year_pomodoros) || 0,
    yearMinutes: Number(row.year_minutes) || 0
  }
}

export function loadGlobalFocusStatistics(): import('../../shared/types').GlobalFocusStatistics {
  const row = currentDatabase().prepare(`
    SELECT COALESCE(SUM(minutes), 0) AS total_minutes,
      COALESCE(SUM(pomodoros), 0) AS total_pomodoros
    FROM focus_records
    WHERE target_type = 'global'
  `).get() as { total_minutes: number; total_pomodoros: number }
  return {
    totalMinutes: Math.max(0, Number(row.total_minutes) || 0),
    totalPomodoros: Math.max(0, Number(row.total_pomodoros) || 0)
  }
}

export function loadTaskStatistics(projectIdsValue: unknown, nowValue: unknown, todayStartValue: unknown, weekStartValue: unknown, monthStartValue: unknown, yearStartValue: unknown): TaskStatisticsSummary {
  if (!Array.isArray(projectIdsValue) || !projectIdsValue.every((id) => typeof id === 'string')) throw new TypeError('Invalid statistics project ids')
  if ([nowValue, todayStartValue, weekStartValue, monthStartValue, yearStartValue].some((value) => typeof value !== 'string' || !Number.isFinite(new Date(value).getTime()))) {
    throw new TypeError('Invalid statistics period')
  }
  const now = nowValue as string
  const todayStart = todayStartValue as string
  const weekStart = weekStartValue as string
  const monthStart = monthStartValue as string
  const yearStart = yearStartValue as string
  const projectIds = [...new Set(projectIdsValue)].slice(0, 1_000)
  const projectFilter = projectIds.length ? `AND b.project_id IN (${projectIds.map(() => '?').join(', ')})` : ''
  const row = currentDatabase().prepare(`
    WITH RECURSIVE active_cards AS (
      SELECT c.*, b.execution_mode
      FROM cards c JOIN boards b ON b.id = c.board_id LEFT JOIN projects p ON p.id = b.project_id
      WHERE c.card_type = 'task' AND c.is_directory = 0 AND c.deleted_at IS NULL
        AND c.lifecycle_status = 'normal' AND c.note_archived_at IS NULL AND c.status <> 'deleted'
        AND b.status = 'active' AND (b.project_id = '' OR (p.archived_at IS NULL AND p.deleted_at IS NULL))
        ${projectFilter}
    ), ancestry(card_id, ancestor_id, path) AS (
      SELECT id, parent_id, ',' || id || ',' FROM active_cards WHERE parent_id IS NOT NULL
      UNION ALL
      SELECT ancestry.card_id, parent.parent_id, ancestry.path || parent.id || ','
      FROM ancestry JOIN cards parent ON parent.id = ancestry.ancestor_id
      WHERE parent.parent_id IS NOT NULL AND instr(ancestry.path, ',' || parent.id || ',') = 0
    ), ancestor_flags AS (
      SELECT ancestry.card_id,
        MAX(CASE WHEN ancestor.card_type IN ('task', 'recurrence_rule') AND ancestor.status = 'done' THEN 1 ELSE 0 END) AS has_done,
        MAX(CASE WHEN ancestor.card_type IN ('task', 'recurrence_rule') AND ancestor.status IN ('staged', 'abandoned', 'deleted') THEN 1 ELSE 0 END) AS has_blocked,
        MAX(CASE WHEN ancestor.card_type IN ('task', 'recurrence_rule') AND ancestor.available_at IS NOT NULL AND ancestor.available_at > ? THEN 1 ELSE 0 END) AS has_future,
        MAX(CASE WHEN ancestor.lifecycle_status <> 'normal' OR ancestor.note_archived_at IS NOT NULL THEN 1 ELSE 0 END) AS has_hidden
      FROM ancestry JOIN cards ancestor ON ancestor.id = ancestry.ancestor_id GROUP BY ancestry.card_id
    ), eligible AS (
      SELECT c.*, COALESCE(flags.has_blocked, 0) AS ancestor_blocked, COALESCE(flags.has_future, 0) AS ancestor_future
      FROM active_cards c LEFT JOIN ancestor_flags flags ON flags.card_id = c.id
      WHERE COALESCE(flags.has_hidden, 0) = 0
        AND (c.status = 'done' OR COALESCE(flags.has_done, 0) = 0)
        AND (c.status = 'done' OR NOT EXISTS (
          SELECT 1 FROM cards rule WHERE rule.id = COALESCE(c.generated_by_rule_id, CASE WHEN c.repeat_instance = 1 THEN c.parent_id END)
            AND rule.card_type = 'recurrence_rule' AND rule.status = 'done'
        ))
    ), scored AS (
      SELECT c.*,
        CASE WHEN c.status = 'in_progress' AND (
          (c.available_at IS NOT NULL AND c.available_at > ?) OR c.ancestor_blocked = 1 OR c.ancestor_future = 1
          OR (c.parent_id IS NULL AND c.execution_mode = 'serial' AND EXISTS (
            SELECT 1 FROM cards preceding WHERE preceding.board_id = c.board_id AND preceding.parent_id IS NULL
              AND preceding.card_type = 'task'
              AND preceding.status NOT IN ('staged', 'done', 'abandoned', 'deleted')
              AND (preceding.sort < c.sort OR (preceding.sort = c.sort AND preceding.created_at < c.created_at))
          ))
          OR (c.parent_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM cards parent WHERE parent.id = c.parent_id
              AND parent.card_type IN ('task', 'recurrence_rule') AND parent.child_mode = 'serial'
              AND EXISTS (SELECT 1 FROM cards preceding WHERE preceding.parent_id = c.parent_id
                AND preceding.card_type = 'task'
                AND preceding.status NOT IN ('staged', 'done', 'abandoned', 'deleted')
                AND (preceding.sort < c.sort OR (preceding.sort = c.sort AND preceding.created_at < c.created_at)))
          ))
          OR EXISTS (SELECT 1 FROM card_dependencies dependency JOIN cards prerequisite ON prerequisite.id = dependency.prerequisite_card_id
            WHERE dependency.card_id = c.id AND prerequisite.status <> 'done')
        ) THEN 1 ELSE 0 END AS waiting
      FROM eligible c
    )
    SELECT
      COALESCE(SUM(CASE WHEN status = 'in_progress' AND waiting = 0 THEN 1 ELSE 0 END), 0) AS started,
      COALESCE(SUM(CASE WHEN status = 'in_progress' AND flagged = 1 THEN 1 ELSE 0 END), 0) AS important,
      COALESCE(SUM(CASE WHEN status = 'in_progress' AND due_at IS NOT NULL AND due_at < ? THEN 1 ELSE 0 END), 0) AS overdue,
      COALESCE(SUM(CASE WHEN status = 'in_progress' AND flagged = 1 AND due_at IS NOT NULL AND due_at < ? THEN 1 ELSE 0 END), 0) AS important_overdue,
      COALESCE(SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END), 0) AS total_completed,
      COALESCE(SUM(CASE WHEN status = 'done' AND COALESCE(status_changed_at, updated_at) >= ? THEN 1 ELSE 0 END), 0) AS today_completed,
      COALESCE(SUM(CASE WHEN status = 'done' AND COALESCE(status_changed_at, updated_at) >= ? THEN 1 ELSE 0 END), 0) AS week_completed,
      COALESCE(SUM(CASE WHEN status = 'done' AND COALESCE(status_changed_at, updated_at) >= ? THEN 1 ELSE 0 END), 0) AS month_completed,
      COALESCE(SUM(CASE WHEN status = 'done' AND COALESCE(status_changed_at, updated_at) >= ? THEN 1 ELSE 0 END), 0) AS year_completed
    FROM scored
  `).get(...projectIds, now, now, now, now, todayStart, weekStart, monthStart, yearStart) as Record<string, number>
  return {
    started: Number(row.started) || 0,
    important: Number(row.important) || 0,
    overdue: Number(row.overdue) || 0,
    importantOverdue: Number(row.important_overdue) || 0,
    totalCompletedCards: Number(row.total_completed) || 0,
    todayCompletedCards: Number(row.today_completed) || 0,
    weekCompletedCards: Number(row.week_completed) || 0,
    monthCompletedCards: Number(row.month_completed) || 0,
    yearCompletedCards: Number(row.year_completed) || 0
  }
}

/** Shared by every SQLite-backed global task surface. Keep derived waiting
 * semantics here so filtering always happens before pagination and notes or
 * directories can never enter execution order. */
const globalTaskWaitingExpression = `(c.card_type = 'task' AND (c.available_at IS NOT NULL AND c.available_at > ?
  OR EXISTS (
    WITH RECURSIVE parents(id, parent_id, status, available_at, path) AS (
      SELECT parent.id, parent.parent_id, parent.status, parent.available_at, ',' || c.id || ',' || parent.id || ','
      FROM cards parent WHERE parent.id = c.parent_id AND parent.card_type IN ('task', 'recurrence_rule')
      UNION ALL
      SELECT parent.id, parent.parent_id, parent.status, parent.available_at, parents.path || parent.id || ','
      FROM parents JOIN cards parent ON parent.id = parents.parent_id
      WHERE parent.card_type IN ('task', 'recurrence_rule') AND instr(parents.path, ',' || parent.id || ',') = 0
    ) SELECT 1 FROM parents WHERE status IN ('staged', 'done', 'abandoned', 'deleted')
      OR (available_at IS NOT NULL AND available_at > ?) LIMIT 1
  )
  OR (c.parent_id IS NULL AND b.execution_mode = 'serial' AND EXISTS (
    SELECT 1 FROM cards preceding WHERE preceding.board_id = c.board_id AND preceding.parent_id IS NULL
      AND preceding.card_type = 'task' AND preceding.deleted_at IS NULL AND preceding.lifecycle_status = 'normal'
      AND preceding.note_archived_at IS NULL AND preceding.status NOT IN ('staged', 'done', 'abandoned', 'deleted')
      AND (preceding.sort < c.sort OR (preceding.sort = c.sort AND preceding.created_at < c.created_at))
  ))
  OR (c.parent_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM cards parent WHERE parent.id = c.parent_id
      AND parent.card_type IN ('task', 'recurrence_rule') AND parent.child_mode = 'serial'
      AND EXISTS (SELECT 1 FROM cards preceding WHERE preceding.parent_id = c.parent_id
        AND preceding.card_type = 'task' AND preceding.deleted_at IS NULL AND preceding.lifecycle_status = 'normal'
        AND preceding.note_archived_at IS NULL AND preceding.status NOT IN ('staged', 'done', 'abandoned', 'deleted')
        AND (CASE WHEN parent.repeat_enabled = 1 OR c.repeat_instance = 1 THEN
          COALESCE(preceding.due_at, '9999-12-31T23:59:59.999Z') < COALESCE(c.due_at, '9999-12-31T23:59:59.999Z')
          OR (COALESCE(preceding.due_at, '9999-12-31T23:59:59.999Z') = COALESCE(c.due_at, '9999-12-31T23:59:59.999Z')
            AND (preceding.sort < c.sort OR (preceding.sort = c.sort AND (preceding.created_at < c.created_at
              OR (preceding.created_at = c.created_at AND preceding.id < c.id)))))
        ELSE preceding.sort < c.sort OR (preceding.sort = c.sort AND (preceding.created_at < c.created_at
          OR (preceding.created_at = c.created_at AND preceding.id < c.id))) END))
  ))
  OR EXISTS (SELECT 1 FROM card_dependencies dependency JOIN cards prerequisite ON prerequisite.id = dependency.prerequisite_card_id
    WHERE dependency.card_id = c.id AND prerequisite.card_type = 'task'
      AND prerequisite.lifecycle_status = 'normal' AND prerequisite.deleted_at IS NULL
      AND prerequisite.note_archived_at IS NULL AND prerequisite.status NOT IN ('done', 'deleted'))))`

export function loadOverdueCards(queryValue: unknown, cursorValue: unknown, limitValue: unknown): GlobalCardPage {
  if (!queryValue || typeof queryValue !== 'object' || Array.isArray(queryValue)) throw new TypeError('Invalid overdue query')
  const candidate = queryValue as Partial<OverdueCardQuery>
  const projectIds = Array.isArray(candidate.projectIds)
    ? [...new Set(candidate.projectIds.filter((id): id is string => typeof id === 'string' && Boolean(id)))].slice(0, 1_000)
    : []
  const allowedStatuses = new Set(['waiting', 'staged', 'in_progress', 'done', 'abandoned'])
  const statuses = Array.isArray(candidate.statuses)
    ? candidate.statuses.filter((status): status is OverdueCardQuery['statuses'][number] => allowedStatuses.has(status))
    : []
  if (typeof candidate.now !== 'string' || !Number.isFinite(new Date(candidate.now).getTime())) throw new TypeError('Invalid overdue timestamp')
  const cursorCandidate = cursorValue as Partial<GlobalCardPageCursor> | null
  const cursor = cursorCandidate && typeof cursorCandidate.time === 'string' && typeof cursorCandidate.id === 'string'
    ? { time: cursorCandidate.time, id: cursorCandidate.id } : null
  if (cursorValue != null && !cursor) throw new TypeError('Invalid overdue cursor')
  const limit = Math.min(120, Math.max(1, Math.floor(Number(limitValue) || 60)))
  const target = currentDatabase()
  const projectPredicate = projectIds.length ? `AND b.project_id IN (${projectIds.map(() => '?').join(', ')})` : ''
  const includesWaiting = statuses.includes('waiting')
  const includesInProgress = statuses.includes('in_progress')
  const waitingExpression = globalTaskWaitingExpression
  const statusClauses = statuses.filter((status) => status !== 'waiting' && status !== 'in_progress')
    .map((status) => `c.status = '${status}'`)
  if (includesWaiting && includesInProgress) statusClauses.push("c.status = 'in_progress'")
  else if (includesWaiting) statusClauses.push(`(c.status = 'in_progress' AND ${waitingExpression})`)
  else if (includesInProgress) statusClauses.push(`(c.status = 'in_progress' AND NOT ${waitingExpression})`)
  const statusPredicate = statusClauses.length ? `AND (${statusClauses.join(' OR ')})` : 'AND 0'
  const waitingParams = includesWaiting !== includesInProgress ? [candidate.now, candidate.now] : []
  const cursorPredicate = cursor ? 'AND (due_at > ? OR (due_at = ? AND id > ?))' : ''
  const repeatRankExpression = candidate.mergeRepeats
    ? `ROW_NUMBER() OVER (PARTITION BY CASE WHEN c.repeat_instance = 1
        THEN COALESCE(c.generated_by_rule_id, c.parent_id, c.id) ELSE c.id END
        ORDER BY c.updated_at DESC, c.id)`
    : '1'
  const eligibleSql = `
    WITH ranked AS (
      SELECT c.id, c.due_at, c.updated_at,
        ${repeatRankExpression} AS repeat_rank
      FROM cards c JOIN boards b ON b.id = c.board_id LEFT JOIN projects p ON p.id = b.project_id
      WHERE c.due_at IS NOT NULL AND c.due_at < ?
        AND c.deleted_at IS NULL AND c.lifecycle_status = 'normal' AND c.note_archived_at IS NULL
        AND c.status <> 'deleted' AND c.card_type = 'task' AND c.is_directory = 0
        ${visibleCardAncestryPredicate}
        AND b.status = 'active' AND (b.project_id = '' OR (p.archived_at IS NULL AND p.deleted_at IS NULL))
        ${projectPredicate} ${statusPredicate} ${candidate.flaggedOnly ? 'AND c.flagged = 1' : ''}
    ), eligible AS (
      SELECT id, due_at FROM ranked
      WHERE ${candidate.mergeRepeats ? 'repeat_rank = 1' : '1 = 1'}
    )
  `
  const baseParams = [candidate.now, ...projectIds, ...waitingParams]
  const total = cursor ? 0 : Number((target.prepare(`${eligibleSql} SELECT COUNT(*) AS count FROM eligible`)
    .get(...baseParams) as { count?: number } | undefined)?.count) || 0
  const rows = target.prepare(`
    ${eligibleSql}
    SELECT id, due_at FROM eligible WHERE 1 = 1 ${cursorPredicate}
    ORDER BY due_at, id LIMIT ?
  `).all(...baseParams,
    ...(cursor ? [cursor.time, cursor.time, cursor.id] : []), limit + 1) as Array<{ id: string; due_at: string; total_count: number }>
  const hasMore = rows.length > limit
  const pageRows = rows.slice(0, limit)
  if (!pageRows.length) return { cards: [], boards: [], total, nextCursor: null }
  const ids = pageRows.map((row) => row.id)
  const placeholders = ids.map(() => '?').join(', ')
  const cardRows = target.prepare(`
    SELECT c.*,
      (SELECT COUNT(*) FROM cards child WHERE child.parent_id = c.id
        AND child.deleted_at IS NULL AND child.lifecycle_status = 'normal'
        AND child.status <> 'deleted' AND child.note_archived_at IS NULL) AS direct_child_count
    FROM cards c WHERE c.id IN (${placeholders})
  `).all(...ids) as unknown as Array<CardRow & { direct_child_count: number }>
  const cardRowsById = new Map(cardRows.map((row) => [row.id, row]))
  const tagRows = target.prepare(`SELECT card_id, tag_id FROM card_tags WHERE card_id IN (${placeholders})`).all(...ids) as Array<{ card_id: string; tag_id: string }>
  const tagIdsByCard = new Map<string, string[]>()
  for (const row of tagRows) tagIdsByCard.set(row.card_id, [...(tagIdsByCard.get(row.card_id) || []), row.tag_id])
  const cards = ids.flatMap((id) => {
    const row = cardRowsById.get(id)
    return row ? [storedCardFromRow(row, tagIdsByCard.get(id) || [])] : []
  }) as GlobalCardPage['cards']
  const boardIds = [...new Set(cards.map((card) => card.boardId))]
  const boardRows = boardIds.length ? target.prepare(`
    SELECT b.id, b.project_id, b.status, b.status_changed_at, b.title, b.title_auto_generated,
      b.color, b.sort, b.height, b.execution_mode, b.focus_minutes, b.pomodoro_count,
      b.filter_pending, b.filter_staged, b.filter_in_progress, b.filter_done, b.filter_abandoned, b.filter_deleted,
      COALESCE(m.active_card_count, 0) AS card_count, COALESCE(m.active_root_count, 0) AS root_card_count
    FROM boards b LEFT JOIN board_card_metrics m ON m.board_id = b.id
    WHERE b.id IN (${boardIds.map(() => '?').join(', ')})
  `).all(...boardIds) as unknown as Array<BoardRow & { card_count: number; root_card_count: number }> : []
  const boards: BoardShell[] = boardRows.map((row) => ({
    id: row.id, projectId: row.project_id, status: row.status === 'archived' || row.status === 'deleted' ? row.status : 'active',
    statusChangedAt: row.status_changed_at || null, title: row.title, titleAutoGenerated: Boolean(row.title_auto_generated),
    color: row.color, sort: row.sort, height: row.height, executionMode: row.execution_mode === 'serial' ? 'serial' : 'parallel',
    focusMinutes: Number(row.focus_minutes) || 0, pomodoroCount: Number(row.pomodoro_count) || 0,
    filter: { waiting: Boolean(row.filter_pending), staged: Boolean(row.filter_staged), in_progress: Boolean(row.filter_in_progress),
      done: Boolean(row.filter_done), abandoned: Boolean(row.filter_abandoned), deleted: Boolean(row.filter_deleted) },
    cardCount: Number(row.card_count) || 0, rootCardCount: Number(row.root_card_count) || 0
  }))
  const last = pageRows[pageRows.length - 1]
  return {
    cards, boards, total,
    nextCursor: hasMore ? { time: last.due_at, id: last.id } : null
  }
}

export function loadImportantCards(queryValue: unknown, cursorValue: unknown, limitValue: unknown): GlobalCardPage {
  if (!queryValue || typeof queryValue !== 'object' || Array.isArray(queryValue)) throw new TypeError('Invalid important query')
  const candidate = queryValue as Partial<ImportantCardQuery>
  const projectIds = Array.isArray(candidate.projectIds) ? [...new Set(candidate.projectIds.filter((id): id is string => typeof id === 'string' && Boolean(id)))].slice(0, 1_000) : []
  const allowedStatuses = new Set(['waiting', 'staged', 'in_progress', 'done', 'abandoned'])
  const statuses = Array.isArray(candidate.statuses) ? candidate.statuses.filter((status): status is ImportantCardQuery['statuses'][number] => allowedStatuses.has(status)) : []
  if (typeof candidate.now !== 'string' || !Number.isFinite(new Date(candidate.now).getTime())) throw new TypeError('Invalid important timestamp')
  const cursorCandidate = cursorValue as Partial<GlobalCardPageCursor> | null
  const cursor = cursorCandidate && typeof cursorCandidate.time === 'string' && typeof cursorCandidate.id === 'string' ? { time: cursorCandidate.time, id: cursorCandidate.id } : null
  if (cursorValue != null && !cursor) throw new TypeError('Invalid important cursor')
  const limit = Math.min(120, Math.max(1, Math.floor(Number(limitValue) || 60)))
  const target = currentDatabase()
  const projectPredicate = projectIds.length ? `AND b.project_id IN (${projectIds.map(() => '?').join(', ')})` : ''
  const includesWaiting = statuses.includes('waiting'), includesInProgress = statuses.includes('in_progress')
  const waitingExpression = globalTaskWaitingExpression
  const statusClauses = statuses.filter((status) => status !== 'waiting' && status !== 'in_progress').map((status) => `c.status = '${status}'`)
  if (includesWaiting && includesInProgress) statusClauses.push("c.status = 'in_progress'")
  else if (includesWaiting) statusClauses.push(`(c.status = 'in_progress' AND ${waitingExpression})`)
  else if (includesInProgress) statusClauses.push(`(c.status = 'in_progress' AND NOT ${waitingExpression})`)
  const cursorPredicate = cursor ? 'AND (updated_at < ? OR (updated_at = ? AND id > ?))' : ''
  const repeatRankExpression = candidate.mergeRepeats
    ? 'ROW_NUMBER() OVER (PARTITION BY CASE WHEN c.repeat_instance = 1 THEN COALESCE(c.generated_by_rule_id, c.parent_id, c.id) ELSE c.id END ORDER BY c.updated_at DESC, c.id)'
    : '1'
  const eligibleSql = `
    WITH ranked AS (
      SELECT c.id, c.updated_at, ${repeatRankExpression} AS repeat_rank
      FROM cards c JOIN boards b ON b.id = c.board_id LEFT JOIN projects p ON p.id = b.project_id
      WHERE c.flagged = 1 AND c.deleted_at IS NULL AND c.lifecycle_status = 'normal' AND c.note_archived_at IS NULL
        AND c.status <> 'deleted' AND c.card_type IN ('task', 'note') AND b.status = 'active'
        ${visibleCardAncestryPredicate}
        AND (b.project_id = '' OR (p.archived_at IS NULL AND p.deleted_at IS NULL)) ${projectPredicate}
        AND (${statusClauses.length ? statusClauses.join(' OR ') : '0'})
    ), eligible AS (
      SELECT id, updated_at FROM ranked WHERE ${candidate.mergeRepeats ? 'repeat_rank = 1' : '1 = 1'}
    )
  `
  const baseParams = [...projectIds, ...(includesWaiting !== includesInProgress ? [candidate.now, candidate.now] : [])]
  const total = cursor ? 0 : Number((target.prepare(`${eligibleSql} SELECT COUNT(*) AS count FROM eligible`)
    .get(...baseParams) as { count?: number } | undefined)?.count) || 0
  const rows = target.prepare(`
    ${eligibleSql}
    SELECT id, updated_at FROM eligible WHERE 1 = 1 ${cursorPredicate}
      ORDER BY updated_at DESC, id LIMIT ?
  `).all(...baseParams, ...(cursor ? [cursor.time, cursor.time, cursor.id] : []), limit + 1) as Array<{ id: string; updated_at: string }>
  const hasMore = rows.length > limit
  const pageRows = rows.slice(0, limit)
  if (!pageRows.length) return { cards: [], boards: [], total, nextCursor: null }
  const ids = pageRows.map((row) => row.id), placeholders = ids.map(() => '?').join(', ')
  const cardRows = target.prepare(`
    SELECT c.*,
      (SELECT COUNT(*) FROM cards child WHERE child.parent_id = c.id
        AND child.deleted_at IS NULL AND child.lifecycle_status = 'normal'
        AND child.status <> 'deleted' AND child.note_archived_at IS NULL) AS direct_child_count
    FROM cards c WHERE c.id IN (${placeholders})
  `).all(...ids) as unknown as Array<CardRow & { direct_child_count: number }>
  const cardRowsById = new Map(cardRows.map((row) => [row.id, row]))
  const tagIdsByCard = new Map<string, string[]>()
  for (const row of target.prepare(`SELECT card_id, tag_id FROM card_tags WHERE card_id IN (${placeholders})`).all(...ids) as Array<{ card_id: string; tag_id: string }>) {
    tagIdsByCard.set(row.card_id, [...(tagIdsByCard.get(row.card_id) || []), row.tag_id])
  }
  const cards = ids.flatMap((id) => { const row = cardRowsById.get(id); return row ? [storedCardFromRow(row, tagIdsByCard.get(id) || [])] : [] }) as GlobalCardPage['cards']
  const boardIds = [...new Set(cards.map((card) => card.boardId))]
  const boardRows = boardIds.length ? target.prepare(`SELECT b.*, COALESCE(m.active_card_count, 0) AS card_count, COALESCE(m.active_root_count, 0) AS root_card_count FROM boards b LEFT JOIN board_card_metrics m ON m.board_id = b.id WHERE b.id IN (${boardIds.map(() => '?').join(', ')})`).all(...boardIds) as unknown as Array<BoardRow & { card_count: number; root_card_count: number }> : []
  const boards: BoardShell[] = boardRows.map((row) => ({ id: row.id, projectId: row.project_id, status: row.status === 'archived' || row.status === 'deleted' ? row.status : 'active', statusChangedAt: row.status_changed_at || null,
    title: row.title, titleAutoGenerated: Boolean(row.title_auto_generated), color: row.color, sort: row.sort, height: row.height, executionMode: row.execution_mode === 'serial' ? 'serial' : 'parallel',
    focusMinutes: Number(row.focus_minutes) || 0, pomodoroCount: Number(row.pomodoro_count) || 0, filter: { waiting: Boolean(row.filter_pending), staged: Boolean(row.filter_staged), in_progress: Boolean(row.filter_in_progress), done: Boolean(row.filter_done), abandoned: Boolean(row.filter_abandoned), deleted: Boolean(row.filter_deleted) },
    cardCount: Number(row.card_count) || 0, rootCardCount: Number(row.root_card_count) || 0 }))
  const last = pageRows[pageRows.length - 1]
  return { cards, boards, total, nextCursor: hasMore ? { time: last.updated_at, id: last.id } : null }
}

/** A bounded, database-ranked review of unfinished work and recently edited notes.
 * Each task belongs to exactly one suggestion queue so the page never repeats work. */
export function loadNowCards(queryValue: unknown, limitValue: unknown): NowCardPage {
  if (!queryValue || typeof queryValue !== 'object' || Array.isArray(queryValue)) throw new TypeError('Invalid now query')
  const candidate = queryValue as Partial<NowCardQuery>
  const projectIds = Array.isArray(candidate.projectIds)
    ? [...new Set(candidate.projectIds.filter((id): id is string => typeof id === 'string' && Boolean(id)))].slice(0, 1_000)
    : []
  if (typeof candidate.now !== 'string' || !Number.isFinite(new Date(candidate.now).getTime())) throw new TypeError('Invalid now timestamp')
  const focusCardId = typeof candidate.focusCardId === 'string' && candidate.focusCardId ? candidate.focusCardId : null
  const todayCardIds = Array.isArray(candidate.todayCardIds)
    ? [...new Set(candidate.todayCardIds.filter((id): id is string => typeof id === 'string' && Boolean(id)))].slice(0, 100)
    : []
  const skippedCardIds = Array.isArray(candidate.skippedCardIds)
    ? [...new Set(candidate.skippedCardIds.filter((id): id is string => typeof id === 'string' && Boolean(id)))].slice(0, 1_000)
    : []
  skippedCardIds.push(...todayCardIds)
  const date = candidate.now.slice(0, 10)
  const history = recommendationHistory(date)
  const prior = history.find(b => b.date === date)
  const rotate = candidate.smartVisible === true && candidate.rotate === true
  const action = candidate.batchAction
  if (prior && candidate.smartVisible === true && !rotate && action && typeof action.cardId === 'string') {
    if (action.kind === 'skip') deferPick(prior, action.cardId)
    else if (action.kind === 'undo' && prior.undo?.id === action.cardId) {
      prior.ids = prior.undo.ids
      prior.deferred = prior.undo.deferred
      prior.undo = undefined
    }
  }
  const pendingIds = (history[0]?.deferred || []).map(item => item.id)
  const instant = Date.parse(candidate.now)
  const nowISO = new Date(instant).toISOString()
  const weekAgo = new Date(instant - 7 * 86400000).toISOString()
  const limit = Math.min(36, Math.max(1, Math.floor(Number(limitValue) || 24)))
  const target = currentDatabase()
  const projectPredicate = projectIds.length ? `AND (b.project_id = '' OR b.project_id IN (${projectIds.map(() => '?').join(', ')}))` : ''
  const skippedPredicate = skippedCardIds.length ? `AND c.id NOT IN (${skippedCardIds.map(() => '?').join(', ')})` : ''
  const eligibleSql = `
    FROM cards c JOIN boards b ON b.id = c.board_id LEFT JOIN projects p ON p.id = b.project_id
    WHERE c.deleted_at IS NULL AND c.lifecycle_status = 'normal' AND c.note_archived_at IS NULL
      AND c.status IN ('staged', 'in_progress') AND c.card_type = 'task' AND b.status = 'active'
      ${visibleCardAncestryPredicate}
      AND NOT ${globalTaskWaitingExpression}
      AND (b.project_id = '' OR (p.archived_at IS NULL AND p.deleted_at IS NULL)) ${projectPredicate}
  `
  const eligibilityParams = [candidate.now, candidate.now, ...projectIds]
  const perQueueLimit = 6
  // Ranking cheap metadata across the workspace is fast, but evaluating the
  // recursive ancestry and serial-queue predicates for every active task is
  // not. Keep a generous bounded pool per queue, then run the exact
  // executability checks only for that pool. This keeps the first Now paint
  // proportional to the amount displayed rather than workspace size.
  const candidatePoolLimit = 24
  const candidateRows = target.prepare(`
    WITH candidate_base AS MATERIALIZED (
      SELECT c.id, b.project_id, c.parent_id, c.generated_by_rule_id, c.due_at, c.flagged, c.updated_at, recent_focus.recently_focused_at,
        CASE WHEN c.id IN (SELECT value FROM json_each(?)) THEN 1 ELSE 0 END AS rotated,
        CASE WHEN c.id = ? THEN 1 ELSE 0 END AS current_focus,
        CASE WHEN c.due_at IS NOT NULL AND julianday(c.due_at, 'utc') - julianday(?) <= 3 THEN 1 ELSE 0 END AS urgent,
        julianday(?) - julianday(c.updated_at) AS idle_days
      FROM cards c JOIN boards b ON b.id = c.board_id LEFT JOIN projects p ON p.id = b.project_id
      LEFT JOIN (
        SELECT target_id, MAX(completed_at) AS recently_focused_at
        FROM focus_records WHERE target_type = 'card' AND completed_at >= ? GROUP BY target_id
      ) recent_focus ON recent_focus.target_id = c.id
      WHERE c.deleted_at IS NULL AND c.lifecycle_status = 'normal' AND c.note_archived_at IS NULL
        AND c.status IN ('staged', 'in_progress') AND c.card_type = 'task' AND b.status = 'active'
        AND (b.project_id = '' OR (p.archived_at IS NULL AND p.deleted_at IS NULL)) ${projectPredicate}
        AND (c.available_at IS NULL OR c.available_at <= ?)
        ${skippedPredicate}
    ), categorized AS (
      SELECT *, CASE
        WHEN flagged = 1 AND urgent = 1 THEN 'quadrant_1'
        WHEN current_focus = 1 OR recently_focused_at IS NOT NULL THEN 'focused_unfinished'
        WHEN flagged = 1 THEN 'quadrant_2'
        WHEN urgent = 1 THEN 'quadrant_3'
        WHEN idle_days >= 7 THEN 'backlog'
        ELSE 'smart'
      END AS queue FROM candidate_base
    ), ranked_candidates AS MATERIALIZED (
      SELECT *,
        ROW_NUMBER() OVER (PARTITION BY queue, CASE
          WHEN queue IN ('quadrant_1','quadrant_3') AND julianday(due_at, 'utc') < julianday(?) THEN 'overdue'
          ELSE queue END ORDER BY
          rotated, current_focus DESC,
          CASE WHEN queue IN ('quadrant_1','quadrant_3') AND julianday(due_at, 'utc') < julianday(?) THEN julianday(due_at, 'utc') END DESC,
          CASE WHEN queue = 'quadrant_2' AND idle_days >= 7 THEN 0 ELSE 1 END,
          CASE WHEN queue = 'focused_unfinished' THEN recently_focused_at END DESC,
          CASE WHEN queue IN ('quadrant_1', 'quadrant_3') THEN julianday(due_at, 'utc') END,
          CASE WHEN queue = 'backlog' THEN updated_at END,
          updated_at DESC, id) AS queue_rank
      FROM categorized WHERE queue IS NOT NULL
    )
    SELECT *, (SELECT COUNT(*) FROM card_dependencies d JOIN cards dep ON dep.id=d.card_id
      WHERE d.prerequisite_card_id=ranked_candidates.id AND dep.status IN ('staged','in_progress')
      AND dep.lifecycle_status='normal' AND dep.deleted_at IS NULL) AS dependents
    FROM ranked_candidates WHERE queue_rank <= ? OR id IN (SELECT value FROM json_each(?))
    ORDER BY CASE queue
      WHEN 'focused_unfinished' THEN 1 WHEN 'quadrant_1' THEN 2 WHEN 'quadrant_2' THEN 3
      WHEN 'quadrant_3' THEN 4 WHEN 'backlog' THEN 5 ELSE 6 END, queue_rank
  `).all(
    JSON.stringify(rotate ? prior?.seen || [] : []),
    focusCardId, nowISO, nowISO, weekAgo, ...projectIds, candidate.now, ...skippedCardIds,
    nowISO, nowISO, candidatePoolLimit, JSON.stringify([...(prior?.ids || []), ...pendingIds])
  ) as unknown as Choice[]
  // Keep recursive hierarchy/dependency checks out of the window-ranking
  // statement. SQLite may otherwise flatten the correlated CTE and evaluate
  // it while ranking the whole active-card set, occasionally blocking the
  // Electron main thread for seconds. This second phase is strictly bounded
  // by the small candidate pool above.
  const eligibleCandidate = target.prepare(`
    SELECT 1 FROM cards c JOIN boards b ON b.id = c.board_id LEFT JOIN projects p ON p.id = b.project_id
    WHERE c.id = ? ${visibleCardAncestryPredicate}
      AND NOT ${globalTaskWaitingExpression}
      AND (b.project_id = '' OR (p.archived_at IS NULL AND p.deleted_at IS NULL)) ${projectPredicate}
  `)
  const pool = candidateRows.filter(row => eligibleCandidate.get(row.id, candidate.now!, candidate.now!, ...projectIds))
  const { ranked, smart, urgent, remaining } = rankChoices(pool, instant, date, history, rotate)
  const hasBatchSkips = remaining.length > 0
  const smartIds = smart.slice(0, limit).map(row => row.id)
  const picks = new Set(smartIds)
  const counts = new Map<string, number>()
  for (const row of ranked) {
    const count = counts.get(row.queue) || 0
    if (row.queue === 'smart' || count >= perQueueLimit || picks.size >= limit) continue
    picks.add(row.id)
    counts.set(row.queue, count + 1)
  }
  const rows = ranked.filter(row => picks.has(row.id))
  const total = rows.length
  try {
    rememberBatch(history, date, smartIds, urgent, todayCardIds, candidate.smartVisible === true, remaining, rotate, Boolean(action))
  } catch (error) {
    if (action || rotate) throw error
    console.warn('[now] Could not persist local recommendations', error)
  }

  const recentNoteRows = target.prepare(`
    SELECT c.id FROM cards c
    JOIN note_documents document ON document.note_id = c.id
    JOIN boards b ON b.id = c.board_id
    LEFT JOIN projects p ON p.id = b.project_id
    WHERE c.deleted_at IS NULL AND c.lifecycle_status = 'normal' AND c.note_archived_at IS NULL
      AND c.status <> 'deleted' AND c.card_type = 'note' AND b.status = 'active'
      ${visibleCardAncestryPredicate}
      AND (b.project_id = '' OR (p.archived_at IS NULL AND p.deleted_at IS NULL)) ${projectPredicate}
    ORDER BY document.updated_at DESC, c.id LIMIT 5
  `).all(...projectIds) as Array<{ id: string }>
  const recentNoteIds = recentNoteRows.map((row) => row.id)

  let persistedTodayIds: string[] = []
  if (todayCardIds.length) {
    const todayPlaceholders = todayCardIds.map(() => '?').join(', ')
    const persistedRows = target.prepare(`
      SELECT c.id ${eligibleSql} AND c.id IN (${todayPlaceholders})
    `).all(...eligibilityParams, ...todayCardIds) as Array<{ id: string }>
    const persisted = new Set(persistedRows.map((row) => row.id))
    persistedTodayIds = todayCardIds.filter((id) => persisted.has(id))
  }

  const ids = [...new Set([...rows.map((row) => row.id), ...persistedTodayIds, ...recentNoteIds])]
  if (!ids.length) return { cards: [], boards: [], candidates: [], smartIds, hasBatchSkips, recentNoteIds: [], total, nextCursor: null }
  const placeholders = ids.map(() => '?').join(', ')
  const cardRows = target.prepare(`
    SELECT c.*, (SELECT COUNT(*) FROM cards child WHERE child.parent_id = c.id
      AND child.deleted_at IS NULL AND child.lifecycle_status = 'normal'
      AND child.status <> 'deleted' AND child.note_archived_at IS NULL) AS direct_child_count
    FROM cards c WHERE c.id IN (${placeholders})
  `).all(...ids) as unknown as Array<CardRow & { direct_child_count: number }>
  const byId = new Map(cardRows.map((row) => [row.id, row]))
  const tagIdsByCard = new Map<string, string[]>()
  for (const row of target.prepare(`SELECT card_id, tag_id FROM card_tags WHERE card_id IN (${placeholders})`).all(...ids) as Array<{ card_id: string; tag_id: string }>) {
    tagIdsByCard.set(row.card_id, [...(tagIdsByCard.get(row.card_id) || []), row.tag_id])
  }
  const cards = ids.flatMap((id) => { const row = byId.get(id); return row ? [storedCardFromRow(row, tagIdsByCard.get(id) || [])] : [] }) as GlobalCardPage['cards']
  const cardById = new Map(cards.map((card) => [card.id, card]))
  const nowTime = new Date(candidate.now).getTime()
  const candidates: NowCandidate[] = rows.flatMap((row) => {
    const card = cardById.get(row.id)
    if (!card) return []
    const due = card.dueAt ? new Date(card.dueAt).getTime() : Number.NaN
    const remaining = due - nowTime
    const recentlyFocusedAt = row.recently_focused_at || null
    const unblocksTaskCount = row.dependents
    const signals: NowCandidate['signals'] = []
    if (focusCardId === card.id) signals.push('focused')
    if (Number.isFinite(due) && remaining < 0) signals.push('overdue')
    else if (Number.isFinite(due) && remaining <= 24 * 60 * 60 * 1000) signals.push('due_24h')
    else if (Number.isFinite(due) && remaining <= 3 * 24 * 60 * 60 * 1000) signals.push('due_3d')
    if (isStale(row)) signals.push('stale_important')
    if (card.flagged) signals.push('flagged')
    if (recentlyFocusedAt && focusCardId !== card.id) signals.push('recent_focus')
    if (card.status === 'in_progress') signals.push('in_progress')
    if (unblocksTaskCount) signals.push('unblocks_tasks')
    if (row.queue === 'backlog') signals.push('backlog')
    if (!signals.length) signals.push('ready')
    return [{ cardId: card.id, queue: row.queue, signals, unblocksTaskCount, recentlyFocusedAt }]
  })
  const boardIds = [...new Set(cards.map((card) => card.boardId))]
  const boardRows = boardIds.length ? target.prepare(`SELECT b.*, COALESCE(m.active_card_count, 0) AS card_count, COALESCE(m.active_root_count, 0) AS root_card_count FROM boards b LEFT JOIN board_card_metrics m ON m.board_id = b.id WHERE b.id IN (${boardIds.map(() => '?').join(', ')})`).all(...boardIds) as unknown as Array<BoardRow & { card_count: number; root_card_count: number }> : []
  const boards: BoardShell[] = boardRows.map((row) => ({ id: row.id, projectId: row.project_id, status: row.status === 'archived' || row.status === 'deleted' ? row.status : 'active', statusChangedAt: row.status_changed_at || null,
    title: row.title, titleAutoGenerated: Boolean(row.title_auto_generated), color: row.color, sort: row.sort, height: row.height, executionMode: row.execution_mode === 'serial' ? 'serial' : 'parallel',
    focusMinutes: Number(row.focus_minutes) || 0, pomodoroCount: Number(row.pomodoro_count) || 0, filter: { waiting: Boolean(row.filter_pending), staged: Boolean(row.filter_staged), in_progress: Boolean(row.filter_in_progress), done: Boolean(row.filter_done), abandoned: Boolean(row.filter_abandoned), deleted: Boolean(row.filter_deleted) },
    cardCount: Number(row.card_count) || 0, rootCardCount: Number(row.root_card_count) || 0 }))
  return { cards, boards, candidates, smartIds, hasBatchSkips, recentNoteIds, total, nextCursor: null }
}

export function loadScheduleCards(queryValue: unknown, cursorValue: unknown, limitValue: unknown): GlobalCardPage {
  if (!queryValue || typeof queryValue !== 'object' || Array.isArray(queryValue)) throw new TypeError('Invalid schedule query')
  const candidate = queryValue as Partial<ScheduleCardQuery>
  const projectIds = Array.isArray(candidate.projectIds) ? [...new Set(candidate.projectIds.filter((id): id is string => typeof id === 'string' && Boolean(id)))].slice(0, 1_000) : []
  const allowedStatuses = new Set(['waiting', 'staged', 'in_progress', 'done', 'abandoned'])
  const statuses = Array.isArray(candidate.statuses) ? candidate.statuses.filter((status): status is ScheduleCardQuery['statuses'][number] => allowedStatuses.has(status)) : []
  if (typeof candidate.now !== 'string' || !Number.isFinite(new Date(candidate.now).getTime())) throw new TypeError('Invalid schedule timestamp')
  const anchorDate = typeof candidate.anchorDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(candidate.anchorDate)
    ? candidate.anchorDate
    : candidate.now.slice(0, 10)
  const rawCursor = cursorValue as Partial<GlobalCardPageCursor> | null
  const cursor = rawCursor && typeof rawCursor.time === 'string' && typeof rawCursor.id === 'string' ? { time: rawCursor.time, id: rawCursor.id } : null
  if (cursorValue != null && !cursor) throw new TypeError('Invalid schedule cursor')
  const limit = Math.min(120, Math.max(1, Math.floor(Number(limitValue) || 60)))
  const projectPredicate = projectIds.length ? `AND b.project_id IN (${projectIds.map(() => '?').join(', ')})` : ''
  const includesWaiting = statuses.includes('waiting'), includesInProgress = statuses.includes('in_progress')
  const waitingExpression = globalTaskWaitingExpression
  const statusClauses = statuses.filter((status) => status !== 'waiting' && status !== 'in_progress').map((status) => `c.status = '${status}'`)
  if (includesWaiting && includesInProgress) statusClauses.push("c.status = 'in_progress'")
  else if (includesWaiting) statusClauses.push(`(c.status = 'in_progress' AND ${waitingExpression})`)
  else if (includesInProgress) statusClauses.push(`(c.status = 'in_progress' AND NOT ${waitingExpression})`)
  const effectiveTime = `CASE WHEN c.repeat_instance = 1 THEN COALESCE(c.trigger_at, c.available_at, c.due_at) ELSE COALESCE(c.available_at, c.due_at) END`
  const todayStart = `${anchorDate}T00:00`
  const cursorIsFuture = Boolean(cursor && cursor.time >= todayStart)
  const cursorPredicate = !cursor ? '' : cursorIsFuture
    ? 'AND (schedule_bucket = 1 OR (schedule_bucket = 0 AND (effective_time > ? OR (effective_time = ? AND id > ?))))'
    : 'AND schedule_bucket = 1 AND (effective_time < ? OR (effective_time = ? AND id > ?))'
  const target = currentDatabase()
  const repeatRankExpression = candidate.mergeRepeats
    ? 'ROW_NUMBER() OVER (PARTITION BY CASE WHEN c.repeat_instance = 1 THEN COALESCE(c.generated_by_rule_id, c.parent_id, c.id) ELSE c.id END ORDER BY c.updated_at DESC, c.id)'
    : '1'
  const eligibleSql = `
    WITH ranked AS (
      SELECT c.id, ${effectiveTime} AS effective_time,
        ${repeatRankExpression} AS repeat_rank
      FROM cards c JOIN boards b ON b.id = c.board_id LEFT JOIN projects p ON p.id = b.project_id
      WHERE ${effectiveTime} IS NOT NULL AND c.deleted_at IS NULL AND c.lifecycle_status = 'normal' AND c.note_archived_at IS NULL
        AND c.status <> 'deleted' AND c.card_type = 'task' AND c.is_directory = 0 AND b.status = 'active'
        ${visibleCardAncestryPredicate}
        AND (b.project_id = '' OR (p.archived_at IS NULL AND p.deleted_at IS NULL)) ${projectPredicate}
        AND (${statusClauses.length ? statusClauses.join(' OR ') : '0'}) ${candidate.flaggedOnly ? 'AND c.flagged = 1' : ''}
    ), eligible AS (
      SELECT id, effective_time, CASE WHEN effective_time >= ? THEN 0 ELSE 1 END AS schedule_bucket
      FROM ranked WHERE ${candidate.mergeRepeats ? 'repeat_rank = 1' : '1 = 1'}
    )
  `
  const baseParams = [...projectIds, ...(includesWaiting !== includesInProgress ? [candidate.now, candidate.now] : []), todayStart]
  const total = cursor ? 0 : Number((target.prepare(`${eligibleSql} SELECT COUNT(*) AS count FROM eligible`)
    .get(...baseParams) as { count?: number } | undefined)?.count) || 0
  const rows = target.prepare(`
    ${eligibleSql}
    SELECT id, effective_time FROM eligible WHERE 1 = 1 ${cursorPredicate}
    ORDER BY schedule_bucket,
      CASE WHEN schedule_bucket = 0 THEN effective_time END ASC,
      CASE WHEN schedule_bucket = 1 THEN effective_time END DESC,
      id LIMIT ?
  `).all(...baseParams,
    ...(cursor ? [cursor.time, cursor.time, cursor.id] : []), limit + 1) as Array<{ id: string; effective_time: string; total_count: number }>
  const hasMore = rows.length > limit, pageRows = rows.slice(0, limit)
  if (!pageRows.length) return { cards: [], boards: [], total, nextCursor: null }
  const ids = pageRows.map((row) => row.id), placeholders = ids.map(() => '?').join(', ')
  const cardRows = target.prepare(`
    SELECT c.*,
      (SELECT COUNT(*) FROM cards child WHERE child.parent_id = c.id
        AND child.deleted_at IS NULL AND child.lifecycle_status = 'normal'
        AND child.status <> 'deleted' AND child.note_archived_at IS NULL) AS direct_child_count
    FROM cards c WHERE c.id IN (${placeholders})
  `).all(...ids) as unknown as Array<CardRow & { direct_child_count: number }>
  const byId = new Map(cardRows.map((row) => [row.id, row])), tagsByCard = new Map<string, string[]>()
  for (const row of target.prepare(`SELECT card_id, tag_id FROM card_tags WHERE card_id IN (${placeholders})`).all(...ids) as Array<{ card_id: string; tag_id: string }>) tagsByCard.set(row.card_id, [...(tagsByCard.get(row.card_id) || []), row.tag_id])
  const cards = ids.flatMap((id) => { const row = byId.get(id); return row ? [storedCardFromRow(row, tagsByCard.get(id) || [])] : [] }) as GlobalCardPage['cards']
  const boardIds = [...new Set(cards.map((card) => card.boardId))]
  const boardRows = target.prepare(`SELECT b.*, COALESCE(m.active_card_count, 0) AS card_count, COALESCE(m.active_root_count, 0) AS root_card_count FROM boards b LEFT JOIN board_card_metrics m ON m.board_id = b.id WHERE b.id IN (${boardIds.map(() => '?').join(', ')})`).all(...boardIds) as unknown as Array<BoardRow & { card_count: number; root_card_count: number }>
  const boards: BoardShell[] = boardRows.map((row) => ({ id: row.id, projectId: row.project_id, status: 'active', statusChangedAt: row.status_changed_at || null, title: row.title, titleAutoGenerated: Boolean(row.title_auto_generated), color: row.color, sort: row.sort, height: row.height, executionMode: row.execution_mode === 'serial' ? 'serial' : 'parallel', focusMinutes: Number(row.focus_minutes) || 0, pomodoroCount: Number(row.pomodoro_count) || 0, filter: { waiting: Boolean(row.filter_pending), staged: Boolean(row.filter_staged), in_progress: Boolean(row.filter_in_progress), done: Boolean(row.filter_done), abandoned: Boolean(row.filter_abandoned), deleted: false }, cardCount: Number(row.card_count) || 0, rootCardCount: Number(row.root_card_count) || 0 }))
  const last = pageRows[pageRows.length - 1]
  return { cards, boards, total, nextCursor: hasMore ? { time: last.effective_time, id: last.id } : null }
}

export function hasActiveProjectNotes(projectIdValue: unknown): boolean {
  if (typeof projectIdValue !== 'string' || !projectIdValue) throw new TypeError('Invalid project id')
  const row = currentDatabase().prepare(`
    SELECT 1 FROM cards c
    JOIN boards b ON b.id = c.board_id
    JOIN projects p ON p.id = b.project_id
    WHERE b.project_id = ? AND b.status = 'active'
      AND p.archived_at IS NULL AND p.deleted_at IS NULL
      AND c.deleted_at IS NULL AND c.lifecycle_status = 'normal'
      AND c.note_archived_at IS NULL AND c.status <> 'deleted'
      AND (c.card_type = 'note' OR c.kind = 'note')
    LIMIT 1
  `).get(projectIdValue)
  return Boolean(row)
}

export function loadWorkspaceSummary(): ActiveWorkspaceCounts {
  const target = currentDatabase()
  const row = target.prepare(`
    SELECT
      (SELECT COUNT(*) FROM projects WHERE archived_at IS NULL AND deleted_at IS NULL) AS project_count,
      (SELECT COUNT(*) FROM boards b JOIN projects p ON p.id = b.project_id
        WHERE b.status = 'active' AND p.archived_at IS NULL AND p.deleted_at IS NULL
          AND b.id <> ? AND b.id NOT GLOB ?) AS board_count,
      (SELECT COUNT(*) FROM cards c JOIN boards b ON b.id = c.board_id LEFT JOIN projects p ON p.id = b.project_id
        WHERE c.deleted_at IS NULL AND c.lifecycle_status = 'normal' AND c.note_archived_at IS NULL AND c.status <> 'deleted'
          AND b.status = 'active' AND (b.project_id = '' OR (p.archived_at IS NULL AND p.deleted_at IS NULL))) AS card_count
  `).get(INBOX_BOARD_ID, `${PROJECT_INBOX_BOARD_PREFIX}*`) as {
    project_count?: number
    board_count?: number
    card_count?: number
  } | undefined
  return {
    projectCount: Math.max(0, Number(row?.project_count) || 0),
    boardCount: Math.max(0, Number(row?.board_count) || 0),
    cardCount: Math.max(0, Number(row?.card_count) || 0)
  }
}

export function loadProjectStatusCards(queryValue: unknown, cursorValue: unknown, limitValue: unknown): GlobalCardPage {
  if (!queryValue || typeof queryValue !== 'object' || Array.isArray(queryValue)) throw new TypeError('Invalid project status query')
  const candidate = queryValue as Partial<ProjectStatusCardQuery>
  if (typeof candidate.projectId !== 'string' || !candidate.projectId) throw new TypeError('Invalid project id')
  if (typeof candidate.now !== 'string' || !Number.isFinite(new Date(candidate.now).getTime())) throw new TypeError('Invalid project status timestamp')
  if (typeof candidate.mergeWaitingRepeats !== 'boolean') throw new TypeError('Invalid repeat merge setting')
  const allowedStatuses = new Set(['waiting', 'staged', 'in_progress', 'done', 'abandoned'])
  const statuses = Array.isArray(candidate.statuses)
    ? [...new Set(candidate.statuses.filter((status): status is NonNullable<ProjectStatusCardQuery['statuses']>[number] => allowedStatuses.has(status)))]
    : null
  const allowedCardTypes = new Set(['task', 'directory', 'recurrence_rule'])
  const cardTypes = Array.isArray(candidate.cardTypes)
    ? [...new Set(candidate.cardTypes.filter((type): type is NonNullable<ProjectStatusCardQuery['cardTypes']>[number] => allowedCardTypes.has(type)))]
    : ['task']
  const rawCursor = cursorValue as Partial<GlobalCardPageCursor> | null
  const cursor = rawCursor && typeof rawCursor.time === 'string' && typeof rawCursor.id === 'string'
    ? { time: rawCursor.time, id: rawCursor.id } : null
  if (cursorValue != null && !cursor) throw new TypeError('Invalid project status cursor')
  const limit = Math.min(240, Math.max(1, Math.floor(Number(limitValue) || 120)))
  const cursorPredicate = cursor ? 'WHERE updated_at < ? OR (updated_at = ? AND id > ?)' : ''
  const target = currentDatabase()
  const rows = target.prepare(`
    WITH RECURSIVE project_cards AS (
      SELECT c.*
      FROM cards c JOIN boards b ON b.id = c.board_id JOIN projects p ON p.id = b.project_id
      WHERE b.project_id = ? AND b.status = 'active'
        AND p.archived_at IS NULL AND p.deleted_at IS NULL
        AND c.deleted_at IS NULL AND c.lifecycle_status = 'normal'
        AND c.note_archived_at IS NULL AND c.status <> 'deleted'
        AND c.card_type IN (${cardTypes.map(() => '?').join(', ') || "''"})
    ), ancestry(card_id, ancestor_id, path) AS (
      SELECT id, parent_id, ',' || id || ',' FROM project_cards WHERE parent_id IS NOT NULL
      UNION ALL
      SELECT ancestry.card_id, parent.parent_id, ancestry.path || parent.id || ','
      FROM ancestry JOIN cards parent ON parent.id = ancestry.ancestor_id
      WHERE parent.parent_id IS NOT NULL AND instr(ancestry.path, ',' || parent.id || ',') = 0
    ), ancestor_facts AS (
      SELECT ancestry.card_id,
        MAX(CASE WHEN ancestor.status = 'deleted'
          OR (ancestor.card_type IN ('task', 'recurrence_rule') AND ancestor.status = 'done') OR ancestor.lifecycle_status <> 'normal'
          OR ancestor.note_archived_at IS NOT NULL THEN 1 ELSE 0 END) AS hidden,
        MAX(CASE WHEN ancestor.card_type IN ('task', 'recurrence_rule')
          AND (ancestor.status IN ('staged', 'done', 'abandoned', 'deleted')
            OR (ancestor.available_at IS NOT NULL AND ancestor.available_at > ?)) THEN 1 ELSE 0 END) AS blocked
      FROM ancestry JOIN cards ancestor ON ancestor.id = ancestry.ancestor_id
      GROUP BY ancestry.card_id
    ), eligible AS (
      SELECT card.*,
        CASE WHEN card.status = 'in_progress' AND (
          (card.available_at IS NOT NULL AND card.available_at > ?)
          OR COALESCE(ancestor_facts.blocked, 0) = 1
          OR EXISTS (SELECT 1 FROM card_dependencies dependency
            JOIN cards prerequisite ON prerequisite.id = dependency.prerequisite_card_id
            WHERE dependency.card_id = card.id AND prerequisite.status <> 'done')
          OR (card.parent_id IS NULL AND EXISTS (
            SELECT 1 FROM boards owner WHERE owner.id = card.board_id AND owner.execution_mode = 'serial'
          ) AND EXISTS (
            SELECT 1 FROM cards preceding WHERE preceding.board_id = card.board_id AND preceding.parent_id IS NULL
              AND preceding.card_type = 'task'
              AND preceding.deleted_at IS NULL AND preceding.lifecycle_status = 'normal'
              AND preceding.note_archived_at IS NULL
              AND preceding.status NOT IN ('staged', 'done', 'abandoned', 'deleted')
              AND (preceding.sort < card.sort OR (preceding.sort = card.sort
                AND (preceding.created_at < card.created_at OR (preceding.created_at = card.created_at AND preceding.id < card.id))))
          ))
          OR (card.parent_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM cards parent WHERE parent.id = card.parent_id
              AND parent.card_type IN ('task', 'recurrence_rule') AND parent.child_mode = 'serial'
          ) AND EXISTS (
            SELECT 1 FROM cards preceding JOIN cards parent ON parent.id = card.parent_id
            WHERE preceding.board_id = card.board_id AND preceding.parent_id = card.parent_id
              AND preceding.card_type = 'task'
              AND preceding.deleted_at IS NULL AND preceding.lifecycle_status = 'normal'
              AND preceding.note_archived_at IS NULL
              AND preceding.status NOT IN ('staged', 'done', 'abandoned', 'deleted')
              AND (CASE WHEN parent.repeat_enabled = 1 OR card.repeat_instance = 1 THEN
                COALESCE(preceding.due_at, '9999-12-31T23:59:59.999Z') < COALESCE(card.due_at, '9999-12-31T23:59:59.999Z')
                OR (COALESCE(preceding.due_at, '9999-12-31T23:59:59.999Z') = COALESCE(card.due_at, '9999-12-31T23:59:59.999Z')
                  AND (preceding.sort < card.sort OR (preceding.sort = card.sort
                    AND (preceding.created_at < card.created_at OR (preceding.created_at = card.created_at AND preceding.id < card.id)))))
                ELSE preceding.sort < card.sort OR (preceding.sort = card.sort
                  AND (preceding.created_at < card.created_at OR (preceding.created_at = card.created_at AND preceding.id < card.id))) END)
          ))
        ) THEN 'waiting' ELSE card.status END AS display_status
      FROM project_cards card LEFT JOIN ancestor_facts ON ancestor_facts.card_id = card.id
      WHERE COALESCE(ancestor_facts.hidden, 0) = 0
    ), status_qualified AS (
      SELECT * FROM eligible
      ${statuses ? `WHERE display_status IN (${statuses.map(() => '?').join(', ') || "''"})` : ''}
    ), ranked AS (
      SELECT eligible.*,
        ROW_NUMBER() OVER (PARTITION BY CASE
          WHEN ? = 1 AND display_status = 'waiting' AND repeat_instance = 1
            THEN 'repeat:' || COALESCE(generated_by_rule_id, parent_id, id)
          ELSE 'card:' || id END
          ORDER BY updated_at DESC, id) AS repeat_rank
      FROM status_qualified eligible
    ), qualified AS (
      SELECT id, updated_at, display_status FROM ranked WHERE repeat_rank = 1
    ), status_counts AS (
      SELECT
        SUM(CASE WHEN display_status = 'waiting' THEN 1 ELSE 0 END) AS waiting_count,
        SUM(CASE WHEN display_status = 'staged' THEN 1 ELSE 0 END) AS staged_count,
        SUM(CASE WHEN display_status = 'in_progress' THEN 1 ELSE 0 END) AS in_progress_count,
        SUM(CASE WHEN display_status = 'done' THEN 1 ELSE 0 END) AS done_count,
        SUM(CASE WHEN display_status = 'abandoned' THEN 1 ELSE 0 END) AS abandoned_count
      FROM qualified
    ), candidate_page AS (
      SELECT id, updated_at,
        (SELECT waiting_count FROM status_counts) AS waiting_count,
        (SELECT staged_count FROM status_counts) AS staged_count,
        (SELECT in_progress_count FROM status_counts) AS in_progress_count,
        (SELECT done_count FROM status_counts) AS done_count,
        (SELECT abandoned_count FROM status_counts) AS abandoned_count
      FROM qualified
      ${cursorPredicate}
      ORDER BY updated_at DESC, id
      LIMIT ?
    )
    SELECT * FROM candidate_page ORDER BY updated_at DESC, id
  `).all(candidate.projectId, ...cardTypes, candidate.now, candidate.now, ...(statuses || []), candidate.mergeWaitingRepeats ? 1 : 0,
    ...(cursor ? [cursor.time, cursor.time, cursor.id] : []), limit + 1) as Array<{
      id: string; updated_at: string; waiting_count: number; staged_count: number
      in_progress_count: number; done_count: number; abandoned_count: number
    }>
  const hasMore = rows.length > limit
  const scannedRows = rows.slice(0, limit)
  const pageRows = scannedRows
  const lastScanned = scannedRows[scannedRows.length - 1]
  const nextCursor = hasMore && lastScanned ? { time: lastScanned.updated_at, id: lastScanned.id } : null
  const first = rows[0]
  const statusCounts = {
    waiting: Number(first?.waiting_count) || 0,
    staged: Number(first?.staged_count) || 0,
    in_progress: Number(first?.in_progress_count) || 0,
    done: Number(first?.done_count) || 0,
    abandoned: Number(first?.abandoned_count) || 0
  }
  if (!pageRows.length) return { cards: [], boards: [], total: 0, nextCursor, statusCounts }
  const ids = pageRows.map((row) => row.id)
  const placeholders = ids.map(() => '?').join(', ')
  const cardRows = target.prepare(`
    SELECT c.*,
      (SELECT COUNT(*) FROM cards child WHERE child.parent_id = c.id
        AND child.deleted_at IS NULL AND child.lifecycle_status = 'normal'
        AND child.status <> 'deleted' AND child.note_archived_at IS NULL) AS direct_child_count
    FROM cards c WHERE c.id IN (${placeholders})
  `).all(...ids) as unknown as Array<CardRow & { direct_child_count: number }>
  const byId = new Map(cardRows.map((row) => [row.id, row]))
  const tagsByCard = new Map<string, string[]>()
  for (const row of target.prepare(`SELECT card_id, tag_id FROM card_tags WHERE card_id IN (${placeholders})`).all(...ids) as Array<{ card_id: string; tag_id: string }>) {
    tagsByCard.set(row.card_id, [...(tagsByCard.get(row.card_id) || []), row.tag_id])
  }
  const cards = ids.flatMap((id) => {
    const row = byId.get(id)
    return row ? [storedCardFromRow(row, tagsByCard.get(id) || [])] : []
  }) as GlobalCardPage['cards']
  const boardIds = [...new Set(cards.map((card) => card.boardId))]
  const boardRows = boardIds.length ? target.prepare(`
    SELECT b.*, COALESCE(m.active_card_count, 0) AS card_count, COALESCE(m.active_root_count, 0) AS root_card_count
    FROM boards b LEFT JOIN board_card_metrics m ON m.board_id = b.id
    WHERE b.id IN (${boardIds.map(() => '?').join(', ')})
  `).all(...boardIds) as unknown as Array<BoardRow & { card_count: number; root_card_count: number }> : []
  const boards: BoardShell[] = boardRows.map((row) => ({
    id: row.id, projectId: row.project_id, status: 'active', statusChangedAt: row.status_changed_at || null,
    title: row.title, titleAutoGenerated: Boolean(row.title_auto_generated), color: row.color, sort: row.sort, height: row.height,
    executionMode: row.execution_mode === 'serial' ? 'serial' : 'parallel', focusMinutes: Number(row.focus_minutes) || 0,
    pomodoroCount: Number(row.pomodoro_count) || 0,
    filter: { waiting: Boolean(row.filter_pending), staged: Boolean(row.filter_staged), in_progress: Boolean(row.filter_in_progress), done: Boolean(row.filter_done), abandoned: Boolean(row.filter_abandoned), deleted: false },
    cardCount: Number(row.card_count) || 0, rootCardCount: Number(row.root_card_count) || 0
  }))
  return { cards, boards, total: Object.values(statusCounts).reduce((sum, count) => sum + count, 0), nextCursor, statusCounts }
}

export function loadTagCards(queryValue: unknown, cursorValue: unknown, limitValue: unknown, countOnly = false): GlobalCardPage {
  if (!queryValue || typeof queryValue !== 'object' || Array.isArray(queryValue)) throw new TypeError('Invalid tag query')
  const candidate = queryValue as Partial<TagCardQuery>
  const tagIds = Array.isArray(candidate.tagIds)
    ? [...new Set(candidate.tagIds.filter((id): id is string => typeof id === 'string' && Boolean(id)))].slice(0, 1_000)
    : []
  if (!tagIds.length) return { cards: [], boards: [], total: 0, nextCursor: null }
  const projectIds = Array.isArray(candidate.projectIds)
    ? [...new Set(candidate.projectIds.filter((id): id is string => typeof id === 'string' && Boolean(id)))].slice(0, 1_000)
    : []
  const allowedStatuses = new Set(['waiting', 'staged', 'in_progress', 'done', 'abandoned'])
  const statuses = Array.isArray(candidate.statuses)
    ? [...new Set(candidate.statuses.filter((status): status is TagCardQuery['statuses'][number] => allowedStatuses.has(status)))]
    : []
  if (typeof candidate.now !== 'string' || !Number.isFinite(new Date(candidate.now).getTime())) throw new TypeError('Invalid tag query timestamp')
  const rawCursor = cursorValue as Partial<GlobalCardPageCursor> | null
  const cursor = rawCursor && typeof rawCursor.time === 'string' && typeof rawCursor.id === 'string'
    ? { time: rawCursor.time, id: rawCursor.id } : null
  if (cursorValue != null && !cursor) throw new TypeError('Invalid tag cursor')
  const limit = Math.min(120, Math.max(1, Math.floor(Number(limitValue) || 60)))
  const projectPredicate = projectIds.length ? `AND b.project_id IN (${projectIds.map(() => '?').join(', ')})` : ''
  const waitingExpression = globalTaskWaitingExpression
  const includesWaiting = statuses.includes('waiting')
  const includesInProgress = statuses.includes('in_progress')
  const statusClauses = statuses.filter((status) => status !== 'waiting' && status !== 'in_progress')
    .map((status) => `c.status = '${status}'`)
  let waitingParams: string[] = []
  if (includesWaiting && includesInProgress) statusClauses.push("c.status = 'in_progress'")
  else if (includesWaiting) {
    statusClauses.push(`(c.status = 'in_progress' AND ${waitingExpression})`)
    waitingParams = [candidate.now, candidate.now]
  } else if (includesInProgress) {
    statusClauses.push(`(c.status = 'in_progress' AND NOT ${waitingExpression})`)
    waitingParams = [candidate.now, candidate.now]
  }
  const statusPredicate = `AND (${statusClauses.length ? statusClauses.join(' OR ') : '0'})`
  const target = currentDatabase()
  const baseParams = [...tagIds, ...projectIds, ...waitingParams]
  const total = countOnly ? Number((target.prepare(`
    WITH RECURSIVE tagged AS (
      SELECT DISTINCT c.id, c.parent_id
      FROM card_tags ct JOIN cards c ON c.id = ct.card_id
      JOIN boards b ON b.id = c.board_id LEFT JOIN projects p ON p.id = b.project_id
      WHERE ct.tag_id IN (${tagIds.map(() => '?').join(', ')})
        AND c.deleted_at IS NULL AND c.lifecycle_status = 'normal' AND c.note_archived_at IS NULL AND c.status <> 'deleted'
        AND b.status = 'active' AND (b.project_id = '' OR (p.archived_at IS NULL AND p.deleted_at IS NULL))
        ${projectPredicate} ${statusPredicate}
    ), ancestry(card_id, ancestor_id, path) AS (
      SELECT id, parent_id, ',' || id || ',' FROM tagged WHERE parent_id IS NOT NULL
      UNION ALL
      SELECT ancestry.card_id, parent.parent_id, ancestry.path || parent.id || ','
      FROM ancestry JOIN cards parent ON parent.id = ancestry.ancestor_id
      WHERE parent.parent_id IS NOT NULL AND instr(ancestry.path, ',' || parent.id || ',') = 0
    ), hidden AS (
      SELECT DISTINCT ancestry.card_id FROM ancestry JOIN cards ancestor ON ancestor.id = ancestry.ancestor_id
      WHERE ancestor.status = 'done' OR ancestor.status = 'deleted'
        OR ancestor.lifecycle_status <> 'normal' OR ancestor.note_archived_at IS NOT NULL
    )
    SELECT COUNT(*) AS count FROM tagged LEFT JOIN hidden ON hidden.card_id = tagged.id
    WHERE hidden.card_id IS NULL
  `).get(...baseParams) as { count?: number } | undefined)?.count) || 0 : 0
  if (countOnly) return { cards: [], boards: [], total, nextCursor: null }
  const rows = target.prepare(`
    WITH RECURSIVE tagged AS (
      SELECT DISTINCT c.id, c.parent_id, c.updated_at
      FROM card_tags ct JOIN cards c ON c.id = ct.card_id
      JOIN boards b ON b.id = c.board_id LEFT JOIN projects p ON p.id = b.project_id
      WHERE ct.tag_id IN (${tagIds.map(() => '?').join(', ')})
        AND c.deleted_at IS NULL AND c.lifecycle_status = 'normal' AND c.note_archived_at IS NULL AND c.status <> 'deleted'
        AND b.status = 'active' AND (b.project_id = '' OR (p.archived_at IS NULL AND p.deleted_at IS NULL))
        ${projectPredicate} ${statusPredicate}
    ), ancestry(card_id, ancestor_id, path) AS (
      SELECT id, parent_id, ',' || id || ',' FROM tagged WHERE parent_id IS NOT NULL
      UNION ALL
      SELECT ancestry.card_id, parent.parent_id, ancestry.path || parent.id || ','
      FROM ancestry JOIN cards parent ON parent.id = ancestry.ancestor_id
      WHERE parent.parent_id IS NOT NULL AND instr(ancestry.path, ',' || parent.id || ',') = 0
    ), hidden AS (
      SELECT DISTINCT ancestry.card_id FROM ancestry JOIN cards ancestor ON ancestor.id = ancestry.ancestor_id
      WHERE ancestor.status = 'done' OR ancestor.status = 'deleted' OR ancestor.lifecycle_status <> 'normal' OR ancestor.note_archived_at IS NOT NULL
    ), eligible AS (
      SELECT tagged.id, tagged.updated_at FROM tagged LEFT JOIN hidden ON hidden.card_id = tagged.id
      WHERE hidden.card_id IS NULL
    )
    SELECT id, updated_at FROM eligible WHERE 1=1
      ${cursor ? 'AND (updated_at < ? OR (updated_at = ? AND id > ?))' : ''}
    ORDER BY updated_at DESC, id LIMIT ?
  `).all(...baseParams, ...(cursor ? [cursor.time, cursor.time, cursor.id] : []), limit + 1) as Array<{ id: string; updated_at: string }>
  const hasMore = rows.length > limit
  const scannedRows = rows.slice(0, limit)
  const pageRows = scannedRows
  const lastScanned = scannedRows[scannedRows.length - 1]
  const nextCursor = hasMore && lastScanned ? { time: lastScanned.updated_at, id: lastScanned.id } : null
  if (!pageRows.length) return { cards: [], boards: [], total, nextCursor }
  const ids = pageRows.map((row) => row.id)
  const placeholders = ids.map(() => '?').join(', ')
  const cardRows = target.prepare(`SELECT * FROM cards WHERE id IN (${placeholders})`).all(...ids) as unknown as CardRow[]
  const byId = new Map(cardRows.map((row) => [row.id, row]))
  const tagsByCard = new Map<string, string[]>()
  for (const row of target.prepare(`SELECT card_id, tag_id FROM card_tags WHERE card_id IN (${placeholders})`).all(...ids) as Array<{ card_id: string; tag_id: string }>) {
    tagsByCard.set(row.card_id, [...(tagsByCard.get(row.card_id) || []), row.tag_id])
  }
  const cards = ids.flatMap((id) => {
    const row = byId.get(id)
    return row ? [storedCardFromRow(row, tagsByCard.get(id) || [])] : []
  }) as GlobalCardPage['cards']
  // Older generated instances may have copied an empty title. The tag page
  // intentionally shows every recurrence instance, so use the source rule's
  // title as a display-only fallback for this bounded result page.
  const untitledGeneratedCards = cards.filter((card) => !card.title.trim() && (card.generatedByRuleId || card.repeatInstance && card.parentId))
  if (untitledGeneratedCards.length) {
    const ruleIds = [...new Set(untitledGeneratedCards.flatMap((card) => {
      const ruleId = card.generatedByRuleId || card.parentId
      return ruleId ? [ruleId] : []
    }))]
    const ruleTitles = new Map((target.prepare(`SELECT id, title, title_auto_generated FROM cards WHERE id IN (${ruleIds.map(() => '?').join(', ')})`)
      .all(...ruleIds) as Array<{ id: string; title: string; title_auto_generated: number }>).map((row) => [row.id, row]))
    for (const card of untitledGeneratedCards) {
      const rule = ruleTitles.get(card.generatedByRuleId || card.parentId || '')
      if (!rule?.title.trim()) continue
      card.title = rule.title
      card.titleAutoGenerated = Boolean(rule.title_auto_generated)
    }
  }
  const boardIds = [...new Set(cards.map((card) => card.boardId))]
  const boardRows = boardIds.length ? target.prepare(`
    SELECT b.*, COALESCE(m.active_card_count, 0) AS card_count, COALESCE(m.active_root_count, 0) AS root_card_count
    FROM boards b LEFT JOIN board_card_metrics m ON m.board_id = b.id
    WHERE b.id IN (${boardIds.map(() => '?').join(', ')})
  `).all(...boardIds) as unknown as Array<BoardRow & { card_count: number; root_card_count: number }> : []
  const boards: BoardShell[] = boardRows.map((row) => ({
    id: row.id, projectId: row.project_id, status: 'active', statusChangedAt: row.status_changed_at || null,
    title: row.title, titleAutoGenerated: Boolean(row.title_auto_generated), color: row.color, sort: row.sort, height: row.height,
    executionMode: row.execution_mode === 'serial' ? 'serial' : 'parallel', focusMinutes: Number(row.focus_minutes) || 0,
    pomodoroCount: Number(row.pomodoro_count) || 0,
    filter: { waiting: Boolean(row.filter_pending), staged: Boolean(row.filter_staged), in_progress: Boolean(row.filter_in_progress), done: Boolean(row.filter_done), abandoned: Boolean(row.filter_abandoned), deleted: false },
    cardCount: Number(row.card_count) || 0, rootCardCount: Number(row.root_card_count) || 0
  }))
  return { cards, boards, total, nextCursor }
}

export function loadTagCardCount(queryValue: unknown): number {
  return loadTagCards(queryValue, null, 1, true).total
}

export function loadCalendarCards(queryValue: unknown, cursorValue: unknown, limitValue: unknown): GlobalCardPage {
  if (!queryValue || typeof queryValue !== 'object' || Array.isArray(queryValue)) throw new TypeError('Invalid calendar query')
  const query = queryValue as Partial<CalendarCardQuery>
  const projectIds = Array.isArray(query.projectIds) ? [...new Set(query.projectIds.filter((id): id is string => typeof id === 'string' && Boolean(id)))].slice(0, 1_000) : []
  const allowed = new Set(['waiting', 'staged', 'in_progress', 'done', 'abandoned'])
  const statuses = Array.isArray(query.statuses) ? query.statuses.filter((value): value is CalendarCardQuery['statuses'][number] => allowed.has(value)) : []
  if (typeof query.now !== 'string' || !Number.isFinite(new Date(query.now).getTime())) throw new TypeError('Invalid calendar timestamp')
  if (typeof query.rangeStart !== 'string' || typeof query.rangeEnd !== 'string'
    || !Number.isFinite(new Date(query.rangeStart).getTime()) || !Number.isFinite(new Date(query.rangeEnd).getTime())) throw new TypeError('Invalid calendar range')
  const rawCursor = cursorValue as Partial<GlobalCardPageCursor> | null
  const cursor = rawCursor && typeof rawCursor.time === 'string' && typeof rawCursor.id === 'string' ? { time: rawCursor.time, id: rawCursor.id } : null
  const limit = Math.min(240, Math.max(1, Math.floor(Number(limitValue) || 120)))
  const statusValues = [...new Set(statuses.map((status) => status === 'waiting' ? 'in_progress' : status))]
  if (!statusValues.length) return { cards: [], boards: [], total: 0, nextCursor: null }
  const target = currentDatabase()
  const projectValues = projectIds.length ? `VALUES ${projectIds.map(() => '(?)').join(', ')}` : 'SELECT NULL WHERE 0'
  const statusValuesSql = `VALUES ${statusValues.map(() => '(?)').join(', ')}`
  const projectPredicate = projectIds.length ? 'AND b.project_id IN (SELECT id FROM selected_projects)' : ''
  const commonPredicate = `c.deleted_at IS NULL AND c.lifecycle_status = 'normal'
      AND c.note_archived_at IS NULL AND c.status <> 'deleted'
      ${visibleCardAncestryPredicate}
      AND b.status = 'active' AND (b.project_id = '' OR (p.archived_at IS NULL AND p.deleted_at IS NULL))
      ${projectPredicate} AND c.status IN (SELECT status FROM selected_statuses)
      ${query.flaggedOnly ? 'AND c.flagged = 1' : ''}`
  const waitingExpression = globalTaskWaitingExpression
  const includesWaiting = statuses.includes('waiting'), includesInProgress = statuses.includes('in_progress')
  const statusClauses = statuses.filter((status) => status !== 'waiting' && status !== 'in_progress').map((status) => `c.status = '${status}'`)
  let waitingParams: string[] = []
  if (includesWaiting && includesInProgress) statusClauses.push("c.status = 'in_progress'")
  else if (includesWaiting) { statusClauses.push(`(c.status = 'in_progress' AND ${waitingExpression})`); waitingParams = [query.now, query.now] }
  else if (includesInProgress) { statusClauses.push(`(c.status = 'in_progress' AND NOT ${waitingExpression})`); waitingParams = [query.now, query.now] }
  const cursorPredicate = cursor ? 'AND (qualified.updated_at < ? OR (qualified.updated_at = ? AND qualified.id > ?))' : ''
  const rows = target.prepare(`
    WITH selected_projects(id) AS (${projectValues}), selected_statuses(status) AS (${statusValuesSql}),
    matching AS (
      SELECT c.id, c.updated_at
      FROM cards c INDEXED BY idx_cards_schedule_start_active
      JOIN boards b ON b.id = c.board_id LEFT JOIN projects p ON p.id = b.project_id
      WHERE ${commonPredicate} AND c.card_type = 'task' AND c.is_directory = 0
        AND c.available_at >= ? AND c.available_at <= ?
      UNION
      SELECT c.id, c.updated_at
      FROM cards c INDEXED BY idx_cards_overdue_active
      JOIN boards b ON b.id = c.board_id LEFT JOIN projects p ON p.id = b.project_id
      WHERE ${commonPredicate} AND c.card_type = 'task' AND c.is_directory = 0
        AND c.due_at >= ? AND c.due_at <= ?
      UNION
      SELECT c.id, c.updated_at
      FROM cards c INDEXED BY idx_cards_calendar_trigger_active
      JOIN boards b ON b.id = c.board_id LEFT JOIN projects p ON p.id = b.project_id
      WHERE ${commonPredicate} AND c.card_type = 'task' AND c.is_directory = 0 AND c.repeat_instance = 1
        AND c.trigger_at >= ? AND c.trigger_at <= ?
      UNION
      SELECT c.id, c.updated_at
      FROM cards c INDEXED BY idx_cards_calendar_recurrence_active
      JOIN boards b ON b.id = c.board_id LEFT JOIN projects p ON p.id = b.project_id
      WHERE ${commonPredicate} AND c.card_type = 'recurrence_rule'
        AND c.repeat_enabled = 1 AND c.repeat_paused = 0 AND c.repeat_start IS NOT NULL AND c.repeat_start <= ?
    ), qualified AS (
      SELECT matching.id, matching.updated_at FROM matching
      JOIN cards c ON c.id = matching.id
      WHERE ${statusClauses.length ? statusClauses.join(' OR ') : '0'}
    )
    SELECT qualified.id, qualified.updated_at, COUNT(*) OVER() AS total_count FROM qualified WHERE 1 = 1 ${cursorPredicate}
    ORDER BY qualified.updated_at DESC, qualified.id LIMIT ?
  `).all(...projectIds, ...statusValues, query.rangeStart, query.rangeEnd, query.rangeStart, query.rangeEnd,
    query.rangeStart, query.rangeEnd, query.rangeEnd, ...waitingParams,
    ...(cursor ? [cursor.time, cursor.time, cursor.id] : []), limit + 1) as Array<{ id: string; updated_at: string; total_count: number }>
  const hasMore = rows.length > limit, pageRows = rows.slice(0, limit)
  if (!pageRows.length) return { cards: [], boards: [], total: 0, nextCursor: null }
  const ids = pageRows.map((row) => row.id), placeholders = ids.map(() => '?').join(', ')
  const cardRows = target.prepare(`SELECT * FROM cards WHERE id IN (${placeholders})`).all(...ids) as unknown as CardRow[]
  const byId = new Map(cardRows.map((row) => [row.id, row])), tagsByCard = new Map<string, string[]>()
  for (const row of target.prepare(`SELECT card_id, tag_id FROM card_tags WHERE card_id IN (${placeholders})`).all(...ids) as Array<{ card_id: string; tag_id: string }>) tagsByCard.set(row.card_id, [...(tagsByCard.get(row.card_id) || []), row.tag_id])
  const cards = ids.flatMap((id) => { const row = byId.get(id); return row ? [storedCardFromRow(row, tagsByCard.get(id) || [])] : [] }) as GlobalCardPage['cards']
  const boardIds = [...new Set(cards.map((card) => card.boardId))]
  const boardRows = boardIds.length ? target.prepare(`SELECT b.*, COALESCE(m.active_card_count, 0) AS card_count, COALESCE(m.active_root_count, 0) AS root_card_count FROM boards b LEFT JOIN board_card_metrics m ON m.board_id = b.id WHERE b.id IN (${boardIds.map(() => '?').join(', ')})`).all(...boardIds) as unknown as Array<BoardRow & { card_count: number; root_card_count: number }> : []
  const boards: BoardShell[] = boardRows.map((row) => ({ id: row.id, projectId: row.project_id, status: 'active', statusChangedAt: row.status_changed_at || null, title: row.title, titleAutoGenerated: Boolean(row.title_auto_generated), color: row.color, sort: row.sort, height: row.height, executionMode: row.execution_mode === 'serial' ? 'serial' : 'parallel', focusMinutes: Number(row.focus_minutes) || 0, pomodoroCount: Number(row.pomodoro_count) || 0, filter: { waiting: Boolean(row.filter_pending), staged: Boolean(row.filter_staged), in_progress: Boolean(row.filter_in_progress), done: Boolean(row.filter_done), abandoned: Boolean(row.filter_abandoned), deleted: false }, cardCount: Number(row.card_count) || 0, rootCardCount: Number(row.root_card_count) || 0 }))
  const last = pageRows[pageRows.length - 1]
  return { cards, boards, total: Math.max(0, Number(rows[0]?.total_count) || 0), nextCursor: hasMore ? { time: last.updated_at, id: last.id } : null }
}

/**
 * First paint reads only the system inbox plus the first kanbans of the last
 * active project. All other active data is described by ids and hydrated in
 * renderer-idle batches, so SQLite materialization and IPC cloning are bounded.
 */
export function loadInitialBoardState(): StoredState {
  const target = currentDatabase()
  const navigationRow = target.prepare("SELECT value_json FROM app_state WHERE key = 'navigation'").get() as { value_json?: string } | undefined
  let requestedProjectId: string | null = null
  let lastView: StoredState['lastView'] = 'boards'
  try {
    const navigation = navigationRow?.value_json ? JSON.parse(navigationRow.value_json) as { lastProjectId?: unknown; lastView?: unknown } : null
    requestedProjectId = typeof navigation?.lastProjectId === 'string' && navigation.lastProjectId ? navigation.lastProjectId : null
    if (isPersistedAppView(navigation?.lastView)) lastView = navigation.lastView
  } catch { /* The regular reader will apply safe navigation defaults. */ }
  const activeProjects = target.prepare(`
    SELECT id FROM projects
    WHERE archived_at IS NULL AND deleted_at IS NULL
    ORDER BY sort, id
  `).all() as Array<{ id: string }>
  const activeProjectIds = activeProjects.map((row) => row.id)
  const selectedProjectId = requestedProjectId && activeProjectIds.includes(requestedProjectId)
    ? requestedProjectId
    : activeProjectIds[0] || null
  // Load settings/projects/tags without materializing any card collection.
  // Kanban shells and root pages are assembled below from bounded queries.
  const state = loadWorkspaceShellState()
  const shells = [
    ...loadProjectBoardShells(''),
    ...(selectedProjectId && lastView !== 'inbox' ? loadProjectBoardShells(selectedProjectId) : [])
  ]
  const initialPageIds = new Set(shells
    .filter((shell) => shell.cardCount > 0)
    .slice(0, selectedProjectId && lastView !== 'inbox' ? 5 : 1)
    .map((shell) => shell.id))
  const boardPageCursors: NonNullable<StoredState['boardPageCursors']> = {}
  const boardCardCounts = Object.fromEntries(shells.map((shell) => [shell.id, shell.cardCount]))
  const boards = shells.map((shell) => {
    const { rootCardCount: _rootCardCount, cardCount: _cardCount, ...metadata } = shell
    if (!initialPageIds.has(shell.id)) return { ...metadata, cards: [] }
    const page = loadBoardCardPage(shell.id, null, 30)
    boardPageCursors[shell.id] = page.nextCursor
    return { ...metadata, cards: page.cards }
  })
  const remainingSelectedBoards = shells
    .filter((shell) => shell.cardCount > 0 && !initialPageIds.has(shell.id))
    .map((shell) => shell.id)
  const representedProjectIds = new Set(shells.map((shell) => shell.projectId).filter(Boolean))
  const inactiveProjectIds = state.projects.filter((project) => Boolean(project.archivedAt || project.deletedAt)).map((project) => project.id)
  return {
    ...state,
    boards,
    deferredProjectIds: inactiveProjectIds,
    backgroundProjectIds: activeProjectIds.filter((id) => !representedProjectIds.has(id)),
    deferredBoardIds: remainingSelectedBoards,
    boardPageCursors,
    pagedBoardIds: shells
      .filter((shell) => shell.cardCount > 0 && (!initialPageIds.has(shell.id) || boardPageCursors[shell.id] !== null))
      .map((shell) => shell.id),
    boardCardCounts,
    lastProjectId: selectedProjectId
  }
}
