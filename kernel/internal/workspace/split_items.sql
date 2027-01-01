-- Generated from 004SplitItems.ts by scripts/generate-ios-workspace.cjs.

DROP TRIGGER IF EXISTS trg_cards_fts_insert;
DROP TRIGGER IF EXISTS trg_cards_fts_delete;
DROP TRIGGER IF EXISTS trg_cards_fts_update;
ALTER TABLE cards RENAME TO workspace_items;

CREATE TABLE notes (
  id TEXT PRIMARY KEY NOT NULL REFERENCES workspace_items(id) ON DELETE CASCADE,
  title TEXT NOT NULL, title_auto_generated INTEGER NOT NULL DEFAULT 0,
  markdown_projection TEXT NOT NULL DEFAULT '', child_mode TEXT NOT NULL DEFAULT 'parallel'
);
INSERT INTO notes SELECT id,title,title_auto_generated,content,child_mode FROM workspace_items WHERE card_type='note';

CREATE TABLE directories (
  id TEXT PRIMARY KEY NOT NULL REFERENCES workspace_items(id) ON DELETE CASCADE,
  title TEXT NOT NULL, title_auto_generated INTEGER NOT NULL DEFAULT 0,
  content TEXT NOT NULL DEFAULT '', child_mode TEXT NOT NULL DEFAULT 'parallel'
);
INSERT INTO directories SELECT id,title,title_auto_generated,content,child_mode FROM workspace_items WHERE card_type='directory';

CREATE TABLE task_cards (
  id TEXT PRIMARY KEY NOT NULL REFERENCES workspace_items(id) ON DELETE CASCADE,
  title TEXT NOT NULL, title_auto_generated INTEGER NOT NULL DEFAULT 0,
  content TEXT NOT NULL DEFAULT '', child_mode TEXT NOT NULL DEFAULT 'parallel'
) WITHOUT ROWID;
INSERT INTO task_cards SELECT id,title,title_auto_generated,content,child_mode FROM workspace_items WHERE card_type NOT IN ('note','directory');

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
CREATE TRIGGER cards_insert INSTEAD OF INSERT ON cards BEGIN
  INSERT INTO workspace_items(id,board_id,parent_id,reference_count,kind,card_type,content_mode,execution_status,lifecycle_status,generated_by_rule_id,source_note_id,source_note_block_id,source_note_missing,note_archived_at,status,status_before_delete,status_changed_at,flagged,due_at,trigger_at,available_at,started_at,repeat_enabled,repeat_paused,repeat_paused_at,repeat_instance,is_directory,repeat_interval,repeat_unit,repeat_start,repeat_weekdays,repeat_month_days,repeat_auto_abandon_enabled,repeat_auto_abandon_after,repeat_due_enabled,repeat_due_interval,repeat_due_unit,repeat_cycle_interval,repeat_cycle_unit,sort,focus_minutes,pomodoro_count,record_version,sync_revision,last_modified_device_id,created_at,updated_at,deleted_at) VALUES(NEW.id,NEW.board_id,NEW.parent_id,COALESCE(NEW.reference_count,0),COALESCE(NEW.kind,'task'),COALESCE(NEW.card_type,CASE WHEN NEW.kind='note' THEN 'note' WHEN NEW.is_directory=1 THEN 'directory' ELSE 'task' END),COALESCE(NEW.content_mode,'standard'),COALESCE(NEW.execution_status,'in_progress'),COALESCE(NEW.lifecycle_status,'normal'),NEW.generated_by_rule_id,NEW.source_note_id,NEW.source_note_block_id,COALESCE(NEW.source_note_missing,0),NEW.note_archived_at,COALESCE(NEW.status,'in_progress'),NEW.status_before_delete,NEW.status_changed_at,COALESCE(NEW.flagged,0),NEW.due_at,NEW.trigger_at,NEW.available_at,NEW.started_at,COALESCE(NEW.repeat_enabled,0),COALESCE(NEW.repeat_paused,0),NEW.repeat_paused_at,COALESCE(NEW.repeat_instance,0),COALESCE(NEW.is_directory,0),COALESCE(NEW.repeat_interval,1),COALESCE(NEW.repeat_unit,'day'),NEW.repeat_start,COALESCE(NEW.repeat_weekdays,'[]'),COALESCE(NEW.repeat_month_days,'[]'),COALESCE(NEW.repeat_auto_abandon_enabled,0),COALESCE(NEW.repeat_auto_abandon_after,1),COALESCE(NEW.repeat_due_enabled,0),COALESCE(NEW.repeat_due_interval,1),COALESCE(NEW.repeat_due_unit,'hour'),NEW.repeat_cycle_interval,NEW.repeat_cycle_unit,COALESCE(NEW.sort,0),COALESCE(NEW.focus_minutes,0),COALESCE(NEW.pomodoro_count,0),COALESCE(NEW.record_version,1),COALESCE(NEW.sync_revision,0),NEW.last_modified_device_id,NEW.created_at,NEW.updated_at,NEW.deleted_at);

  INSERT INTO notes(id,title,title_auto_generated,markdown_projection,child_mode)
    SELECT NEW.id,NEW.title,COALESCE(NEW.title_auto_generated,0),COALESCE(NEW.content,''),COALESCE(NEW.child_mode,'parallel') FROM workspace_items WHERE id=NEW.id AND card_type='note';
  INSERT INTO directories(id,title,title_auto_generated,content,child_mode)
    SELECT NEW.id,NEW.title,COALESCE(NEW.title_auto_generated,0),COALESCE(NEW.content,''),COALESCE(NEW.child_mode,'parallel') FROM workspace_items WHERE id=NEW.id AND card_type='directory';
  INSERT INTO task_cards(id,title,title_auto_generated,content,child_mode)
    SELECT NEW.id,NEW.title,COALESCE(NEW.title_auto_generated,0),COALESCE(NEW.content,''),COALESCE(NEW.child_mode,'parallel') FROM workspace_items WHERE id=NEW.id AND card_type NOT IN ('note','directory');
END;
CREATE TRIGGER cards_update INSTEAD OF UPDATE ON cards BEGIN
  SELECT CASE WHEN NEW.id IS NOT OLD.id THEN RAISE(ABORT,'immutable item id') END;
  UPDATE workspace_items SET board_id=NEW.board_id,parent_id=NEW.parent_id,reference_count=NEW.reference_count,kind=NEW.kind,card_type=NEW.card_type,content_mode=NEW.content_mode,execution_status=NEW.execution_status,lifecycle_status=NEW.lifecycle_status,generated_by_rule_id=NEW.generated_by_rule_id,source_note_id=NEW.source_note_id,source_note_block_id=NEW.source_note_block_id,source_note_missing=NEW.source_note_missing,note_archived_at=NEW.note_archived_at,status=NEW.status,status_before_delete=NEW.status_before_delete,status_changed_at=NEW.status_changed_at,flagged=NEW.flagged,due_at=NEW.due_at,trigger_at=NEW.trigger_at,available_at=NEW.available_at,started_at=NEW.started_at,repeat_enabled=NEW.repeat_enabled,repeat_paused=NEW.repeat_paused,repeat_paused_at=NEW.repeat_paused_at,repeat_instance=NEW.repeat_instance,is_directory=NEW.is_directory,repeat_interval=NEW.repeat_interval,repeat_unit=NEW.repeat_unit,repeat_start=NEW.repeat_start,repeat_weekdays=NEW.repeat_weekdays,repeat_month_days=NEW.repeat_month_days,repeat_auto_abandon_enabled=NEW.repeat_auto_abandon_enabled,repeat_auto_abandon_after=NEW.repeat_auto_abandon_after,repeat_due_enabled=NEW.repeat_due_enabled,repeat_due_interval=NEW.repeat_due_interval,repeat_due_unit=NEW.repeat_due_unit,repeat_cycle_interval=NEW.repeat_cycle_interval,repeat_cycle_unit=NEW.repeat_cycle_unit,sort=NEW.sort,focus_minutes=NEW.focus_minutes,pomodoro_count=NEW.pomodoro_count,record_version=NEW.record_version,sync_revision=NEW.sync_revision,last_modified_device_id=NEW.last_modified_device_id,created_at=NEW.created_at,updated_at=NEW.updated_at,deleted_at=NEW.deleted_at WHERE id=OLD.id AND (NEW.board_id IS NOT OLD.board_id OR NEW.parent_id IS NOT OLD.parent_id OR NEW.lifecycle_status IS NOT OLD.lifecycle_status OR NEW.status IS NOT OLD.status OR NEW.note_archived_at IS NOT OLD.note_archived_at OR NEW.deleted_at IS NOT OLD.deleted_at);
  UPDATE workspace_items SET reference_count=NEW.reference_count,kind=NEW.kind,card_type=NEW.card_type,content_mode=NEW.content_mode,execution_status=NEW.execution_status,generated_by_rule_id=NEW.generated_by_rule_id,source_note_id=NEW.source_note_id,source_note_block_id=NEW.source_note_block_id,source_note_missing=NEW.source_note_missing,status_before_delete=NEW.status_before_delete,status_changed_at=NEW.status_changed_at,flagged=NEW.flagged,due_at=NEW.due_at,trigger_at=NEW.trigger_at,available_at=NEW.available_at,started_at=NEW.started_at,repeat_enabled=NEW.repeat_enabled,repeat_paused=NEW.repeat_paused,repeat_paused_at=NEW.repeat_paused_at,repeat_instance=NEW.repeat_instance,is_directory=NEW.is_directory,repeat_interval=NEW.repeat_interval,repeat_unit=NEW.repeat_unit,repeat_start=NEW.repeat_start,repeat_weekdays=NEW.repeat_weekdays,repeat_month_days=NEW.repeat_month_days,repeat_auto_abandon_enabled=NEW.repeat_auto_abandon_enabled,repeat_auto_abandon_after=NEW.repeat_auto_abandon_after,repeat_due_enabled=NEW.repeat_due_enabled,repeat_due_interval=NEW.repeat_due_interval,repeat_due_unit=NEW.repeat_due_unit,repeat_cycle_interval=NEW.repeat_cycle_interval,repeat_cycle_unit=NEW.repeat_cycle_unit,sort=NEW.sort,focus_minutes=NEW.focus_minutes,pomodoro_count=NEW.pomodoro_count,record_version=NEW.record_version,sync_revision=NEW.sync_revision,last_modified_device_id=NEW.last_modified_device_id,created_at=NEW.created_at,updated_at=NEW.updated_at WHERE id=OLD.id AND NOT (NEW.board_id IS NOT OLD.board_id OR NEW.parent_id IS NOT OLD.parent_id OR NEW.lifecycle_status IS NOT OLD.lifecycle_status OR NEW.status IS NOT OLD.status OR NEW.note_archived_at IS NOT OLD.note_archived_at OR NEW.deleted_at IS NOT OLD.deleted_at);
  -- Retire the old FTS entry before the new payload reuses its rowid.
  DELETE FROM notes WHERE id=OLD.id AND NOT (NEW.card_type='note');
  DELETE FROM directories WHERE id=OLD.id AND NOT (NEW.card_type='directory');
  DELETE FROM task_cards WHERE id=OLD.id AND NOT (NEW.card_type NOT IN ('note','directory'));

  UPDATE notes SET title=NEW.title,title_auto_generated=NEW.title_auto_generated,markdown_projection=markdown_projection,child_mode=NEW.child_mode
    WHERE id=OLD.id AND (NEW.title IS NOT OLD.title OR NEW.title_auto_generated IS NOT OLD.title_auto_generated OR NEW.content IS NOT OLD.content OR NEW.child_mode IS NOT OLD.child_mode);
  INSERT INTO notes SELECT NEW.id,NEW.title,COALESCE(NEW.title_auto_generated,0),COALESCE(NEW.content,''),COALESCE(NEW.child_mode,'parallel') WHERE NEW.card_type='note' AND NOT (OLD.card_type='note');
  UPDATE directories SET title=NEW.title,title_auto_generated=NEW.title_auto_generated,content=NEW.content,child_mode=NEW.child_mode
    WHERE id=OLD.id AND (NEW.title IS NOT OLD.title OR NEW.title_auto_generated IS NOT OLD.title_auto_generated OR NEW.content IS NOT OLD.content OR NEW.child_mode IS NOT OLD.child_mode);
  INSERT INTO directories SELECT NEW.id,NEW.title,COALESCE(NEW.title_auto_generated,0),COALESCE(NEW.content,''),COALESCE(NEW.child_mode,'parallel') WHERE NEW.card_type='directory' AND NOT (OLD.card_type='directory');
  UPDATE task_cards SET title=NEW.title,title_auto_generated=NEW.title_auto_generated,content=NEW.content,child_mode=NEW.child_mode
    WHERE id=OLD.id AND (NEW.title IS NOT OLD.title OR NEW.title_auto_generated IS NOT OLD.title_auto_generated OR NEW.content IS NOT OLD.content OR NEW.child_mode IS NOT OLD.child_mode);
  INSERT INTO task_cards SELECT NEW.id,NEW.title,COALESCE(NEW.title_auto_generated,0),COALESCE(NEW.content,''),COALESCE(NEW.child_mode,'parallel') WHERE NEW.card_type NOT IN ('note','directory') AND NOT (OLD.card_type NOT IN ('note','directory'));
END;
CREATE TRIGGER cards_delete INSTEAD OF DELETE ON cards BEGIN
  DELETE FROM workspace_items WHERE id=OLD.id;
END;
