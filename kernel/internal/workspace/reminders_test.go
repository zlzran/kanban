package workspace

import (
	"database/sql"
	"path/filepath"
	"testing"
	"time"
)

func TestRecurrenceRuleRemindersFollowGeneratedTaskLifecycle(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "recurrence-reminders.sqlite")
	createCardFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`INSERT INTO cards(id,board_id,parent_id,title,card_type,kind,execution_status,lifecycle_status,status,
		repeat_enabled,is_directory,repeat_start,created_at,updated_at)
		VALUES('rule-reminder','kanban-a',NULL,'Daily review','recurrence_rule','task','in_progress','normal','in_progress',1,1,
		'2099-01-01T08:00:00Z','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
		INSERT INTO cards(id,board_id,parent_id,title,card_type,kind,execution_status,lifecycle_status,status,
			generated_by_rule_id,repeat_instance,trigger_at,due_at,created_at,updated_at)
		VALUES('instance-reminder','kanban-a',NULL,'Daily review','task','task','in_progress','normal','in_progress',
			'rule-reminder',1,'2099-01-02T08:00:00Z','2099-01-02T09:00:00Z','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')`)
	_ = db.Close()
	if err != nil {
		t.Fatal(err)
	}

	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	if _, err = repository.SaveCardReminderSettings("rule-reminder", []ReminderSpec{
		{Anchor: "start", OffsetMinutes: 10}, {Anchor: "due", OffsetMinutes: 30},
	}); err != nil {
		t.Fatal(err)
	}
	settings, err := repository.LoadCardReminderSettings("instance-reminder")
	if err != nil || len(settings) != 2 {
		t.Fatalf("generated task did not inherit rule reminders: %#v %v", settings, err)
	}
	rows, err := repository.db.Query(`SELECT anchor,trigger_at,status FROM reminders WHERE card_id='instance-reminder' ORDER BY anchor`)
	if err != nil {
		t.Fatal(err)
	}
	values := map[string][2]string{}
	for rows.Next() {
		var anchor, triggerAt, status string
		if err = rows.Scan(&anchor, &triggerAt, &status); err != nil {
			t.Fatal(err)
		}
		values[anchor] = [2]string{triggerAt, status}
	}
	rows.Close()
	if values["start"] != [2]string{"2099-01-02T07:50:00Z", "pending"} ||
		values["due"] != [2]string{"2099-01-02T08:30:00Z", "pending"} {
		t.Fatalf("unexpected generated reminder rows: %#v", values)
	}
	if _, err = repository.db.Exec(`UPDATE reminders SET trigger_at='2099-01-02T07:50:00.000Z',status='delivered',
		delivered_at='2099-01-02T07:50:00.000Z' WHERE card_id='instance-reminder' AND anchor='start'`); err != nil {
		t.Fatal(err)
	}
	tx, err := repository.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	if err = rebuildReminderRows(tx, "instance-reminder", "2026-01-01T00:30:00Z"); err == nil {
		err = tx.Commit()
	} else {
		_ = tx.Rollback()
	}
	if err != nil {
		t.Fatal(err)
	}
	var delivered int
	if err = repository.db.QueryRow(`SELECT COUNT(*) FROM reminders WHERE card_id='instance-reminder' AND anchor='start' AND status='delivered'`).Scan(&delivered); err != nil || delivered != 1 {
		t.Fatalf("cross-runtime timestamp formatting lost delivered state: %d %v", delivered, err)
	}
	tx, err = repository.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(`UPDATE cards SET execution_status='done',status='done' WHERE id='rule-reminder'`); err == nil {
		err = rebuildReminderRows(tx, "rule-reminder", "2026-01-01T01:00:00Z")
	}
	if err == nil {
		err = tx.Commit()
	} else {
		_ = tx.Rollback()
	}
	if err != nil {
		t.Fatal(err)
	}
	var pending int
	if err = repository.db.QueryRow(`SELECT COUNT(*) FROM reminders WHERE card_id='instance-reminder' AND status='pending'`).Scan(&pending); err != nil || pending != 0 {
		t.Fatalf("completed rule left active child reminders: %d %v", pending, err)
	}
}

func TestReminderRowsAcceptRendererLocalScheduleValues(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "local-time-reminders.sqlite")
	createCardFixture(t, filename)
	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	if _, err = repository.db.Exec(`UPDATE cards SET available_at='2099-06-01T08:15',due_at='2099-06-01T09:45' WHERE id='root-1'`); err != nil {
		t.Fatal(err)
	}
	reminders, err := repository.SaveCardReminderSettings("root-1", []ReminderSpec{
		{Anchor: "start", OffsetMinutes: 10}, {Anchor: "due", OffsetMinutes: 30},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(reminders) != 2 || reminders[0].Status != "pending" || reminders[1].Status != "pending" {
		t.Fatalf("renderer local schedule values did not create pending reminders: %#v", reminders)
	}
	for _, reminder := range reminders {
		if _, err := time.Parse(time.RFC3339Nano, reminder.TriggerAt); err != nil {
			t.Fatalf("reminder trigger was not normalized: %q (%v)", reminder.TriggerAt, err)
		}
	}
}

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
			applied_at TEXT,apply_error TEXT,base_revision INTEGER NOT NULL DEFAULT 0,entity_version INTEGER NOT NULL DEFAULT 1);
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
