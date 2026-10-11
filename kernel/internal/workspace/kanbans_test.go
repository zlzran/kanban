package workspace

import (
	"errors"
	"path/filepath"
	"testing"
)

func TestKanbanCommandsAreVersionedEventedAndProtectProjectInbox(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "kanbans.sqlite")
	createTagFixture(t, filename)
	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	filter := CardFilter{Waiting: true, InProgress: true}
	created, err := repository.CreateKanban("kanban-create-1", KanbanShell{ID: "kanban-1", ProjectID: "project-1", Title: "Kanban", Sort: 1, ExecutionMode: "parallel", Filter: filter})
	if err != nil {
		t.Fatal(err)
	}
	if created.Kanban.RecordVersion != 1 || created.Event == nil || created.Event.ProjectID == nil || created.Event.KanbanID == nil {
		t.Fatalf("unexpected create: %#v", created)
	}
	replayed, err := repository.CreateKanban("kanban-create-1", KanbanShell{ID: "ignored", Title: "Ignored"})
	if err != nil || replayed.Kanban.ID != "kanban-1" || replayed.Event.EventID != created.Event.EventID {
		t.Fatalf("not idempotent: %#v %v", replayed, err)
	}
	patched, err := repository.PatchKanban("kanban-patch-1", "kanban-1", 1, map[string]any{"title": "Renamed", "executionMode": "serial", "filter": map[string]any{"done": true}})
	if err != nil {
		t.Fatal(err)
	}
	if patched.Kanban.RecordVersion != 2 || patched.Kanban.Title != "Renamed" || !patched.Kanban.Filter.Done {
		t.Fatalf("unexpected patch: %#v", patched)
	}
	_, err = repository.PatchKanban("kanban-stale-1", "kanban-1", 1, map[string]any{"title": "Stale"})
	if !errors.Is(err, ErrConflict) {
		t.Fatalf("expected conflict, got %v", err)
	}

	inboxID := projectInboxPrefix + "project-1"
	_, err = repository.CreateKanban("inbox-create", KanbanShell{ID: inboxID, ProjectID: "project-1", Title: "Inbox", Filter: filter})
	if err != nil {
		t.Fatal(err)
	}
	_, err = repository.PatchKanban("inbox-rename", inboxID, 1, map[string]any{"title": "Changed"})
	if !errors.Is(err, ErrInvalidKanban) {
		t.Fatalf("project inbox rename should be rejected, got %v", err)
	}
	_, err = repository.PatchKanban("inbox-layout", inboxID, 1, map[string]any{"height": float64(500)})
	if err != nil {
		t.Fatalf("project inbox layout should remain configurable: %v", err)
	}
}
