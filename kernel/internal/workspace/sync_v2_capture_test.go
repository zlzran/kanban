package workspace

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"testing"
	"yishankanban/kernel/internal/syncv2"
)

func TestSyncV2Capture(t *testing.T) {
	a := newStage(t, "mac")
	b := newStage(t, "ios")
	r := &Repository{db: a.db, writable: true}
	if err := r.ensureKernelSchema(""); err != nil {
		t.Fatal(err)
	}
	if _, err := r.CreateProject("create-project-1", Project{ID: "project-1", Title: "Project", Color: "#123456", Sort: 1}); err != nil {
		t.Fatal(err)
	}
	change(t, a, "board", "board", "b", `{"title":"Board","placement":{"project":"project-1","order":1}}`, 0)
	change(t, a, "init", "card", "c", `{"title":"A","content":"original","position":{"board":"b","parent":"","order":1}}`, 0)
	for _, op := range pendingV2(t, a) {
		if _, err := b.Receive(op); err != nil {
			t.Fatal(err)
		}
		if err := a.Ack(op); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := r.PatchTaskCard("change-card-1", "c", 1, map[string]any{"title": "changed"}); err != nil {
		t.Fatal(err)
	}
	ops := pendingV2(t, a)
	raw, _ := json.Marshal(ops)
	if len(ops) != 1 || len(ops[0].Fields) != 1 || string(ops[0].Fields["title"]) != `"changed"` {
		t.Fatal(string(raw))
	}
	if _, err := b.Receive(ops[0]); err != nil {
		t.Fatal(err)
	}
	assertV2(t, b, "select count(*) from cards where title='changed' and content='original'", 1)
	if _, err := a.db.Exec("CREATE TRIGGER fail_out BEFORE INSERT ON v2_outbox BEGIN SELECT RAISE(ABORT,'test'); END"); err != nil {
		t.Fatal(err)
	}
	if _, err := r.PatchTaskCard("fail-card-1", "c", 2, map[string]any{"title": "lost"}); err == nil {
		t.Fatal("accepted failed publication")
	}
	assertV2(t, a, "select count(*) from cards where title='changed' and record_version=2", 1)
	assertV2(t, a, "select count(*) from sync_outbox", 0)
	assertV2(t, a, "SELECT last FROM v2_issued", 2)
	if _, err := a.db.Exec("DROP TRIGGER fail_out"); err != nil {
		t.Fatal(err)
	}
	if _, err := r.PatchTaskCard("retry-card-1", "c", 2, map[string]any{"title": "retry"}); err != nil {
		t.Fatal(err)
	}
	assertV2(t, a, "SELECT last FROM v2_issued", 3)
}

func TestSyncV2CaptureRuntime(t *testing.T) {
	objects := map[string][]byte{}
	openPeer := func(device string) *Repository {
		path := filepath.Join(t.TempDir(), "data.sqlite")
		s, err := CreateSyncStage(path, stageWorkspace, device)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = s.db.Exec("UPDATE metadata SET value='2' WHERE key='sync_protocol';INSERT INTO metadata VALUES('sync_v2_generation','gen')"); err != nil {
			t.Fatal(err)
		}
		if err = s.Close(); err != nil {
			t.Fatal(err)
		}
		r, err := OpenReadWrite(path)
		if err != nil {
			t.Fatal(err)
		}
		if device == "mac" {
			if err = r.CompactV2Cards(); err != nil {
				t.Fatal(err)
			}
		}
		t.Cleanup(func() { r.Close() })
		return r
	}
	reads := 0
	exchange := func(r *Repository) V2Turn {
		var results []syncv2.ObjectResult
		for i := 0; i < 8; i++ {
			step, err := r.SyncV2Step(t.Context(), "gen", stageWorkspace, results)
			if err != nil {
				t.Fatal(err)
			}
			if step.Action == nil {
				var turn V2Turn
				if err = json.Unmarshal([]byte(step.Completion), &turn); err != nil {
					t.Fatal(err)
				}
				return turn
			}
			action := *step.Action
			switch action.Kind {
			case "put":
				objects[action.Key] = action.Body
				action.Body = nil
			case "list":
				for key := range objects {
					action.Keys = append(action.Keys, key)
				}
			case "delete":
				delete(objects, action.Key)
			case "get":
				reads++
				action.Body = objects[action.Key]
			default:
				t.Fatal(action.Kind)
			}
			results = append(results, action)
		}
		t.Fatal("too many actions")
		return V2Turn{}
	}
	a, b := openPeer("mac"), openPeer("phone")
	if _, err := a.CreateProject("project-create", Project{ID: "project-1", Title: "Original", Color: "#123456", Sort: 1}); err != nil {
		t.Fatal(err)
	}
	if _, err := a.SyncV2Step(t.Context(), "wrong", stageWorkspace, nil); err == nil {
		t.Fatal("wrong generation")
	}
	if err := a.ExportBootstrap(filepath.Join(t.TempDir(), "unsafe.sqlite")); err == nil {
		t.Fatal("undelivered changes were published")
	}
	original, err := a.v2.Pending(1)
	if err != nil || len(original) != 1 {
		t.Fatal(err)
	}
	exchange(a)
	if turn := exchange(b); len(turn.Changes) != 1 {
		t.Fatal(turn)
	}
	if turn := exchange(b); len(turn.Changes) != 0 {
		t.Fatal(turn)
	}
	var v int64
	if err := b.db.QueryRow("SELECT record_version FROM projects WHERE id='project-1'").Scan(&v); err != nil {
		t.Fatal(err)
	}
	if _, err := b.PatchProject("project-update", "project-1", v, map[string]any{"title": "Updated"}); err != nil {
		t.Fatal(err)
	}
	exchange(b)
	if turn := exchange(a); len(turn.Changes) != 1 {
		t.Fatal(turn)
	}
	var title string
	if err := a.db.QueryRow("SELECT title FROM projects WHERE id='project-1'").Scan(&title); err != nil || title != "Updated" {
		t.Fatal(title, err)
	}
	dest := filepath.Join(t.TempDir(), "peer.sqlite")
	if err := a.RestoreBootstrap(dest, nil); err != nil {
		t.Fatal(err)
	}
	peer, err := OpenReadWrite(dest)
	if err != nil {
		t.Fatal(err)
	}
	defer peer.Close()
	parent, _ := a.SyncIdentity()
	child, err := peer.SyncIdentity()
	if err != nil || parent.ReplicaID == child.ReplicaID || parent.WorkspaceID != child.WorkspaceID || child.V2Generation != "gen" {
		t.Fatal(parent, child, err)
	}
	if result, err := peer.v2.Receive(original[0]); err != nil || !result.Duplicate {
		t.Fatal("bootstrap lost source prefix", result, err)
	}
	if turn := exchange(peer); len(turn.Changes) != 0 {
		t.Fatal(turn)
	}

	// Leave both the existing replica and its bootstrap offline for several
	// generations, then require both to converge through the durable inbox.
	for i := 0; i < 12; i++ {
		if err = b.db.QueryRow("SELECT record_version FROM projects WHERE id='project-1'").Scan(&v); err != nil {
			t.Fatal(err)
		}
		if _, err = b.PatchProject(fmt.Sprintf("project-edit-%d", i), "project-1", v, map[string]any{"title": fmt.Sprintf("version-%d", i)}); err != nil {
			t.Fatal(err)
		}
		exchange(b)
	}
	if len(objects) != 2 {
		t.Fatalf("expected creation and one rolling range, got %d", len(objects))
	}
	for _, reader := range []*Repository{a, peer} {
		// Two downloads, but the projection may yield after each operation.
		reads = 0
		for round := 0; ; round++ {
			if round >= 6 {
				t.Fatal("recovery did not drain")
			}
			turn := exchange(reader)
			if turn.Blocked+turn.Deferred != 0 {
				t.Fatal(turn)
			}
			if !turn.More {
				break
			}
		}
		var pending int
		if err := reader.db.QueryRow("SELECT COUNT(*) FROM v2_inbox").Scan(&pending); err != nil || pending != 0 || reads != 2 {
			t.Fatal(err, pending, reads)
		}
		if err := reader.db.QueryRow("SELECT title FROM projects WHERE id='project-1'").Scan(&title); err != nil || title != "version-11" {
			t.Fatal(title, err)
		}
		if turn := exchange(reader); len(turn.Changes) != 0 {
			t.Fatal(turn)
		}
	}
}

func TestSyncV2CaptureNoteEdits(t *testing.T) {
	a, b := newStage(t, "mac"), newStage(t, "ios")
	r := &Repository{db: a.db, writable: true}
	if err := r.ensureKernelSchema(""); err != nil {
		t.Fatal(err)
	}
	change(t, a, "board", "board", "b", `{"title":"Board"}`, 0)
	change(t, a, "note", "card", "n", `{"title":"Note","type":{"kind":"note"},"position":{"board":"b","parent":"","order":2}}`, 0)
	change(t, a, "doc", "note_document", "n", `{"format":"blocks_v1"}`, 0)
	deliver := func() {
		for _, op := range pendingV2(t, a) {
			if _, err := b.Receive(op); err != nil {
				t.Fatal(op.Target, err)
			}
			if _, err := b.Receive(op); err != nil {
				t.Fatal(err)
			}
			if err := a.Ack(op); err != nil {
				t.Fatal(err)
			}
		}
	}
	deliver()
	x := map[string]any{"id": "x", "type": "paragraph", "content": []any{}}
	y := map[string]any{"id": "y", "type": "paragraph", "content": []any{map[string]any{"type": "text", "text": "sample"}}}
	for i, blocks := range [][]any{{x, y}, {y, x}, {y}} {
		doc := map[string]any{"version": float64(1), "documentId": "n", "blocks": blocks}
		if _, err := r.SaveNoteDocument("note-save-"+string(rune('a'+i)), "n", int64(i), doc); err != nil {
			t.Fatal(i, err)
		}
		deliver()
		var first string
		if err := b.db.QueryRow("SELECT json_extract(document_json,'$.blocks[0].id') FROM note_documents WHERE note_id='n'").Scan(&first); err != nil || first != blocks[0].(map[string]any)["id"] {
			t.Fatal(i, first, err)
		}
	}
	assertV2(t, b, "SELECT count(*) FROM note_blocks WHERE note_id='n'", 1)
	assertV2(t, b, "SELECT count(*) FROM sync_conflicts", 0)
}

func TestFocusQueueCloudHandoff(t *testing.T) {
	mac, ios := newStage(t, "mac"), newStage(t, "ios")
	a, b := &Repository{db: mac.db, writable: true}, &Repository{db: ios.db, writable: true}
	for _, r := range []*Repository{a, b} {
		if err := r.ensureKernelSchema(""); err != nil {
			t.Fatal(err)
		}
	}
	deliver := func(from, to *SyncStage) {
		ops := pendingV2(t, from)
		if len(ops) == 0 {
			t.Fatal("missing queue publication")
		}
		for _, op := range ops {
			if _, err := to.Receive(op); err != nil {
				t.Fatal(err)
			}
			if _, err := to.Receive(op); err != nil {
				t.Fatal(err)
			}
			if err := from.Ack(op); err != nil {
				t.Fatal(err)
			}
		}
	}
	head := FocusState{SessionID: "shared", CardID: "__global_focus__", TargetType: "global", DurationMS: 120000, StartedAt: 100, EndsAt: 120100, RemainingMS: 120000, Running: true,
		PausedSessions: []FocusState{{CardID: "a", TargetType: "card", Untimed: true}, {CardID: "b", TargetType: "card", DurationMS: 50000, RemainingMS: 20000}}}
	if _, err := a.SaveFocusState("mac-start-focus", &head); err != nil {
		t.Fatal(err)
	}
	deliver(mac, ios)
	current, err := b.LoadFocusState()
	if err != nil || current == nil || !current.Running || len(current.PausedSessions) != 2 || !current.PausedSessions[0].Untimed || current.SessionID != "shared" {
		t.Fatal(current, err)
	}
	current.Running = false
	current.RemainingMS = 20000
	if _, err = b.SaveFocusState("ios-pause-focus", current); err != nil {
		t.Fatal(err)
	}
	deliver(ios, mac)
	current, err = a.LoadFocusState()
	if err != nil || current == nil || current.Running || current.RemainingMS != 20000 {
		t.Fatal(current, err)
	}
	if _, err = a.SaveFocusState("mac-clear-focus", nil); err != nil {
		t.Fatal(err)
	}
	deliver(mac, ios)
	if final, e := b.LoadFocusState(); e != nil || final != nil {
		t.Fatal(final, e)
	}
}

func TestCloudFocusConcurrentDeadline(t *testing.T) {
	mac, phone := newStage(t, "mac"), newStage(t, "phone")
	a, b := &Repository{db: mac.db, writable: true}, &Repository{db: phone.db, writable: true}
	for _, r := range []*Repository{a, b} {
		if err := r.ensureKernelSchema(""); err != nil {
			t.Fatal(err)
		}
	}
	change(t, mac, "board", "board", "b", `{"title":"Board"}`, 0)
	change(t, mac, "card", "card", "c", `{"title":"Focus","position":{"board":"b","parent":"","order":1}}`, 0)
	copyOps := func(from, to *SyncStage) {
		for _, op := range pendingV2(t, from) {
			if _, err := to.Receive(op); err != nil {
				t.Fatal(err)
			}
			if err := from.Ack(op); err != nil {
				t.Fatal(err)
			}
		}
	}
	state := FocusState{CardID: "c", TargetType: "card", SessionID: "shared-deadline", StartedAt: 1000, EndsAt: 61000, DurationMS: 60000, RemainingMS: 60000, Running: true}
	if _, err := a.SaveFocusState("timer-save", &state); err != nil {
		t.Fatal(err)
	}
	copyOps(mac, phone)
	for _, r := range []*Repository{a, b} {
		timer, err := r.LoadFocusState()
		if err != nil || timer == nil {
			t.Fatal(err)
		}
		got, err := r.CompleteFocusSession("timer-complete", FocusCompletion{CardID: timer.CardID, RecordID: timer.SessionID, TargetType: "card", EndsAt: timer.EndsAt, DurationMS: timer.DurationMS, CompletedAt: "1970-01-01T00:01:01.000Z"})
		if err != nil || !got.Applied {
			t.Fatal(err, got)
		}
	}
	copyOps(mac, phone)
	copyOps(phone, mac)
	for _, device := range []*SyncStage{mac, phone} {
		assertV2(t, device, "SELECT count(*) FROM focus_records WHERE id='shared-deadline'", 1)
		assertV2(t, device, "SELECT count(*) FROM cards WHERE id='c' AND pomodoro_count=1 AND focus_minutes=1", 1)
		assertV2(t, device, "SELECT count(*) FROM app_state WHERE key='focus' AND value_json='null'", 1)
	}
}

func TestCloudFocusUpgrade(t *testing.T) {
	a, b := newStage(t, "mac"), newStage(t, "phone")
	r := &Repository{db: a.db, writable: true, v2: a.Store, v2Workspace: stageWorkspace}
	raw := `{"cardId":"legacy","targetType":"card","running":true,"durationMs":900000,"startedAt":1000,"endsAt":901000,"remainingMs":900000}`
	if _, err := a.db.Exec("INSERT OR REPLACE INTO app_state(key,value_json,updated_at,record_version) VALUES('focus',?,'2026-12-26',14)", raw); err != nil {
		t.Fatal(err)
	}
	if ok, err := r.PublishUnsharedFocus(context.Background(), stageWorkspace, 13); ok || err == nil {
		t.Fatal("stale write")
	}
	for i := 0; i < 2; i++ {
		ok, err := r.PublishUnsharedFocus(context.Background(), stageWorkspace, 14)
		if err != nil || ok != (i == 0) {
			t.Fatal(i, ok, err)
		}
	}
	ops := pendingV2(t, a)
	if len(ops) != 1 {
		t.Fatal(len(ops))
	}
	if _, err := b.Receive(ops[0]); err != nil {
		t.Fatal(err)
	}
	assertV2(t, b, "SELECT COUNT(*) FROM app_state WHERE key='focus' AND json_extract(value_json,'$.endsAt')=901000", 1)
	assertV2(t, a, "SELECT COUNT(*) FROM app_state WHERE key='focus' AND record_version=14", 1)
}
