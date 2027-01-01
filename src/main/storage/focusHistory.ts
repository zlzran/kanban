import type { FocusHistoryPage, FocusHistoryQuery } from '../../shared/types'
import { currentDatabase } from './connection'

// A read-only desktop report. No history snapshots or additional synced state.
export function loadFocusHistory(query: FocusHistoryQuery, locked: string[]): FocusHistoryPage {
  const { projectId, boardId, cardId, kind, days, before, distribution, statistics } = query
  if ((cardId !== undefined && (typeof cardId !== 'string' || !cardId)) || typeof projectId !== 'string' || typeof boardId !== 'string' ||
    !['', 'global', 'card', 'board', 'project'].includes(kind) || ![0, 1, 7, 30].includes(days) ||
    (before && (typeof before.id !== 'string' || typeof before.completedAt !== 'string'))) throw new TypeError('Invalid filters')
  if (statistics && (distribution || projectId || boardId || cardId || kind || days ||
    !['minutes', 'sessions'].includes(statistics.metric) || !Array.isArray(statistics.projectIds) ||
    statistics.projectIds.length > 1000 || !statistics.projectIds.every(id => typeof id === 'string' && id))) {
    throw new TypeError('Invalid statistics scope')
  }
  const range = distribution ?? statistics?.range
  if (range && (days || ![range.start, range.end].every(value =>
    typeof value === 'string' && Number.isFinite(Date.parse(value))) || range.start >= range.end)) {
    throw new TypeError('Invalid focus range')
  }
  const db = currentDatabase()
  const hidden = new Set(locked)
  const projects = cardId || distribution || statistics ? [] : (db.prepare('SELECT id,title FROM projects ORDER BY sort,id').all() as FocusHistoryPage['projects'])
    .filter(p => !hidden.has(p.id))
  const boards = cardId || distribution || statistics ? [] : (db.prepare('SELECT id,title,project_id AS projectId FROM boards ORDER BY sort,id').all() as FocusHistoryPage['boards'])
    .filter(b => !hidden.has(b.projectId))
  const args: string[] = []
  const where = ["COALESCE(c.card_type,'') <> 'note'"]
  if (locked.length) {
    const placeholders = locked.map(() => '?').join(',')
    for (const field of ['fr.project_id', 'b.project_id', "CASE WHEN fr.target_type='project' THEN fr.target_id END"]) {
      where.push(`(${field} IS NULL OR ${field} NOT IN (${placeholders}))`)
      args.push(...locked)
    }
  }
  const legacy = "(fr.id GLOB 'legacy-card-*' OR fr.id GLOB 'legacy-board-*' OR fr.id GLOB 'legacy-project-*')"
  if (statistics?.projectIds.length) {
    where.push('fr.project_id IN (SELECT value FROM json_each(?))')
    args.push(JSON.stringify(statistics.projectIds))
  }
  if (statistics?.metric === 'sessions') where.push('NOT ' + legacy)
  if (range) {
    where.push('fr.completed_at >= ? AND fr.completed_at < ?')
    args.push(range.start, range.end)
    if (distribution && !projectId) where.push("COALESCE(fr.project_id,'') = ''")
  }
  if (cardId) {
    where.push("fr.target_type = 'card' AND fr.target_id = ?")
    args.push(cardId)
  }
  if (projectId) { where.push('fr.project_id = ?'); args.push(projectId) }
  if (boardId) { where.push('b.id = ?'); args.push(boardId) }
  if (kind) { where.push('fr.target_type = ?'); args.push(kind) }
  if (days) {
    const start = new Date()
    start.setHours(0, 0, 0, 0)
    start.setDate(start.getDate() - days + 1)
    where.push('fr.completed_at >= ?')
    args.push(start.toISOString())
  }
  const from = `FROM focus_records fr
    LEFT JOIN ${db.prepare("SELECT 1 FROM sqlite_schema WHERE name='ys_owned_items'").get() ? 'ys_owned_items' : 'workspace_items'} c ON fr.target_type='card' AND c.id=fr.target_id
    LEFT JOIN boards b ON b.id=CASE fr.target_type WHEN 'card' THEN c.board_id WHEN 'board' THEN fr.target_id END
    LEFT JOIN projects p ON p.id=CASE WHEN fr.target_type='project' THEN fr.target_id ELSE fr.project_id END
    WHERE ${where.join(' AND ')}`
  const day = "date(fr.completed_at,'localtime')"
  const summary = db.prepare(`SELECT COALESCE(SUM(fr.minutes),0) minutes,
    COUNT(*) FILTER (WHERE NOT ${legacy}) sessions,
    COUNT(DISTINCT CASE WHEN NOT ${legacy} THEN ${day} END) activeDays,
    COALESCE(SUM(fr.minutes) FILTER (WHERE ${legacy}),0) legacyMinutes
    ${from}`).get(...args) as FocusHistoryPage['summary']
  const rows = db.prepare(`SELECT fr.id, fr.completed_at completedAt, fr.minutes, fr.target_type kind,
    COALESCE((SELECT title FROM task_cards WHERE id=c.id),'') title, COALESCE(p.title,'') projectTitle, COALESCE(b.title,'') boardTitle,
    COALESCE(fr.journal,'') journal, ${legacy} legacy ${from}
    ${before ? 'AND (fr.completed_at,fr.id) < (?,?)' : ''}
    ORDER BY fr.completed_at DESC, fr.id DESC LIMIT 51`).all(...args,
    ...(before ? [before.completedAt, before.id] : [])) as FocusHistoryPage['rows']
  return { ...(cardId ? { cardId } : {}), projects, boards, summary, rows: rows.slice(0, 50), more: rows.length > 50 }
}
