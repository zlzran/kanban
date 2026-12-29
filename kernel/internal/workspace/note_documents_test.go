package workspace

import (
	"database/sql"
	"errors"
	"path/filepath"
	"strings"
	"testing"
)

func TestRejectDifferentWorkspaceVersionBeforeKernelWrites(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "future.sqlite")
	createNoteFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec("INSERT OR REPLACE INTO metadata(key,value) VALUES('schema_version',?)", workspaceSchemaVersion+1); err != nil {
		t.Fatal(err)
	}
	if repo, err := OpenReadWrite(filename); err == nil {
		repo.Close()
		t.Fatal("opened a newer workspace")
	}
	var count int
	if err = db.QueryRow("SELECT count(*) FROM sqlite_master WHERE name='kernel_events'").Scan(&count); err != nil || count != 0 {
		t.Fatalf("schema modified: %d %v", count, err)
	}
}

func TestNoteMetadataRespectsDesktopLimits(t *testing.T) {
	for _, invalid := range []any{nil, "text", map[string]any{"aliases": []any{" "}}, map[string]any{"name": strings.Repeat("🌳", 61)}, map[string]any{"memo": strings.Repeat("文", 1001)}} {
		if validNoteMetadata(map[string]any{"metadata": invalid}) {
			t.Fatalf("invalid metadata accepted: %v", invalid)
		}
	}
	if !validNoteMetadata(map[string]any{"metadata": map[string]any{"name": strings.Repeat("🌳", 60)}}) {
		t.Fatal("valid Unicode name rejected")
	}
}

func TestInlineImageSurvivesNoteRoundTrip(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "images.sqlite")
	createNoteFixture(t, filename)
	repo, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repo.Close()
	image := map[string]any{"type": "image", "id": "img", "props": map[string]any{"src": "assets/a.png", "alt": "图", "width": float64(220)}, "metadata": map[string]any{"name": "截图", "aliases": []any{"示例"}, "memo": "备注"}}
	block := map[string]any{"id": "p", "type": "paragraph", "metadata": map[string]any{"name": "正文"}, "content": []any{map[string]any{"type": "text", "text": "A"}, image}}
	doc := map[string]any{"version": float64(1), "documentId": "note-1", "blocks": []any{block}}
	if _, err = repo.SaveNoteDocument("img-save", "note-1", 0, doc); err != nil {
		t.Fatal(err)
	}
	loaded, err := repo.LoadNoteDocument("note-1")
	if err != nil || loaded.MarkdownProjection != "A![图](assets/a.png)" || loaded.PlainTextProjection != "A图" {
		t.Fatalf("%+v %v", loaded, err)
	}
	var name, aliases, memo, parent string
	err = repo.db.QueryRow("SELECT i.block_name,i.aliases_json,i.memo,p.block_name FROM note_blocks i JOIN note_blocks p ON p.block_id=i.parent_block_id WHERE i.block_id='img' AND i.sort=1 AND i.text_preview='图'").Scan(&name, &aliases, &memo, &parent)
	if err != nil || name != "截图" || aliases != `["示例"]` || memo != "备注" || parent != "正文" {
		t.Fatalf("bad index: %v %s %s %s %s", err, name, aliases, memo, parent)
	}
	image["id"] = "p"
	if _, err = repo.SaveNoteDocument("duplicate-block", "note-1", 1, doc); !errors.Is(err, ErrInvalidTaskCard) {
		t.Fatalf("duplicate id: %v", err)
	}
}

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
	CREATE TABLE note_blocks(block_id TEXT PRIMARY KEY,note_id TEXT NOT NULL REFERENCES note_documents(note_id) ON DELETE CASCADE,parent_block_id TEXT,block_type TEXT NOT NULL,sort REAL NOT NULL DEFAULT 0,text_preview TEXT NOT NULL DEFAULT '',block_name TEXT NOT NULL DEFAULT '',aliases_json TEXT NOT NULL DEFAULT '[]',memo TEXT NOT NULL DEFAULT '',updated_at TEXT NOT NULL);
	CREATE TABLE entity_references(source_type TEXT NOT NULL,source_id TEXT NOT NULL,source_note_id TEXT,target_type TEXT NOT NULL,target_id TEXT NOT NULL,reference_kind TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(source_type,source_id,target_type,target_id,reference_kind));
	INSERT INTO metadata(key,value) VALUES('replica_id','replica-note');`)
	if err != nil {
		t.Fatal(err)
	}
}

func TestNoteExtensionRoundTripAndUnsafeOverwrite(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "extensions.sqlite")
	createNoteFixture(t, filename)
	r, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	block := map[string]any{"id": "b", "type": "paragraph", "futureKey": "preserve", "metadata": map[string]any{"name": "Name", "futureMeta": "m"}, "content": []any{map[string]any{"type": "text", "text": "old"}}}
	doc := map[string]any{"version": float64(1), "documentId": "note-1", "blocks": []any{block}, "futureRoot": true}
	if _, err = r.SaveNoteDocument("extension-1", "note-1", 0, doc); err != nil {
		t.Fatal(err)
	}
	delete(doc, "futureRoot")
	delete(block, "futureKey")
	delete(block, "metadata")
	block["content"] = []any{map[string]any{"type": "text", "text": "new"}}
	v, err := r.SaveNoteDocument("extension-2", "note-1", 1, doc)
	if err != nil {
		t.Fatal(err)
	}
	saved := v.Document.Document["blocks"].([]any)[0].(map[string]any)
	if saved["futureKey"] != "preserve" || saved["metadata"].(map[string]any)["futureMeta"] != "m" || v.Document.Document["futureRoot"] != true {
		t.Fatal(saved)
	}
	if _, err = r.db.Exec("UPDATE note_documents SET document_json=json_set(document_json,'$.blocks[0].type','future_block') WHERE note_id='note-1'"); err != nil {
		t.Fatal(err)
	}
	if _, err = r.SaveNoteDocument("extension-3", "note-1", 2, doc); !errors.Is(err, ErrInvalidTaskCard) {
		t.Fatal(err)
	}
	current, err := r.LoadNoteDocument("note-1")
	if err != nil || current.Revision != 2 || current.Document["blocks"].([]any)[0].(map[string]any)["type"] != "future_block" {
		t.Fatal(current, err)
	}
}
