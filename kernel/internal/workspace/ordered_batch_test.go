package workspace

import (
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"
)

func TestOrderedInboxBatch(t *testing.T) {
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
	createOrderedTasks := func(command string, cards []Card) (WorkspaceResult, error) {
		var b WorkspaceMutations
		if err := json.Unmarshal([]byte(`{"cards":{"orderedCreates":true,"patches":[]}}`), &b); err != nil {
			t.Fatal(err)
		}
		b.Cards.Creates = cards
		return repository.MutateWorkspace(command, b)
	}
	board := "__yishankanban_inbox__"
	makeCard := func(id string, parent *string) Card {
		return Card{ID: id, BoardID: board, Title: id, ParentID: parent, Kind: "task", CardType: "task", Status: "in_progress", ExecutionStatus: "in_progress", LifecycleStatus: "normal", ChildMode: "parallel", TagIDs: []string{}}
	}
	check := func(id string, parent *string, first float64) {
		t.Helper()
		batch := []Card{makeCard(id+"-a", parent), makeCard(id+"-b", parent)}
		for i := 0; i < 2; i++ {
			result, err := createOrderedTasks("ordered-"+id, batch)
			if err != nil || len(result.Cards) != 2 || result.Cards[0].Sort != first || result.Cards[1].Sort != first+1 {
				t.Fatalf("%s: %v %#v", id, err, result.Cards)
			}
		}
	}
	check("first", nil, -2)
	check("second", nil, -4)
	parent := "first-a"
	check("children", &parent, -2)
	// A failed second patch and a newly attached child must both leave
	// the first task untouched. Replaying an accepted command is idempotent.
	history := func(command, second string, firstVersion, secondVersion int64, deleting bool) (WorkspaceResult, error) {
		var b WorkspaceMutations
		if err := json.Unmarshal([]byte(`{"cards":{"requireLeafTasks":true,"creates":[]}}`), &b); err != nil {
			t.Fatal(err)
		}
		patch := func() map[string]any {
			if deleting {
				return map[string]any{"status": "deleted"}
			}
			return map[string]any{"status": "in_progress", "executionStatus": "in_progress", "lifecycleStatus": "normal", "statusBeforeDelete": nil}
		}
		b.Cards.Patches = []WorkspacePatch{
			{CardID: "second-a", ExpectedVersion: &firstVersion, Patch: patch()},
			{CardID: second, ExpectedVersion: &secondVersion, Patch: patch()},
		}
		return repository.MutateWorkspace(command, b)
	}
	if _, err := history("added-child", parent, 1, 1, true); !errors.Is(err, ErrConflict) {
		t.Fatalf("added child: %v", err)
	}
	if _, err := history("stale-batch", "second-b", 1, 9, true); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale batch: %v", err)
	}
	for i := 0; i < 2; i++ {
		out, err := history("undo-batch", "second-b", 1, 1, true)
		if err != nil || len(out.Cards) != 2 || out.Cards[0].LifecycleStatus != "deleted" || out.Cards[1].RecordVersion != 2 {
			t.Fatalf("undo: %v %#v", err, out.Cards)
		}
	}
	restored, err := history("redo-batch", "second-b", 2, 2, false)
	if err != nil || len(restored.Cards) != 2 || restored.Cards[0].LifecycleStatus != "normal" || restored.Cards[1].RecordVersion != 3 {
		t.Fatalf("redo: %v %#v", err, restored.Cards)
	}
	if _, err := repository.db.Exec(`UPDATE cards SET child_mode='serial' WHERE id='first-a'; UPDATE boards SET execution_mode='serial' WHERE id='__yishankanban_inbox__'`); err != nil {
		t.Fatal(err)
	}
	check("append", nil, 0)
	check("append-children", &parent, 0)
	single := makeCard("single", &parent)
	single.Flagged = true
	single.Content = "details"
	date := "2026-10-01T09:00:00Z"
	single.DueAt = &date
	saved, err := createOrderedTasks("add-single", []Card{single})
	if err != nil || len(saved.Cards) != 1 || saved.Cards[0].Sort != 2 || !saved.Cards[0].Flagged || saved.Cards[0].DueAt == nil || *saved.Cards[0].DueAt != date {
		t.Fatalf("single: %v %#v", err, saved.Cards)
	}
	dir := makeCard("directory", nil)
	dir.CardType = "directory"
	dir.IsDirectory = true
	saved, err = createOrderedTasks("add-directory", []Card{dir})
	if err != nil || len(saved.Cards) != 1 || saved.Cards[0].Sort != 2 || !saved.Cards[0].IsDirectory {
		t.Fatalf("directory: %v %#v", err, saved.Cards)
	}
	if _, err := repository.db.Exec(`UPDATE cards SET status='done', execution_status='done' WHERE id='first-a'`); err != nil {
		t.Fatal(err)
	}
	if _, err := createOrderedTasks("add-single", []Card{single}); err != nil {
		t.Fatal("replay", err)
	}
	if _, err := createOrderedTasks("closed-parent", []Card{makeCard("unwanted", &parent)}); err == nil {
		t.Fatal("accepted completed parent")
	}

	if _, err := createOrderedTasks("collision", []Card{makeCard("rollback", nil), makeCard(parent, nil)}); err == nil {
		t.Fatal("accepted duplicate")
	}
	var n int
	if err := repository.db.QueryRow(`SELECT COUNT(*) FROM cards WHERE id='rollback'`).Scan(&n); err != nil || n != 0 {
		t.Fatal("partial batch")
	}
}
