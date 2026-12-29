package workspace

import (
	"database/sql"
	"path/filepath"
	"testing"
)

func TestLoadAppStateReturnsPatchedValueAndSafeEmptyDefault(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "app-state.sqlite")
	createCardFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(`CREATE TABLE app_state(
		key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT NOT NULL,
		record_version INTEGER NOT NULL DEFAULT 1,sync_revision INTEGER NOT NULL DEFAULT 0
	)`); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(`CREATE TABLE sync_outbox(operation_id TEXT PRIMARY KEY,entity_type TEXT NOT NULL,
		entity_id TEXT NOT NULL,operation TEXT NOT NULL,payload_json TEXT NOT NULL,created_at TEXT NOT NULL,
		synced_at TEXT,coalesce_key TEXT,base_revision INTEGER NOT NULL DEFAULT 0,
		entity_version INTEGER NOT NULL DEFAULT 1,device_id TEXT,retry_count INTEGER NOT NULL DEFAULT 0,
		next_attempt_at TEXT,last_error TEXT)`); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(`CREATE UNIQUE INDEX idx_app_state_test_outbox ON sync_outbox(coalesce_key)
		WHERE synced_at IS NULL AND coalesce_key IS NOT NULL`); err != nil {
		t.Fatal(err)
	}
	_ = db.Close()
	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	first := map[string]any{"open": "cmd+1"}
	if _, err = repository.PatchAppStateCommand("receipt-first", "shortcuts", first); err != nil {
		t.Fatal(err)
	}
	if _, err = repository.PatchAppState("shortcuts", map[string]any{"open": "cmd+k"}); err != nil {
		t.Fatal(err)
	}
	if _, err = repository.PatchAppStateCommand("receipt-first", "shortcuts", first); err != nil {
		t.Fatal(err)
	}
	if got, err := repository.LoadAppState("shortcuts"); err != nil || got["open"] != "cmd+k" {
		t.Fatalf("stale replay overwrote setting: %#v %v", got, err)
	}
	if _, err = repository.PatchAppStateCommand("receipt-first", "shortcuts", map[string]any{"open": "cmd+2"}); err != ErrConflict {
		t.Fatalf("reused command accepted: %v", err)
	}
	var count int
	if err = repository.db.QueryRow("SELECT COUNT(*) FROM sync_outbox WHERE entity_id='shortcuts'").Scan(&count); err != nil || count != 0 {
		t.Fatalf("local setting enqueued: %d %v", count, err)
	}

	empty, err := repository.LoadAppState("schedule_settings")
	if err != nil || len(empty) != 0 {
		t.Fatalf("unexpected empty settings %#v %v", empty, err)
	}
	if _, err = repository.PatchAppState("schedule_settings", map[string]any{
		"defaultStartTime": "09:15", "repeatHourlyDurationMinutes": float64(45),
	}); err != nil {
		t.Fatal(err)
	}
	value, err := repository.LoadAppState("schedule_settings")
	pending, pendingErr := repository.PendingSyncOperations(10)
	if pendingErr != nil || len(pending) != 1 || pending[0].EntityID != "schedule_settings" {
		t.Fatalf("unexpected preferences: %#v %v", pending, pendingErr)
	}
	if err != nil || value["defaultStartTime"] != "09:15" || value["repeatHourlyDurationMinutes"] != float64(45) {
		t.Fatalf("unexpected settings %#v %v", value, err)
	}
	if _, err = repository.LoadAppState("unknown_settings"); err != ErrInvalidAppState {
		t.Fatalf("expected invalid app-state key, got %v", err)
	}
}

func appStateFixture(t *testing.T) *Repository {
	t.Helper()
	filename := filepath.Join(t.TempDir(), "app-state.sqlite")
	createCardFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(`CREATE TABLE app_state(
		key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT NOT NULL,
		record_version INTEGER NOT NULL DEFAULT 1,sync_revision INTEGER NOT NULL DEFAULT 0
	)`); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(`CREATE TABLE sync_outbox(operation_id TEXT PRIMARY KEY,entity_type TEXT NOT NULL,
		entity_id TEXT NOT NULL,operation TEXT NOT NULL,payload_json TEXT NOT NULL,created_at TEXT NOT NULL,
		synced_at TEXT,coalesce_key TEXT,base_revision INTEGER NOT NULL DEFAULT 0,
		entity_version INTEGER NOT NULL DEFAULT 1,device_id TEXT,retry_count INTEGER NOT NULL DEFAULT 0,
		next_attempt_at TEXT,last_error TEXT)`); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(`CREATE UNIQUE INDEX idx_app_state_test_outbox ON sync_outbox(coalesce_key)
		WHERE synced_at IS NULL AND coalesce_key IS NOT NULL`); err != nil {
		t.Fatal(err)
	}
	_ = db.Close()
	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { repository.Close() })
	return repository
}

func TestConditionalTodayPatch(t *testing.T) {
	r := appStateFixture(t)
	key := "page_filter_settings"
	original := map[string]any{"nowTodayCardIds": []string{"remote"}, "futureField": true}
	if ok, err := r.PatchAppState(key, original); err != nil || !ok {
		t.Fatal(err)
	}
	// Simulate an acknowledged remote baseline, then check a rejected
	// edit cannot leave a pending operation behind.
	if _, err := r.db.Exec("DELETE FROM sync_outbox"); err != nil {
		t.Fatal(err)
	}
	patch := map[string]any{"nowTodayCardIds": []string{"local"}}
	if ok, err := r.PatchAppStateChecked("", key, patch, map[string]any{"nowTodayCardIds": nil}); ok || err != nil {
		t.Fatal(ok, err)
	}
	var pending int
	if err := r.db.QueryRow("SELECT COUNT(*) FROM sync_outbox").Scan(&pending); err != nil || pending != 0 {
		t.Fatal(pending, err)
	}
	var version int
	if err := r.db.QueryRow("SELECT record_version FROM app_state WHERE key=?", key).Scan(&version); err != nil || version != 1 {
		t.Fatal(version, err)
	}
	if ok, err := r.PatchAppStateChecked("", key, patch, map[string]any{"nowTodayCardIds": []string{"remote"}}); !ok || err != nil {
		t.Fatal(ok, err)
	}
	var payload string
	if err := r.db.QueryRow("SELECT json_extract(payload_json,'$.patch.nowTodayCardIds[0]') FROM sync_outbox WHERE entity_id=?", key).Scan(&payload); err != nil || payload != "local" {
		t.Fatal(payload, err)
	}
	state, err := r.LoadAppState(key)
	if err != nil || state["futureField"] != true || state["nowTodayCardIds"].([]any)[0] != "local" {
		t.Fatal(state, err)
	}
	if _, err := r.db.Exec("UPDATE app_state SET value_json='null' WHERE key=?", key); err != nil {
		t.Fatal(err)
	}
	if ok, err := r.PatchAppState(key, patch); ok || err != ErrInvalidAppState {
		t.Fatal(ok, err)
	}
}

func TestLocalNoteFoldsUseMacArrayAndNeverSync(t *testing.T) {
	r := appStateFixture(t)
	const key = "note_block_folds:n1"
	if _, err := r.db.Exec(`INSERT INTO app_state(key,value_json,updated_at) VALUES(?, '["first"]','now')`, key); err != nil {
		t.Fatal(err)
	}
	got, err := r.LoadAppState(key)
	if err != nil || got["ids"].([]string)[0] != "first" {
		t.Fatal(got, err)
	}
	for _, bad := range []map[string]any{{"ids": nil}, {"other": []string{}}, {"ids": []string{"a", "a"}}, {"ids": []any{2}}} {
		if ok, err := r.PatchAppState(key, bad); err == nil || ok {
			t.Fatal(bad)
		}
	}
	if ok, err := r.PatchAppStateChecked("", key, map[string]any{"ids": []any{"second"}}, got); err != nil || !ok {
		t.Fatal(err)
	}
	var raw string
	var count int
	if err := r.db.QueryRow("SELECT value_json,(SELECT count(*) FROM sync_outbox) FROM app_state WHERE key=?", key).Scan(&raw, &count); err != nil || count != 0 || raw != "[\"second\"]" {
		t.Fatal(raw, count, err)
	}
	if ok, err := r.PatchAppState(key, map[string]any{"ids": []string{}}); err != nil || !ok {
		t.Fatal(err)
	}
}

func TestCheckedPreferenceRetryDoesNotReplayAfterRemoteChange(t *testing.T) {
	r := appStateFixture(t)
	patch := map[string]any{"nowTodayCardIds": []string{"one"}}
	expected := map[string]any{"nowTodayCardIds": nil}
	const command = "checked-today"
	if ok, err := r.PatchAppStateChecked(command, pageKey, patch, map[string]any{"nowTodayCardIds": []string{"missing"}}); err != nil || ok {
		t.Fatal(ok, err)
	}
	// A failed precondition must leave the command ID available.
	if ok, err := r.PatchAppStateChecked(command, pageKey, patch, expected); err != nil || !ok {
		t.Fatal(ok, err)
	}
	if _, err := r.PatchAppState(pageKey, map[string]any{"nowTodayCardIds": []string{"peer"}}); err != nil {
		t.Fatal(err)
	}
	// An acknowledgement lost in transit must not cause the old patch to run again.
	if ok, err := r.PatchAppStateChecked(command, pageKey, patch, expected); err != nil || !ok {
		t.Fatal(ok, err)
	}
	if _, err := r.PatchAppStateChecked(command, pageKey, patch, map[string]any{"nowTodayCardIds": []string{"peer"}}); err != ErrConflict {
		t.Fatal(err)
	}
	var id string
	var version int
	if err := r.db.QueryRow("SELECT json_extract(value_json,'$.nowTodayCardIds[0]'), record_version FROM app_state WHERE key=?", pageKey).Scan(&id, &version); err != nil || id != "peer" || version != 2 {
		t.Fatal(id, version, err)
	}
}

func TestTagPreferencesTravelBetweenWorkspaces(t *testing.T) {
	open := func(name string) *Repository {
		file := filepath.Join(t.TempDir(), name+".sqlite")
		if !CreateLocalWorkspace(file, "ab50ba02-6fc2-4749-a544-83ba25e83d30", name) {
			t.Fatal("create fixture")
		}
		r, err := OpenReadWrite(file)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { r.Close() })
		return r
	}
	source, target := open("mac"), open("ios")
	const key = "tag_preferences"
	for id, setting := range map[string]string{"stage": "#168578|1", "area": "#396EC4|0"} {
		if _, err := source.PatchAppState(key, map[string]any{id: setting}); err != nil {
			t.Fatal(err)
		}
	}
	var payload, operation string
	if err := source.db.QueryRow("SELECT operation,payload_json FROM sync_outbox WHERE entity_type='app_state' AND entity_id=?", key).Scan(&operation, &payload); err != nil {
		t.Fatal(err)
	}
	tx, err := target.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	_, conflict, err := applyCoreRemoteChange(tx, "remote", 5, 0, "app_state", key, operation, payload, "other", "2026-10-01T12:00:00Z")
	if err != nil || conflict {
		t.Fatal(err, conflict)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	got, err := target.LoadAppState(key)
	if err != nil || got["stage"] != "#168578|1" || got["area"] != "#396EC4|0" {
		t.Fatal(err, got, payload)
	}
}
