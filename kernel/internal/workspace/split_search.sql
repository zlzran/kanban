-- Generated from 004SplitItems.ts by scripts/generate-ios-workspace.cjs.

CREATE TRIGGER trg_items_fts_delete BEFORE DELETE ON workspace_items BEGIN
  INSERT INTO cards_fts(cards_fts,rowid,title,content)
    SELECT 'delete',OLD.rowid,title,content FROM cards WHERE id=OLD.id;
END;

CREATE TRIGGER trg_notes_fts_insert AFTER INSERT ON notes BEGIN
  INSERT INTO cards_fts(rowid,title,content) SELECT rowid,NEW.title,NEW.markdown_projection FROM workspace_items WHERE id=NEW.id;
END;
CREATE TRIGGER trg_notes_fts_delete AFTER DELETE ON notes BEGIN
  INSERT INTO cards_fts(cards_fts,rowid,title,content) SELECT 'delete',rowid,OLD.title,OLD.markdown_projection FROM workspace_items WHERE id=OLD.id;
END;
CREATE TRIGGER trg_notes_fts_update AFTER UPDATE OF title,markdown_projection ON notes
WHEN OLD.title IS NOT NEW.title OR OLD.markdown_projection IS NOT NEW.markdown_projection BEGIN
  INSERT INTO cards_fts(cards_fts,rowid,title,content) SELECT 'delete',rowid,OLD.title,OLD.markdown_projection FROM workspace_items WHERE id=OLD.id;
  INSERT INTO cards_fts(rowid,title,content) SELECT rowid,NEW.title,NEW.markdown_projection FROM workspace_items WHERE id=NEW.id;
END;
CREATE TRIGGER trg_directories_fts_insert AFTER INSERT ON directories BEGIN
  INSERT INTO cards_fts(rowid,title,content) SELECT rowid,NEW.title,NEW.content FROM workspace_items WHERE id=NEW.id;
END;
CREATE TRIGGER trg_directories_fts_delete AFTER DELETE ON directories BEGIN
  INSERT INTO cards_fts(cards_fts,rowid,title,content) SELECT 'delete',rowid,OLD.title,OLD.content FROM workspace_items WHERE id=OLD.id;
END;
CREATE TRIGGER trg_directories_fts_update AFTER UPDATE OF title,content ON directories
WHEN OLD.title IS NOT NEW.title OR OLD.content IS NOT NEW.content BEGIN
  INSERT INTO cards_fts(cards_fts,rowid,title,content) SELECT 'delete',rowid,OLD.title,OLD.content FROM workspace_items WHERE id=OLD.id;
  INSERT INTO cards_fts(rowid,title,content) SELECT rowid,NEW.title,NEW.content FROM workspace_items WHERE id=NEW.id;
END;
CREATE TRIGGER trg_task_cards_fts_insert AFTER INSERT ON task_cards BEGIN
  INSERT INTO cards_fts(rowid,title,content) SELECT rowid,NEW.title,NEW.content FROM workspace_items WHERE id=NEW.id;
END;
CREATE TRIGGER trg_task_cards_fts_delete AFTER DELETE ON task_cards BEGIN
  INSERT INTO cards_fts(cards_fts,rowid,title,content) SELECT 'delete',rowid,OLD.title,OLD.content FROM workspace_items WHERE id=OLD.id;
END;
CREATE TRIGGER trg_task_cards_fts_update AFTER UPDATE OF title,content ON task_cards
WHEN OLD.title IS NOT NEW.title OR OLD.content IS NOT NEW.content BEGIN
  INSERT INTO cards_fts(cards_fts,rowid,title,content) SELECT 'delete',rowid,OLD.title,OLD.content FROM workspace_items WHERE id=OLD.id;
  INSERT INTO cards_fts(rowid,title,content) SELECT rowid,NEW.title,NEW.content FROM workspace_items WHERE id=NEW.id;
END;
