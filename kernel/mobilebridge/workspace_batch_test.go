package mobilebridge

import (
	"database/sql"
	"encoding/json"
	"path/filepath"
	"testing"
)

func TestWorkspaceBatchRollbackReplayAndHistory(t *testing.T) {
	path := filepath.Join(t.TempDir(), "workspace.sqlite")
	if !CreateLocalWorkspace(path, "abc02969-5ed5-4df6-bcc9-20d9ae9b19b4", "Test") {
		t.Fatal("create")
	}
	service := CreateService()
	assertOK(t, service.Open(path, true))
	defer service.Close()
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	call := func(id, payload string, ok bool) string {
		t.Helper()
		raw := service.Call("workspace.mutate", `{"commandId":"`+id+`","payload":`+payload+`}`)
		var r struct{ OK bool }
		if json.Unmarshal([]byte(raw), &r) != nil || r.OK != ok {
			t.Fatalf("%s: %s", id, raw)
		}
		return raw
	}
	count := func(q string) int {
		t.Helper()
		var n int
		if err := db.QueryRow(q).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	create := `{"projectCreates":[{"id":"p","title":"Project"}],"boardCreates":[{"id":"b","projectId":"p","title":"Inbox"}],"tagCreates":[{"id":"tag","title":"Tag"}],"cards":{"patches":[],"creates":[{"id":"one","kind":"task","cardType":"task","boardId":"b","title":"One","tagIds":["tag"]},{"id":"two","kind":"task","cardType":"task","boardId":"b","parentId":"one","title":"Two"}]}}`
	first := call("batch-create", create, true)
	if call("batch-create", create, true) != first {
		t.Fatal("replay changed")
	}
	before := count("SELECT count(*) FROM kernel_events")
	queue := count("SELECT count(*) FROM sync_outbox")
	for kind, id := range map[string]string{"project": "p", "board": "b", "card": "one", "tag": "tag"} {
		call("reject-live-"+kind, `{"cards":{"patches":[],"creates":[]},"appStates":[{"key":"theme_settings","patch":{"sample":true}}],"permanentDeletes":[{"type":"`+kind+`","id":"`+id+`"}]}`, false)
	}
	if count("SELECT count(*) FROM cards WHERE id IN ('one','two')") != 2 {
		t.Fatal("lost active branch")
	}
	call("batch-conflict", `{"projects":[{"projectId":"p","patch":{"title":"Changed"}}],"boards":[{"boardId":"b","patch":{"title":"Changed"}}],"tags":[{"tagId":"tag","patch":{"title":"Changed"}}],"appStates":[{"key":"theme_settings","patch":{"sample":true}}],"cards":{"creates":[],"patches":[{"cardId":"one","expectedVersion":1,"patch":{"title":"Wrong"}},{"cardId":"two","expectedVersion":99,"patch":{"title":"Wrong"}}]}}`, false)
	if before != count("SELECT count(*) FROM kernel_events") || queue != count("SELECT count(*) FROM sync_outbox") || count("SELECT count(*) FROM projects WHERE title='Changed'") != 0 || count("SELECT count(*) FROM cards WHERE title='Wrong'") != 0 || count("SELECT count(*) FROM app_state WHERE value_json LIKE '%sample%'") != 0 {
		t.Fatal("partial batch")
	}
	call("history-conflict", `{"historyBoardIds":["b"],"cards":{"creates":[],"patches":[],"deletes":["one"]}}`, false)
	call("batch-soft-delete", `{"cards":{"creates":[],"patches":[{"cardId":"one","expectedVersion":1,"patch":{"status":"deleted"}}]}}`, true)
	if count("SELECT count(*) FROM cards WHERE (id='one' AND lifecycle_status='deleted' AND status_before_delete='in_progress') OR (id='two' AND lifecycle_status='normal')") != 2 {
		t.Fatal("inherited status was overwritten")
	}
	call("batch-exact-delete", `{"cards":{"creates":[],"patches":[],"deletes":["two","two","missing"]}}`, true)
	if count("SELECT count(*) FROM cards WHERE id='two'") != 0 || count("SELECT count(*) FROM sync_outbox WHERE entity_id='missing'") != 0 {
		t.Fatal("exact deletion failed")
	}
}

func TestWorkspaceNoteMetadata(t *testing.T) {
	path := filepath.Join(t.TempDir(), "workspace.sqlite")
	if !CreateLocalWorkspace(path, "abc02969-5ed5-4df6-bcc9-20d9ae9b19b4", "Test") {
		t.Fatal("create")
	}
	service := CreateService()
	assertOK(t, service.Open(path, true))
	defer service.Close()
	call := func(id, payload string) map[string]any {
		t.Helper()
		raw := service.Call("workspace.mutate", `{"commandId":"`+id+`","payload":{"cards":{"creates":[],"patches":[]},`+payload+`}}`)
		assertOK(t, raw)
		var r struct{ Data map[string]any }
		if err := json.Unmarshal([]byte(raw), &r); err != nil {
			t.Fatal(err)
		}
		return r.Data
	}
	call("note-create", `"outline":{"boardId":"__yishankanban_inbox__","entries":[{"id":"n","title":"Before","text":"keep me"}]}`)
	doc := service.Call("notes.document.get", `{"noteId":"n"}`)
	assertOK(t, doc)
	call("note-rename", `"note":{"id":"n","action":"rename","title":"After","expectedVersion":1}`)
	if call("note-stale", `"note":{"id":"n","action":"delete","expectedVersion":1}`)["status"] != "conflict" {
		t.Fatal("stale deletion")
	}
	call("note-status", `"note":{"id":"n","action":"setStatus","status":"paused","expectedVersion":2}`)
	call("note-delete", `"note":{"id":"n","action":"delete","expectedVersion":3}`)
	if call("note-stale-purge", `"manage":{"id":"n","version":4,"revision":99,"lifecycle":"deleted","action":"purge"}`)["status"] != "conflict" {
		t.Fatal("stale purge")
	}
	call("note-restore", `"manage":{"id":"n","version":4,"revision":0,"lifecycle":"deleted","action":"restore"}`)
	if doc != service.Call("notes.document.get", `{"noteId":"n"}`) {
		t.Fatal("metadata rewrote document")
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var n int
	if err = db.QueryRow("SELECT count(*) FROM cards WHERE id='n' AND title='After' AND execution_status='paused' AND lifecycle_status='normal' AND record_version=5 AND content='keep me'").Scan(&n); err != nil || n != 1 {
		t.Fatalf("bad restore: %d %v", n, err)
	}
}
