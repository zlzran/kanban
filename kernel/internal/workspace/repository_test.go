package workspace

import (
	"database/sql"
	"path/filepath"
	"testing"

	_ "modernc.org/sqlite"
)

func TestReadOnlyProjectAndKanbanPagination(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "fixture.sqlite")
	createFixture(t, filename)
	repository, err := OpenReadOnly(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()

	first, err := repository.ListProjects(nil, 1, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(first.Items) != 1 || first.Items[0].ID != "project-a" || first.NextCursor == nil {
		t.Fatalf("unexpected first project page: %#v", first)
	}
	second, err := repository.ListProjects(first.NextCursor, 1, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(second.Items) != 1 || second.Items[0].ID != "project-b" || second.NextCursor != nil {
		t.Fatalf("unexpected second project page: %#v", second)
	}

	active, err := repository.ListKanbanShells("project-a")
	if err != nil {
		t.Fatal(err)
	}
	if len(active) != 1 || active[0].ID != "kanban-a" || active[0].CardCount != 7 || active[0].RootCardCount != 3 {
		t.Fatalf("unexpected kanban shells: %#v", active)
	}
	if !active[0].Filter.Waiting || !active[0].Filter.InProgress || active[0].ExecutionMode != "serial" {
		t.Fatalf("kanban settings were not preserved: %#v", active[0])
	}
}

func TestArchivedProjectsAreOptIn(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "fixture.sqlite")
	createFixture(t, filename)
	repository, err := OpenReadOnly(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()

	active, err := repository.ListProjects(nil, 20, false)
	if err != nil {
		t.Fatal(err)
	}
	all, err := repository.ListProjects(nil, 20, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(active.Items) != 2 || len(all.Items) != 3 || all.Items[2].ID != "project-archived" {
		t.Fatalf("unexpected lifecycle filtering: active=%#v all=%#v", active.Items, all.Items)
	}
}

func TestSystemInboxUsesEmptyProjectScope(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "fixture.sqlite")
	createFixture(t, filename)
	repository, err := OpenReadOnly(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()

	inbox, err := repository.ListKanbanShells("")
	if err != nil {
		t.Fatal(err)
	}
	if len(inbox) != 1 || inbox[0].ID != "system-inbox" || inbox[0].ProjectID != "" {
		t.Fatalf("unexpected system inbox: %#v", inbox)
	}
}

func createFixture(t *testing.T, filename string) {
	t.Helper()
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, err = db.Exec(`
		CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
		CREATE TABLE projects (id TEXT PRIMARY KEY, title TEXT NOT NULL, title_auto_generated INTEGER NOT NULL,
			color TEXT NOT NULL, sort INTEGER NOT NULL, focus_minutes REAL NOT NULL, pomodoro_count REAL NOT NULL,
			record_version INTEGER NOT NULL, sync_revision INTEGER NOT NULL, created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL, deleted_at TEXT, archived_at TEXT);
		CREATE TABLE boards (id TEXT PRIMARY KEY, project_id TEXT, status TEXT NOT NULL, status_changed_at TEXT,
			title TEXT NOT NULL, title_auto_generated INTEGER NOT NULL, color TEXT NOT NULL, sort INTEGER NOT NULL,
			height INTEGER, execution_mode TEXT NOT NULL, focus_minutes REAL NOT NULL, pomodoro_count REAL NOT NULL,
			filter_pending INTEGER NOT NULL, filter_staged INTEGER NOT NULL, filter_in_progress INTEGER NOT NULL,
			filter_done INTEGER NOT NULL, filter_abandoned INTEGER NOT NULL, filter_deleted INTEGER NOT NULL,
			record_version INTEGER NOT NULL, sync_revision INTEGER NOT NULL, created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL, deleted_at TEXT);
		CREATE TABLE cards (id TEXT PRIMARY KEY);
		CREATE TABLE board_card_metrics (board_id TEXT PRIMARY KEY, active_card_count INTEGER NOT NULL,
			active_root_count INTEGER NOT NULL);
		INSERT INTO projects VALUES
			('project-a','Alpha',0,'#111',1,2.5,3,2,4,'2026-01-01','2026-01-02',NULL,NULL),
			('project-b','Beta',1,'#222',1,0,0,1,0,'2026-01-01','2026-01-02',NULL,NULL),
			('project-archived','Old',0,'#333',2,0,0,1,0,'2026-01-01','2026-01-02',NULL,'2026-02-01');
		INSERT INTO boards VALUES
			('kanban-a','project-a','active',NULL,'Inbox',1,'#abc',0,320,'serial',4,2,1,0,1,0,0,0,3,5,'2026-01-01','2026-01-02',NULL),
			('kanban-hidden','project-a','archived','2026-02-01','Hidden',0,'#def',1,NULL,'parallel',0,0,1,0,1,0,0,0,1,0,'2026-01-01','2026-01-02',NULL),
			('system-inbox','','active',NULL,'System Inbox',1,'#000',0,NULL,'parallel',0,0,1,0,1,0,0,0,1,0,'2026-01-01','2026-01-02',NULL);
		INSERT INTO board_card_metrics VALUES ('kanban-a',7,3), ('system-inbox',2,2);
	`)
	if err != nil {
		t.Fatal(err)
	}
}
