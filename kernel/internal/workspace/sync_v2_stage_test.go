package workspace

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"
	"time"
	"yishankanban/kernel/internal/syncv2"
)

const stageWorkspace = "ea6acd31-c9b6-4375-b71f-10e1dc42381b"

func newStage(t *testing.T, device string) *SyncStage {
	t.Helper()
	s, err := CreateSyncStage(filepath.Join(t.TempDir(), "v2.sqlite"), stageWorkspace, device)
	if err != nil {
		t.Fatal(err)
	}
	if device == "mac" {
		if err = s.CompactCards(); err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(func() { s.Close() })
	return s
}
func change(t *testing.T, s *SyncStage, cmd, kind, id, patch string, version int64) syncv2.Result {
	t.Helper()
	var f syncv2.Fields
	if err := json.Unmarshal([]byte(patch), &f); err != nil {
		t.Fatal(err)
	}
	r, err := s.Write(cmd, syncv2.Entity{Kind: kind, Key: id}, f, version)
	if err != nil {
		t.Fatal(cmd, err)
	}
	return r
}
func pendingV2(t *testing.T, s *SyncStage) []syncv2.Operation {
	t.Helper()
	ops, err := s.Pending(500)
	if err != nil {
		t.Fatal(err)
	}
	return ops
}
func TestSyncV2Stage(t *testing.T) {
	a, b, c := newStage(t, "mac"), newStage(t, "phone"), newStage(t, "tablet")
	change(t, a, "board", "board", "b", `{"title":"Board"}`, 0)
	change(t, a, "init", "card", "c", `{"title":"A","content":"first","lifecycle":"normal","execution":"staged","position":{"board":"b","parent":"","order":1},"schedule":{"start":null,"due":null}}`, 0)
	for _, op := range pendingV2(t, a) {
		for _, s := range []*SyncStage{b, c} {
			if _, err := s.Receive(op); err != nil {
				t.Fatal(err)
			}
		}
		if err := a.Ack(op); err != nil {
			t.Fatal(err)
		}
		if err := a.Ack(op); err != nil {
			t.Fatal(err)
		}
	}
	change(t, b, "offline", "card", "c", `{"title":"B","content":"first","flagged":true}`, 1)
	time.Sleep(3 * time.Millisecond)
	change(t, a, "latest", "card", "c", `{"title":"C","schedule":{"start":"2026-12-25T08:00","due":"2026-12-25T09:00"}}`, 1)
	before := pendingV2(t, b)[0]
	if before.Fields["content"] != nil {
		t.Fatal("unchanged field published")
	}
	after := pendingV2(t, a)[0]
	for _, s := range []*SyncStage{a, b, c} {
		for _, op := range []syncv2.Operation{after, before, before, after} {
			if _, err := s.Receive(op); err != nil {
				t.Fatal(err)
			}
		}
		var title, due, body string
		var flagged bool
		if err := s.db.QueryRow("SELECT title,content,due_at,flagged FROM cards WHERE id='c'").Scan(&title, &body, &due, &flagged); err != nil || title != "C" || body != "first" || due != "2026-12-25T09:00" || !flagged {
			t.Fatal(err, title, body, due, flagged)
		}
		hist, err := s.History(before.Target, "title", 5)
		if err != nil || len(hist) != 2 {
			t.Fatal(err, hist)
		}
	}
	if len(pendingV2(t, c)) != 0 {
		t.Fatal("echo")
	}
	dup := change(t, b, "offline", "card", "c", `{"title":"B","content":"first","flagged":true}`, 1)
	if !dup.Duplicate {
		t.Fatal("not replayed")
	}
	if _, err := a.Write("stale", before.Target, before.Fields, 1); !errors.Is(err, syncv2.ErrStale) {
		t.Fatal(err)
	}
}
func TestSyncV2Lifecycle(t *testing.T) {
	a := newStage(t, "mac")
	change(t, a, "board", "board", "b", `{"title":"B"}`, 0)
	change(t, a, "new", "card", "x", `{"title":"title","execution":"done","position":{"board":"b","parent":"","order":1}}`, 0)
	change(t, a, "delete", "card", "x", `{"lifecycle":"deleted"}`, 1)
	change(t, a, "edit", "card", "x", `{"content":"saved"}`, 2)
	var status, execution string
	if err := a.db.QueryRow("select status,execution_status from cards where id='x'").Scan(&status, &execution); err != nil || status != "deleted" || execution != "done" {
		t.Fatal(err, status, execution)
	}
	change(t, a, "restore", "card", "x", `{"lifecycle":"normal"}`, 3)
	if err := a.db.QueryRow("select status,execution_status from cards where id='x'").Scan(&status, &execution); err != nil || status != "done" || execution != "done" {
		t.Fatal(err, status, execution)
	}
}

func TestSyncV2CycleAndRollback(t *testing.T) {
	a, b := newStage(t, "mac"), newStage(t, "phone")
	change(t, a, "board", "board", "b", `{"title":"B"}`, 0)
	for _, id := range []string{"x", "y"} {
		change(t, a, "new-"+id, "card", id, `{"title":"task","position":{"board":"b","parent":"","order":1}}`, 0)
	}
	for _, op := range pendingV2(t, a) {
		if _, err := b.Receive(op); err != nil {
			t.Fatal(err)
		}
		if err := a.Ack(op); err != nil {
			t.Fatal(err)
		}
	}
	change(t, a, "one", "card", "x", `{"position":{"board":"b","parent":"y","order":1}}`, 1)
	change(t, b, "two", "card", "y", `{"position":{"board":"b","parent":"x","order":1}}`, 1)
	x, y := pendingV2(t, a)[0], pendingV2(t, b)[0]
	if _, err := a.Receive(y); err != nil {
		t.Fatal(err)
	}
	if _, err := b.Receive(x); err != nil {
		t.Fatal(err)
	}
	var previous string
	for _, s := range []*SyncStage{a, b} {
		var root string
		if err := s.db.QueryRow("SELECT group_concat(id) FROM cards WHERE parent_id IS NULL").Scan(&root); err != nil || len(root) != 1 || previous != "" && previous != root {
			t.Fatal(root, previous, err)
		}
		previous = root
	}
	var invalid syncv2.Fields
	json.Unmarshal([]byte(`{"title":"lost","position":{"board":"b","parent":"missing","order":1}}`), &invalid)
	if _, err := a.Write("retry", x.Target, invalid, 2); !errors.Is(err, syncv2.ErrMissing) {
		t.Fatal(err)
	}
	if len(pendingV2(t, a)) != 1 {
		t.Fatal("outbox rollback")
	}
	change(t, a, "retry", "card", "x", `{"position":{"board":"b","parent":"","order":1}}`, 2)
	var parent string
	if err := a.db.QueryRow("select parent_id from cards where id='y'").Scan(&parent); err != nil || parent != "x" {
		t.Fatal(parent, err)
	}
}

func TestSyncV2AdoptionReplayAfterCrash(t *testing.T) {
	file := filepath.Join(t.TempDir(), "import.sqlite")
	if !CreateLocalWorkspace(file, stageWorkspace, "Import") {
		t.Fatal("create")
	}
	r, err := OpenReadWrite(file)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	cursor := "{}"
	if err = r.AdoptReplica("first", &cursor); err != nil {
		t.Fatal(err)
	}
	if _, err = r.db.Exec("UPDATE metadata SET value='advanced' WHERE key='sync_pull_cursor'"); err != nil {
		t.Fatal(err)
	}
	if err = r.AdoptReplica("second", &cursor); err != nil {
		t.Fatal(err)
	}
	id, err := r.SyncIdentity()
	if err != nil || id.ReplicaID != "first" {
		t.Fatal(id, err)
	}
	var got string
	if err = r.db.QueryRow("SELECT value FROM metadata WHERE key='sync_pull_cursor'").Scan(&got); err != nil || got != "advanced" {
		t.Fatal(got, err)
	}
	if _, err = OpenSyncStage(file, "mac"); !errors.Is(err, ErrInvalidWorkspace) {
		t.Fatal("v1 accepted", err)
	}
	dest := filepath.Join(t.TempDir(), "export.sqlite")
	if err = r.ExportBootstrap(dest); err != nil {
		t.Fatal(err)
	}
	peer, err := OpenReadWrite(dest)
	if err != nil {
		t.Fatal(err)
	}
	defer peer.Close()
	if err = peer.AdoptReplica("third", &cursor); err != nil {
		t.Fatal(err)
	}
	id, err = peer.SyncIdentity()
	if err != nil || id.ReplicaID != "third" {
		t.Fatal(err)
	}
}

func TestSyncV2RestoreAndFence(t *testing.T) {
	path := filepath.Join(t.TempDir(), "private.sqlite")
	s, err := CreateSyncStage(path, stageWorkspace, "mac")
	if err != nil {
		t.Fatal(err)
	}
	change(t, s, "first", "project", "p", `{"title":"first"}`, 0)
	change(t, s, "second", "project", "p", `{"title":"second"}`, 1)
	s.Close()
	if v1, err := OpenReadWrite(path); err == nil {
		v1.Close()
		t.Fatal("V1 writer entered a V2 stage")
	}
	s, err = OpenSyncStage(path, "mac")
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	e := syncv2.Entity{Kind: "project", Key: "p"}
	if _, err = s.RestoreField("restore", e, "title", "first", 1); !errors.Is(err, syncv2.ErrStale) {
		t.Fatal(err)
	}
	r, err := s.RestoreField("restore", e, "title", "first", 2)
	if err != nil || r.Version != 3 || len(pendingV2(t, s)) != 3 {
		t.Fatal(r, err)
	}
	var title string
	if err = s.db.QueryRow("select title from projects where id='p'").Scan(&title); err != nil || title != "first" {
		t.Fatal(title, err)
	}
}

func TestSyncV2ReverseDeliverySuppressedMove(t *testing.T) {
	a, b := newStage(t, "left"), newStage(t, "right")
	change(t, a, "board", "board", "b", `{"title":"demo"}`, 0)
	for _, id := range []string{"x", "y"} {
		change(t, a, "init-"+id, "card", id, `{"title":"task","position":{"board":"b","parent":"","order":1}}`, 0)
	}
	for _, op := range pendingV2(t, a) {
		if _, err := b.Receive(op); err != nil {
			t.Fatal(err)
		}
	}
	base := time.Now().UnixMilli() + 1000
	var ops []syncv2.Operation
	for i, id := range []string{"x", "y", "x"} {
		parent := "y"
		if id == "y" {
			parent = "x"
		}
		data, err := json.Marshal(syncv2.Position{Board: "b", Parent: parent, Order: 1})
		if err != nil {
			t.Fatal(err)
		}
		ops = append(ops, syncv2.Operation{Version: 2, Origin: syncv2.Identity{Workspace: stageWorkspace, Device: "third", Replica: "remote"}, ID: []string{"move1", "move2", "move3"}[i], At: syncv2.Clock{Wall: base + int64(i)}, Target: syncv2.Entity{Kind: "card", Key: id}, Fields: syncv2.Fields{"position": data}})
	}
	for i, s := range []*SyncStage{a, b} {
		for j := range ops {
			if i == 1 {
				j = len(ops) - 1 - j
			}
			if _, err := s.Receive(ops[j]); err != nil {
				t.Fatal(err)
			}
		}
		var root string
		if err := s.db.QueryRow("SELECT group_concat(id) FROM cards WHERE parent_id IS NULL").Scan(&root); err != nil || root != "y" {
			t.Fatal(root, err)
		}
	}
}
