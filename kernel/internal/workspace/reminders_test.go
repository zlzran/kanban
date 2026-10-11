package workspace

import (
	"database/sql"
	"path/filepath"
	"testing"
)

func TestReminderSettingsSyncAsCardScopedEntity(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "reminder-sync.sqlite")
	createCardFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`ALTER TABLE cards ADD COLUMN last_modified_device_id TEXT;
		CREATE TABLE sync_outbox(operation_id TEXT PRIMARY KEY,entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,
			operation TEXT NOT NULL,payload_json TEXT NOT NULL,created_at TEXT NOT NULL,synced_at TEXT,coalesce_key TEXT,
			base_revision INTEGER NOT NULL DEFAULT 0,entity_version INTEGER NOT NULL DEFAULT 1,device_id TEXT,
			retry_count INTEGER NOT NULL DEFAULT 0,next_attempt_at TEXT,last_error TEXT);
		CREATE UNIQUE INDEX idx_reminder_sync_outbox ON sync_outbox(coalesce_key) WHERE synced_at IS NULL AND coalesce_key IS NOT NULL;
		CREATE TABLE sync_inbox(change_id TEXT PRIMARY KEY,revision INTEGER NOT NULL,entity_type TEXT NOT NULL,
			entity_id TEXT NOT NULL,operation TEXT NOT NULL,payload_json TEXT NOT NULL,device_id TEXT,changed_at TEXT NOT NULL,
			applied_at TEXT,apply_error TEXT);
		CREATE TABLE sync_conflicts(id TEXT PRIMARY KEY,change_id TEXT NOT NULL,entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,
			conflicting_fields_json TEXT NOT NULL,local_payload_json TEXT NOT NULL,remote_payload_json TEXT NOT NULL,
			created_at TEXT NOT NULL,resolved_at TEXT);
		CREATE TABLE card_relations(id TEXT PRIMARY KEY,source_card_id TEXT NOT NULL,target_type TEXT NOT NULL,target_id TEXT NOT NULL,
			relation_kind TEXT NOT NULL,deleted_at TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,
			record_version INTEGER NOT NULL DEFAULT 1,sync_revision INTEGER NOT NULL DEFAULT 0,last_modified_device_id TEXT);
		CREATE TABLE note_block_sync(block_id TEXT PRIMARY KEY,note_id TEXT NOT NULL,block_json TEXT NOT NULL);
		CREATE TABLE tags(id TEXT PRIMARY KEY,title TEXT NOT NULL);
		INSERT INTO metadata(key,value) VALUES('replica_id','local-reminder'),
			('sync_baseline_cursor','old-cursor'),('sync_baseline_complete','old-complete');
		UPDATE cards SET available_at='2099-01-01T08:00:00Z',due_at='2099-01-01T09:00:00Z' WHERE id='root-1';`)
	db.Close()
	if err != nil {
		t.Fatal(err)
	}

	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	var staleBaseline int
	if err = repository.db.QueryRow(`SELECT COUNT(*) FROM metadata WHERE key IN ('sync_baseline_cursor','sync_baseline_complete')`).Scan(&staleBaseline); err != nil || staleBaseline != 0 {
		t.Fatalf("reminder schema migration did not invalidate the old baseline: %d %v", staleBaseline, err)
	}
	if _, err = repository.SaveCardReminderSettings("root-1", []ReminderSpec{{Anchor: "start", OffsetMinutes: 10}}); err != nil {
		t.Fatal(err)
	}
	var entity string
	if err = repository.db.QueryRow(`SELECT entity_type FROM sync_outbox WHERE entity_id='root-1'`).Scan(&entity); err != nil || entity != "reminder_settings" {
		t.Fatalf("reminder settings were not queued: %q %v", entity, err)
	}
	if _, err = repository.db.Exec(`DELETE FROM sync_outbox`); err != nil {
		t.Fatal(err)
	}
	batch := SyncPullBatch{Changes: []RemoteSyncChange{{
		ChangeID: "remote-reminder", Revision: 7, EntityType: "reminder_settings", EntityID: "root-1", Operation: "upsert",
		Payload: map[string]any{"specs": []any{map[string]any{"anchor": "due", "offsetMinutes": float64(30)}},
			"updatedAt": "2026-10-11T00:00:00Z"}, DeviceID: "remote", ChangedAt: "2026-10-11T00:00:00Z",
	}}}
	if err = repository.StageRemoteSyncBatch(batch); err != nil {
		t.Fatal(err)
	}
	result, err := repository.ApplyStagedCoreSync(10)
	if err != nil || result.Applied != 1 || len(result.Changes) != 1 || result.Changes[0].BoardID == nil {
		t.Fatalf("unexpected reminder apply %#v %v", result, err)
	}
	specs, err := repository.LoadCardReminderSettings("root-1")
	if err != nil || len(specs) != 1 || specs[0].Anchor != "due" || specs[0].OffsetMinutes != 30 {
		t.Fatalf("unexpected synced reminder settings %#v %v", specs, err)
	}
	if _, err = repository.SaveCardReminderSettings("root-1", []ReminderSpec{{Anchor: "due", OffsetMinutes: 10}}); err != nil {
		t.Fatal(err)
	}
	conflicting := SyncPullBatch{Changes: []RemoteSyncChange{{
		ChangeID: "conflicting-reminder", Revision: 8, EntityType: "reminder_settings", EntityID: "root-1", Operation: "patch",
		Payload: map[string]any{"specs": []any{map[string]any{"anchor": "start", "offsetMinutes": float64(0)}},
			"updatedAt": "2026-10-11T01:00:00Z"}, DeviceID: "other-device", ChangedAt: "2026-10-11T01:00:00Z",
	}}}
	if err = repository.StageRemoteSyncBatch(conflicting); err != nil {
		t.Fatal(err)
	}
	result, err = repository.ApplyStagedCoreSync(10)
	if err != nil || result.Conflicts != 1 {
		t.Fatalf("expected reminder conflict %#v %v", result, err)
	}
	conflicts, err := repository.LoadSyncConflicts(10)
	if err != nil || len(conflicts.Items) != 1 || conflicts.Items[0].EntityTitle != "First" ||
		conflicts.Items[0].LocalPreview == nil || *conflicts.Items[0].LocalPreview != "due:10" ||
		conflicts.Items[0].RemotePreview == nil || *conflicts.Items[0].RemotePreview != "start:0" {
		t.Fatalf("unexpected reminder conflict presentation %#v %v", conflicts, err)
	}
	if _, err = repository.ResolveSyncConflict(conflicts.Items[0].ID, "use_remote"); err != nil {
		t.Fatal(err)
	}
	specs, err = repository.LoadCardReminderSettings("root-1")
	if err != nil || len(specs) != 1 || specs[0].Anchor != "start" || specs[0].OffsetMinutes != 0 {
		t.Fatalf("remote reminder resolution was not applied %#v %v", specs, err)
	}
}
