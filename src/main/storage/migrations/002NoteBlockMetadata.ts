import type { DatabaseSync } from 'node:sqlite'
import type { SchemaMigration } from './types'

export const noteBlockTriggersSQL = `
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
`

// Some v1 workspaces predate block properties, others already have all three columns.
export function ensureNoteBlockMetadata(target: DatabaseSync): void {
  const noteBlockColumns = target.prepare('PRAGMA table_info(note_blocks)').all() as unknown as Array<{ name: string }>
  if (!noteBlockColumns.some((column) => column.name === 'block_name')) target.exec("ALTER TABLE note_blocks ADD COLUMN block_name TEXT NOT NULL DEFAULT ''")
  if (!noteBlockColumns.some((column) => column.name === 'aliases_json')) target.exec("ALTER TABLE note_blocks ADD COLUMN aliases_json TEXT NOT NULL DEFAULT '[]'")
  if (!noteBlockColumns.some((column) => column.name === 'memo')) target.exec("ALTER TABLE note_blocks ADD COLUMN memo TEXT NOT NULL DEFAULT ''")
  target.exec(noteBlockTriggersSQL)
}

export const noteBlockMetadataMigration: SchemaMigration = {
  version: 2,
  name: 'note_block_metadata',
  migrate: ensureNoteBlockMetadata,
  verify(database) {
    database.prepare('SELECT block_name, aliases_json, memo FROM note_blocks LIMIT 0').all()
    database.prepare('SELECT block_id, note_id, text_preview FROM note_blocks_fts LIMIT 0').all()
  }
}
