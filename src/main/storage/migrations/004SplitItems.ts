import type { DatabaseSync } from 'node:sqlite'

// The shared row owns the stable ID, hierarchy, lifecycle, sync cursor and
// indexed scheduling fields. Each ID has exactly one type-specific payload.
// SQLite rewrites existing foreign keys on RENAME, without copying descendants.
const types = [
  { table: 'notes', condition: "card_type='note'", body: 'markdown_projection' },
  { table: 'directories', condition: "card_type='directory'", body: 'content' },
  { table: 'task_cards', condition: "card_type NOT IN ('note','directory')", body: 'content' }
]
const fields = [
  'id', 'board_id', 'parent_id', 'reference_count', 'kind', 'card_type', 'content_mode',
  'execution_status', 'lifecycle_status', 'generated_by_rule_id', 'source_note_id', 'source_note_block_id',
  'source_note_missing', 'note_archived_at', 'status', 'status_before_delete', 'status_changed_at', 'flagged',
  'due_at', 'trigger_at', 'available_at', 'started_at', 'repeat_enabled', 'repeat_paused', 'repeat_paused_at',
  'repeat_instance', 'is_directory', 'repeat_interval', 'repeat_unit', 'repeat_start', 'repeat_weekdays',
  'repeat_month_days', 'repeat_auto_abandon_enabled', 'repeat_auto_abandon_after', 'repeat_due_enabled',
  'repeat_due_interval', 'repeat_due_unit', 'repeat_cycle_interval', 'repeat_cycle_unit', 'sort', 'focus_minutes',
  'pomodoro_count', 'record_version', 'sync_revision', 'last_modified_device_id', 'created_at', 'updated_at', 'deleted_at'
]
const defaults: Record<string, string> = {
  reference_count: '0', kind: "'task'", card_type: "CASE WHEN NEW.kind='note' THEN 'note' WHEN NEW.is_directory=1 THEN 'directory' ELSE 'task' END",
  content_mode: "'standard'", execution_status: "'in_progress'", lifecycle_status: "'normal'", source_note_missing: '0',
  status: "'in_progress'", flagged: '0', repeat_enabled: '0', repeat_paused: '0', repeat_instance: '0', is_directory: '0',
  repeat_interval: '1', repeat_unit: "'day'", repeat_weekdays: "'[]'", repeat_month_days: "'[]'",
  repeat_auto_abandon_enabled: '0', repeat_auto_abandon_after: '1', repeat_due_enabled: '0', repeat_due_interval: '1',
  repeat_due_unit: "'hour'", sort: '0', focus_minutes: '0', pomodoro_count: '0', record_version: '1', sync_revision: '0'
}
const insertValues = (fields: string[]) => fields.map(key => defaults[key] ? `COALESCE(NEW.${key},${defaults[key]})` : 'NEW.' + key)
const payload = "NEW.id,NEW.title,COALESCE(NEW.title_auto_generated,0),COALESCE(NEW.content,''),COALESCE(NEW.child_mode,'parallel')"
const assignments = (fields: string[]) => fields.slice(1).map(key => key + '=NEW.' + key)
const visibility = ['board_id','parent_id','lifecycle_status','status','note_archived_at','deleted_at']
const changed = (keys: string[]) => keys.map(key => 'NEW.' + key + ' IS NOT OLD.' + key).join(' OR ')
const routing = types.map(({ table, condition, body }) => `
  INSERT INTO ${table}(id,title,title_auto_generated,${body},child_mode)
    SELECT ${payload} FROM workspace_items WHERE id=NEW.id AND ${condition};`).join('')
const sharedUpdate = (fields: string[], keys: string[]) => fields.slice(1).filter(key => !keys.includes(key)).map(key => key + '=NEW.' + key).join(',')

function cardWriteTriggers(fields: string[]): string {
  return `CREATE TRIGGER cards_insert INSTEAD OF INSERT ON cards BEGIN
  INSERT INTO workspace_items(${fields.join(',')}) VALUES(${insertValues(fields).join(',')});
${routing}
END;
CREATE TRIGGER cards_update INSTEAD OF UPDATE ON cards BEGIN
  SELECT CASE WHEN NEW.id IS NOT OLD.id THEN RAISE(ABORT,'immutable item id') END;
  UPDATE workspace_items SET ${assignments(fields).join(',')} WHERE id=OLD.id AND (${changed(visibility)});
  UPDATE workspace_items SET ${sharedUpdate(fields, visibility)} WHERE id=OLD.id AND NOT (${changed(visibility)});
  -- Retire the old FTS entry before the new payload reuses its rowid.
  ${types.map(({table,condition}) => `DELETE FROM ${table} WHERE id=OLD.id AND NOT (NEW.${condition});`).join('\n  ')}
${types.map(({ table, condition, body }) => `
  UPDATE ${table} SET title=NEW.title,title_auto_generated=NEW.title_auto_generated,${body}=${table === 'notes' ? body : 'NEW.content'},child_mode=NEW.child_mode
    WHERE id=OLD.id AND (${changed(['title','title_auto_generated','content','child_mode'])});
  INSERT INTO ${table} SELECT ${payload} WHERE NEW.${condition} AND NOT (OLD.${condition});`).join('')}
END;
`
}

// The V4 view reads i.*. Only the explicit write lists need updating in V5.
export const recurrenceTriggersSQL = `DROP TRIGGER cards_insert;
DROP TRIGGER cards_update;
${cardWriteTriggers([...fields, 'repeat_policy'])}`

export const splitItemsSQL = `
DROP TRIGGER IF EXISTS trg_cards_fts_insert;
DROP TRIGGER IF EXISTS trg_cards_fts_delete;
DROP TRIGGER IF EXISTS trg_cards_fts_update;
ALTER TABLE cards RENAME TO workspace_items;
${types.map(({table, condition, body}) => `
CREATE TABLE ${table} (
  id TEXT PRIMARY KEY NOT NULL REFERENCES workspace_items(id) ON DELETE CASCADE,
  title TEXT NOT NULL, title_auto_generated INTEGER NOT NULL DEFAULT 0,
  ${body} TEXT NOT NULL DEFAULT '', child_mode TEXT NOT NULL DEFAULT 'parallel'
)${table === 'task_cards' ? ' WITHOUT ROWID' : ''};
INSERT INTO ${table} SELECT id,title,title_auto_generated,content,child_mode FROM workspace_items WHERE ${condition};
`).join('')}
CREATE TEMP TABLE verify_item_payloads(ok INTEGER NOT NULL CHECK(ok=1));
INSERT INTO verify_item_payloads SELECT NOT EXISTS(
  SELECT 1 FROM workspace_items i LEFT JOIN notes n ON i.id=n.id LEFT JOIN directories d ON i.id=d.id LEFT JOIN task_cards t ON i.id=t.id
  WHERE (n.id IS NOT NULL)+(d.id IS NOT NULL)+(t.id IS NOT NULL)<>1
    OR i.title IS NOT COALESCE(n.title,d.title,t.title) OR i.content IS NOT COALESCE(n.markdown_projection,d.content,t.content)
    OR i.title_auto_generated IS NOT COALESCE(n.title_auto_generated,d.title_auto_generated,t.title_auto_generated)
    OR i.child_mode IS NOT COALESCE(n.child_mode,d.child_mode,t.child_mode));
DROP TABLE temp.verify_item_payloads;
ALTER TABLE workspace_items DROP COLUMN content;
ALTER TABLE workspace_items DROP COLUMN title;
ALTER TABLE workspace_items DROP COLUMN title_auto_generated;
ALTER TABLE workspace_items DROP COLUMN child_mode;
CREATE VIEW cards AS SELECT i.rowid AS rowid,i.*,
  COALESCE(n.title,d.title,t.title) AS title,
  COALESCE(n.title_auto_generated,d.title_auto_generated,t.title_auto_generated) AS title_auto_generated,
  COALESCE(n.markdown_projection,d.content,t.content) AS content,
  COALESCE(n.child_mode,d.child_mode,t.child_mode) AS child_mode
  FROM workspace_items i LEFT JOIN notes n ON i.id=n.id LEFT JOIN directories d ON i.id=d.id LEFT JOIN task_cards t ON i.id=t.id;
${cardWriteTriggers(fields)}CREATE TRIGGER cards_delete INSTEAD OF DELETE ON cards BEGIN
  DELETE FROM workspace_items WHERE id=OLD.id;
END;
`

// Keep the existing external-content index and its rowids. Deleting a board
// cascades directly through workspace_items, bypassing INSTEAD OF triggers.
export const splitSearchSQL = `
CREATE TRIGGER trg_items_fts_delete BEFORE DELETE ON workspace_items BEGIN
  INSERT INTO cards_fts(cards_fts,rowid,title,content)
    SELECT 'delete',OLD.rowid,title,content FROM cards WHERE id=OLD.id;
END;
${types.map(({table,body}) => `
CREATE TRIGGER trg_${table}_fts_insert AFTER INSERT ON ${table} BEGIN
  INSERT INTO cards_fts(rowid,title,content) SELECT rowid,NEW.title,NEW.${body} FROM workspace_items WHERE id=NEW.id;
END;
CREATE TRIGGER trg_${table}_fts_delete AFTER DELETE ON ${table} BEGIN
  INSERT INTO cards_fts(cards_fts,rowid,title,content) SELECT 'delete',rowid,OLD.title,OLD.${body} FROM workspace_items WHERE id=OLD.id;
END;
CREATE TRIGGER trg_${table}_fts_update AFTER UPDATE OF title,${body} ON ${table}
WHEN OLD.title IS NOT NEW.title OR OLD.${body} IS NOT NEW.${body} BEGIN
  INSERT INTO cards_fts(cards_fts,rowid,title,content) SELECT 'delete',rowid,OLD.title,OLD.${body} FROM workspace_items WHERE id=OLD.id;
  INSERT INTO cards_fts(rowid,title,content) SELECT rowid,NEW.title,NEW.${body} FROM workspace_items WHERE id=NEW.id;
END;`).join('')}
`

export function splitItems(db: DatabaseSync): void {
  db.exec(splitItemsSQL)
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='cards_fts'").get()) db.exec(splitSearchSQL)
  if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Item migration foreign key check failed')
}

export function verifySplitItems(db: DatabaseSync): void {
  db.prepare("SELECT id,title,content,child_mode,record_version,last_modified_device_id FROM cards LIMIT 0").all()
  const count = db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='trigger' AND name IN ('cards_insert','cards_update','cards_delete')").get()
  if (count?.n !== 3) throw new Error('Missing item routing triggers')
}
