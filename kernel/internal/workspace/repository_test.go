package workspace

import (
	"database/sql"
	"path/filepath"
	"testing"

	_ "modernc.org/sqlite"
)

func TestV3SplitRollbackAndReopen(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "upgrade.sqlite")
	createCardFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, err = db.Exec(`INSERT OR REPLACE INTO metadata(key,value) VALUES('schema_version','3');
		INSERT INTO cards(id,board_id,card_type,kind,title,content,record_version,created_at,updated_at)
		VALUES ('n','kanban-a','note','note','Memo','Projection',171,'a','a');
		CREATE TABLE habit_checkins(habit_id TEXT); CREATE TABLE directories(id TEXT PRIMARY KEY)`)
	if err != nil {
		t.Fatal(err)
	}
	if repo, err := OpenReadWrite(filename); err == nil {
		repo.Close()
		t.Fatal("conflicting table should block upgrade")
	}
	var version int
	if err := db.QueryRow("SELECT value FROM metadata WHERE key='schema_version'").Scan(&version); err != nil || version != 3 {
		t.Fatal("failed upgrade changed schema version", err)
	}
	var count int
	if err := db.QueryRow("SELECT count(*) FROM sqlite_schema WHERE name IN ('notes','workspace_items')").Scan(&count); err != nil || count != 0 {
		t.Fatal("partial migration", err)
	}
	if _, err := db.Exec("DROP TABLE directories"); err != nil {
		t.Fatal(err)
	}
	for attempt := 0; attempt < 2; attempt++ {
		repo, err := OpenReadWrite(filename)
		if err != nil {
			t.Fatal(err)
		}
		err = repo.db.QueryRow(`SELECT COUNT(*) FROM notes n JOIN workspace_items i ON i.id=n.id
			WHERE i.id='n' AND i.record_version=171 AND n.title='Memo' AND n.markdown_projection='Projection'
			AND NOT EXISTS(SELECT 1 FROM task_cards WHERE id='n')`).Scan(&count)
		repo.Close()
		if err != nil || count != 1 {
			t.Fatal("note payload changed after upgrade or reopen", err)
		}
	}
	backups, err := filepath.Glob(filepath.Join(filepath.Dir(filename), ".yishankanban-backups", "*-schema-3-to-6-*.sqlite"))
	if err != nil || len(backups) != 2 {
		t.Fatal("expected one backup per attempted split, none on reopen", backups, err)
	}
	for _, file := range backups {
		original, err := sql.Open("sqlite", file)
		if err != nil {
			t.Fatal(err)
		}
		var title string
		err = original.QueryRow("SELECT title FROM cards WHERE id='n' AND record_version=171 AND (SELECT value FROM metadata WHERE key='schema_version')='3'").Scan(&title)
		original.Close()
		if err != nil || title != "Memo" {
			t.Fatal("lost original note", err)
		}
	}
}

func TestReadOnlyProjectAndKanbanPagination(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "fixture.sqlite")
	createHomeFixture(t, filename)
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
	createHomeFixture(t, filename)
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

func createHomeFixture(t *testing.T, filename string) {
	t.Helper()
	createFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`DROP TABLE cards;
		CREATE TABLE cards (id TEXT PRIMARY KEY, board_id TEXT, parent_id TEXT, deleted_at TEXT,
			lifecycle_status TEXT DEFAULT 'normal', status TEXT DEFAULT 'in_progress', note_archived_at TEXT);
		INSERT INTO cards(id,board_id,parent_id) VALUES
			('ys-home-v1:kanban:kanban-a','kanban-a',NULL),('ys-home-v1:directory:folder','kanban-a','folder');
		UPDATE board_card_metrics SET active_card_count=9,active_root_count=4 WHERE board_id='kanban-a';`); err != nil {
		t.Fatal(err)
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

func TestKernelConnectionsEnforceForeignKeyCascades(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "foreign-keys.sqlite")
	createFixture(t, filename)
	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	var enabled int
	if err := repository.db.QueryRow(`PRAGMA foreign_keys`).Scan(&enabled); err != nil || enabled != 1 {
		t.Fatalf("kernel connection did not enable foreign keys: %d (%v)", enabled, err)
	}
	if _, err := repository.db.Exec(`CREATE TABLE fk_parent(id TEXT PRIMARY KEY);
		CREATE TABLE fk_child(parent_id TEXT REFERENCES fk_parent(id) ON DELETE CASCADE);
		INSERT INTO fk_parent VALUES('parent'); INSERT INTO fk_child VALUES('parent');
		DELETE FROM fk_parent WHERE id='parent'`); err != nil {
		t.Fatal(err)
	}
	var remaining int
	if err := repository.db.QueryRow(`SELECT COUNT(*) FROM fk_child`).Scan(&remaining); err != nil || remaining != 0 {
		t.Fatalf("foreign-key cascade left orphaned rows: %d (%v)", remaining, err)
	}
}

func TestWritableOpenMigratesLegacyCardColumnsForNativeClients(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "legacy-cards.sqlite")
	createFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`DROP TABLE cards;
		CREATE TABLE cards(id TEXT PRIMARY KEY,board_id TEXT NOT NULL,parent_id TEXT,title TEXT NOT NULL DEFAULT '',
			content TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'in_progress',flagged INTEGER NOT NULL DEFAULT 0,
			due_at TEXT,trigger_at TEXT,available_at TEXT,repeat_enabled INTEGER NOT NULL DEFAULT 0,
			sort REAL NOT NULL DEFAULT 0,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,deleted_at TEXT);
		INSERT INTO cards VALUES('legacy-card','kanban-a',NULL,'Legacy','','in_progress',0,NULL,NULL,NULL,0,1,
			'2026-01-01T08:00:00Z','2026-01-01T08:00:00Z',NULL);
		CREATE TABLE card_tags(card_id TEXT NOT NULL,tag_id TEXT NOT NULL);
		CREATE TABLE card_dependencies(card_id TEXT NOT NULL,prerequisite_card_id TEXT NOT NULL);`)
	_ = db.Close()
	if err != nil {
		t.Fatal(err)
	}
	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	page, err := repository.ListRootCards(CardPageRequest{KanbanID: "kanban-a", Limit: 10,
		Query: &CardPageQuery{Statuses: []string{"in_progress"}, CardTypes: []string{"task"}, Now: "2026-01-02T00:00:00Z"}})
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Cards) != 1 || page.Cards[0].ID != "legacy-card" || page.Cards[0].CardType != "task" || page.Cards[0].RecordVersion != 1 {
		t.Fatalf("legacy card was not normalized: %#v", page)
	}
}

func TestV4RecurrenceUpgradeAndReopen(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "recurrence.sqlite")
	createCardFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`CREATE TABLE habit_checkins(habit_id TEXT); ALTER TABLE cards DROP COLUMN repeat_policy;
		ALTER TABLE cards ADD COLUMN last_modified_device_id TEXT;
		INSERT OR REPLACE INTO metadata(key,value) VALUES('schema_version','4');
		CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL,applied_at TEXT NOT NULL);
		INSERT INTO schema_migrations VALUES(4,'split_workspace_items','a');
		INSERT INTO cards(id,board_id,card_type,title,repeat_enabled,record_version,created_at,updated_at)
			VALUES('r','kanban-a','recurrence_rule','Original',1,17,'a','a');` + splitItemsSQL)
	db.Close()
	if err != nil {
		t.Fatal(err)
	}
	for attempt := 0; attempt < 2; attempt++ {
		repo, err := OpenReadWrite(filename)
		if err != nil {
			t.Fatal(err)
		}
		if attempt == 0 {
			if _, err = repo.db.Exec(`UPDATE cards SET repeat_policy='{"count":3}' WHERE id='r' AND repeat_policy IS NULL`); err != nil {
				repo.Close()
				t.Fatal(err)
			}
		}
		var policy string
		err = repo.db.QueryRow(`SELECT repeat_policy FROM workspace_items WHERE id='r' AND record_version=17
			AND (SELECT value FROM metadata WHERE key='schema_version')='6'`).Scan(&policy)
		repo.Close()
		if err != nil || policy != `{"count":3}` {
			t.Fatalf("unexpected persisted recurrence policy %q: %v", policy, err)
		}
	}
	backups, err := filepath.Glob(filepath.Join(filepath.Dir(filename), ".yishankanban-backups", "*-schema-4-to-6-*.sqlite"))
	if err != nil || len(backups) != 1 {
		t.Fatal("expected one backup", backups, err)
	}
}
