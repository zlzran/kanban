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

func TestMoveWholeKanbanBetweenActiveProjects(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "move.sqlite")
	createTagFixture(t, filename)
	r, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	for _, dest := range []string{"", "missing", "project-archived"} {
		if _, err := r.PatchKanban("reject-move-"+dest, "kanban-a", 3, map[string]any{"projectId": dest}); !errors.Is(err, ErrInvalidKanban) {
			t.Fatalf("%s: %v", dest, err)
		}
	}
	moved, err := r.PatchKanban("move-kanban-a", "kanban-a", 3, map[string]any{"projectId": "project-b"})
	if err != nil || moved.Kanban.ProjectID != "project-b" || moved.Kanban.RecordVersion != 4 || moved.Event == nil || *moved.Event.ProjectID != "project-b" {
		t.Fatalf("%+v %v", moved, err)
	}
	if _, err := r.PatchKanban("stale-move", "kanban-a", 3, map[string]any{"projectId": "project-a"}); !errors.Is(err, ErrConflict) {
		t.Fatal(err)
	}
}

func TestMoveKanbanAndChildModeSyncRoundTrip(t *testing.T) {
	a, b := newStage(t, "ios"), newStage(t, "mac")
	r := &Repository{db: a.db, writable: true}
	if err := r.ensureKernelSchema(""); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"source", "destination"} {
		if _, err := r.CreateProject("project-"+id, Project{ID: id, Title: id, Color: "#123456", Sort: 1}); err != nil {
			t.Fatal(err)
		}
	}
	change(t, a, "kanban-change", "board", "b", `{"title":"Board","placement":{"project":"source","order":1}}`, 0)
	change(t, a, "root-change", "card", "parent", `{"title":"Parent","position":{"board":"b","parent":"","order":1}}`, 0)
	change(t, a, "child-change", "card", "child", `{"title":"Child","position":{"board":"b","parent":"parent","order":2}}`, 0)
	send := func() {
		for _, op := range pendingV2(t, a) {
			if _, err := b.Receive(op); err != nil {
				t.Fatal(err)
			}
			if err := a.Ack(op); err != nil {
				t.Fatal(err)
			}
		}
	}
	send()
	if _, err := r.PatchKanban("move-kanban", "b", 1, map[string]any{"projectId": "destination"}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.PatchTaskCard("child-mode", "parent", 1, map[string]any{"childMode": "serial"}); err != nil {
		t.Fatal(err)
	}
	send()
	assertV2(t, b, "SELECT count(*) FROM boards WHERE id='b' AND project_id='destination'", 1)
	assertV2(t, b, "SELECT count(*) FROM cards WHERE board_id='b' AND ((id='parent' AND child_mode='serial') OR (id='child' AND parent_id='parent'))", 2)
}

func TestCompletionHistoryAtomicPair(t *testing.T) {
	a := newStage(t, "ios")
	r := &Repository{db: a.db, writable: true}
	if err := r.ensureKernelSchema(""); err != nil {
		t.Fatal(err)
	}
	change(t, a, "create-project", "project", "p", `{"title":"P"}`, 0)
	change(t, a, "create-board", "board", "b", `{"title":"B","placement":{"project":"p","order":1}}`, 0)
	change(t, a, "create-p", "card", "parent", `{"title":"Parent","execution":"in_progress","position":{"board":"b","parent":"","order":1}}`, 0)
	change(t, a, "create-c", "card", "child", `{"title":"Child","execution":"in_progress","position":{"board":"b","parent":"parent","order":2}}`, 0)
	pair := func(first, second, status string, v int64) TaskMutations {
		patch := map[string]any{"status": status, "executionStatus": status, "lifecycleStatus": "normal", "statusChangedAt": nil}
		return TaskMutations{Patches: []TaskPatch{{first, v, patch}, {second, v, patch}}}
	}
	if _, err := r.MutateTaskCards("both-done", pair("child", "parent", "done", 1)); err != nil {
		t.Fatal(err)
	}
	stale := pair("parent", "child", "in_progress", 2)
	stale.Patches[1].ExpectedVersion = 1
	if _, err := r.MutateTaskCards("stale-undo", stale); !errors.Is(err, ErrConflict) {
		t.Fatal(err)
	}
	assertV2(t, a, "SELECT count(*) FROM cards WHERE status='done'", 2)
	if _, err := r.MutateTaskCards("undo-both", pair("parent", "child", "in_progress", 2)); err != nil {
		t.Fatal(err)
	}
	assertV2(t, a, "SELECT count(*) FROM cards WHERE status='in_progress'", 2)
	if _, err := r.MutateTaskCards("redo-both", pair("child", "parent", "done", 3)); err != nil {
		t.Fatal(err)
	}
	assertV2(t, a, "SELECT count(*) FROM cards WHERE status='done'", 2)
}
