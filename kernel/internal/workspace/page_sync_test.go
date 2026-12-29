package workspace

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestPageSyncLocalState(t *testing.T) {
	file := filepath.Join(t.TempDir(), "local.sqlite")
	if !CreateLocalWorkspace(file, "ab50ba02-6fc2-4749-a544-83ba25e83d30", "fixture") {
		t.Fatal("create")
	}
	r, err := OpenReadWrite(file)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = r.PatchAppState(pageKey, map[string]any{"pageFocusTargets": map[string]any{"board": "mine"}}); err != nil {
		t.Fatal(err)
	}
	var n int
	if err = r.db.QueryRow("SELECT count(*) FROM sync_outbox WHERE entity_id=?", pageKey).Scan(&n); err != nil || n != 0 {
		t.Fatal(n, err)
	}
	tx, err := r.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	_, conflict, err := applyCoreRemoteChange(tx, "remote", 5, 0, "app_state", pageKey, "upsert", `{"value":{"pageFocusTargets":{"board":"theirs"},"nowTodayDate":"2026-10-01"}}`, "other", "2026-10-01T12:00:00Z")
	if err != nil || conflict {
		t.Fatal(err, conflict)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	if _, err = r.PatchAppState(pageKey, map[string]any{"collapsedCardIds": []string{"secret"}, "nowTodayCardIds": []string{"shared"}}); err != nil {
		t.Fatal(err)
	}
	_, err = r.db.Exec(`INSERT INTO sync_conflicts(id,change_id,entity_type,entity_id,conflicting_fields_json,local_payload_json,remote_payload_json,created_at) VALUES
 ('a','1','app_state','page_filter_settings','["patch.pageFocusTargets.boards:x.id"]','{}','{}','x'),
 ('b','2','app_state','page_filter_settings','["patch.collapsedCardIds","patch.nowTodayCardIds"]','{}','{}','x'),
 ('c','3','card','x','["title"]','{}','{}','x');
 UPDATE sync_outbox SET payload_json=json_set(payload_json,'$.patch.settingsLocation','private') WHERE entity_id='page_filter_settings'`)
	if err != nil {
		t.Fatal(err)
	}
	r.Close()
	r, err = OpenReadWrite(file)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	if err = reconcilePageSync(r.db); err != nil {
		t.Fatal(err)
	}
	var raw string
	if err = r.db.QueryRow("SELECT payload_json FROM sync_outbox WHERE entity_id=?", pageKey).Scan(&raw); err != nil || strings.Contains(raw, "secret") || strings.Contains(raw, "private") || !strings.Contains(raw, "shared") {
		t.Fatal(raw, err)
	}
	if err = r.db.QueryRow("SELECT count(*) FROM sync_conflicts WHERE resolved_at IS NULL AND (id='c' OR (id='b' AND conflicting_fields_json='[\"patch.nowTodayCardIds\"]'))").Scan(&n); err != nil || n != 2 {
		t.Fatal(n, err)
	}
	if err = r.db.QueryRow("SELECT count(*) FROM sync_conflicts WHERE id='a' AND resolved_at IS NOT NULL").Scan(&n); err != nil || n != 1 {
		t.Fatal(n, err)
	}
	dest := filepath.Join(t.TempDir(), "bootstrap.sqlite")
	if err = r.ExportBootstrap(dest); err != nil {
		t.Fatal(err)
	}
	copy, err := OpenReadWrite(dest)
	if err != nil {
		t.Fatal(err)
	}
	defer copy.Close()
	for _, repo := range []*Repository{r, copy} {
		if err = repo.db.QueryRow("SELECT value_json FROM app_state WHERE key=?", pageKey).Scan(&raw); err != nil || strings.Contains(raw, "theirs") || strings.Contains(raw, "mine") != (repo == r) || !strings.Contains(raw, "shared") || !strings.Contains(raw, "2026-10-01") {
			t.Fatal(raw, err)
		}
	}
}

func TestKanbanHeightLocalOnly(t *testing.T) {
	file := filepath.Join(t.TempDir(), "kanban.sqlite")
	if !CreateLocalWorkspace(file, "ab50ba02-6fc2-4749-a544-83ba25e83d30", "fixture") {
		t.Fatal("create")
	}
	r, err := OpenReadWrite(file)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	tx, err := r.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	k := KanbanShell{ID: "k", RecordVersion: 1}
	if err = enqueueKanbanSync(tx, "patch", map[string]any{"height": 600, "updatedAt": "now"}, k); err != nil {
		t.Fatal(err)
	}
	var n int
	if err = tx.QueryRow("SELECT count(*) FROM sync_outbox WHERE entity_id='k'").Scan(&n); err != nil || n != 0 {
		t.Fatal(n, err)
	}
	if err = enqueueKanbanSync(tx, "patch", map[string]any{"height": 700, "executionMode": "serial"}, k); err != nil {
		t.Fatal(err)
	}
	var raw string
	if err = tx.QueryRow("SELECT payload_json FROM sync_outbox WHERE entity_id='k'").Scan(&raw); err != nil || strings.Contains(raw, "height") || !strings.Contains(raw, "serial") {
		t.Fatal(raw, err)
	}
	if _, _, err = applyCoreRemoteChange(tx, "remote", 5, 0, "board", "k", "patch", `{"height":321}`, "other", "2026-10-01T12:00:00Z"); err != nil {
		t.Fatal(err)
	}
}
