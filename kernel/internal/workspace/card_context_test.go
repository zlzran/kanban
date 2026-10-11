package workspace

import (
	"path/filepath"
	"testing"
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
