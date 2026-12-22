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
	if _, err = repository.PatchAppState("shortcuts", map[string]any{"open": "cmd+k"}); err != nil {
		t.Fatal(err)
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
