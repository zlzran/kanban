package workspace

import (
	"errors"
	"path/filepath"
	"testing"
)

func TestProjectCommandsAreIdempotentVersionedAndScoped(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "projects.sqlite")
	createTagFixture(t, filename)
	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()

	created, err := repository.CreateProject("project-create-1", Project{ID: "project-1", Title: "Project", Color: "#123456", Sort: 1})
	if err != nil {
		t.Fatal(err)
	}
	if created.Project.RecordVersion != 1 || created.Event == nil || created.Event.ProjectID == nil || *created.Event.ProjectID != "project-1" {
		t.Fatalf("unexpected create result: %#v", created)
	}
	replayed, err := repository.CreateProject("project-create-1", Project{ID: "ignored", Title: "Ignored"})
	if err != nil || replayed.Project.ID != "project-1" || replayed.Event.EventID != created.Event.EventID {
		t.Fatalf("project command was not idempotent: %#v %v", replayed, err)
	}
	patched, err := repository.PatchProject("project-patch-1", "project-1", 1, map[string]any{"title": "Renamed", "color": "#654321"})
	if err != nil {
		t.Fatal(err)
	}
	if patched.Project.RecordVersion != 2 || patched.Project.Title != "Renamed" || patched.Event == nil || patched.Event.Sequence != 2 {
		t.Fatalf("unexpected patch result: %#v", patched)
	}
	_, err = repository.PatchProject("project-stale-1", "project-1", 1, map[string]any{"title": "Stale"})
	if !errors.Is(err, ErrConflict) {
		t.Fatalf("expected conflict, got %v", err)
	}
	var operation string
	var version int64
	if err := repository.db.QueryRow(`SELECT operation,entity_version FROM sync_outbox WHERE coalesce_key='project:project-1'`).Scan(&operation, &version); err != nil {
		t.Fatal(err)
	}
	if operation != "upsert" || version != 2 {
		t.Fatalf("unexpected sync outbox: %s v%d", operation, version)
	}
}
