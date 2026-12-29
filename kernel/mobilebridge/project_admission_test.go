package mobilebridge

import (
	"database/sql"
	"fmt"
	"github.com/google/uuid"
	"path/filepath"
	"strings"
	"testing"
)

func TestProjectAdmissionAndInbox(t *testing.T) {
	path := filepath.Join(t.TempDir(), "quota.sqlite")
	if !CreateLocalWorkspace(path, uuid.NewString(), "quota") {
		t.Fatal("create")
	}
	svc := CreateService()
	assertOK(t, svc.Open(path, true))
	defer svc.Close()
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	count := func(query string, want int) {
		t.Helper()
		var n int
		if err := db.QueryRow(query).Scan(&n); err != nil || n != want {
			t.Fatalf("%s got %d want %d: %v", query, n, want, err)
		}
	}
	create := func(id string, free bool) string {
		return svc.Call("workspace.mutate", fmt.Sprintf(`{"commandId":"create-%[1]s","payload":{"freeEdition":%[2]t,"projectCreates":[{"id":"%[1]s","title":"Test"}],"boardCreates":[{"id":"__yishankanban_project_inbox__:%[1]s","projectId":"%[1]s","title":"Inbox"}],"cards":{"patches":[],"creates":[]}}}`, id, free))
	}
	if _, err = db.Exec(`CREATE TRIGGER reject_inbox BEFORE INSERT ON boards WHEN NEW.project_id='broken' BEGIN SELECT RAISE(ABORT,'fixture'); END`); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(create("broken", true), `"ok":true`) {
		t.Fatal("accepted failed inbox")
	}
	count("SELECT count(*) FROM projects WHERE id='broken'", 0)
	count("SELECT count(*) FROM sync_outbox WHERE entity_id='broken'", 0)
	count("SELECT count(*) FROM kernel_events WHERE command_id='create-broken'", 0)
	for _, id := range []string{"a", "a", "b", "c"} {
		assertOK(t, create(id, true))
	}
	count("SELECT count(*) FROM boards WHERE project_id IN ('a','b','c')", 3)
	count("SELECT count(*) FROM kernel_events WHERE command_id='create-a'", 2)
	addBoard := func(index int, free bool) string {
		return svc.Call("kanbans.create", fmt.Sprintf(`{"commandId":"create-k%d","freeEdition":%t,"payload":{"id":"k%d","projectId":"a","title":"Notes"}}`, index, free, index))
	}
	for i := 1; i <= 5; i++ {
		assertOK(t, addBoard(i, true))
	}
	if r := addBoard(6, true); !strings.Contains(r, "kernel.error.kanbanLimit") {
		t.Fatal(r)
	}
	if r := svc.Call("workspace.mutate", `{"commandId":"batch-over","payload":{"freeEdition":true,"boardCreates":[{"id":"over","projectId":"a","title":"Notes"}],"cards":{"patches":[],"creates":[]}}}`); !strings.Contains(r, "kernel.error.kanbanLimit") {
		t.Fatal(r)
	}
	count("SELECT count(*) FROM boards WHERE project_id='a'", 6)
	count("SELECT count(*) FROM kernel_events WHERE command_id IN ('batch-over','create-k6')", 0)
	assertOK(t, svc.Call("kanbans.create", `{"commandId":"other-create","freeEdition":true,"payload":{"id":"other","projectId":"c","title":"Move"}}`))
	if r := svc.Call("kanbans.patch", `{"commandId":"other-move","freeEdition":true,"kanbanId":"other","expectedRecordVersion":1,"payload":{"projectId":"a"}}`); !strings.Contains(r, "kernel.error.kanbanLimit") {
		t.Fatal(r)
	}
	count("SELECT count(*) FROM boards WHERE id='other' AND project_id='c' AND record_version=1", 1)
	assertOK(t, svc.Call("kanbans.patch", `{"commandId":"board-archive","freeEdition":true,"kanbanId":"k1","expectedRecordVersion":1,"payload":{"status":"archived"}}`))
	if r := addBoard(6, true); !strings.Contains(r, "kernel.error.kanbanLimit") {
		t.Fatal(r)
	}
	assertOK(t, addBoard(6, false))
	assertOK(t, svc.Call("kanbans.patch", `{"commandId":"board-rename","freeEdition":true,"kanbanId":"k2","expectedRecordVersion":1,"payload":{"title":"Still editable"}}`))
	if r := addBoard(7, true); !strings.Contains(r, "kernel.error.kanbanLimit") {
		t.Fatal(r)
	}
	addHabit := func(index int, free bool) string {
		return svc.Call("habits.create", fmt.Sprintf(`{"commandId":"create-h%d","freeEdition":%t,"payload":{"title":"Walk","kind":"boolean","startDate":"2025-01-01","weekdays":[1,2,3]}}`, index, free))
	}
	for i := 1; i <= 3; i++ {
		assertOK(t, addHabit(i, true))
	}
	if r := addHabit(4, true); !strings.Contains(r, "kernel.error.habitLimit") {
		t.Fatal(r)
	}
	count("SELECT count(*) FROM habits", 3)
	assertOK(t, svc.Call("habits.create", `{"commandId":"old-habit","freeEdition":true,"payload":{"title":"Ended","kind":"boolean","startDate":"2020-01-01","endDate":"2020-02-01","weekdays":[1]}}`))
	var habitID string
	if err := db.QueryRow("SELECT id FROM habits WHERE title='Ended'").Scan(&habitID); err != nil {
		t.Fatal(err)
	}
	if r := svc.Call("habits.update", fmt.Sprintf(`{"commandId":"extend-habit","habitId":%q,"freeEdition":true,"expectedRecordVersion":1,"payload":{"title":"Ended","kind":"boolean","startDate":"2020-01-01","weekdays":[1]}}`, habitID)); !strings.Contains(r, "kernel.error.habitLimit") {
		t.Fatal(r)
	}
	count("SELECT count(*) FROM habits WHERE end_date='2020-02-01' AND record_version=1", 1)
	assertOK(t, addHabit(4, false))
	assertOK(t, svc.Call("projects.patch", `{"commandId":"project-archive","projectId":"a","expectedRecordVersion":1,"payload":{"archivedAt":"2026-01-01T00:00:00Z"}}`))
	if r := create("d", true); !strings.Contains(r, "kernel.error.projectLimit") {
		t.Fatal(r)
	}
	count("SELECT count(*) FROM boards WHERE project_id='d'", 0)
	count("SELECT count(*) FROM sync_outbox WHERE entity_id='d'", 0)
	assertOK(t, svc.Call("projects.patch", `{"commandId":"project-delete","projectId":"b","expectedRecordVersion":1,"payload":{"deletedAt":"2026-01-01T00:00:00Z"}}`))
	assertOK(t, create("d", true))
	if r := svc.Call("projects.patch", `{"commandId":"project-restore","projectId":"b","expectedRecordVersion":2,"freeEdition":true,"payload":{"deletedAt":null}}`); !strings.Contains(r, "kernel.error.projectLimit") {
		t.Fatal(r)
	}
	count("SELECT count(*) FROM projects WHERE deleted_at IS NULL", 3)
	assertOK(t, create("e", false))
	assertOK(t, svc.Call("projects.patch", `{"commandId":"project-rename","projectId":"e","expectedRecordVersion":1,"freeEdition":true,"payload":{"title":"Existing"}}`))
}

func TestProjectInboxAndPinsCommitTogether(t *testing.T) {
	path := filepath.Join(t.TempDir(), "pins.sqlite")
	if !CreateLocalWorkspace(path, uuid.NewString(), "pins") {
		t.Fatal("create")
	}
	svc := CreateService()
	assertOK(t, svc.Open(path, true))
	defer svc.Close()
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	request := `{"commandId":"create-pins","payload":{"freeEdition":true,"projectCreates":[{"id":"p","title":"Test"}],"boardCreates":[{"id":"__yishankanban_project_inbox__:p","projectId":"p","title":"Inbox"}],"appStates":[{"key":"tag_view_settings","patch":{"p":{"taskViewPinned":true,"statusViewPinned":false,"notesViewPinned":false,"views":[]}}}],"cards":{"patches":[],"creates":[]}}}`
	if _, err = db.Exec(`CREATE TRIGGER reject_pins BEFORE INSERT ON app_state WHEN NEW.key='tag_view_settings' BEGIN SELECT RAISE(ABORT,'fixture'); END`); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(svc.Call("workspace.mutate", request), `"ok":true`) {
		t.Fatal("accepted failed settings")
	}
	var count int
	if err = db.QueryRow(`SELECT (SELECT count(*) FROM projects WHERE id='p')+(SELECT count(*) FROM boards WHERE project_id='p')+(SELECT count(*) FROM kernel_events WHERE command_id='create-pins')`).Scan(&count); err != nil || count != 0 {
		t.Fatalf("partial creation %d %v", count, err)
	}
	if _, err = db.Exec("DROP TRIGGER reject_pins"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		assertOK(t, svc.Call("workspace.mutate", request))
	}
	if err = db.QueryRow(`SELECT count(*) FROM app_state WHERE key='tag_view_settings' AND json_extract(value_json,'$.p.taskViewPinned')=1 AND json_extract(value_json,'$.p.statusViewPinned')=0 AND json_extract(value_json,'$.p.notesViewPinned')=0 AND (SELECT count(*) FROM boards WHERE project_id='p')=1`).Scan(&count); err != nil || count != 1 {
		t.Fatalf("missing pins or inbox %d %v", count, err)
	}
}
