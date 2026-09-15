import type { DatabaseSync } from 'node:sqlite'

// Pure schema setup + column migrations for a freshly-opened (or brand-new) db.
// No access to global connection/state — operates entirely on its argument.
export function ensureSchema(target: DatabaseSync): void {
  target.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS metadata (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      title_auto_generated INTEGER NOT NULL DEFAULT 0,
      color TEXT NOT NULL DEFAULT '',
      sort INTEGER NOT NULL DEFAULT 0,
      focus_minutes REAL NOT NULL DEFAULT 0,
      pomodoro_count REAL NOT NULL DEFAULT 0,
      record_version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT,
      archived_at TEXT
    );

    CREATE TABLE IF NOT EXISTS boards (
      id TEXT PRIMARY KEY,
      project_id TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      status_changed_at TEXT,
      title TEXT NOT NULL,
      title_auto_generated INTEGER NOT NULL DEFAULT 0,
      color TEXT NOT NULL DEFAULT '',
      sort INTEGER NOT NULL DEFAULT 0,
      height INTEGER,
      execution_mode TEXT NOT NULL DEFAULT 'parallel',
      focus_minutes REAL NOT NULL DEFAULT 0,
      pomodoro_count REAL NOT NULL DEFAULT 0,
      filter_pending INTEGER NOT NULL DEFAULT 1,
      filter_staged INTEGER NOT NULL DEFAULT 0,
      filter_in_progress INTEGER NOT NULL DEFAULT 1,
      filter_done INTEGER NOT NULL DEFAULT 0,
      filter_abandoned INTEGER NOT NULL DEFAULT 0,
      filter_deleted INTEGER NOT NULL DEFAULT 0,
      record_version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    );

    CREATE TABLE IF NOT EXISTS cards (
      id TEXT PRIMARY KEY,
      board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
      parent_id TEXT,
      title TEXT NOT NULL,
      title_auto_generated INTEGER NOT NULL DEFAULT 0,
      content TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'in_progress',
      status_before_delete TEXT,
      status_changed_at TEXT,
      flagged INTEGER NOT NULL DEFAULT 0,
      due_at TEXT,
      trigger_at TEXT,
      available_at TEXT,
      started_at TEXT,
      repeat_enabled INTEGER NOT NULL DEFAULT 0,
      repeat_instance INTEGER NOT NULL DEFAULT 0,
      is_directory INTEGER NOT NULL DEFAULT 0,
      repeat_interval INTEGER NOT NULL DEFAULT 1,
      repeat_unit TEXT NOT NULL DEFAULT 'day',
      repeat_start TEXT,
      repeat_weekdays TEXT NOT NULL DEFAULT '[]',
      repeat_month_days TEXT NOT NULL DEFAULT '[]',
      repeat_auto_abandon_enabled INTEGER NOT NULL DEFAULT 0,
      repeat_auto_abandon_after INTEGER NOT NULL DEFAULT 1,
      repeat_due_enabled INTEGER NOT NULL DEFAULT 0,
      repeat_due_interval INTEGER NOT NULL DEFAULT 1,
      repeat_due_unit TEXT NOT NULL DEFAULT 'hour',
      repeat_cycle_interval INTEGER,
      repeat_cycle_unit TEXT,
      child_mode TEXT NOT NULL DEFAULT 'parallel',
      sort REAL NOT NULL DEFAULT 0,
      focus_minutes INTEGER NOT NULL DEFAULT 0,
      pomodoro_count INTEGER NOT NULL DEFAULT 0,
      record_version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_cards_board_sort ON cards(board_id, sort, id);
    CREATE INDEX IF NOT EXISTS idx_cards_parent ON cards(parent_id);
    CREATE INDEX IF NOT EXISTS idx_cards_updated ON cards(updated_at);

    CREATE TABLE IF NOT EXISTS card_dependencies (
      card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
      prerequisite_card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (card_id, prerequisite_card_id)
    );

    CREATE INDEX IF NOT EXISTS idx_card_dependencies_prerequisite ON card_dependencies(prerequisite_card_id, card_id);

    CREATE TABLE IF NOT EXISTS tags (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      title_auto_generated INTEGER NOT NULL DEFAULT 0,
      parent_id TEXT,
      sort INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    );

    CREATE TABLE IF NOT EXISTS card_tags (
      card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
      tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
      PRIMARY KEY (card_id, tag_id)
    );

    CREATE INDEX IF NOT EXISTS idx_tags_parent_sort ON tags(parent_id, sort, id);
    CREATE INDEX IF NOT EXISTS idx_card_tags_tag ON card_tags(tag_id, card_id);

    CREATE TABLE IF NOT EXISTS app_state (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS focus_records (
      id TEXT PRIMARY KEY,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      project_id TEXT,
      completed_at TEXT NOT NULL,
      minutes REAL NOT NULL DEFAULT 0,
      pomodoros REAL NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_focus_records_completed_at ON focus_records(completed_at);

    CREATE TABLE IF NOT EXISTS sync_outbox (
      operation_id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      synced_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_sync_outbox_pending ON sync_outbox(synced_at, created_at);
  `)
  const boardColumns = target.prepare('PRAGMA table_info(boards)').all() as unknown as Array<{ name: string }>
  if (!boardColumns.some((column) => column.name === 'project_id')) target.exec('ALTER TABLE boards ADD COLUMN project_id TEXT')
  if (!boardColumns.some((column) => column.name === 'height')) target.exec('ALTER TABLE boards ADD COLUMN height INTEGER')
  if (!boardColumns.some((column) => column.name === 'execution_mode')) target.exec("ALTER TABLE boards ADD COLUMN execution_mode TEXT NOT NULL DEFAULT 'parallel'")
  if (!boardColumns.some((column) => column.name === 'focus_minutes')) target.exec('ALTER TABLE boards ADD COLUMN focus_minutes REAL NOT NULL DEFAULT 0')
  if (!boardColumns.some((column) => column.name === 'pomodoro_count')) target.exec('ALTER TABLE boards ADD COLUMN pomodoro_count REAL NOT NULL DEFAULT 0')
  if (!boardColumns.some((column) => column.name === 'filter_pending')) target.exec('ALTER TABLE boards ADD COLUMN filter_pending INTEGER NOT NULL DEFAULT 1')
  if (!boardColumns.some((column) => column.name === 'status')) {
    target.exec("ALTER TABLE boards ADD COLUMN status TEXT NOT NULL DEFAULT 'active'")
    target.exec("UPDATE boards SET status = 'deleted' WHERE deleted_at IS NOT NULL")
  }
  if (!boardColumns.some((column) => column.name === 'status_changed_at')) target.exec('ALTER TABLE boards ADD COLUMN status_changed_at TEXT')
  const projectColumns = target.prepare('PRAGMA table_info(projects)').all() as unknown as Array<{ name: string }>
  if (!projectColumns.some((column) => column.name === 'archived_at')) target.exec('ALTER TABLE projects ADD COLUMN archived_at TEXT')
  if (!projectColumns.some((column) => column.name === 'focus_minutes')) target.exec('ALTER TABLE projects ADD COLUMN focus_minutes REAL NOT NULL DEFAULT 0')
  if (!projectColumns.some((column) => column.name === 'pomodoro_count')) target.exec('ALTER TABLE projects ADD COLUMN pomodoro_count REAL NOT NULL DEFAULT 0')
  if (!projectColumns.some((column) => column.name === 'title_auto_generated')) {
    target.exec('ALTER TABLE projects ADD COLUMN title_auto_generated INTEGER NOT NULL DEFAULT 0')
    target.exec("UPDATE projects SET title_auto_generated = 1 WHERE id = 'default-project'")
  }
  if (!boardColumns.some((column) => column.name === 'title_auto_generated')) {
    target.exec('ALTER TABLE boards ADD COLUMN title_auto_generated INTEGER NOT NULL DEFAULT 0')
    target.exec("UPDATE boards SET title_auto_generated = 1 WHERE id = '__cardex_inbox__'")
  }
  const cardColumns = target.prepare('PRAGMA table_info(cards)').all() as unknown as Array<{ name: string }>
  if (!cardColumns.some((column) => column.name === 'title_auto_generated')) {
    target.exec('ALTER TABLE cards ADD COLUMN title_auto_generated INTEGER NOT NULL DEFAULT 0')
  }
  if (!cardColumns.some((column) => column.name === 'repeat_start')) target.exec('ALTER TABLE cards ADD COLUMN repeat_start TEXT')
  if (!cardColumns.some((column) => column.name === 'repeat_instance')) {
    target.exec('ALTER TABLE cards ADD COLUMN repeat_instance INTEGER NOT NULL DEFAULT 0')
    target.exec(`UPDATE cards SET repeat_instance = 1
      WHERE parent_id IN (SELECT id FROM cards WHERE repeat_start IS NOT NULL)
        AND due_at IS NOT NULL`)
  }
  if (!cardColumns.some((column) => column.name === 'trigger_at')) {
    target.exec('ALTER TABLE cards ADD COLUMN trigger_at TEXT')
    target.exec('UPDATE cards SET trigger_at = due_at WHERE repeat_instance = 1')
  }
  if (!cardColumns.some((column) => column.name === 'is_directory')) {
    target.exec('ALTER TABLE cards ADD COLUMN is_directory INTEGER NOT NULL DEFAULT 0')
  }
  target.exec('UPDATE cards SET is_directory = 1 WHERE repeat_enabled = 1')
  if (!cardColumns.some((column) => column.name === 'repeat_weekdays')) target.exec("ALTER TABLE cards ADD COLUMN repeat_weekdays TEXT NOT NULL DEFAULT '[]'")
  if (!cardColumns.some((column) => column.name === 'repeat_month_days')) target.exec("ALTER TABLE cards ADD COLUMN repeat_month_days TEXT NOT NULL DEFAULT '[]'")
  if (!cardColumns.some((column) => column.name === 'repeat_auto_abandon_enabled')) target.exec('ALTER TABLE cards ADD COLUMN repeat_auto_abandon_enabled INTEGER NOT NULL DEFAULT 0')
  if (!cardColumns.some((column) => column.name === 'repeat_auto_abandon_after')) target.exec('ALTER TABLE cards ADD COLUMN repeat_auto_abandon_after INTEGER NOT NULL DEFAULT 1')
  if (!cardColumns.some((column) => column.name === 'repeat_due_enabled')) {
    target.exec('ALTER TABLE cards ADD COLUMN repeat_due_enabled INTEGER NOT NULL DEFAULT 0')
    target.exec('UPDATE cards SET repeat_due_enabled = 1 WHERE repeat_enabled = 1')
  }
  if (!cardColumns.some((column) => column.name === 'repeat_due_interval')) {
    target.exec('ALTER TABLE cards ADD COLUMN repeat_due_interval INTEGER NOT NULL DEFAULT 1')
    target.exec("UPDATE cards SET repeat_due_interval = CASE WHEN repeat_unit IN ('minute', 'hour') THEN 50 ELSE 10 END WHERE repeat_enabled = 1")
  }
  if (!cardColumns.some((column) => column.name === 'repeat_due_unit')) {
    target.exec("ALTER TABLE cards ADD COLUMN repeat_due_unit TEXT NOT NULL DEFAULT 'hour'")
    target.exec("UPDATE cards SET repeat_due_unit = CASE WHEN repeat_unit IN ('minute', 'hour') THEN 'minute' ELSE 'hour' END WHERE repeat_enabled = 1")
  }
  if (!cardColumns.some((column) => column.name === 'repeat_cycle_interval')) target.exec('ALTER TABLE cards ADD COLUMN repeat_cycle_interval INTEGER')
  if (!cardColumns.some((column) => column.name === 'repeat_cycle_unit')) target.exec('ALTER TABLE cards ADD COLUMN repeat_cycle_unit TEXT')
  target.exec(`UPDATE cards
    SET repeat_cycle_interval = COALESCE(repeat_cycle_interval, (SELECT repeat_interval FROM cards AS parent WHERE parent.id = cards.parent_id), 1),
        repeat_cycle_unit = COALESCE(repeat_cycle_unit, (SELECT repeat_unit FROM cards AS parent WHERE parent.id = cards.parent_id), 'day')
    WHERE repeat_instance = 1 AND (repeat_cycle_interval IS NULL OR repeat_cycle_unit IS NULL)`)
  if (!cardColumns.some((column) => column.name === 'child_mode')) {
    target.exec("ALTER TABLE cards ADD COLUMN child_mode TEXT NOT NULL DEFAULT 'parallel'")
    target.exec("UPDATE cards SET child_mode = 'serial' WHERE repeat_enabled = 1")
  }
  if (!cardColumns.some((column) => column.name === 'status_before_delete')) target.exec('ALTER TABLE cards ADD COLUMN status_before_delete TEXT')
  if (!cardColumns.some((column) => column.name === 'status_changed_at')) target.exec('ALTER TABLE cards ADD COLUMN status_changed_at TEXT')
  if (!cardColumns.some((column) => column.name === 'available_at')) target.exec('ALTER TABLE cards ADD COLUMN available_at TEXT')
  if (!cardColumns.some((column) => column.name === 'started_at')) target.exec('ALTER TABLE cards ADD COLUMN started_at TEXT')
  if (!boardColumns.some((column) => column.name === 'filter_abandoned')) target.exec('ALTER TABLE boards ADD COLUMN filter_abandoned INTEGER NOT NULL DEFAULT 0')
  target.exec("UPDATE cards SET status = 'in_progress' WHERE status = 'pending'")
  target.exec("UPDATE cards SET status_before_delete = 'in_progress' WHERE status_before_delete = 'pending'")
  target.exec('DELETE FROM card_dependencies')
  const tagColumns = target.prepare('PRAGMA table_info(tags)').all() as unknown as Array<{ name: string }>
  if (!tagColumns.some((column) => column.name === 'deleted_at')) target.exec('ALTER TABLE tags ADD COLUMN deleted_at TEXT')
  if (!tagColumns.some((column) => column.name === 'title_auto_generated')) {
    target.exec('ALTER TABLE tags ADD COLUMN title_auto_generated INTEGER NOT NULL DEFAULT 0')
  }
  const focusRecordColumns = target.prepare('PRAGMA table_info(focus_records)').all() as unknown as Array<{ name: string }>
  if (!focusRecordColumns.some((column) => column.name === 'project_id')) {
    target.exec('ALTER TABLE focus_records ADD COLUMN project_id TEXT')
  }
  const focusRecordCount = (target.prepare('SELECT COUNT(*) AS count FROM focus_records').get() as { count: number }).count
  if (focusRecordCount === 0) {
    target.exec(`
      INSERT OR IGNORE INTO focus_records (id, target_type, target_id, project_id, completed_at, minutes, pomodoros)
      SELECT 'legacy-card-' || cards.id, 'card', cards.id, boards.project_id, cards.updated_at, cards.focus_minutes, cards.pomodoro_count
      FROM cards LEFT JOIN boards ON boards.id = cards.board_id
      WHERE cards.focus_minutes > 0 OR cards.pomodoro_count > 0;

      INSERT OR IGNORE INTO focus_records (id, target_type, target_id, project_id, completed_at, minutes, pomodoros)
      SELECT 'legacy-board-' || id, 'board', id, project_id, updated_at, focus_minutes, pomodoro_count
      FROM boards WHERE focus_minutes > 0 OR pomodoro_count > 0;

      INSERT OR IGNORE INTO focus_records (id, target_type, target_id, project_id, completed_at, minutes, pomodoros)
      SELECT 'legacy-project-' || id, 'project', id, id, updated_at, focus_minutes, pomodoro_count
      FROM projects WHERE focus_minutes > 0 OR pomodoro_count > 0;
    `)
  }
  target.exec(`
    UPDATE focus_records SET project_id = target_id
    WHERE project_id IS NULL AND target_type = 'project';
    UPDATE focus_records SET project_id = (SELECT project_id FROM boards WHERE boards.id = focus_records.target_id)
    WHERE project_id IS NULL AND target_type = 'board';
    UPDATE focus_records SET project_id = (
      SELECT boards.project_id FROM cards JOIN boards ON boards.id = cards.board_id
      WHERE cards.id = focus_records.target_id
    ) WHERE project_id IS NULL AND target_type = 'card';
  `)
  const boardCount = (target.prepare("SELECT COUNT(*) AS count FROM boards WHERE deleted_at IS NULL AND id <> '__cardex_inbox__'").get() as { count: number }).count
  const projectCount = (target.prepare('SELECT COUNT(*) AS count FROM projects WHERE deleted_at IS NULL').get() as { count: number }).count
  if (boardCount > 0 && projectCount === 0) {
    const now = new Date().toISOString()
    target.prepare('INSERT INTO projects (id, title, title_auto_generated, color, sort, created_at, updated_at) VALUES (?, ?, 1, ?, 0, ?, ?)')
      .run('default-project', '默认项目', '#657df0', now, now)
    target.prepare("UPDATE boards SET project_id = ? WHERE id <> '__cardex_inbox__' AND (project_id IS NULL OR project_id = ?)").run('default-project', '')
  }
}
