package workspace

import (
	"database/sql"
	"path/filepath"
	"testing"

	_ "modernc.org/sqlite"
)

func TestCardContextAndEntityReadsRemainTargetScoped(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "context.sqlite")
	createCardFixture(t, filename)
	repository, err := OpenReadOnly(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	entities, err := repository.LoadCardEntities([]string{"child-1", "root-2", "child-1"})
	if err != nil {
		t.Fatal(err)
	}
	if len(entities) != 2 {
		t.Fatalf("expected two unique entities, got %d", len(entities))
	}
	context, err := repository.LoadCardContext("child-1")
	if err != nil {
		t.Fatal(err)
	}
	if context == nil || context.Kanban.ID != "kanban-a" || len(context.Kanban.Cards) == 0 {
		t.Fatalf("unexpected context: %#v", context)
	}
	execution, err := repository.LoadCardExecutionContext("child-1", true)
	if err != nil {
		t.Fatal(err)
	}
	if execution == nil || execution.Hierarchy.DescendantCount != 0 {
		t.Fatalf("unexpected execution context: %#v", execution)
	}
	batch, err := repository.LoadCardExecutionContexts([]string{"child-1", "root-3"})
	if err != nil {
		t.Fatal(err)
	}
	if _, exists := batch["child-1"]; !exists {
		t.Fatalf("expected child execution context")
	}
}

func TestExecutionContextIgnoresNonExecutableCardsInSerialOrder(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "serial-context.sqlite")
	createCardFixture(t, filename)
	database, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = database.Exec(`UPDATE boards SET execution_mode='serial' WHERE id='kanban-a';
		UPDATE cards SET sort=10 WHERE id='root-1';
		INSERT INTO cards (id,board_id,parent_id,title,kind,card_type,content_mode,execution_status,lifecycle_status,
			status,repeat_enabled,repeat_instance,is_directory,sort,created_at,updated_at)
		VALUES ('directory-first','kanban-a',NULL,'Folder','task','directory','standard','in_progress','normal',
			'in_progress',0,0,1,0,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
		INSERT INTO cards (id,board_id,parent_id,title,kind,card_type,content_mode,execution_status,lifecycle_status,
			status,repeat_enabled,repeat_instance,is_directory,sort,created_at,updated_at,deleted_at)
		VALUES ('deleted-prerequisite','kanban-a',NULL,'Deleted','task','task','standard','in_progress','deleted',
			'deleted',0,0,0,20,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z','2026-01-02T00:00:00Z');
		INSERT INTO card_dependencies(card_id,prerequisite_card_id)
		VALUES ('root-1','deleted-prerequisite')`)
	_ = database.Close()
	if err != nil {
		t.Fatal(err)
	}
	repository, err := OpenReadOnly(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	context, err := repository.LoadCardExecutionContext("root-1", false)
	if err != nil {
		t.Fatal(err)
	}
	if context == nil {
		t.Fatal("expected execution context")
	}
	if len(context.ExecutionPath) == 0 || context.ExecutionPath[0].CardID != "root-1" || context.ExecutionPath[0].PreviousID == "directory-first" {
		t.Fatal(context.ExecutionPath)
	}
	if len(context.UnfinishedDependencies) != 0 {
		t.Fatalf("deleted prerequisite became an active blocker: %#v", context.UnfinishedDependencies)
	}
	for _, card := range context.Kanban.Cards {
		if card.ID == "directory-first" {
			t.Fatalf("non-executable directory became a serial blocker: %#v", context.Kanban.Cards)
		}
	}
}

func TestProjectCardPathSkipsUnrelatedBranchesAndRejectsBrokenChains(t *testing.T) {
	file := filepath.Join(t.TempDir(), "path.sqlite")
	createCardFixture(t, file)
	r, err := OpenReadWrite(file)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	exec := func(q string) {
		t.Helper()
		if _, err := r.db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	exec("UPDATE cards SET parent_id='root-3' WHERE id='root-1'")
	path, err := r.LoadProjectCardPath("child-1")
	if err != nil || path == nil || path.ProjectID != "project-a" || path.BoardID != "kanban-a" || len(path.Titles) != 3 || path.Titles[0] != "Staged" || path.Titles[1] != "First" || path.Titles[2] != "Child" {
		t.Fatal(path, err)
	}
	for _, query := range []string{
		"UPDATE cards SET status='done' WHERE id='root-1'",
		"UPDATE cards SET status='in_progress',lifecycle_status='deleted' WHERE id='root-1'",
		"UPDATE cards SET lifecycle_status='normal',parent_id='child-1' WHERE id='root-1'",
		"UPDATE cards SET parent_id=NULL WHERE id='root-1'; UPDATE projects SET archived_at='2026-01-01' WHERE id='project-a'",
	} {
		exec(query)
		if path, err := r.LoadProjectCardPath("child-1"); err != nil || path != nil {
			t.Fatal(query, path, err)
		}
	}
}

func TestContextStatusIsAReadOnlyProjection(t *testing.T) {
	for _, test := range []struct{ legacy, execution, lifecycle, want string }{
		{"waiting", "in_progress", "normal", "in_progress"},
		{"paused", "paused", "normal", "abandoned"},
		{"archived", "done", "archived", "done"},
		{"", "staged", "normal", "staged"},
		{"paused", "paused", "deleted", "deleted"},
		{"done", "in_progress", "normal", "done"},
	} {
		c := Card{Status: test.legacy, ExecutionStatus: test.execution, LifecycleStatus: test.lifecycle}
		got := executionContextCard(c)
		if got.Status != test.want || c.Status != test.legacy || got.ExecutionStatus != test.execution || got.LifecycleStatus != test.lifecycle {
			t.Fatalf("unexpected projection %+v", test)
		}
	}
}
