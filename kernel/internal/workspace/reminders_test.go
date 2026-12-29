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
	if values["start"] != [2]string{"2099-01-02T07:50:00.000Z", "pending"} ||
		values["due"] != [2]string{"2099-01-02T08:30:00.000Z", "pending"} {
		t.Fatalf("unexpected generated reminder rows: %#v", values)
	}
	if _, err = repository.db.Exec(`UPDATE reminders SET trigger_at='2099-01-02T07:50:00.000Z',status='delivered',
		delivered_at='2099-01-02T07:50:00.000Z' WHERE card_id='instance-reminder' AND anchor='start'`); err != nil {
		t.Fatal(err)
	}
	// Simulate a Mac snooze before the kernel rebuilds an inherited reminder.
	if _, err = repository.db.Exec(`UPDATE reminders SET id='mac-snooze',original_trigger_at=trigger_at,
		trigger_at='2099-01-02T08:40:00.000Z' WHERE card_id='instance-reminder' AND anchor='due'`); err != nil {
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
	var effective string
	if err = repository.db.QueryRow("SELECT trigger_at FROM reminders WHERE id='mac-snooze'").Scan(&effective); err != nil || effective != "2099-01-02T08:40:00.000Z" {
		t.Fatalf("lost Mac snooze: %s %v", effective, err)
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

func TestFixedAndCustomReminderSettings(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "fixed.sqlite")
	createCardFixture(t, filename)
	repo, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repo.Close()
	if _, err = repo.db.Exec("UPDATE cards SET due_at='2099-05-10T12:00:00Z',available_at=NULL WHERE id='root-1'"); err != nil {
		t.Fatal(err)
	}
	specs := []ReminderSpec{{Anchor: "at", At: "2099-05-10T09:00:00.000Z"}, {Anchor: "due", OffsetMinutes: 90}}
	result, err := repo.SaveReminderCommand("fixed-reminder-1", "root-1", specs)
	if replay, e := repo.SaveReminderCommand("fixed-reminder-1", "root-1", nil); e != nil || len(replay) != 2 || len(result) != 2 || result[0].ID != replay[0].ID {
		t.Fatalf("replay %v %v %v", replay, e, err)
	}
	if err != nil || len(result) != 2 {
		t.Fatalf("%v %v", result, err)
	}
	expected := map[string]string{"at": "2099-05-10T09:00:00.000Z", "due": "2099-05-10T10:30:00.000Z"}
	for _, row := range result {
		if row.TriggerAt != expected[row.Anchor] {
			t.Fatal(row)
		}
	}
	if validReminderSpecs([]ReminderSpec{{Anchor: "at", At: "bad"}}) || validReminderSpecs([]ReminderSpec{{Anchor: "start", OffsetMinutes: 525601}}) {
		t.Fatal("invalid reminder accepted")
	}
}

func TestUpgradeReminderAnchorConstraints(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "legacy.sqlite")
	createCardFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`INSERT OR REPLACE INTO metadata(key,value) VALUES('schema_version','2');
 CREATE TABLE habit_checkins(habit_id TEXT);
 CREATE TABLE reminders(id TEXT PRIMARY KEY,card_id TEXT,anchor TEXT CHECK(anchor IN ('start','due')),
 offset_minutes INTEGER,trigger_at TEXT,status TEXT,delivered_at TEXT,created_at TEXT,updated_at TEXT);
 INSERT INTO reminders VALUES('legacy','root-1','start',10,'2099-02-01T09:00:00Z','pending',NULL,'a','a');
 CREATE TABLE reminder_activity(id TEXT PRIMARY KEY,reminder_id TEXT,card_id TEXT,project_id TEXT,title TEXT,
 anchor TEXT CHECK(anchor IN ('start','due')),scheduled_at TEXT,occurred_at TEXT,kind TEXT,read_at TEXT);
 INSERT INTO reminder_activity VALUES('activity','legacy','root-1',NULL,'task','start','a','b','delivered',NULL);`)
	db.Close()
	if err != nil {
		t.Fatal(err)
	}
	repo, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repo.Close()
	var count int
	if err = repo.db.QueryRow("SELECT value FROM metadata WHERE key='schema_version'").Scan(&count); err != nil || count != workspaceSchemaVersion {
		t.Fatalf("reminder schema version: %d %v", count, err)
	}
	if err = repo.db.QueryRow("SELECT COUNT(*) FROM reminders r JOIN reminder_activity a ON r.id=a.reminder_id WHERE r.id='legacy'").Scan(&count); err != nil || count != 1 {
		t.Fatalf("lost reminder data: %d %v", count, err)
	}
	if _, err = repo.SaveCardReminderSettings("root-1", []ReminderSpec{{Anchor: "at", At: "2099-09-09T09:00:00.000Z"}}); err != nil {
		t.Fatal(err)
	}
}

func TestCompletionReminderBranchWithCompactSlots(t *testing.T) {
	r := openSlotFixture(t, "reminder-branch")
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	_, e := r.db.Exec(`INSERT INTO cards(id,board_id,title,created_at,updated_at) VALUES('parent','board','parent','2020','2020'),('other','board','other','2020','2020');
 INSERT INTO cards(id,board_id,title,parent_id,created_at,updated_at) VALUES('child','board','child','parent','2020','2020');
 UPDATE cards SET parent_id='parent' WHERE id='rule'`)
	check(e)
	generated, e := r.ExpandRecurrenceRule("generate-slots", "rule", 1, "2020-01-02T00:00:00Z", 3)
	check(e)
	if len(generated.Cards) != 3 {
		t.Fatal("expected three instances")
	}
	tx, e := r.db.Begin()
	check(e)
	defer tx.Rollback()
	const stamp = "2026-01-01T00:00:00Z"
	for _, id := range []string{"child", "rule", "other"} {
		check(writeReminderSpecs(tx, id, []ReminderSpec{{Anchor: "at", At: "2099-01-01T00:00:00.000Z"}}, stamp))
	}
	check(rebuildReminderRows(tx, "other", stamp))
	for _, state := range []string{"in_progress", "done", "in_progress"} {
		_, e = tx.Exec("UPDATE cards SET execution_status=?,status=? WHERE id='parent'", state, state)
		check(e)
		check(rebuildReminderRows(tx, "parent", stamp))
		var pending, other int
		check(tx.QueryRow("SELECT count(*),count(*) FILTER(WHERE card_id='other') FROM reminders WHERE status='pending'").Scan(&pending, &other))
		want := 5
		if state == "done" {
			want = 1
		}
		if pending != want || other != 1 {
			t.Fatalf("state %s pending %d other %d", state, pending, other)
		}
	}
	_, e = tx.Exec("DELETE FROM card_reminder_settings WHERE card_id='rule'")
	check(e)
	check(rebuildReminderRows(tx, "rule", stamp))
	var n int
	check(tx.QueryRow("SELECT count(*) FROM reminders").Scan(&n))
	if n != 2 {
		t.Fatalf("expected only manual reminders, got %d", n)
	}
}
