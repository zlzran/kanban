package workspace

import (
	"database/sql"
	"errors"
	"path/filepath"
	"testing"

	_ "modernc.org/sqlite"
)

func TestTagCommandsAreIdempotentVersionedAndEvented(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "tags.sqlite")
	createTagFixture(t, filename)
	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()

	created, err := repository.CreateTag("command-create-1", Tag{ID: "tag-1", Title: "Important", Sort: 1})
	if err != nil {
		t.Fatal(err)
	}
	if created.Tag.RecordVersion != 1 || created.Event == nil || created.Event.Sequence != 1 {
		t.Fatalf("unexpected create result: %#v", created)
	}
	replayed, err := repository.CreateTag("command-create-1", Tag{ID: "different", Title: "Ignored", Sort: 9})
	if err != nil {
		t.Fatal(err)
	}
	if replayed.Tag.ID != "tag-1" || replayed.Event == nil || replayed.Event.EventID != created.Event.EventID {
		t.Fatalf("command was not idempotent: %#v", replayed)
	}

	patched, err := repository.PatchTag("command-patch-1", "tag-1", 1, map[string]any{"title": "Urgent", "sort": float64(2)})
	if err != nil {
		t.Fatal(err)
	}
	if patched.Tag.RecordVersion != 2 || patched.Tag.Title != "Urgent" || patched.Event == nil || patched.Event.Sequence != 2 {
		t.Fatalf("unexpected patch result: %#v", patched)
	}
	replayedPatch, err := repository.PatchTag("command-patch-1", "tag-1", 1, map[string]any{"title": "Wrong"})
	if err != nil || replayedPatch.Tag.Title != "Urgent" || replayedPatch.Event == nil || replayedPatch.Event.EventID != patched.Event.EventID {
		t.Fatalf("patch replay changed outcome: %#v %v", replayedPatch, err)
	}

	_, err = repository.PatchTag("command-stale-1", "tag-1", 1, map[string]any{"title": "Stale"})
	if !errors.Is(err, ErrConflict) {
		t.Fatalf("expected version conflict, got %v", err)
	}
	events, err := repository.ListEvents(0, 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 2 || events[0].Operation != "created" || events[1].Operation != "updated" {
		t.Fatalf("unexpected events: %#v", events)
	}
	var operation string
	var entityVersion int64
	if err := repository.db.QueryRow(`SELECT operation,entity_version FROM sync_outbox WHERE coalesce_key='tag:tag-1'`).Scan(&operation, &entityVersion); err != nil {
		t.Fatal(err)
	}
	if operation != "upsert" || entityVersion != 2 {
		t.Fatalf("unexpected sync outbox: %s v%d", operation, entityVersion)
	}
}

func TestReadOnlyWorkspaceRejectsTagWrites(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "tags.sqlite")
	createTagFixture(t, filename)
	repository, err := OpenReadOnly(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	_, err = repository.CreateTag("command-create-1", Tag{ID: "tag-1", Title: "Tag"})
	if !errors.Is(err, ErrReadOnly) {
		t.Fatalf("expected read-only error, got %v", err)
	}
}

func TestListTagsReturnsActiveHierarchyInStableOrder(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "tag-list.sqlite")
	createTagFixture(t, filename)
	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	parent := "parent"
	deletedAt := "2026-10-07T00:00:00Z"
	for _, tag := range []Tag{
		{ID: "child", Title: "Child", ParentID: &parent, Sort: 2},
		{ID: parent, Title: "Parent", Sort: 1},
		{ID: "deleted", Title: "Deleted", Sort: 0, DeletedAt: &deletedAt},
	} {
		if _, err := repository.CreateTag("create-"+tag.ID, tag); err != nil {
			t.Fatal(err)
		}
	}
	tags, err := repository.ListTags()
	if err != nil {
		t.Fatal(err)
	}
	if len(tags) != 2 || tags[0].ID != parent || tags[1].ID != "child" || tags[1].ParentID == nil || *tags[1].ParentID != parent {
		t.Fatalf("unexpected active tags: %#v", tags)
	}
}

func createTagFixture(t *testing.T, filename string) {
	t.Helper()
	createFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, err = db.Exec(`CREATE TABLE tags (
		id TEXT PRIMARY KEY, title TEXT NOT NULL, title_auto_generated INTEGER NOT NULL DEFAULT 0,
		parent_id TEXT, sort REAL NOT NULL DEFAULT 0, record_version INTEGER NOT NULL DEFAULT 1,
		sync_revision INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
		CREATE TABLE sync_outbox (operation_id TEXT PRIMARY KEY,entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,
		operation TEXT NOT NULL,payload_json TEXT NOT NULL,created_at TEXT NOT NULL,synced_at TEXT,coalesce_key TEXT,
		base_revision INTEGER NOT NULL DEFAULT 0,entity_version INTEGER NOT NULL DEFAULT 1,device_id TEXT,
		retry_count INTEGER NOT NULL DEFAULT 0,next_attempt_at TEXT,last_error TEXT);
		CREATE UNIQUE INDEX idx_sync_outbox_pending_entity ON sync_outbox(coalesce_key) WHERE synced_at IS NULL AND coalesce_key IS NOT NULL;`)
	if err != nil {
		t.Fatal(err)
	}
}
