import type { DatabaseSync } from 'node:sqlite'
import { ensureNoteBlockMetadata } from './migrations/002NoteBlockMetadata'

export function ensureNoteVersionSchema(target: DatabaseSync): void {
  // The Go kernel and Electron can briefly be adjacent SQLite writers. Give
  // version operations the same bounded opportunity to wait for the active
  // transaction instead of surfacing a transient SQLITE_BUSY to the user.
  target.exec(`PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS note_versions (
    id TEXT PRIMARY KEY,note_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,format TEXT NOT NULL,
    schema_version INTEGER NOT NULL DEFAULT 1,document_json TEXT,markdown TEXT NOT NULL DEFAULT '',
    plain_text TEXT NOT NULL DEFAULT '',source_revision INTEGER NOT NULL DEFAULT 0,kind TEXT NOT NULL,name TEXT,
    pinned INTEGER NOT NULL DEFAULT 0,content_hash TEXT NOT NULL,asset_manifest_json TEXT NOT NULL DEFAULT '[]',created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_note_versions_note_created ON note_versions(note_id,created_at DESC,id DESC);`)
  const columns = target.prepare('PRAGMA table_info(note_versions)').all() as Array<{ name: string }>
  if (!columns.some((column) => column.name === 'asset_manifest_json')) {
    target.exec("ALTER TABLE note_versions ADD COLUMN asset_manifest_json TEXT NOT NULL DEFAULT '[]'")
  }
}

function ensureCardSearchIndex(target: DatabaseSync): void {
  const existing = target.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cards_fts'").get()
  if (!existing) {
    // The trigram tokenizer preserves the existing substring-search behavior
    // for Chinese and Latin text while allowing SQLite to avoid table scans.
    target.exec("CREATE VIRTUAL TABLE cards_fts USING fts5(title, content, content='cards', content_rowid='rowid', tokenize='trigram')")
    target.exec("INSERT INTO cards_fts(cards_fts) VALUES('rebuild')")
  }
  target.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_cards_fts_insert AFTER INSERT ON cards BEGIN
      INSERT INTO cards_fts(rowid, title, content) VALUES (NEW.rowid, NEW.title, NEW.content);
    END;
    CREATE TRIGGER IF NOT EXISTS trg_cards_fts_delete AFTER DELETE ON cards BEGIN
      INSERT INTO cards_fts(cards_fts, rowid, title, content) VALUES ('delete', OLD.rowid, OLD.title, OLD.content);
    END;
    CREATE TRIGGER IF NOT EXISTS trg_cards_fts_update AFTER UPDATE OF title, content ON cards BEGIN
      INSERT INTO cards_fts(cards_fts, rowid, title, content) VALUES ('delete', OLD.rowid, OLD.title, OLD.content);
      INSERT INTO cards_fts(rowid, title, content) VALUES (NEW.rowid, NEW.title, NEW.content);
    END;
  `)
}

function repairLegacyCrossTypeHierarchy(target: DatabaseSync): number {
  const rows = target.prepare(`SELECT child.id AS child_id,child.board_id AS child_board,child.card_type AS child_type,
      child.repeat_instance,child.generated_by_rule_id,parent.id AS parent_id,parent.board_id AS parent_board,
      parent.card_type AS parent_type,parent.repeat_enabled
    FROM cards child JOIN cards parent ON parent.id=child.parent_id`).all() as unknown as Array<{
      child_id: string; child_board: string; child_type: string; repeat_instance: number; generated_by_rule_id: string | null
      parent_id: string; parent_board: string; parent_type: string; repeat_enabled: number
    }>
  const invalid = rows.filter((row) => {
    if (row.child_board !== row.parent_board) return true
    if (row.parent_type === 'directory') return false
    if (row.parent_type === 'note') return row.child_type !== 'note'
    if (row.parent_type === 'task') return row.child_type !== 'task' || Boolean(row.repeat_enabled)
    if (row.parent_type === 'recurrence_rule') {
      return row.child_type !== 'task' || !row.repeat_instance || row.generated_by_rule_id !== row.parent_id
    }
    return true
  })
  if (!invalid.length) return 0
  const now = new Date().toISOString()
  target.exec('BEGIN IMMEDIATE')
  try {
    const detach = target.prepare(`UPDATE cards SET parent_id=NULL,updated_at=?,record_version=record_version+1 WHERE id=?`)
    const insertReference = target.prepare(`INSERT OR IGNORE INTO entity_references
      (source_type,source_id,source_note_id,target_type,target_id,reference_kind,created_at)
      VALUES('card',?,NULL,'note',?,'supporting_note',?)`)
    const insertRelation = target.prepare(`INSERT OR IGNORE INTO card_relations
      (id,source_card_id,target_type,target_id,relation_kind,deleted_at,created_at,updated_at)
      VALUES(?,?,'note',?,'supporting_note',NULL,?,?)`)
    const affectedSources = new Set<string>()
    for (const row of invalid) {
      detach.run(now, row.child_id)
      const source = row.parent_type === 'task' && row.child_type === 'note' ? row.parent_id
        : row.parent_type === 'note' && row.child_type === 'task' ? row.child_id : null
      const note = row.parent_type === 'task' && row.child_type === 'note' ? row.child_id
        : row.parent_type === 'note' && row.child_type === 'task' ? row.parent_id : null
      if (!source || !note) continue
      const relationId = `relation-v1:${source}:note:${note}:supporting_note`
      insertReference.run(source, note, now)
      insertRelation.run(relationId, source, note, now, now)
      affectedSources.add(source)
    }
    const refreshCount = target.prepare(`UPDATE cards SET reference_count=(SELECT COUNT(*) FROM entity_references
      WHERE source_type='card' AND source_id=?) WHERE id=?`)
    for (const source of affectedSources) refreshCount.run(source, source)
    target.prepare("DELETE FROM metadata WHERE key IN ('sync_baseline_cursor','sync_baseline_complete')").run()
    target.exec('COMMIT')
    return invalid.length
  } catch (error) {
    try { target.exec('ROLLBACK') } catch { /* transaction already closed */ }
    throw error
  }
}

/**
 * Development builds before the product rename persisted branded inbox ids.
 * Move every reference before removing the obsolete kanban rows. A savepoint
 * keeps the migration atomic even when ensureSchema is called by a caller
 * that already owns a transaction.
 */
export function migrateLegacyInboxIds(target: DatabaseSync): void {
  target.exec('SAVEPOINT migrate_legacy_inbox_ids')
  try {
    target.exec(`
      UPDATE cards SET board_id = '__yishankanban_inbox__'
        WHERE board_id = '__cardex_inbox__';
      UPDATE cards SET board_id = '__yishankanban_project_inbox__:' || substr(board_id, length('__cardex_project_inbox__:') + 1)
        WHERE board_id GLOB '__cardex_project_inbox__:*';
      UPDATE kernel_events SET kanban_id = '__yishankanban_inbox__'
        WHERE kanban_id = '__cardex_inbox__';
      UPDATE kernel_events SET kanban_id = '__yishankanban_project_inbox__:' || substr(kanban_id, length('__cardex_project_inbox__:') + 1)
        WHERE kanban_id GLOB '__cardex_project_inbox__:*';
      UPDATE focus_records SET target_id = '__yishankanban_inbox__'
        WHERE target_type = 'board' AND target_id = '__cardex_inbox__';
      UPDATE focus_records SET target_id = '__yishankanban_project_inbox__:' || substr(target_id, length('__cardex_project_inbox__:') + 1)
        WHERE target_type = 'board' AND target_id GLOB '__cardex_project_inbox__:*';
      DELETE FROM boards WHERE id = '__cardex_inbox__' OR id GLOB '__cardex_project_inbox__:*';
    `)
    target.exec('RELEASE SAVEPOINT migrate_legacy_inbox_ids')
  } catch (error) {
    try {
      target.exec('ROLLBACK TO SAVEPOINT migrate_legacy_inbox_ids')
      target.exec('RELEASE SAVEPOINT migrate_legacy_inbox_ids')
    } catch { /* preserve the original migration failure */ }
    throw error
  }
}

// Frozen v1 compatibility baseline for a freshly-opened or historical db.
// Do not add future structural changes here: add a numbered migration under
// storage/migrations instead. No global connection/state access is allowed.
const reminderTables = `CREATE TABLE IF NOT EXISTS reminders (
      id TEXT PRIMARY KEY,
      card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
      anchor TEXT NOT NULL CHECK(anchor IN ('start', 'due','at')),
      offset_minutes INTEGER NOT NULL DEFAULT 0,
      trigger_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'delivered', 'cancelled')),
      delivered_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      original_trigger_at TEXT, UNIQUE(card_id, anchor, offset_minutes)
    );
    CREATE INDEX IF NOT EXISTS idx_reminders_pending_time ON reminders(status, trigger_at, id);
    CREATE INDEX IF NOT EXISTS idx_reminders_card ON reminders(card_id, status);

    CREATE TABLE IF NOT EXISTS reminder_activity (
      id TEXT PRIMARY KEY,
      reminder_id TEXT NOT NULL,
      card_id TEXT NOT NULL,
      project_id TEXT,
      title TEXT NOT NULL DEFAULT '',
      anchor TEXT NOT NULL CHECK(anchor IN ('start', 'due','at')),
      scheduled_at TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('delivered', 'missed', 'snoozed')),
      read_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_reminder_activity_time ON reminder_activity(occurred_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_reminder_activity_unread ON reminder_activity(read_at, occurred_at DESC);`

export function ensureReminderSchema(target: DatabaseSync): void {
  const hadReminderSettings = Boolean(target.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='card_reminder_settings'"
  ).get())
  target.exec(`
    ${reminderTables}
    CREATE TABLE IF NOT EXISTS card_reminder_settings (
      card_id TEXT PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,
      specs_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL,
      record_version INTEGER NOT NULL DEFAULT 1,
      sync_revision INTEGER NOT NULL DEFAULT 0,
      last_modified_device_id TEXT
    );
  `)
  // Device-local. NULL means trigger_at is still the original schedule.
  if (!target.prepare("SELECT 1 FROM pragma_table_info('reminders') WHERE name='original_trigger_at'").get()) {
    target.exec('ALTER TABLE reminders ADD COLUMN original_trigger_at TEXT')
  }
  // SQLite cannot widen an existing CHECK constraint in place.
  if (target.prepare("SELECT 1 FROM sqlite_master WHERE name IN ('reminders','reminder_activity') AND instr(lower(sql),'check')>0 AND instr(sql,?)=0").get("'at'")) {
    target.exec('SAVEPOINT fixed_reminders')
    try {
      target.exec(`ALTER TABLE reminders RENAME TO reminders_before_fixed;
      ALTER TABLE reminder_activity RENAME TO activity_before_fixed;
      DROP INDEX IF EXISTS idx_reminders_pending_time;
      DROP INDEX IF EXISTS idx_reminders_card;
      DROP INDEX IF EXISTS idx_reminder_activity_time;
      DROP INDEX IF EXISTS idx_reminder_activity_unread;
      ${reminderTables}
      INSERT INTO reminders(id,card_id,anchor,offset_minutes,trigger_at,status,delivered_at,created_at,updated_at,original_trigger_at)
        SELECT id,card_id,anchor,offset_minutes,trigger_at,status,delivered_at,created_at,updated_at,original_trigger_at FROM reminders_before_fixed;
      INSERT INTO reminder_activity(id,reminder_id,card_id,project_id,title,anchor,scheduled_at,occurred_at,kind,read_at)
        SELECT id,reminder_id,card_id,project_id,title,anchor,scheduled_at,occurred_at,kind,read_at FROM activity_before_fixed;
      DROP TABLE activity_before_fixed;
      DROP TABLE reminders_before_fixed;`)
      target.exec('RELEASE fixed_reminders')
    } catch (error) {
      target.exec('ROLLBACK TO fixed_reminders; RELEASE fixed_reminders')
      throw error
    }
  }
  target.exec(`
    INSERT OR IGNORE INTO card_reminder_settings(card_id, specs_json, updated_at)
    SELECT card_id,
      json_group_array(json_object('anchor', anchor, 'offsetMinutes', offset_minutes)),
      MAX(updated_at)
    FROM reminders
    GROUP BY card_id
  `)
  if (!hadReminderSettings) {
    // A workspace whose old baseline was already published must revisit the
    // new entity phase so historical reminder settings reach other devices.
    target.prepare("DELETE FROM metadata WHERE key IN ('sync_baseline_cursor','sync_baseline_complete')").run()
  }
}

export function ensureSchema(target: DatabaseSync): void {
  target.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;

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
      sync_revision INTEGER NOT NULL DEFAULT 0,
      last_modified_device_id TEXT,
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
      sync_revision INTEGER NOT NULL DEFAULT 0,
      last_modified_device_id TEXT,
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
      reference_count INTEGER NOT NULL DEFAULT 0,
      kind TEXT NOT NULL DEFAULT 'task',
      card_type TEXT NOT NULL DEFAULT 'task',
      content_mode TEXT NOT NULL DEFAULT 'standard',
      execution_status TEXT NOT NULL DEFAULT 'in_progress',
      lifecycle_status TEXT NOT NULL DEFAULT 'normal',
      generated_by_rule_id TEXT,
      source_note_id TEXT,
      source_note_block_id TEXT,
      source_note_missing INTEGER NOT NULL DEFAULT 0,
      note_archived_at TEXT,
      status TEXT NOT NULL DEFAULT 'in_progress',
      status_before_delete TEXT,
      status_changed_at TEXT,
      flagged INTEGER NOT NULL DEFAULT 0,
      due_at TEXT,
      trigger_at TEXT,
      available_at TEXT,
      started_at TEXT,
      repeat_enabled INTEGER NOT NULL DEFAULT 0,
      repeat_paused INTEGER NOT NULL DEFAULT 0,
      repeat_paused_at TEXT,
      repeat_instance INTEGER NOT NULL DEFAULT 0,
      is_directory INTEGER NOT NULL DEFAULT 0,
      repeat_interval INTEGER NOT NULL DEFAULT 1,
      repeat_unit TEXT NOT NULL DEFAULT 'day',
      repeat_start TEXT,
      repeat_policy TEXT,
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
      sync_revision INTEGER NOT NULL DEFAULT 0,
      last_modified_device_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    );

    CREATE TABLE IF NOT EXISTS note_documents (
      note_id TEXT PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,
      format TEXT NOT NULL DEFAULT 'blocks_v1',
      schema_version INTEGER NOT NULL DEFAULT 1,
      document_json TEXT NOT NULL,
      markdown_projection TEXT NOT NULL DEFAULT '',
      plain_text_projection TEXT NOT NULL DEFAULT '',
      revision INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      record_version INTEGER NOT NULL DEFAULT 1,
      sync_revision INTEGER NOT NULL DEFAULT 0,
      last_modified_device_id TEXT
    );

    CREATE TABLE IF NOT EXISTS note_blocks (
      block_id TEXT PRIMARY KEY,
      note_id TEXT NOT NULL REFERENCES note_documents(note_id) ON DELETE CASCADE,
      parent_block_id TEXT,
      block_type TEXT NOT NULL,
      sort REAL NOT NULL DEFAULT 0,
      text_preview TEXT NOT NULL DEFAULT '',
      block_name TEXT NOT NULL DEFAULT '',
      aliases_json TEXT NOT NULL DEFAULT '[]',
      memo TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_note_blocks_note_parent_sort ON note_blocks(note_id, parent_block_id, sort, block_id);

    CREATE TABLE IF NOT EXISTS note_block_sync (
      block_id TEXT PRIMARY KEY,
      note_id TEXT NOT NULL REFERENCES note_documents(note_id) ON DELETE CASCADE,
      parent_block_id TEXT,
      block_type TEXT NOT NULL,
      sort REAL NOT NULL DEFAULT 0,
      block_json TEXT NOT NULL,
      deleted_at TEXT,
      updated_at TEXT NOT NULL,
      record_version INTEGER NOT NULL DEFAULT 1,
      sync_revision INTEGER NOT NULL DEFAULT 0,
      last_modified_device_id TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_note_block_sync_note_parent_sort
      ON note_block_sync(note_id, parent_block_id, sort, block_id);
    CREATE INDEX IF NOT EXISTS idx_note_block_sync_tombstones
      ON note_block_sync(deleted_at, updated_at, block_id);

    CREATE TABLE IF NOT EXISTS note_block_versions (
      id TEXT PRIMARY KEY,
      block_id TEXT NOT NULL,
      note_id TEXT NOT NULL,
      parent_block_id TEXT,
      block_type TEXT NOT NULL,
      sort REAL NOT NULL,
      block_json TEXT NOT NULL,
      source_device_id TEXT,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_note_block_versions_block_created
      ON note_block_versions(block_id, created_at DESC, id);

    CREATE TABLE IF NOT EXISTS note_versions (
      id TEXT PRIMARY KEY,
      note_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
      format TEXT NOT NULL,
      schema_version INTEGER NOT NULL DEFAULT 1,
      document_json TEXT,
      markdown TEXT NOT NULL DEFAULT '',
      plain_text TEXT NOT NULL DEFAULT '',
      source_revision INTEGER NOT NULL DEFAULT 0,
      kind TEXT NOT NULL,
      name TEXT,
      pinned INTEGER NOT NULL DEFAULT 0,
      content_hash TEXT NOT NULL,
      asset_manifest_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_note_versions_note_created
      ON note_versions(note_id, created_at DESC, id DESC);

    CREATE VIRTUAL TABLE IF NOT EXISTS note_blocks_fts USING fts5(
      block_id UNINDEXED,
      note_id UNINDEXED,
      text_preview,
      tokenize='trigram'
    );
    CREATE TRIGGER IF NOT EXISTS trg_note_blocks_fts_insert AFTER INSERT ON note_blocks BEGIN
      INSERT INTO note_blocks_fts(block_id, note_id, text_preview) VALUES (NEW.block_id, NEW.note_id, NEW.text_preview);
    END;
    CREATE TRIGGER IF NOT EXISTS trg_note_blocks_fts_delete AFTER DELETE ON note_blocks BEGIN
      DELETE FROM note_blocks_fts WHERE block_id = OLD.block_id;
    END;
    CREATE TRIGGER IF NOT EXISTS trg_note_blocks_fts_update AFTER UPDATE OF note_id, text_preview ON note_blocks BEGIN
      DELETE FROM note_blocks_fts WHERE block_id = OLD.block_id;
      INSERT INTO note_blocks_fts(block_id, note_id, text_preview) VALUES (NEW.block_id, NEW.note_id, NEW.text_preview);
    END;

    CREATE TABLE IF NOT EXISTS entity_references (
      source_type TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_note_id TEXT REFERENCES note_documents(note_id) ON DELETE CASCADE,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      reference_kind TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (source_type, source_id, target_type, target_id, reference_kind)
    );
    CREATE INDEX IF NOT EXISTS idx_entity_references_target ON entity_references(target_type, target_id, source_note_id);
    CREATE INDEX IF NOT EXISTS idx_entity_references_source ON entity_references(source_type, source_id);
    CREATE TRIGGER IF NOT EXISTS trg_card_reference_source_cleanup AFTER DELETE ON cards BEGIN
      DELETE FROM entity_references WHERE source_type = 'card' AND source_id = OLD.id;
    END;

    CREATE TABLE IF NOT EXISTS card_relations (
      id TEXT PRIMARY KEY,
      source_card_id TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      relation_kind TEXT NOT NULL,
      deleted_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      record_version INTEGER NOT NULL DEFAULT 1,
      sync_revision INTEGER NOT NULL DEFAULT 0,
      last_modified_device_id TEXT,
      UNIQUE(source_card_id, target_type, target_id, relation_kind)
    );
    CREATE INDEX IF NOT EXISTS idx_card_relations_source_active
      ON card_relations(source_card_id, deleted_at, created_at, id);
    CREATE INDEX IF NOT EXISTS idx_card_relations_target_active
      ON card_relations(target_type, target_id, deleted_at, created_at, id);

    CREATE TABLE IF NOT EXISTS board_card_metrics (
      board_id TEXT PRIMARY KEY REFERENCES boards(id) ON DELETE CASCADE,
      active_card_count INTEGER NOT NULL DEFAULT 0,
      active_root_count INTEGER NOT NULL DEFAULT 0,
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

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
      record_version INTEGER NOT NULL DEFAULT 1,
      sync_revision INTEGER NOT NULL DEFAULT 0,
      last_modified_device_id TEXT,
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

    CREATE TABLE IF NOT EXISTS kernel_commands (
      command_id TEXT PRIMARY KEY,
      response_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS kernel_events (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      command_id TEXT,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      project_id TEXT,
      kanban_id TEXT,
      changed_fields_json TEXT NOT NULL DEFAULT '[]',
      occurred_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_kernel_events_sequence ON kernel_events(sequence);

    CREATE TABLE IF NOT EXISTS app_state (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      record_version INTEGER NOT NULL DEFAULT 1,
      sync_revision INTEGER NOT NULL DEFAULT 0,
      last_modified_device_id TEXT
    );

    CREATE TABLE IF NOT EXISTS focus_records (
      id TEXT PRIMARY KEY,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      project_id TEXT,
      completed_at TEXT NOT NULL,
      minutes REAL NOT NULL DEFAULT 0,
      pomodoros REAL NOT NULL DEFAULT 0,
      record_version INTEGER NOT NULL DEFAULT 1,
      sync_revision INTEGER NOT NULL DEFAULT 0,
      last_modified_device_id TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_focus_records_completed_at ON focus_records(completed_at);
    CREATE INDEX IF NOT EXISTS idx_focus_records_project_completed ON focus_records(project_id, completed_at);
    CREATE INDEX IF NOT EXISTS idx_focus_records_target_completed ON focus_records(target_type, target_id, completed_at DESC);

    CREATE TABLE IF NOT EXISTS sync_outbox (
      operation_id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      synced_at TEXT,
      coalesce_key TEXT,
      base_revision INTEGER NOT NULL DEFAULT 0,
      entity_version INTEGER NOT NULL DEFAULT 1,
      device_id TEXT,
      retry_count INTEGER NOT NULL DEFAULT 0,
      next_attempt_at TEXT,
      last_error TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_sync_outbox_pending ON sync_outbox(synced_at, created_at);

    CREATE TABLE IF NOT EXISTS sync_inbox (
      change_id TEXT PRIMARY KEY,
      revision INTEGER NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      device_id TEXT,
      changed_at TEXT NOT NULL,
      base_revision INTEGER NOT NULL DEFAULT 0,
      entity_version INTEGER NOT NULL DEFAULT 1,
      applied_at TEXT,
      apply_error TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_sync_inbox_unapplied ON sync_inbox(applied_at, revision, change_id);

    CREATE TABLE IF NOT EXISTS sync_conflicts (
      id TEXT PRIMARY KEY,
      change_id TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      conflicting_fields_json TEXT NOT NULL,
      local_payload_json TEXT NOT NULL,
      remote_payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_sync_conflicts_unresolved
      ON sync_conflicts(resolved_at, created_at, entity_type, entity_id);

    CREATE TABLE IF NOT EXISTS sync_field_revisions (
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      field_path TEXT NOT NULL,
      revision INTEGER NOT NULL,
      device_id TEXT,
      PRIMARY KEY(entity_type, entity_id, field_path)
    );
    CREATE INDEX IF NOT EXISTS idx_sync_field_revisions_entity
      ON sync_field_revisions(entity_type, entity_id, revision);

    CREATE TABLE IF NOT EXISTS habits (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'boolean',
      target_value REAL NOT NULL DEFAULT 1,
      unit TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT '#4f9688',
      weekdays_json TEXT NOT NULL DEFAULT '[0,1,2,3,4,5,6]',
      month_days_json TEXT NOT NULL DEFAULT '[]',
      start_date TEXT NOT NULL,
      end_date TEXT,
      project_id TEXT,
      archived_at TEXT,
      deleted_at TEXT,
      record_version INTEGER NOT NULL DEFAULT 1,
      sync_revision INTEGER NOT NULL DEFAULT 0,
      last_modified_device_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_habits_active ON habits(archived_at, created_at, id);

    CREATE TABLE IF NOT EXISTS habit_checkins (
      habit_id TEXT NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      value REAL NOT NULL DEFAULT 0,
      completed INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      completed_at TEXT,
      record_version INTEGER NOT NULL DEFAULT 1,
      sync_revision INTEGER NOT NULL DEFAULT 0,
      last_modified_device_id TEXT,
      updated_at TEXT NOT NULL,
      target_at_checkin REAL,
      PRIMARY KEY (habit_id, date)
    );
    CREATE INDEX IF NOT EXISTS idx_habit_checkins_range ON habit_checkins(date, habit_id);

  `)
  ensureReminderSchema(target)
  ensureNoteBlockMetadata(target)
  ensureNoteVersionSchema(target)
  const noteBlockFtsCount = target.prepare('SELECT COUNT(*) AS count FROM note_blocks_fts').get() as { count: number }
  if (Number(noteBlockFtsCount.count) === 0) {
    target.exec('INSERT INTO note_blocks_fts (block_id, note_id, text_preview) SELECT block_id, note_id, text_preview FROM note_blocks')
  }
  const referenceColumns = target.prepare('PRAGMA table_info(entity_references)').all() as unknown as Array<{ name: string }>
  if (referenceColumns.length && !referenceColumns.some((column) => column.name === 'source_type')) {
    target.exec(`
      ALTER TABLE entity_references RENAME TO entity_references_legacy;
      DROP INDEX IF EXISTS idx_entity_references_target;
      DROP INDEX IF EXISTS idx_entity_references_source;
      CREATE TABLE entity_references (
        source_type TEXT NOT NULL,
        source_id TEXT NOT NULL,
        source_note_id TEXT REFERENCES note_documents(note_id) ON DELETE CASCADE,
        target_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        reference_kind TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (source_type, source_id, target_type, target_id, reference_kind)
      );
      INSERT OR IGNORE INTO entity_references
        (source_type, source_id, source_note_id, target_type, target_id, reference_kind, created_at)
      SELECT 'note_block', source_block_id, source_note_id, target_type, target_id, reference_kind, created_at
      FROM entity_references_legacy;
      DROP TABLE entity_references_legacy;
      CREATE INDEX idx_entity_references_target ON entity_references(target_type, target_id, source_note_id);
      CREATE INDEX idx_entity_references_source ON entity_references(source_type, source_id);
    `)
  }
  const migratedCardRelations = target.prepare(`INSERT OR IGNORE INTO card_relations
    (id, source_card_id, target_type, target_id, relation_kind, deleted_at, created_at, updated_at)
    SELECT 'relation-v1:' || source_id || ':' || target_type || ':' || target_id || ':' || reference_kind,
      source_id, target_type, target_id, reference_kind, NULL, created_at, created_at
    FROM entity_references
    WHERE source_type = 'card' AND reference_kind IN ('supporting_note', 'outcome_note', 'related')`).run()
  if (migratedCardRelations.changes) {
    // A workspace that completed its baseline before relations became an
    // independent entity must revisit the bounded baseline once. Existing
    // operations coalesce, so this remains entity-scoped rather than a snapshot.
    target.prepare("DELETE FROM metadata WHERE key IN ('sync_baseline_cursor','sync_baseline_complete')").run()
  }
  target.exec(`
    INSERT OR IGNORE INTO metadata (key, value) VALUES ('workspace_sync_id', lower(hex(randomblob(16))));
    INSERT OR IGNORE INTO metadata (key, value) VALUES ('replica_id', lower(hex(randomblob(16))));
  `)
  const repairVersionRow = target.prepare("SELECT value FROM metadata WHERE key = 'compatibility_repair_version'").get() as { value?: string } | undefined
  const runCompatibilityRepairs = Number(repairVersionRow?.value || 0) < 2
  const runHierarchyRelationRepairs = Number(repairVersionRow?.value || 0) < 3
  const boardColumns = target.prepare('PRAGMA table_info(boards)').all() as unknown as Array<{ name: string }>
  if (!boardColumns.some((column) => column.name === 'record_version')) target.exec('ALTER TABLE boards ADD COLUMN record_version INTEGER NOT NULL DEFAULT 1')
  if (!boardColumns.some((column) => column.name === 'sync_revision')) target.exec('ALTER TABLE boards ADD COLUMN sync_revision INTEGER NOT NULL DEFAULT 0')
  if (!boardColumns.some((column) => column.name === 'last_modified_device_id')) target.exec('ALTER TABLE boards ADD COLUMN last_modified_device_id TEXT')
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
  if (!boardColumns.some((column) => column.name === 'filter_abandoned')) target.exec('ALTER TABLE boards ADD COLUMN filter_abandoned INTEGER NOT NULL DEFAULT 0')
  const projectColumns = target.prepare('PRAGMA table_info(projects)').all() as unknown as Array<{ name: string }>
  if (!projectColumns.some((column) => column.name === 'record_version')) target.exec('ALTER TABLE projects ADD COLUMN record_version INTEGER NOT NULL DEFAULT 1')
  if (!projectColumns.some((column) => column.name === 'sync_revision')) target.exec('ALTER TABLE projects ADD COLUMN sync_revision INTEGER NOT NULL DEFAULT 0')
  if (!projectColumns.some((column) => column.name === 'last_modified_device_id')) target.exec('ALTER TABLE projects ADD COLUMN last_modified_device_id TEXT')
  if (!projectColumns.some((column) => column.name === 'archived_at')) target.exec('ALTER TABLE projects ADD COLUMN archived_at TEXT')
  if (!projectColumns.some((column) => column.name === 'focus_minutes')) target.exec('ALTER TABLE projects ADD COLUMN focus_minutes REAL NOT NULL DEFAULT 0')
  if (!projectColumns.some((column) => column.name === 'pomodoro_count')) target.exec('ALTER TABLE projects ADD COLUMN pomodoro_count REAL NOT NULL DEFAULT 0')
  const habitColumns = target.prepare('PRAGMA table_info(habits)').all() as unknown as Array<{ name: string }>
  if (!habitColumns.some((column) => column.name === 'deleted_at')) target.exec('ALTER TABLE habits ADD COLUMN deleted_at TEXT')
  if (!habitColumns.some((column) => column.name === 'month_days_json')) target.exec("ALTER TABLE habits ADD COLUMN month_days_json TEXT NOT NULL DEFAULT '[]'")
  target.exec('DROP INDEX IF EXISTS idx_habits_active; CREATE INDEX idx_habits_active ON habits(archived_at, deleted_at, created_at, id)')
  if (!projectColumns.some((column) => column.name === 'title_auto_generated')) {
    target.exec('ALTER TABLE projects ADD COLUMN title_auto_generated INTEGER NOT NULL DEFAULT 0')
    target.exec("UPDATE projects SET title_auto_generated = 1 WHERE id = 'default-project'")
  }
  if (!boardColumns.some((column) => column.name === 'title_auto_generated')) {
    target.exec('ALTER TABLE boards ADD COLUMN title_auto_generated INTEGER NOT NULL DEFAULT 0')
    target.exec("UPDATE boards SET title_auto_generated = 1 WHERE id = '__yishankanban_inbox__'")
  }
  // Older workspaces represented inboxes only as renderer-side shells. That
  // allowed a calendar card to appear optimistically and then disappear when
  // SQLite rejected its missing kanban foreign key. Inbox kanbans are fixed
  // workspace entities, so materialize any missing rows before reads/writes.
  target.exec(`
    INSERT OR IGNORE INTO boards (id, project_id, status, status_changed_at, title, title_auto_generated, color, sort, height,
      execution_mode, focus_minutes, pomodoro_count, filter_pending, filter_staged, filter_in_progress,
      filter_done, filter_abandoned, filter_deleted, created_at, updated_at, deleted_at)
    VALUES ('__yishankanban_inbox__', '', 'active', NULL, '__YISHANKANBAN_INBOX__', 1, '#aeb1b9', -1, NULL,
      'parallel', 0, 0, 1, 1, 1, 0, 0, 0,
      strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), NULL);

    INSERT OR IGNORE INTO boards (id, project_id, status, status_changed_at, title, title_auto_generated, color, sort, height,
      execution_mode, focus_minutes, pomodoro_count, filter_pending, filter_staged, filter_in_progress,
      filter_done, filter_abandoned, filter_deleted, created_at, updated_at, deleted_at)
    SELECT '__yishankanban_project_inbox__:' || id, id, 'active', NULL, '__YISHANKANBAN_INBOX__', 1, '#aeb1b9', -1, NULL,
      'parallel', 0, 0, 1, 1, 1, 0, 0, 0,
      strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), NULL
    FROM projects;
  `)
  // The pre-rename development builds persisted branded inbox ids. Reusing a
  // new branded id made the old fixed inbox look like an ordinary kanban and
  // created a duplicate inbox for every project. Merge those rows into the
  // current fixed inboxes before any user-facing reads; cards stay intact.
  migrateLegacyInboxIds(target)
  const cardColumns = target.prepare('PRAGMA table_info(cards)').all() as unknown as Array<{ name: string }>
  if (!cardColumns.some((column) => column.name === 'reference_count')) {
    target.exec('ALTER TABLE cards ADD COLUMN reference_count INTEGER NOT NULL DEFAULT 0')
    target.exec(`UPDATE cards SET reference_count = (
      SELECT COUNT(*) FROM entity_references r WHERE r.source_type = 'card' AND r.source_id = cards.id
    )`)
  }
  const noteDocumentColumns = target.prepare('PRAGMA table_info(note_documents)').all() as unknown as Array<{ name: string }>
  if (!noteDocumentColumns.some((column) => column.name === 'record_version')) target.exec('ALTER TABLE note_documents ADD COLUMN record_version INTEGER NOT NULL DEFAULT 1')
  if (!noteDocumentColumns.some((column) => column.name === 'sync_revision')) target.exec('ALTER TABLE note_documents ADD COLUMN sync_revision INTEGER NOT NULL DEFAULT 0')
  if (!noteDocumentColumns.some((column) => column.name === 'last_modified_device_id')) target.exec('ALTER TABLE note_documents ADD COLUMN last_modified_device_id TEXT')
  if (!cardColumns.some((column) => column.name === 'record_version')) target.exec('ALTER TABLE cards ADD COLUMN record_version INTEGER NOT NULL DEFAULT 1')
  if (!cardColumns.some((column) => column.name === 'sync_revision')) target.exec('ALTER TABLE cards ADD COLUMN sync_revision INTEGER NOT NULL DEFAULT 0')
  if (!cardColumns.some((column) => column.name === 'last_modified_device_id')) target.exec('ALTER TABLE cards ADD COLUMN last_modified_device_id TEXT')
  const needsCardTypeMigration = !cardColumns.some((column) => column.name === 'card_type')
  const needsContentModeMigration = !cardColumns.some((column) => column.name === 'content_mode')
  const needsExecutionStatusMigration = !cardColumns.some((column) => column.name === 'execution_status')
  const needsLifecycleStatusMigration = !cardColumns.some((column) => column.name === 'lifecycle_status')
  const needsGeneratedByRuleMigration = !cardColumns.some((column) => column.name === 'generated_by_rule_id')
  if (!cardColumns.some((column) => column.name === 'kind')) target.exec("ALTER TABLE cards ADD COLUMN kind TEXT NOT NULL DEFAULT 'task'")
  if (!cardColumns.some((column) => column.name === 'card_type')) target.exec("ALTER TABLE cards ADD COLUMN card_type TEXT NOT NULL DEFAULT 'task'")
  if (!cardColumns.some((column) => column.name === 'content_mode')) target.exec("ALTER TABLE cards ADD COLUMN content_mode TEXT NOT NULL DEFAULT 'standard'")
  if (!cardColumns.some((column) => column.name === 'execution_status')) target.exec("ALTER TABLE cards ADD COLUMN execution_status TEXT NOT NULL DEFAULT 'in_progress'")
  if (!cardColumns.some((column) => column.name === 'lifecycle_status')) target.exec("ALTER TABLE cards ADD COLUMN lifecycle_status TEXT NOT NULL DEFAULT 'normal'")
  if (!cardColumns.some((column) => column.name === 'generated_by_rule_id')) target.exec('ALTER TABLE cards ADD COLUMN generated_by_rule_id TEXT')
  if (!cardColumns.some((column) => column.name === 'source_note_id')) target.exec('ALTER TABLE cards ADD COLUMN source_note_id TEXT')
  if (!cardColumns.some((column) => column.name === 'source_note_block_id')) target.exec('ALTER TABLE cards ADD COLUMN source_note_block_id TEXT')
  if (!cardColumns.some((column) => column.name === 'source_note_missing')) target.exec('ALTER TABLE cards ADD COLUMN source_note_missing INTEGER NOT NULL DEFAULT 0')
  target.exec(`CREATE INDEX IF NOT EXISTS idx_cards_source_note_board_sort
    ON cards(source_note_id, board_id, sort, id) WHERE source_note_id IS NOT NULL`)
  target.exec(`
    DROP TRIGGER IF EXISTS trg_task_binding_source_insert;
    DROP TRIGGER IF EXISTS trg_task_binding_source_delete;
    CREATE TRIGGER trg_task_binding_source_insert AFTER INSERT ON entity_references
    WHEN NEW.target_type = 'card' AND NEW.reference_kind = 'task_binding' BEGIN
      UPDATE cards SET source_note_id = NEW.source_note_id, source_note_block_id = NEW.source_id, source_note_missing = 0
      WHERE id = NEW.target_id;
    END;
    CREATE TRIGGER trg_task_binding_source_delete AFTER DELETE ON entity_references
    WHEN OLD.target_type = 'card' AND OLD.reference_kind = 'task_binding' BEGIN
      UPDATE cards SET source_note_missing = 1
      WHERE id = OLD.target_id;
    END;
    UPDATE cards SET
      source_note_id = COALESCE((SELECT source_note_id FROM entity_references
        WHERE target_type = 'card' AND target_id = cards.id AND reference_kind = 'task_binding'
        ORDER BY created_at LIMIT 1), source_note_id),
      source_note_block_id = COALESCE((SELECT source_id FROM entity_references
        WHERE target_type = 'card' AND target_id = cards.id AND reference_kind = 'task_binding'
        ORDER BY created_at LIMIT 1), source_note_block_id),
      source_note_missing = CASE WHEN COALESCE(source_note_block_id, (SELECT source_id FROM entity_references
        WHERE target_type = 'card' AND target_id = cards.id AND reference_kind = 'task_binding'
        ORDER BY created_at LIMIT 1)) IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM entity_references WHERE target_type = 'card' AND target_id = cards.id AND reference_kind = 'task_binding'
      ) THEN 1 ELSE 0 END;
  `)
  if (!cardColumns.some((column) => column.name === 'note_archived_at')) target.exec('ALTER TABLE cards ADD COLUMN note_archived_at TEXT')
  if (!cardColumns.some((column) => column.name === 'title_auto_generated')) {
    target.exec('ALTER TABLE cards ADD COLUMN title_auto_generated INTEGER NOT NULL DEFAULT 0')
  }
  if (!cardColumns.some((column) => column.name === 'repeat_start')) target.exec('ALTER TABLE cards ADD COLUMN repeat_start TEXT')
  if (!cardColumns.some((column) => column.name === 'repeat_paused')) target.exec('ALTER TABLE cards ADD COLUMN repeat_paused INTEGER NOT NULL DEFAULT 0')
  if (!cardColumns.some((column) => column.name === 'repeat_paused_at')) target.exec('ALTER TABLE cards ADD COLUMN repeat_paused_at TEXT')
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
  if (runCompatibilityRepairs) target.exec('UPDATE cards SET is_directory = 1 WHERE repeat_enabled = 1 AND is_directory <> 1')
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
  if (runCompatibilityRepairs) target.exec(`UPDATE cards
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
  if (runCompatibilityRepairs) {
    target.exec("UPDATE cards SET status = 'in_progress' WHERE status = 'pending'")
    target.exec("UPDATE cards SET status_before_delete = 'in_progress' WHERE status_before_delete = 'pending'")
  }
  if (needsCardTypeMigration) target.exec("UPDATE cards SET card_type = CASE WHEN repeat_enabled = 1 THEN 'recurrence_rule' WHEN is_directory = 1 THEN 'directory' WHEN kind = 'note' THEN 'note' ELSE 'task' END")
  if (runCompatibilityRepairs) target.exec("UPDATE cards SET card_type = 'note' WHERE kind = 'note' AND card_type = 'task'")
  if (needsContentModeMigration) target.exec("UPDATE cards SET content_mode = CASE WHEN kind = 'note' THEN 'note' ELSE 'standard' END")
  if (needsExecutionStatusMigration) target.exec("UPDATE cards SET execution_status = CASE WHEN status = 'abandoned' THEN 'paused' WHEN status IN ('staged', 'in_progress', 'done') THEN status ELSE COALESCE(NULLIF(status_before_delete, ''), 'in_progress') END")
  if (needsLifecycleStatusMigration) target.exec("UPDATE cards SET lifecycle_status = CASE WHEN status = 'deleted' THEN 'deleted' WHEN note_archived_at IS NOT NULL THEN 'archived' ELSE 'normal' END")
  if (needsGeneratedByRuleMigration) target.exec('UPDATE cards SET generated_by_rule_id = parent_id WHERE repeat_instance = 1')
  if (runHierarchyRelationRepairs) repairLegacyCrossTypeHierarchy(target)
  // Metrics depend on compatibility columns that old workspaces do not have
  // until the migrations above complete. Creating/populating these triggers
  // in the initial schema batch makes opening an old workspace fail before it
  // can be upgraded (for example: no such column c.lifecycle_status).
  target.exec(`
    DELETE FROM board_card_metrics;
    INSERT INTO board_card_metrics (board_id, active_card_count, active_root_count, version, updated_at)
    SELECT b.id,
      (SELECT COUNT(*) FROM cards c WHERE c.board_id = b.id AND c.deleted_at IS NULL AND c.lifecycle_status = 'normal' AND c.status <> 'deleted' AND c.note_archived_at IS NULL),
      (SELECT COUNT(*) FROM cards c WHERE c.board_id = b.id AND c.parent_id IS NULL AND c.deleted_at IS NULL AND c.lifecycle_status = 'normal' AND c.status <> 'deleted' AND c.note_archived_at IS NULL),
      1, datetime('now')
    FROM boards b;

    DROP TRIGGER IF EXISTS trg_board_metrics_card_insert;
    DROP TRIGGER IF EXISTS trg_board_metrics_card_delete;
    DROP TRIGGER IF EXISTS trg_board_metrics_card_visibility_update;
    CREATE TRIGGER trg_board_metrics_card_insert AFTER INSERT ON cards BEGIN
      INSERT INTO board_card_metrics (board_id, active_card_count, active_root_count, version, updated_at)
      VALUES (NEW.board_id,
        (NEW.deleted_at IS NULL AND NEW.lifecycle_status = 'normal' AND NEW.status <> 'deleted' AND NEW.note_archived_at IS NULL),
        (NEW.parent_id IS NULL AND NEW.deleted_at IS NULL AND NEW.lifecycle_status = 'normal' AND NEW.status <> 'deleted' AND NEW.note_archived_at IS NULL),
        1, datetime('now'))
      ON CONFLICT(board_id) DO UPDATE SET
        active_card_count = active_card_count + excluded.active_card_count,
        active_root_count = active_root_count + excluded.active_root_count,
        version = version + 1, updated_at = excluded.updated_at;
    END;
    CREATE TRIGGER trg_board_metrics_card_delete AFTER DELETE ON cards BEGIN
      UPDATE board_card_metrics SET
        active_card_count = MAX(0, active_card_count - (OLD.deleted_at IS NULL AND OLD.lifecycle_status = 'normal' AND OLD.status <> 'deleted' AND OLD.note_archived_at IS NULL)),
        active_root_count = MAX(0, active_root_count - (OLD.parent_id IS NULL AND OLD.deleted_at IS NULL AND OLD.lifecycle_status = 'normal' AND OLD.status <> 'deleted' AND OLD.note_archived_at IS NULL)),
        version = version + 1, updated_at = datetime('now') WHERE board_id = OLD.board_id;
    END;
    CREATE TRIGGER trg_board_metrics_card_visibility_update
    AFTER UPDATE OF board_id, parent_id, lifecycle_status, status, note_archived_at, deleted_at ON cards BEGIN
      UPDATE board_card_metrics SET
        active_card_count = MAX(0, active_card_count - (OLD.deleted_at IS NULL AND OLD.lifecycle_status = 'normal' AND OLD.status <> 'deleted' AND OLD.note_archived_at IS NULL)),
        active_root_count = MAX(0, active_root_count - (OLD.parent_id IS NULL AND OLD.deleted_at IS NULL AND OLD.lifecycle_status = 'normal' AND OLD.status <> 'deleted' AND OLD.note_archived_at IS NULL)),
        version = version + 1, updated_at = datetime('now') WHERE board_id = OLD.board_id;
      INSERT INTO board_card_metrics (board_id, active_card_count, active_root_count, version, updated_at)
      VALUES (NEW.board_id,
        (NEW.deleted_at IS NULL AND NEW.lifecycle_status = 'normal' AND NEW.status <> 'deleted' AND NEW.note_archived_at IS NULL),
        (NEW.parent_id IS NULL AND NEW.deleted_at IS NULL AND NEW.lifecycle_status = 'normal' AND NEW.status <> 'deleted' AND NEW.note_archived_at IS NULL),
        1, datetime('now'))
      ON CONFLICT(board_id) DO UPDATE SET
        active_card_count = active_card_count + excluded.active_card_count,
        active_root_count = active_root_count + excluded.active_root_count,
        version = version + 1, updated_at = excluded.updated_at;
    END;
  `)
  target.exec('CREATE INDEX IF NOT EXISTS idx_cards_board_sort ON cards(board_id, sort, id)')
  target.exec('CREATE INDEX IF NOT EXISTS idx_cards_board_parent_lifecycle_sort ON cards(board_id, parent_id, lifecycle_status, sort, id)')
  target.exec('CREATE INDEX IF NOT EXISTS idx_boards_project_status_sort ON boards(project_id, status, sort, id)')
  target.exec('CREATE INDEX IF NOT EXISTS idx_cards_parent ON cards(parent_id)')
  target.exec(`CREATE INDEX IF NOT EXISTS idx_cards_notes_by_board ON cards(board_id, id)
    WHERE card_type = 'note' OR kind = 'note'`)
  target.exec('CREATE INDEX IF NOT EXISTS idx_cards_updated ON cards(updated_at)')
  target.exec('CREATE INDEX IF NOT EXISTS idx_cards_generated_by_rule ON cards(generated_by_rule_id)')
  target.exec(`CREATE INDEX IF NOT EXISTS idx_cards_active_page_filter ON cards(board_id, parent_id, card_type, status, sort, id)
    WHERE deleted_at IS NULL AND lifecycle_status = 'normal' AND note_archived_at IS NULL AND status <> 'deleted'`)
  target.exec(`CREATE INDEX IF NOT EXISTS idx_cards_status_view_active ON cards(updated_at DESC, id)
    WHERE deleted_at IS NULL AND lifecycle_status = 'normal'
      AND note_archived_at IS NULL AND status <> 'deleted'`)
  target.exec(`CREATE INDEX IF NOT EXISTS idx_cards_active_recurrence_rules ON cards(repeat_start, board_id, id)
    WHERE repeat_enabled = 1 AND repeat_paused = 0 AND status = 'in_progress'
      AND deleted_at IS NULL AND lifecycle_status = 'normal' AND note_archived_at IS NULL`)
  target.exec(`CREATE INDEX IF NOT EXISTS idx_cards_overdue_active ON cards(due_at, id)
    WHERE deleted_at IS NULL AND lifecycle_status = 'normal' AND note_archived_at IS NULL
      AND status <> 'deleted' AND card_type = 'task' AND is_directory = 0 AND due_at IS NOT NULL`)
  target.exec(`CREATE INDEX IF NOT EXISTS idx_cards_flagged_active ON cards(updated_at DESC, id)
    WHERE flagged = 1 AND deleted_at IS NULL AND lifecycle_status = 'normal'
      AND note_archived_at IS NULL AND status <> 'deleted'`)
  target.exec(`CREATE INDEX IF NOT EXISTS idx_cards_schedule_start_active ON cards(available_at, id)
    WHERE deleted_at IS NULL AND lifecycle_status = 'normal' AND note_archived_at IS NULL
      AND status <> 'deleted' AND card_type = 'task' AND is_directory = 0 AND available_at IS NOT NULL`)
  target.exec(`CREATE INDEX IF NOT EXISTS idx_cards_calendar_trigger_active ON cards(trigger_at, id)
    WHERE deleted_at IS NULL AND lifecycle_status = 'normal' AND note_archived_at IS NULL
      AND status <> 'deleted' AND card_type = 'task' AND is_directory = 0
      AND repeat_instance = 1 AND trigger_at IS NOT NULL`)
  target.exec(`CREATE INDEX IF NOT EXISTS idx_cards_calendar_recurrence_active ON cards(repeat_start, id)
    WHERE deleted_at IS NULL AND lifecycle_status = 'normal' AND note_archived_at IS NULL
      AND status <> 'deleted' AND card_type = 'recurrence_rule'
      AND repeat_enabled = 1 AND repeat_paused = 0 AND repeat_start IS NOT NULL`)
  target.exec(`CREATE INDEX IF NOT EXISTS idx_cards_schedule_effective_active ON cards(
    CASE WHEN repeat_instance = 1 THEN COALESCE(trigger_at, available_at, due_at) ELSE COALESCE(available_at, due_at) END DESC,
    id) WHERE deleted_at IS NULL AND lifecycle_status = 'normal' AND note_archived_at IS NULL
      AND status <> 'deleted' AND card_type = 'task' AND is_directory = 0`)
  if (runCompatibilityRepairs) target.exec('DELETE FROM card_dependencies')
  const tagColumns = target.prepare('PRAGMA table_info(tags)').all() as unknown as Array<{ name: string }>
  if (!tagColumns.some((column) => column.name === 'record_version')) target.exec('ALTER TABLE tags ADD COLUMN record_version INTEGER NOT NULL DEFAULT 1')
  if (!tagColumns.some((column) => column.name === 'sync_revision')) target.exec('ALTER TABLE tags ADD COLUMN sync_revision INTEGER NOT NULL DEFAULT 0')
  if (!tagColumns.some((column) => column.name === 'last_modified_device_id')) target.exec('ALTER TABLE tags ADD COLUMN last_modified_device_id TEXT')
  if (!tagColumns.some((column) => column.name === 'deleted_at')) target.exec('ALTER TABLE tags ADD COLUMN deleted_at TEXT')
  if (!tagColumns.some((column) => column.name === 'title_auto_generated')) {
    target.exec('ALTER TABLE tags ADD COLUMN title_auto_generated INTEGER NOT NULL DEFAULT 0')
  }
  const appStateColumns = target.prepare('PRAGMA table_info(app_state)').all() as unknown as Array<{ name: string }>
  if (!appStateColumns.some((column) => column.name === 'record_version')) target.exec('ALTER TABLE app_state ADD COLUMN record_version INTEGER NOT NULL DEFAULT 1')
  if (!appStateColumns.some((column) => column.name === 'sync_revision')) target.exec('ALTER TABLE app_state ADD COLUMN sync_revision INTEGER NOT NULL DEFAULT 0')
  if (!appStateColumns.some((column) => column.name === 'last_modified_device_id')) target.exec('ALTER TABLE app_state ADD COLUMN last_modified_device_id TEXT')
  const outboxColumns = target.prepare('PRAGMA table_info(sync_outbox)').all() as unknown as Array<{ name: string }>
  if (!outboxColumns.some((column) => column.name === 'coalesce_key')) target.exec('ALTER TABLE sync_outbox ADD COLUMN coalesce_key TEXT')
  if (!outboxColumns.some((column) => column.name === 'base_revision')) target.exec('ALTER TABLE sync_outbox ADD COLUMN base_revision INTEGER NOT NULL DEFAULT 0')
  if (!outboxColumns.some((column) => column.name === 'entity_version')) target.exec('ALTER TABLE sync_outbox ADD COLUMN entity_version INTEGER NOT NULL DEFAULT 1')
  if (!outboxColumns.some((column) => column.name === 'device_id')) target.exec('ALTER TABLE sync_outbox ADD COLUMN device_id TEXT')
  if (!outboxColumns.some((column) => column.name === 'retry_count')) target.exec('ALTER TABLE sync_outbox ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0')
  if (!outboxColumns.some((column) => column.name === 'next_attempt_at')) target.exec('ALTER TABLE sync_outbox ADD COLUMN next_attempt_at TEXT')
  if (!outboxColumns.some((column) => column.name === 'last_error')) target.exec('ALTER TABLE sync_outbox ADD COLUMN last_error TEXT')
  target.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_sync_outbox_coalesce ON sync_outbox(coalesce_key) WHERE synced_at IS NULL AND coalesce_key IS NOT NULL')
  const inboxColumns = target.prepare('PRAGMA table_info(sync_inbox)').all() as unknown as Array<{ name: string }>
  if (!inboxColumns.some((column) => column.name === 'apply_error')) target.exec('ALTER TABLE sync_inbox ADD COLUMN apply_error TEXT')
  if (!inboxColumns.some((column) => column.name === 'base_revision')) target.exec('ALTER TABLE sync_inbox ADD COLUMN base_revision INTEGER NOT NULL DEFAULT 0')
  if (!inboxColumns.some((column) => column.name === 'entity_version')) target.exec('ALTER TABLE sync_inbox ADD COLUMN entity_version INTEGER NOT NULL DEFAULT 1')
  const focusRecordColumns = target.prepare('PRAGMA table_info(focus_records)').all() as unknown as Array<{ name: string }>
  if (!focusRecordColumns.some((column) => column.name === 'record_version')) target.exec('ALTER TABLE focus_records ADD COLUMN record_version INTEGER NOT NULL DEFAULT 1')
  if (!focusRecordColumns.some((column) => column.name === 'sync_revision')) target.exec('ALTER TABLE focus_records ADD COLUMN sync_revision INTEGER NOT NULL DEFAULT 0')
  if (!focusRecordColumns.some((column) => column.name === 'last_modified_device_id')) target.exec('ALTER TABLE focus_records ADD COLUMN last_modified_device_id TEXT')
  if (!focusRecordColumns.some((column) => column.name === 'project_id')) {
    target.exec('ALTER TABLE focus_records ADD COLUMN project_id TEXT')
  }
  if (!focusRecordColumns.some((column) => column.name === 'journal')) target.exec('ALTER TABLE focus_records ADD COLUMN journal TEXT')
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
  if (runCompatibilityRepairs) target.exec(`
      UPDATE focus_records SET project_id = target_id
      WHERE project_id IS NULL AND target_type = 'project';
      UPDATE focus_records SET project_id = (SELECT project_id FROM boards WHERE boards.id = focus_records.target_id)
      WHERE project_id IS NULL AND target_type = 'board';
      UPDATE focus_records SET project_id = (
        SELECT boards.project_id FROM cards JOIN boards ON boards.id = cards.board_id
        WHERE cards.id = focus_records.target_id
      ) WHERE project_id IS NULL AND target_type = 'card';
    `)
  const boardCount = (target.prepare("SELECT COUNT(*) AS count FROM boards WHERE deleted_at IS NULL AND id <> '__yishankanban_inbox__'").get() as { count: number }).count
  const projectCount = (target.prepare('SELECT COUNT(*) AS count FROM projects WHERE deleted_at IS NULL').get() as { count: number }).count
  if (boardCount > 0 && projectCount === 0) {
    const now = new Date().toISOString()
    target.prepare('INSERT INTO projects (id, title, title_auto_generated, color, sort, created_at, updated_at) VALUES (?, ?, 1, ?, 0, ?, ?)')
      .run('default-project', '默认项目', '#657df0', now, now)
    target.prepare("UPDATE boards SET project_id = ? WHERE id <> '__yishankanban_inbox__' AND (project_id IS NULL OR project_id = ?)").run('default-project', '')
  }
  const calendarFilterDefaultMigration = target.prepare("SELECT value FROM metadata WHERE key = 'calendar_filter_all_default_v1'").get() as { value?: string } | undefined
  if (!calendarFilterDefaultMigration) {
    const row = target.prepare("SELECT value_json FROM app_state WHERE key = 'page_filter_settings'").get() as { value_json?: string } | undefined
    if (row?.value_json) {
      try {
        const settings = JSON.parse(row.value_json) as { calendarFilter?: Record<string, unknown> }
        const filter = settings.calendarFilter
        const legacyDefault = filter && filter.waiting !== false && filter.staged !== false
          && filter.in_progress !== false && filter.done !== false && filter.abandoned !== true
        if (legacyDefault) {
          settings.calendarFilter = { ...filter, abandoned: true, deleted: false }
          target.prepare("UPDATE app_state SET value_json = ?, updated_at = ?, record_version = record_version + 1 WHERE key = 'page_filter_settings'")
            .run(JSON.stringify(settings), new Date().toISOString())
        }
      } catch { /* Invalid legacy settings are normalized by the reader. */ }
    }
    target.prepare("INSERT OR REPLACE INTO metadata (key, value) VALUES ('calendar_filter_all_default_v1', '1')").run()
  }
  ensureCardSearchIndex(target)
  if (runHierarchyRelationRepairs) target.prepare("INSERT OR REPLACE INTO metadata (key, value) VALUES ('compatibility_repair_version', '3')").run()
}
