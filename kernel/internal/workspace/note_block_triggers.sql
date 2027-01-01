DROP TRIGGER IF EXISTS trg_note_blocks_fts_insert;
    DROP TRIGGER IF EXISTS trg_note_blocks_fts_update;
    CREATE TRIGGER trg_note_blocks_fts_insert AFTER INSERT ON note_blocks BEGIN
      INSERT INTO note_blocks_fts(block_id, note_id, text_preview)
      VALUES (NEW.block_id, NEW.note_id, trim(NEW.block_name || ' ' || NEW.aliases_json || ' ' || NEW.memo || ' ' || NEW.text_preview));
    END;
    CREATE TRIGGER trg_note_blocks_fts_update AFTER UPDATE OF note_id, text_preview, block_name, aliases_json, memo ON note_blocks BEGIN
      DELETE FROM note_blocks_fts WHERE block_id = OLD.block_id;
      INSERT INTO note_blocks_fts(block_id, note_id, text_preview)
      VALUES (NEW.block_id, NEW.note_id, trim(NEW.block_name || ' ' || NEW.aliases_json || ' ' || NEW.memo || ' ' || NEW.text_preview));
    END;
