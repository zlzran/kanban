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
	if len(context.UnfinishedDependencies) != 0 {
		t.Fatalf("deleted prerequisite became an active blocker: %#v", context.UnfinishedDependencies)
	}
	for _, card := range context.Kanban.Cards {
		if card.ID == "directory-first" {
			t.Fatalf("non-executable directory became a serial blocker: %#v", context.Kanban.Cards)
		}
	}
}
