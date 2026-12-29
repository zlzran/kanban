package workspace

import (
	"database/sql"
	"path/filepath"
	"testing"
)

func TestKernelSyncStagesNotesAndAppliesCoreEntities(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "sync.sqlite")
	createHabitFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`INSERT INTO metadata(key,value) VALUES('workspace_sync_id','workspace-1'),('replica_id','replica-1');
	ALTER TABLE cards ADD COLUMN content TEXT NOT NULL DEFAULT '';
	ALTER TABLE cards ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
	ALTER TABLE cards ADD COLUMN record_version INTEGER NOT NULL DEFAULT 1;
	INSERT INTO cards(id,content,updated_at,record_version) VALUES('note-1','','2026-10-01T00:00:00Z',1);
	CREATE TABLE note_documents(note_id TEXT PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,format TEXT NOT NULL DEFAULT 'blocks_v1',schema_version INTEGER NOT NULL DEFAULT 1,document_json TEXT NOT NULL,markdown_projection TEXT NOT NULL DEFAULT '',plain_text_projection TEXT NOT NULL DEFAULT '',revision INTEGER NOT NULL DEFAULT 0,updated_at TEXT NOT NULL,record_version INTEGER NOT NULL DEFAULT 1,sync_revision INTEGER NOT NULL DEFAULT 0,last_modified_device_id TEXT);
	CREATE TABLE note_block_sync(block_id TEXT PRIMARY KEY,note_id TEXT NOT NULL REFERENCES note_documents(note_id) ON DELETE CASCADE,parent_block_id TEXT,block_type TEXT NOT NULL,sort REAL NOT NULL DEFAULT 0,block_json TEXT NOT NULL,deleted_at TEXT,updated_at TEXT NOT NULL,record_version INTEGER NOT NULL DEFAULT 1,sync_revision INTEGER NOT NULL DEFAULT 0,last_modified_device_id TEXT);
	CREATE TABLE note_blocks(block_id TEXT PRIMARY KEY,note_id TEXT NOT NULL REFERENCES note_documents(note_id) ON DELETE CASCADE,parent_block_id TEXT,block_type TEXT NOT NULL,sort REAL NOT NULL DEFAULT 0,text_preview TEXT NOT NULL DEFAULT '',block_name TEXT NOT NULL DEFAULT '',aliases_json TEXT NOT NULL DEFAULT '[]',memo TEXT NOT NULL DEFAULT '',updated_at TEXT NOT NULL);
	CREATE TABLE note_block_versions(id TEXT PRIMARY KEY,block_id TEXT NOT NULL,note_id TEXT NOT NULL,parent_block_id TEXT,block_type TEXT NOT NULL,sort REAL NOT NULL,block_json TEXT NOT NULL,source_device_id TEXT,reason TEXT NOT NULL,created_at TEXT NOT NULL);
	CREATE TABLE entity_references(source_type TEXT NOT NULL,source_id TEXT NOT NULL,source_note_id TEXT,target_type TEXT NOT NULL,target_id TEXT NOT NULL,reference_kind TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(source_type,source_id,target_type,target_id,reference_kind));
	CREATE TABLE sync_inbox(change_id TEXT PRIMARY KEY,revision INTEGER NOT NULL,entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,operation TEXT NOT NULL,payload_json TEXT NOT NULL,device_id TEXT,changed_at TEXT NOT NULL,applied_at TEXT,apply_error TEXT,base_revision INTEGER NOT NULL DEFAULT 0,entity_version INTEGER NOT NULL DEFAULT 1);
	CREATE TABLE sync_conflicts(id TEXT PRIMARY KEY,change_id TEXT NOT NULL,entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,conflicting_fields_json TEXT NOT NULL,local_payload_json TEXT NOT NULL,remote_payload_json TEXT NOT NULL,created_at TEXT NOT NULL,resolved_at TEXT);`)
	db.Close()
	if err != nil {
		t.Fatal(err)
	}
	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	identity, err := repository.SyncIdentity()
	if err != nil || identity.WorkspaceID != "workspace-1" || identity.ReplicaID != "replica-1" {
		t.Fatalf("unexpected identity %#v %v", identity, err)
	}
	created, err := repository.CreateHabit("sync-habit-create", HabitInput{Title: "Old", Kind: "boolean", TargetValue: 1, Color: "#4f9688", Weekdays: []int{0, 1, 2, 3, 4, 5, 6}, StartDate: "2026-10-01"})
	if err != nil {
		t.Fatal(err)
	}
	operations, err := repository.PendingSyncOperations(10)
	if err != nil || len(operations) != 1 {
		t.Fatalf("unexpected operations %#v %v", operations, err)
	}
	if err = repository.AcknowledgeSyncOperation(operations[0].OperationID, 7); err != nil {
		t.Fatal(err)
	}
	batch := SyncPullBatch{NextCursor: ptr("cursor-2"), Changes: []RemoteSyncChange{
		{ChangeID: "change-habit", Revision: 8, BaseRevision: 7, EntityVersion: 2, EntityType: "habit", EntityID: created.Habit.ID, Operation: "patch", Payload: map[string]any{"title": "Remote", "updatedAt": "2026-10-06T00:00:00Z"}, DeviceID: "remote", ChangedAt: "2026-10-06T00:00:00Z"},
		{ChangeID: "change-note", Revision: 9, EntityType: "note_document", EntityID: "note-1", Operation: "upsert", Payload: map[string]any{"format": "blocks_v1", "schemaVersion": 1.0}, DeviceID: "remote", ChangedAt: "2026-10-06T00:00:01Z"},
		{ChangeID: "change-block", Revision: 10, EntityType: "note_block", EntityID: "block-1", Operation: "upsert", Payload: map[string]any{"noteId": "note-1", "parentBlockId": nil, "blockType": "paragraph", "sort": 0.0, "block": map[string]any{"id": "block-1", "type": "paragraph", "content": []any{map[string]any{"type": "text", "text": "Remote note"}}}}, DeviceID: "remote", ChangedAt: "2026-10-06T00:00:02Z"},
	}}
	if err = repository.StageRemoteSyncBatch(batch); err != nil {
		t.Fatal(err)
	}
	result, err := repository.ApplyStagedCoreSync(10)
	if err != nil {
		t.Fatal(err)
	}
	if result.Applied != 3 || result.Remaining {
		t.Fatalf("unexpected apply result %#v", result)
	}
	updated, err := readHabit(repository.db, created.Habit.ID)
	if err != nil || updated.Title != "Remote" || updated.SyncRevision != 8 {
		t.Fatalf("unexpected remote habit %#v %v", updated, err)
	}
	cursor, err := repository.SyncCursor()
	if err != nil || cursor == nil || *cursor != "cursor-2" {
		t.Fatalf("unexpected cursor %#v %v", cursor, err)
	}
	var noteApplied sql.NullString
	var markdown, plain, content string
	if err = repository.db.QueryRow(`SELECT i.applied_at,d.markdown_projection,d.plain_text_projection,c.content
		FROM sync_inbox i JOIN note_documents d ON d.note_id='note-1' JOIN cards c ON c.id=d.note_id
		WHERE i.change_id='change-note'`).Scan(&noteApplied, &markdown, &plain, &content); err != nil || !noteApplied.Valid {
		t.Fatalf("note change was not applied: %#v %v", noteApplied, err)
	}
	if markdown != "Remote note" || plain != "Remote note" || content != "Remote note" {
		t.Fatalf("note projections diverged: markdown=%q plain=%q content=%q", markdown, plain, content)
	}

	// An older base represents an offline peer. Matching document metadata
	// must not create a second conflict alongside the competing paragraph.
	competing := RemoteSyncChange{ChangeID: "competing-block", Revision: 11, BaseRevision: 1, EntityType: "note_block", EntityID: "block-1", Operation: "patch", DeviceID: "other", ChangedAt: "2026-10-06T00:00:03Z", Payload: map[string]any{"block": map[string]any{"id": "block-1", "type": "paragraph", "content": []any{map[string]any{"type": "text", "text": "Other"}}}}}
	metadata := batch.Changes[1]
	metadata.ChangeID = "same-format"
	metadata.Revision = 11
	if err = repository.StageRemoteSyncBatch(SyncPullBatch{Changes: []RemoteSyncChange{metadata, competing}}); err != nil {
		t.Fatal(err)
	}
	if r, e := repository.ApplyStagedCoreSync(10); e != nil || r.Conflicts != 1 || r.Applied != 2 {
		t.Fatalf("unexpected conflicts %#v %v", r, e)
	}
	decision := competing
	decision.ChangeID = "choice"
	decision.Revision = 12
	decision.Payload = map[string]any{"block": batch.Changes[2].Payload["block"], "resolvedNoteFields": map[string]any{"block": 11}}
	if err = repository.StageRemoteSyncBatch(SyncPullBatch{Changes: []RemoteSyncChange{decision}}); err != nil {
		t.Fatal(err)
	}
	if r, e := repository.ApplyStagedCoreSync(10); e != nil || r.Conflicts != 0 || r.Applied != 1 {
		t.Fatalf("decision failed %#v %v", r, e)
	}
	var resolved sql.NullString
	if err = repository.db.QueryRow("SELECT resolved_at FROM sync_conflicts WHERE change_id='competing-block'").Scan(&resolved); err != nil || !resolved.Valid {
		t.Fatalf("unresolved choice %v", err)
	}

	// Force a late failure after the note index has been cleared.
	if _, err = dbForSyncFailure(repository); err != nil {
		t.Fatal(err)
	}
	rejected, err := repository.ApplyStagedCoreSync(10)
	if err != nil || rejected.Conflicts != 1 {
		t.Fatalf("bad quarantine: %#v %v", rejected, err)
	}
	var preview string
	if err = repository.db.QueryRow("SELECT text_preview FROM note_blocks WHERE block_id='block-1'").Scan(&preview); err != nil || preview != "Remote note" {
		t.Fatalf("partial note index: %s %v", preview, err)
	}

	// A dependency-delayed row must not monopolize every bounded apply batch.
	// Fresh rows can provide the missing dependency, so they are attempted first
	// on subsequent passes while delayed rows remain available for retry.
	blockedThenFresh := SyncPullBatch{Changes: []RemoteSyncChange{
		{ChangeID: "change-block-waiting", Revision: 11, EntityType: "note_block", EntityID: "block-waiting", Operation: "upsert", Payload: map[string]any{"noteId": "note-missing", "parentBlockId": nil, "blockType": "paragraph", "sort": 0.0, "block": map[string]any{"id": "block-waiting", "type": "paragraph"}}, DeviceID: "remote", ChangedAt: "2026-10-06T00:00:03Z"},
		{ChangeID: "change-habit-after-waiting", Revision: 12, BaseRevision: 8, EntityType: "habit", EntityID: created.Habit.ID, Operation: "patch", Payload: map[string]any{"title": "Applied after waiting dependency", "updatedAt": "2026-10-06T00:00:04Z"}, DeviceID: "remote", ChangedAt: "2026-10-06T00:00:04Z"},
	}}
	if err = repository.StageRemoteSyncBatch(blockedThenFresh); err != nil {
		t.Fatal(err)
	}
	firstPass, err := repository.ApplyStagedCoreSync(1)
	if err != nil || firstPass.Applied != 0 || !firstPass.Remaining {
		t.Fatalf("unexpected dependency pass %#v %v", firstPass, err)
	}
	secondPass, err := repository.ApplyStagedCoreSync(1)
	if err != nil || secondPass.Applied != 1 || !secondPass.Remaining {
		t.Fatalf("fresh row was blocked behind dependency %#v %v", secondPass, err)
	}
	updated, err = readHabit(repository.db, created.Habit.ID)
	if err != nil || updated.Title != "Applied after waiting dependency" {
		t.Fatalf("fresh row was not applied: %#v %v", updated, err)
	}
	stale := RemoteSyncChange{
		ChangeID: "stale", Revision: 13, BaseRevision: 8, EntityVersion: 3, EntityType: "habit",
		EntityID: created.Habit.ID, Operation: "patch", DeviceID: "other", ChangedAt: "2026-10-06T00:00:05Z",
		Payload: map[string]any{"title": "Concurrent", "color": "#abcdef"},
	}
	if err = repository.StageRemoteSyncBatch(SyncPullBatch{Changes: []RemoteSyncChange{stale}}); err != nil {
		t.Fatal(err)
	}
	result, err = repository.ApplyStagedCoreSync(1)
	if err != nil || result.Conflicts != 1 || result.Applied != 1 {
		t.Fatalf("stale update must record one conflict: %#v %v", result, err)
	}
	var fields string
	err = repository.db.QueryRow(`SELECT conflicting_fields_json FROM sync_conflicts JOIN sync_inbox USING(change_id)
		WHERE change_id='stale' AND base_revision=8 AND entity_version=3`).Scan(&fields)
	if err != nil || fields != `["title"]` {
		t.Fatalf("unexpected conflict fields %q %v", fields, err)
	}
	updated, err = readHabit(repository.db, created.Habit.ID)
	if err != nil || updated.Title != "Applied after waiting dependency" || updated.Color != "#abcdef" {
		t.Fatalf("different field should still merge: %#v %v", updated, err)
	}
	var conflictID string
	if err := repository.db.QueryRow("SELECT id FROM sync_conflicts WHERE change_id='stale'").Scan(&conflictID); err != nil {
		t.Fatal(err)
	}
	if _, err := repository.ResolveSyncConflict(conflictID, "use_remote"); err != nil {
		t.Fatal(err)
	}
	updated, err = readHabit(repository.db, created.Habit.ID)
	if err != nil || updated.Title != "Concurrent" || updated.Color != "#abcdef" {
		t.Fatalf("explicit resolution did not apply: %#v %v", updated, err)
	}
}

func dbForSyncFailure(repository *Repository) (sql.Result, error) {
	return repository.db.Exec(`CREATE TRIGGER reject_block BEFORE INSERT ON note_blocks BEGIN SELECT RAISE(ABORT,'test'); END;
	INSERT INTO sync_inbox(change_id,revision,entity_type,entity_id,operation,payload_json,device_id,changed_at,base_revision)
	SELECT 'fail-block',11,entity_type,entity_id,operation,replace(payload_json,'Remote note','Failed note'),device_id,changed_at,10
	FROM sync_inbox WHERE change_id='change-block'`)
}

func TestKernelSyncConsumesLegacyGlobalFocusCardPatch(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "sync-global-focus.sqlite")
	createHabitFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`CREATE TABLE sync_inbox(change_id TEXT PRIMARY KEY,revision INTEGER NOT NULL,entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,operation TEXT NOT NULL,payload_json TEXT NOT NULL,device_id TEXT,changed_at TEXT NOT NULL,applied_at TEXT,apply_error TEXT,base_revision INTEGER NOT NULL DEFAULT 0,entity_version INTEGER NOT NULL DEFAULT 1);
		CREATE TABLE sync_conflicts(id TEXT PRIMARY KEY,change_id TEXT NOT NULL,entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,conflicting_fields_json TEXT NOT NULL,local_payload_json TEXT NOT NULL,remote_payload_json TEXT NOT NULL,created_at TEXT NOT NULL,resolved_at TEXT);
		INSERT INTO sync_inbox(change_id,revision,entity_type,entity_id,operation,payload_json,device_id,changed_at,applied_at)
		VALUES('legacy-global-focus',1,'card','__global_focus__','patch','{"focusMinutesDelta":3.2,"pomodoroCountDelta":0}','legacy-client','2026-10-14T12:00:00Z',NULL);`)
	db.Close()
	if err != nil {
		t.Fatal(err)
	}
	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()

	result, err := repository.ApplyStagedCoreSync(10)
	if err != nil {
		t.Fatal(err)
	}
	if result.Applied != 1 || result.Remaining {
		t.Fatalf("legacy global focus patch remained pending: %#v", result)
	}
	var appliedAt, applyError sql.NullString
	if err = repository.db.QueryRow(`SELECT applied_at,apply_error FROM sync_inbox WHERE change_id='legacy-global-focus'`).Scan(&appliedAt, &applyError); err != nil {
		t.Fatal(err)
	}
	if !appliedAt.Valid || applyError.String != "ignored_legacy_global_focus_patch" {
		t.Fatalf("legacy global focus patch was not quarantined: applied=%#v error=%#v", appliedAt, applyError)
	}
}

func TestRemoteProjectDeletionRemovesOwnedKanbansAndCards(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "sync-project-delete.sqlite")
	createCardFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`CREATE TABLE sync_inbox(change_id TEXT PRIMARY KEY,revision INTEGER NOT NULL,entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,operation TEXT NOT NULL,payload_json TEXT NOT NULL,device_id TEXT,changed_at TEXT NOT NULL,applied_at TEXT,apply_error TEXT,base_revision INTEGER NOT NULL DEFAULT 0,entity_version INTEGER NOT NULL DEFAULT 1);
		CREATE TABLE sync_outbox(operation_id TEXT PRIMARY KEY,entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,operation TEXT NOT NULL,payload_json TEXT NOT NULL,created_at TEXT NOT NULL,synced_at TEXT,coalesce_key TEXT,base_revision INTEGER NOT NULL DEFAULT 0,entity_version INTEGER NOT NULL DEFAULT 1,device_id TEXT,retry_count INTEGER NOT NULL DEFAULT 0,next_attempt_at TEXT,last_error TEXT);
		CREATE UNIQUE INDEX idx_sync_project_delete_outbox ON sync_outbox(coalesce_key) WHERE synced_at IS NULL AND coalesce_key IS NOT NULL;
		CREATE TABLE sync_conflicts(id TEXT PRIMARY KEY,change_id TEXT NOT NULL,entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,conflicting_fields_json TEXT NOT NULL,local_payload_json TEXT NOT NULL,remote_payload_json TEXT NOT NULL,created_at TEXT NOT NULL,resolved_at TEXT);
		INSERT INTO metadata(key,value) VALUES('workspace_sync_id','workspace-1'),('replica_id','replica-1')`)
	_ = db.Close()
	if err != nil {
		t.Fatal(err)
	}
	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	batch := SyncPullBatch{Changes: []RemoteSyncChange{{
		ChangeID: "delete-project-a", Revision: 4, EntityType: "project", EntityID: "project-a", Operation: "delete",
		Payload: map[string]any{"permanentlyDeleted": true}, DeviceID: "remote", ChangedAt: "2026-10-16T00:00:00Z",
	}}}
	if err = repository.StageRemoteSyncBatch(batch); err != nil {
		t.Fatal(err)
	}
	result, err := repository.ApplyStagedCoreSync(10)
	if err != nil || result.Applied != 1 || result.Remaining {
		t.Fatalf("remote project deletion failed: %#v (%v)", result, err)
	}
	var projects, boards, cards int
	_ = repository.db.QueryRow(`SELECT COUNT(*) FROM projects WHERE id='project-a'`).Scan(&projects)
	_ = repository.db.QueryRow(`SELECT COUNT(*) FROM boards WHERE project_id='project-a'`).Scan(&boards)
	_ = repository.db.QueryRow(`SELECT COUNT(*) FROM cards WHERE board_id IN ('kanban-a','kanban-hidden')`).Scan(&cards)
	if projects != 0 || boards != 0 || cards != 0 {
		t.Fatalf("remote project deletion left descendants: projects=%d kanbans=%d cards=%d", projects, boards, cards)
	}
}

func TestRemoteLegacyTaskNoteParentBecomesSemanticRelation(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "sync-hierarchy.sqlite")
	createCardFixture(t, filename)
	setup, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = setup.Exec(`CREATE TABLE sync_inbox(change_id TEXT PRIMARY KEY,revision INTEGER NOT NULL,entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,operation TEXT NOT NULL,payload_json TEXT NOT NULL,device_id TEXT,changed_at TEXT NOT NULL,applied_at TEXT,apply_error TEXT,base_revision INTEGER NOT NULL DEFAULT 0,entity_version INTEGER NOT NULL DEFAULT 1);
		CREATE TABLE sync_outbox(operation_id TEXT PRIMARY KEY,entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,operation TEXT NOT NULL,payload_json TEXT NOT NULL,created_at TEXT NOT NULL,synced_at TEXT,coalesce_key TEXT,base_revision INTEGER NOT NULL DEFAULT 0,entity_version INTEGER NOT NULL DEFAULT 1,device_id TEXT,retry_count INTEGER NOT NULL DEFAULT 0,next_attempt_at TEXT,last_error TEXT);
		CREATE UNIQUE INDEX idx_sync_outbox_pending_entity ON sync_outbox(coalesce_key) WHERE synced_at IS NULL AND coalesce_key IS NOT NULL;
		CREATE TABLE sync_conflicts(id TEXT PRIMARY KEY,change_id TEXT NOT NULL,entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,conflicting_fields_json TEXT NOT NULL,local_payload_json TEXT NOT NULL,remote_payload_json TEXT NOT NULL,created_at TEXT NOT NULL,resolved_at TEXT);
		CREATE TABLE IF NOT EXISTS entity_references(source_type TEXT NOT NULL,source_id TEXT NOT NULL,source_note_id TEXT,target_type TEXT NOT NULL,target_id TEXT NOT NULL,reference_kind TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(source_type,source_id,target_type,target_id,reference_kind));
		CREATE TABLE card_relations(id TEXT PRIMARY KEY,source_card_id TEXT NOT NULL,target_type TEXT NOT NULL,target_id TEXT NOT NULL,relation_kind TEXT NOT NULL,deleted_at TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,record_version INTEGER NOT NULL DEFAULT 1,sync_revision INTEGER NOT NULL DEFAULT 0,last_modified_device_id TEXT);
		ALTER TABLE cards ADD COLUMN last_modified_device_id TEXT;`)
	setup.Close()
	if err != nil {
		t.Fatal(err)
	}
	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	now := "2026-10-08T00:00:00Z"
	if _, err = repository.db.Exec(`INSERT INTO metadata(key,value) VALUES('workspace_sync_id','workspace-1'),('replica_id','replica-1');
		INSERT INTO cards(id,board_id,parent_id,title,kind,card_type,content_mode,status,execution_status,lifecycle_status,
			repeat_enabled,repeat_instance,is_directory,sort,created_at,updated_at)
		VALUES('task-1','kanban-a',NULL,'Task','task','task','standard','in_progress','in_progress','normal',0,0,0,10,?,?),
			('note-1','kanban-a',NULL,'Note','note','note','note','in_progress','in_progress','normal',0,0,0,11,?,?)`,
		now, now, now, now); err != nil {
		t.Fatal(err)
	}
	batch := SyncPullBatch{Changes: []RemoteSyncChange{{
		ChangeID: "legacy-edge", Revision: 3, EntityType: "card", EntityID: "note-1", Operation: "patch",
		Payload: map[string]any{"parentId": "task-1", "updatedAt": now}, DeviceID: "old-client", ChangedAt: now,
	}}}
	if err = repository.StageRemoteSyncBatch(batch); err != nil {
		t.Fatal(err)
	}
	result, err := repository.ApplyStagedCoreSync(10)
	if err != nil {
		t.Fatal(err)
	}
	if result.Applied != 1 || result.Remaining {
		var applyError sql.NullString
		_ = repository.db.QueryRow(`SELECT apply_error FROM sync_inbox WHERE change_id='legacy-edge'`).Scan(&applyError)
		t.Fatalf("unexpected result %#v, apply error %#v", result, applyError)
	}
	var parent sql.NullString
	if err = repository.db.QueryRow(`SELECT parent_id FROM cards WHERE id='note-1'`).Scan(&parent); err != nil {
		t.Fatal(err)
	}
	if parent.Valid {
		t.Fatalf("legacy semantic edge remained structural: %q", parent.String)
	}
	var source, target, kind string
	if err = repository.db.QueryRow(`SELECT source_card_id,target_id,relation_kind FROM card_relations
		WHERE source_card_id='task-1' AND target_id='note-1'`).Scan(&source, &target, &kind); err != nil {
		t.Fatal(err)
	}
	if source != "task-1" || target != "note-1" || kind != "supporting_note" {
		t.Fatalf("unexpected relation %q %q %q", source, target, kind)
	}
	t.Run("remote task origin stays separate from hierarchy", func(t *testing.T) {
		change := RemoteSyncChange{
			ChangeID: "origin", Revision: 4, EntityType: "card", EntityID: "task-1", Operation: "patch",
			Payload:  map[string]any{"sourceNoteId": "note-1", "sourceNoteBlockId": "item", "sourceNoteMissing": false},
			DeviceID: "mac", ChangedAt: now,
		}
		if err := repository.StageRemoteSyncBatch(SyncPullBatch{Changes: []RemoteSyncChange{change}}); err != nil {
			t.Fatal(err)
		}
		if _, err := repository.ApplyStagedCoreSync(10); err != nil {
			t.Fatal(err)
		}
		var count int
		err := repository.db.QueryRow(`SELECT COUNT(*) FROM cards WHERE id='task-1' AND parent_id IS NULL
			AND source_note_id='note-1' AND source_note_block_id='item' AND source_note_missing=0`).Scan(&count)
		if err != nil || count != 1 {
			t.Fatalf("remote task origin not preserved: %d, %v", count, err)
		}
	})
}

func ptr(value string) *string { return &value }

func TestPreferencePatchPreservesLiteralKeysAndSkipsOnlyConflicts(t *testing.T) {
	current := map[string]any{"p.1": map[string]any{"sort": "local"}}
	patch := map[string]any{"p.1": map[string]any{"sort": "remote", "visible": true}}
	mergeSyncObject(current, patch, "patch", []string{"patch.p.1.sort"})
	got := current["p.1"].(map[string]any)
	if got["sort"] != "local" || got["visible"] != true || len(current) != 1 {
		t.Fatalf("unexpected preference merge: %#v", current)
	}
}

func TestPendingFractionalOrderAcrossPageBoundary(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, err = db.Exec(`CREATE TABLE sync_outbox(operation_id,entity_type,entity_id,operation,payload_json,base_revision,entity_version,device_id,retry_count,created_at,synced_at,next_attempt_at);
 INSERT INTO sync_outbox VALUES
 ('b','board','b','upsert','{}',0,1,'local',0,'2026-01-01T00:00:00.123001Z',NULL,NULL),
 ('p','project','p','upsert','{}',0,1,'local',0,'2026-01-01T00:00:00.123Z',NULL,NULL),
 ('a','card','a','upsert','{}',0,1,'local',0,'2026-01-01T00:00:01Z',NULL,NULL);`)
	if err != nil {
		t.Fatal(err)
	}
	for limit := 1; limit <= 3; limit++ {
		rows, err := pendingOperations(db, limit)
		if err != nil || len(rows) != limit || rows[0].EntityID != "p" {
			t.Fatalf("%d: %v %v", limit, rows, err)
		}
	}
}
