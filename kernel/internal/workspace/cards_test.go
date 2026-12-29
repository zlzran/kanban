package workspace

import (
	"database/sql"
	"path/filepath"
	"testing"
	"time"

	_ "modernc.org/sqlite"
)

func TestRootCardPagesPreserveWaitingFiltersTagsAndChildren(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "cards.sqlite")
	createCardFixture(t, filename)
	repository, err := OpenReadOnly(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	now := time.Date(2026, 1, 2, 12, 0, 0, 0, time.UTC).Format(time.RFC3339)

	progress, err := repository.ListRootCards(CardPageRequest{KanbanID: "kanban-a", Limit: 1, Query: &CardPageQuery{
		Statuses: []string{"in_progress"}, CardTypes: []string{"task"}, Now: now,
	}})
	if err != nil {
		t.Fatal(err)
	}
	if progress.RootCount != 1 || len(progress.Cards) != 1 || progress.Cards[0].ID != "root-1" || progress.NextCursor != nil {
		t.Fatalf("unexpected active page: %#v", progress)
	}
	if progress.Cards[0].DirectChildCount != 1 || len(progress.Cards[0].TagIDs) != 1 || progress.Cards[0].TagIDs[0] != "tag-a" {
		t.Fatalf("missing card relations: %#v", progress.Cards[0])
	}
	if progress.Cards[0].SourceNoteID == nil || *progress.Cards[0].SourceNoteID != "note-1" ||
		progress.Cards[0].SourceNoteBlockID == nil || *progress.Cards[0].SourceNoteBlockID != "block-1" {
		t.Fatalf("missing note task source: %#v", progress.Cards[0])
	}

	waiting, err := repository.ListRootCards(CardPageRequest{KanbanID: "kanban-a", Limit: 10, Query: &CardPageQuery{
		Statuses: []string{"waiting"}, CardTypes: []string{"task"}, Now: now,
	}})
	if err != nil {
		t.Fatal(err)
	}
	if waiting.RootCount != 1 || len(waiting.Cards) != 1 || waiting.Cards[0].ID != "root-2" {
		t.Fatalf("serial waiting card was not isolated: %#v", waiting)
	}
}

func TestRootCardCursorIsStableForEqualSortValues(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "cards.sqlite")
	createCardFixture(t, filename)
	repository, err := OpenReadOnly(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	now := time.Date(2026, 1, 2, 12, 0, 0, 0, time.UTC).Format(time.RFC3339)
	query := &CardPageQuery{Statuses: []string{"waiting", "in_progress"}, CardTypes: []string{"task"}, Now: now}
	first, err := repository.ListRootCards(CardPageRequest{KanbanID: "kanban-a", Limit: 1, Query: query})
	if err != nil {
		t.Fatal(err)
	}
	if first.RootCount != 2 || len(first.Cards) != 1 || first.Cards[0].ID != "root-1" || first.NextCursor == nil {
		t.Fatalf("unexpected first page: %#v", first)
	}
	second, err := repository.ListRootCards(CardPageRequest{KanbanID: "kanban-a", Cursor: first.NextCursor, Limit: 1, Query: query})
	if err != nil {
		t.Fatal(err)
	}
	if second.RootCount != 2 || len(second.Cards) != 1 || second.Cards[0].ID != "root-2" || second.NextCursor != nil {
		t.Fatalf("unexpected second page: %#v", second)
	}
}

func TestCreateRecurrenceRulePreservesRuleConfiguration(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "recurrence-create.sqlite")
	createCardFixture(t, filename)
	database, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = database.Exec(`CREATE TABLE sync_outbox (operation_id TEXT PRIMARY KEY,entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,
		operation TEXT NOT NULL,payload_json TEXT NOT NULL,created_at TEXT NOT NULL,synced_at TEXT,coalesce_key TEXT,
		base_revision INTEGER NOT NULL DEFAULT 0,entity_version INTEGER NOT NULL DEFAULT 1,device_id TEXT,
		retry_count INTEGER NOT NULL DEFAULT 0,next_attempt_at TEXT,last_error TEXT);
		CREATE UNIQUE INDEX idx_sync_outbox_pending_entity ON sync_outbox(coalesce_key)
		WHERE synced_at IS NULL AND coalesce_key IS NOT NULL;`)
	_ = database.Close()
	if err != nil {
		t.Fatal(err)
	}
	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	start := "2026-01-03T08:00:00Z"
	result, err := repository.CreateTaskCards("create-rule", []Card{{
		ID: "rule-1", BoardID: "kanban-a", Title: "Daily review", Kind: "task",
		CardType: "recurrence_rule", Status: "in_progress", ExecutionStatus: "in_progress",
		LifecycleStatus: "normal", RepeatEnabled: true, IsDirectory: true,
		RepeatInterval: 2, RepeatUnit: "day", RepeatStart: &start,
		RepeatAutoAbandonEnabled: true, RepeatAutoAbandonAfter: 3,
		RepeatDueEnabled: true, RepeatDueInterval: 10, RepeatDueUnit: "hour",
		ChildMode: "serial", TagIDs: []string{},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Cards) != 1 {
		t.Fatalf("unexpected cards: %#v", result.Cards)
	}
	card := result.Cards[0]
	if card.CardType != "recurrence_rule" || !card.RepeatEnabled || !card.IsDirectory || card.RepeatInterval != 2 ||
		card.RepeatStart == nil || *card.RepeatStart != start || !card.RepeatDueEnabled || card.RepeatDueInterval != 10 ||
		!card.RepeatAutoAbandonEnabled || card.RepeatAutoAbandonAfter != 3 || card.ChildMode != "serial" {
		t.Fatalf("recurrence configuration was not preserved: %#v", card)
	}
}

func TestCreateEmptyNoteInitializesBlockDocumentAtomically(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "note-create.sqlite")
	createCardFixture(t, filename)
	database, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = database.Exec(`CREATE TABLE sync_outbox (operation_id TEXT PRIMARY KEY,entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,
		operation TEXT NOT NULL,payload_json TEXT NOT NULL,created_at TEXT NOT NULL,synced_at TEXT,coalesce_key TEXT,
		base_revision INTEGER NOT NULL DEFAULT 0,entity_version INTEGER NOT NULL DEFAULT 1,device_id TEXT,
		retry_count INTEGER NOT NULL DEFAULT 0,next_attempt_at TEXT,last_error TEXT);
		CREATE UNIQUE INDEX idx_note_sync_outbox_pending ON sync_outbox(coalesce_key)
		WHERE synced_at IS NULL AND coalesce_key IS NOT NULL;
		CREATE TABLE note_documents(note_id TEXT PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,format TEXT NOT NULL,
		schema_version INTEGER NOT NULL,document_json TEXT,markdown_projection TEXT NOT NULL DEFAULT '',
		plain_text_projection TEXT NOT NULL DEFAULT '',revision INTEGER NOT NULL DEFAULT 0,
		updated_at TEXT NOT NULL,record_version INTEGER NOT NULL DEFAULT 1,sync_revision INTEGER NOT NULL DEFAULT 0);
		CREATE TABLE note_blocks(block_id TEXT PRIMARY KEY,note_id TEXT NOT NULL REFERENCES note_documents(note_id) ON DELETE CASCADE,
		parent_block_id TEXT,block_type TEXT NOT NULL,sort REAL NOT NULL DEFAULT 0,text_preview TEXT NOT NULL DEFAULT '',block_name TEXT NOT NULL DEFAULT '',aliases_json TEXT NOT NULL DEFAULT '[]',memo TEXT NOT NULL DEFAULT '',updated_at TEXT NOT NULL);
		CREATE TABLE note_block_sync(block_id TEXT PRIMARY KEY,note_id TEXT NOT NULL REFERENCES note_documents(note_id) ON DELETE CASCADE,
		parent_block_id TEXT,block_type TEXT NOT NULL,sort REAL NOT NULL DEFAULT 0,block_json TEXT NOT NULL,deleted_at TEXT,
		updated_at TEXT NOT NULL,record_version INTEGER NOT NULL DEFAULT 1,sync_revision INTEGER NOT NULL DEFAULT 0);`)
	_ = database.Close()
	if err != nil {
		t.Fatal(err)
	}
	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	result, err := repository.CreateTaskCards("create-note", []Card{{
		ID: "note-1", BoardID: "kanban-a", Title: "New note", Kind: "note", CardType: "note",
		ContentMode: "note", Status: "in_progress", ExecutionStatus: "in_progress",
		LifecycleStatus: "normal", ChildMode: "parallel", TagIDs: []string{},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Cards) != 1 || result.Cards[0].CardType != "note" || result.Cards[0].Kind != "note" {
		t.Fatalf("unexpected note card: %#v", result.Cards)
	}
	var documents, blocks, syncRows int
	if err = repository.db.QueryRow(`SELECT COUNT(*) FROM note_documents WHERE note_id='note-1' AND format='blocks_v1'`).Scan(&documents); err != nil {
		t.Fatal(err)
	}
	if err = repository.db.QueryRow(`SELECT COUNT(*) FROM note_block_sync WHERE note_id='note-1' AND block_type='paragraph'`).Scan(&blocks); err != nil {
		t.Fatal(err)
	}
	if err = repository.db.QueryRow(`SELECT COUNT(*) FROM sync_outbox WHERE entity_type IN ('card','note_document','note_block')`).Scan(&syncRows); err != nil {
		t.Fatal(err)
	}
	if documents != 1 || blocks != 1 || syncRows != 3 {
		t.Fatalf("note creation was incomplete: documents=%d blocks=%d sync=%d", documents, blocks, syncRows)
	}
	t.Run("note metadata does not replace blocks", func(t *testing.T) {
		id := result.Cards[0].ID
		version := result.Cards[0].RecordVersion
		read := func() string {
			var payload string
			if err := repository.db.QueryRow("SELECT document_json||revision FROM note_documents WHERE note_id=?", id).Scan(&payload); err != nil {
				t.Fatal(err)
			}
			return payload
		}
		before := read()
		for _, key := range []string{"content", "dueAt", "repeatEnabled", "focusMinutes"} {
			if _, err := repository.PatchTaskCard("reject-note-"+key, id, version, map[string]any{key: "invalid"}); err == nil {
				t.Fatal(key)
			}
		}
		result, err := repository.PatchTaskCard("note-title-edit", id, version, map[string]any{"title": "新标题", "flagged": true})
		if err != nil || result.Card.Title != "新标题" || !result.Card.Flagged || before != read() {
			t.Fatalf("metadata save: %v", err)
		}
		if _, err := repository.PatchTaskCard("stale-note-title", id, version, map[string]any{"title": "old"}); err != ErrConflict {
			t.Fatalf("stale patch: %v", err)
		}
	})
}

func TestCreateTaskInProjectInboxMaterializesInboxKanban(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "project-inbox-create.sqlite")
	createCardFixture(t, filename)
	database, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = database.Exec(`CREATE TABLE sync_outbox (operation_id TEXT PRIMARY KEY,entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,
		operation TEXT NOT NULL,payload_json TEXT NOT NULL,created_at TEXT NOT NULL,synced_at TEXT,coalesce_key TEXT,
		base_revision INTEGER NOT NULL DEFAULT 0,entity_version INTEGER NOT NULL DEFAULT 1,device_id TEXT,
		retry_count INTEGER NOT NULL DEFAULT 0,next_attempt_at TEXT,last_error TEXT);
		CREATE UNIQUE INDEX idx_project_inbox_sync_outbox_pending ON sync_outbox(coalesce_key)
		WHERE synced_at IS NULL AND coalesce_key IS NOT NULL;`)
	_ = database.Close()
	if err != nil {
		t.Fatal(err)
	}
	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	boardID := projectInboxPrefix + "project-a"
	result, err := repository.CreateTaskCards("create-project-inbox-task", []Card{{
		ID: "inbox-task", BoardID: boardID, Title: "Inbox task", Kind: "task", CardType: "task",
		Status: "in_progress", ExecutionStatus: "in_progress", LifecycleStatus: "normal",
		ChildMode: "parallel", TagIDs: []string{},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Cards) != 1 || result.Cards[0].BoardID != boardID {
		t.Fatalf("unexpected cards: %#v", result.Cards)
	}
	var projectID, title string
	if err = repository.db.QueryRow(`SELECT project_id,title FROM boards WHERE id=?`, boardID).Scan(&projectID, &title); err != nil {
		t.Fatal(err)
	}
	if projectID != "project-a" || title != "__YISHANKANBAN_INBOX__" {
		t.Fatalf("unexpected project inbox: project=%q title=%q", projectID, title)
	}
}

func createCardFixture(t *testing.T, filename string) {
	t.Helper()
	createFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, err = db.Exec(`
		DROP TABLE cards;
		CREATE TABLE cards (
			id TEXT PRIMARY KEY, board_id TEXT NOT NULL, parent_id TEXT, title TEXT NOT NULL DEFAULT '',
			title_auto_generated INTEGER NOT NULL DEFAULT 0, content TEXT NOT NULL DEFAULT '', reference_count INTEGER NOT NULL DEFAULT 0,
			kind TEXT NOT NULL DEFAULT 'task', card_type TEXT NOT NULL DEFAULT 'task', content_mode TEXT NOT NULL DEFAULT 'standard',
			execution_status TEXT NOT NULL DEFAULT 'in_progress', lifecycle_status TEXT NOT NULL DEFAULT 'normal', generated_by_rule_id TEXT,
			source_note_id TEXT, source_note_block_id TEXT, source_note_missing INTEGER NOT NULL DEFAULT 0,
			note_archived_at TEXT, status TEXT NOT NULL DEFAULT 'in_progress', status_before_delete TEXT, status_changed_at TEXT,
			flagged INTEGER NOT NULL DEFAULT 0, due_at TEXT, trigger_at TEXT, available_at TEXT, started_at TEXT,
			repeat_enabled INTEGER NOT NULL DEFAULT 0, repeat_paused INTEGER NOT NULL DEFAULT 0, repeat_paused_at TEXT,
			repeat_instance INTEGER NOT NULL DEFAULT 0, is_directory INTEGER NOT NULL DEFAULT 0, repeat_interval INTEGER NOT NULL DEFAULT 1,
			repeat_unit TEXT NOT NULL DEFAULT 'day', repeat_start TEXT, repeat_policy TEXT, repeat_weekdays TEXT NOT NULL DEFAULT '[]',
			repeat_month_days TEXT NOT NULL DEFAULT '[]', repeat_auto_abandon_enabled INTEGER NOT NULL DEFAULT 0,
			repeat_auto_abandon_after INTEGER NOT NULL DEFAULT 1, repeat_due_enabled INTEGER NOT NULL DEFAULT 0,
			repeat_due_interval INTEGER NOT NULL DEFAULT 1, repeat_due_unit TEXT NOT NULL DEFAULT 'hour', repeat_cycle_interval INTEGER,
			repeat_cycle_unit TEXT, child_mode TEXT NOT NULL DEFAULT 'parallel', sort REAL NOT NULL DEFAULT 0,
			focus_minutes REAL NOT NULL DEFAULT 0, pomodoro_count REAL NOT NULL DEFAULT 0, record_version INTEGER NOT NULL DEFAULT 1,
			sync_revision INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
		CREATE TABLE card_tags (card_id TEXT NOT NULL, tag_id TEXT NOT NULL);
		CREATE TABLE card_dependencies (card_id TEXT NOT NULL, prerequisite_card_id TEXT NOT NULL);
		CREATE TABLE entity_references (source_type TEXT NOT NULL, source_id TEXT NOT NULL, source_note_id TEXT,
			target_type TEXT NOT NULL, target_id TEXT NOT NULL, reference_kind TEXT NOT NULL, created_at TEXT NOT NULL,
			PRIMARY KEY(source_type,source_id,target_type,target_id,reference_kind));
		INSERT INTO cards (id,board_id,parent_id,title,status,execution_status,sort,created_at,updated_at) VALUES
			('root-1','kanban-a',NULL,'First','in_progress','in_progress',1,'2026-01-01T08:00:00Z','2026-01-01T08:00:00Z'),
			('root-2','kanban-a',NULL,'Second','in_progress','in_progress',1,'2026-01-01T09:00:00Z','2026-01-01T09:00:00Z'),
			('root-3','kanban-a',NULL,'Staged','staged','staged',3,'2026-01-01T10:00:00Z','2026-01-01T10:00:00Z'),
			('child-1','kanban-a','root-1','Child','in_progress','in_progress',1,'2026-01-01T08:10:00Z','2026-01-01T08:10:00Z');
		INSERT INTO card_tags VALUES ('root-1','tag-a');
		INSERT INTO entity_references VALUES ('note_block','block-1','note-1','card','root-1','task_binding','2026-01-01T08:00:00Z');
		UPDATE cards SET source_note_id='note-1', source_note_block_id='block-1' WHERE id='root-1';
	`)
	if err != nil {
		t.Fatal(err)
	}
}

func TestChildDisclosureIgnoresParentFilterOnlyWhenRequested(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "child-filter.sqlite")
	createCardFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec("UPDATE cards SET status='done',execution_status='done' WHERE id='child-1'"); err != nil {
		t.Fatal(err)
	}
	r, err := OpenReadOnly(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	for _, independent := range []bool{false, true} {
		page, err := r.ListRootCards(CardPageRequest{KanbanID: "kanban-a", Limit: 10, Query: &CardPageQuery{Statuses: []string{"in_progress"}, CardTypes: []string{"task"}, Now: "2026-01-02T12:00:00Z", IndependentChildren: independent}})
		if err != nil || len(page.Cards) != 1 || (page.Cards[0].DirectChildCount == 1) != independent {
			t.Fatalf("%v: %+v %v", independent, page, err)
		}
	}
}
