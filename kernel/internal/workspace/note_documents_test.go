package workspace

import (
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
)

func TestSaveNoteDocumentOwnsProjectionIndexesReferencesAndSync(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "notes.sqlite")
	createNoteFixture(t, filename)
	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	document := map[string]any{"version": float64(1), "documentId": "note-1", "blocks": []any{
		map[string]any{"id": "heading-1", "type": "heading", "props": map[string]any{"level": float64(2)},
			"content": []any{map[string]any{"type": "text", "text": "Plan", "marks": []any{map[string]any{"type": "bold"}}}}},
		map[string]any{"id": "task-1", "type": "task_list_item", "props": map[string]any{"checked": false, "boundTaskId": "task-target"},
			"content": []any{map[string]any{"type": "entity_reference", "targetType": "card", "targetId": "task-target", "label": "Linked task"}}},
	}}
	result, err := repository.SaveNoteDocument("note-save-command", "note-1", 0, document)
	if err != nil {
		t.Fatal(err)
	}
	if result.Document.Revision != 1 || result.Document.MarkdownProjection != "## **Plan**\n\n- [ ] [Linked task](yishankanban-ref://card/task-target)" ||
		result.Document.PlainTextProjection != "Plan\nLinked task" || result.Event == nil {
		t.Fatalf("unexpected note result: %#v", result)
	}
	var cardProjection string
	if err = repository.db.QueryRow(`SELECT content FROM cards WHERE id='note-1'`).Scan(&cardProjection); err != nil {
		t.Fatal(err)
	}
	if cardProjection != result.Document.MarkdownProjection {
		t.Fatalf("card compatibility projection diverged: %q", cardProjection)
	}
	loaded, err := repository.LoadNoteDocument("note-1")
	if err != nil || loaded.Revision != 1 || loaded.RecordVersion != 2 {
		t.Fatalf("unexpected loaded note: %#v %v", loaded, err)
	}
	replayed, err := repository.SaveNoteDocument("note-save-command", "note-1", 0, map[string]any{})
	if err != nil || replayed.Document.Revision != 1 {
		t.Fatalf("command replay failed: %#v %v", replayed, err)
	}
	if _, err = repository.SaveNoteDocument("note-stale-command", "note-1", 0, document); !errors.Is(err, ErrConflict) {
		t.Fatalf("expected revision conflict, got %v", err)
	}
	var blockCount, referenceCount, outboxCount int
	if err = repository.db.QueryRow(`SELECT COUNT(*) FROM note_blocks WHERE note_id='note-1'`).Scan(&blockCount); err != nil {
		t.Fatal(err)
	}
	if err = repository.db.QueryRow(`SELECT COUNT(*) FROM entity_references WHERE source_note_id='note-1'`).Scan(&referenceCount); err != nil {
		t.Fatal(err)
	}
	if err = repository.db.QueryRow(`SELECT COUNT(*) FROM sync_outbox WHERE entity_type IN ('note_document','note_block')`).Scan(&outboxCount); err != nil {
		t.Fatal(err)
	}
	if blockCount != 2 || referenceCount != 2 || outboxCount != 3 {
		t.Fatalf("unexpected derived rows: blocks=%d refs=%d outbox=%d", blockCount, referenceCount, outboxCount)
	}
}

func createNoteFixture(t *testing.T, filename string) {
	t.Helper()
	createTagFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, err = db.Exec(`ALTER TABLE cards ADD COLUMN board_id TEXT;
	ALTER TABLE cards ADD COLUMN card_type TEXT NOT NULL DEFAULT 'task';
	ALTER TABLE cards ADD COLUMN kind TEXT NOT NULL DEFAULT 'task';
	ALTER TABLE cards ADD COLUMN content TEXT NOT NULL DEFAULT '';
	ALTER TABLE cards ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
	ALTER TABLE cards ADD COLUMN record_version INTEGER NOT NULL DEFAULT 1;
	ALTER TABLE cards ADD COLUMN sync_revision INTEGER NOT NULL DEFAULT 0;
	INSERT INTO cards(id,board_id,card_type,kind,content,updated_at,record_version,sync_revision) VALUES('note-1','kanban-a','note','note','Legacy','2026-10-01T00:00:00Z',1,0);
	CREATE TABLE note_documents(note_id TEXT PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,format TEXT NOT NULL DEFAULT 'blocks_v1',schema_version INTEGER NOT NULL DEFAULT 1,document_json TEXT NOT NULL,markdown_projection TEXT NOT NULL DEFAULT '',plain_text_projection TEXT NOT NULL DEFAULT '',revision INTEGER NOT NULL DEFAULT 0,updated_at TEXT NOT NULL,record_version INTEGER NOT NULL DEFAULT 1,sync_revision INTEGER NOT NULL DEFAULT 0,last_modified_device_id TEXT);
	INSERT INTO note_documents(note_id,format,schema_version,document_json,markdown_projection,plain_text_projection,revision,updated_at) VALUES('note-1','blocks_v1',1,'{"version":1,"documentId":"note-1","blocks":[]}','','',0,'2026-10-01T00:00:00Z');
	CREATE TABLE note_block_sync(block_id TEXT PRIMARY KEY,note_id TEXT NOT NULL REFERENCES note_documents(note_id) ON DELETE CASCADE,parent_block_id TEXT,block_type TEXT NOT NULL,sort REAL NOT NULL DEFAULT 0,block_json TEXT NOT NULL,deleted_at TEXT,updated_at TEXT NOT NULL,record_version INTEGER NOT NULL DEFAULT 1,sync_revision INTEGER NOT NULL DEFAULT 0,last_modified_device_id TEXT);
	CREATE TABLE note_blocks(block_id TEXT PRIMARY KEY,note_id TEXT NOT NULL REFERENCES note_documents(note_id) ON DELETE CASCADE,parent_block_id TEXT,block_type TEXT NOT NULL,sort REAL NOT NULL DEFAULT 0,text_preview TEXT NOT NULL DEFAULT '',updated_at TEXT NOT NULL);
	CREATE TABLE entity_references(source_type TEXT NOT NULL,source_id TEXT NOT NULL,source_note_id TEXT,target_type TEXT NOT NULL,target_id TEXT NOT NULL,reference_kind TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(source_type,source_id,target_type,target_id,reference_kind));
	INSERT INTO metadata(key,value) VALUES('replica_id','replica-note');`)
	if err != nil {
		t.Fatal(err)
	}
}
