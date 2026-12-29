package mobilebridge

import (
	"database/sql"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"yishankanban/kernel/internal/server"
	"yishankanban/kernel/internal/workspace"
)

// Both transports read the same committed fixture, with independent connections.
// Compare decoded payloads, including absent fields, order, counts and nulls.
func TestBusinessParity(t *testing.T) {
	path := filepath.Join(t.TempDir(), "workspace.sqlite")
	if !CreateLocalWorkspace(path, "abc02969-5ed5-4df6-bcc9-20d9ae9b19b4", "Test") {
		t.Fatal("create")
	}
	s := CreateService()
	assertOK(t, s.Open(path, true))
	defer s.Close()
	assertOK(t, s.Call("workspace.mutate", `{"commandId":"fixture-1","payload":{"projectCreates":[{"id":"p","title":"Project"}],"boardCreates":[{"id":"b","projectId":"p","title":"Kanban"}],"tagCreates":[{"id":"tag","title":"Tag"}],"cards":{"patches":[],"creates":[{"id":"one","kind":"task","cardType":"task","boardId":"b","title":"One","dueAt":"2026-01-02T10:00:00Z","flagged":true,"tagIds":["tag"]},{"id":"two","kind":"task","cardType":"task","boardId":"b","parentId":"one","title":"Two"}]}}}`))
	repo, err := workspace.OpenReadOnly(path)
	if err != nil {
		t.Fatal(err)
	}
	defer repo.Close()
	handler := server.New(server.Config{Token: "test", Workspace: repo})
	raw, err := os.ReadFile("../../contracts/kernel/v1/schema.json")
	if err != nil {
		t.Fatal(err)
	}
	var schema struct {
		Ops []struct{ ID, Method, Path, Mobile string } `json:"x-operations"`
	}
	if err = json.Unmarshal(raw, &schema); err != nil {
		t.Fatal(err)
	}
	decode := func(t *testing.T, raw string) any {
		t.Helper()
		var r struct {
			OK   bool
			Data any
		}
		if json.Unmarshal([]byte(raw), &r) != nil || !r.OK || r.Data == nil {
			t.Fatal(raw)
		}
		return r.Data
	}
	for _, c := range []struct{ id, body, want string }{
		{"listCalendarCards", `{"limit":30,"now":"2026-01-03T12:00:00Z","statuses":["in_progress","staged"],"rangeStart":"2026-01-01T00:00:00Z","rangeEnd":"2026-01-09T00:00:00Z"}`, "One"},
		{"listOverdueCards", `{"limit":30,"now":"2026-01-03T12:00:00Z","statuses":["in_progress","staged"]}`, "One"},
		{"listImportantCards", `{"limit":30,"now":"2026-01-03T12:00:00Z","statuses":["in_progress","staged"]}`, "One"},
		{"listScheduleCards", `{"limit":30,"now":"2026-01-03T12:00:00Z","statuses":["in_progress","staged"]}`, "One"},
		{"listTagCards", `{"limit":30,"now":"2026-01-03T12:00:00Z","statuses":["in_progress","staged"],"tagIds":["tag"]}`, "One"},
		{"listProjectStatusCards", `{"limit":30,"now":"2026-01-03T12:00:00Z","statuses":["in_progress","staged"],"projectId":"p"}`, "One"},
		{"searchWorkspace", `{"query":"One","filters":{},"limit":30,"now":"2026-01-03T12:00:00Z"}`, "One"},
		{"deletionImpact", `{"type":"card","id":"one"}`, ""},
		{"dataManagementPage", `{"lifecycle":"deleted","limit":30}`, ""},
		{"resolveReference", `{"targetType":"card","targetId":"one"}`, "one"},
		{"cardExecutionContexts", `{"cardIds":["one","two"]}`, "two"},
		{"syncStatus", "{}", ""},
		{"listProjects", "{}", "Project"},
		{"listKanbans", "{}", "Kanban"},
		{"listRootCards", `{"limit":30,"statuses":["in_progress","staged"],"cardTypes":["task"],"now":"2026-01-01T00:00:00Z"}`, "One"},
		{"listChildCards", "{}", "Two"},
		{"cardHierarchySummary", "{}", "1"},
		{"workspaceSummary", "{}", "2"},
		{"cardContext", "{}", "One"},
		{"projectCardPath", "{}", "One"},
		{"cardExecutionContext", "{}", "one"},
		{"listTags", "{}", "Tag"},
		{"searchReferenceTargets", `{"query":"One"}`, "Project / Kanban / One"},
		{"searchReferenceTargets", `{"query":"On"}`, ""},
		{"cardEntities", `{"cardIds":["one","two"]}`, "Two"},
		{"listCardReferences", "{}", ""},
		{"listHabits", `{"start":"2026-01-01","end":"2026-01-07","statisticsRange":"all","statisticsEnd":"2026-01-07"}`, ""},
		{"syncConflicts", "{}", ""},
		{"hasActiveProjectNotes", "{}", "false"},
		{"getCardReminders", "{}", ""},
	} {
		t.Run(c.id, func(t *testing.T) {
			for _, op := range schema.Ops {
				if op.ID != c.id {
					continue
				}
				url := op.Path
				if c.id == "listHabits" {
					url += "?start=2026-01-01&end=2026-01-07&statisticsRange=all&statisticsEnd=2026-01-07"
				}
				var input map[string]any
				if err := json.Unmarshal([]byte(c.body), &input); err != nil {
					t.Fatal(err)
				}
				for key, value := range map[string]string{"cardId": "one", "projectId": "p", "kanbanId": "b"} {
					if strings.Contains(url, "{"+key+"}") {
						url = strings.ReplaceAll(url, "{"+key+"}", value)
						input[key] = value
					}
				}
				payload, _ := json.Marshal(input)
				body := c.body
				if op.Method == "GET" {
					body = ""
				}
				req := httptest.NewRequest(op.Method, url, strings.NewReader(body))
				req.Header.Set("Authorization", "Bearer test")
				req.Header.Set("Content-Type", "application/json")
				w := httptest.NewRecorder()
				handler.ServeHTTP(w, req)
				mac := decode(t, w.Body.String())
				ios := decode(t, s.Call(op.Mobile, string(payload)))
				if !reflect.DeepEqual(mac, ios) || !strings.Contains(w.Body.String(), c.want) {
					t.Fatalf("%s vs %#v", w.Body.String(), ios)
				}
				return
			}
			t.Fatal("missing operation")
		})
	}
	home := "ys-home-v1:kanban:b"
	assertOK(t, s.Call("notes.document.get", `{"noteId":"ys-home-v1:kanban:b"}`))
	d, err := repo.LoadNoteDocument(home)
	if err != nil || d.Revision != 0 || d.Document["documentId"] != home {
		t.Fatal(d, err)
	}
	if _, err := repo.LoadNoteDocument("ys-home-v1:kanban:missing"); err == nil {
		t.Fatal("missing owner")
	}
}

func TestQuickInboxReplay(t *testing.T) {
	path := filepath.Join(t.TempDir(), "workspace.sqlite")
	if !CreateLocalWorkspace(path, "abc02969-5ed5-4df6-bcc9-20d9ae9b19b4", "Test") {
		t.Fatal("create")
	}
	s := CreateService()
	assertOK(t, s.Open(path, true))
	defer s.Close()
	for _, id := range []string{"one", "two", "two"} {
		assertOK(t, s.Call("cards.mutate", `{"commandId":"quick-add-`+id+`","payload":{"prependInbox":true,"creates":[{"id":"`+id+`","boardId":"__yishankanban_inbox__","kind":"task","cardType":"task","title":"Test"}]}}`))
	}
	for _, op := range []struct{ id, kind, add string }{{"1", "inline", "true"}, {"2", "related", "true"}, {"3", "related", "false"}} {
		assertOK(t, s.Call("references.card.set", `{"commandId":"reference-`+op.id+`","cardId":"one","targetType":"card","targetId":"two","add":`+op.add+`,"kind":"`+op.kind+`"}`))
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var first, kind string
	var count int
	if err = db.QueryRow("SELECT id FROM cards ORDER BY sort LIMIT 1").Scan(&first); err != nil || first != "two" {
		t.Fatal(first, err)
	}
	if err = db.QueryRow("SELECT count(*),min(reference_kind) FROM entity_references WHERE source_id='one'").Scan(&count, &kind); err != nil || count != 1 || kind != "inline" {
		t.Fatal(count, kind, err)
	}
	for _, query := range []string{
		"SELECT count(*) FROM card_relations WHERE source_card_id='one' AND target_id='two' AND deleted_at IS NOT NULL AND record_version=2",
		"SELECT count(*) FROM sync_outbox WHERE entity_type='card_relation' AND entity_id='relation-v1:one:card:two:related' AND json_extract(payload_json,'$.deletedAt') IS NOT NULL",
	} {
		if err = db.QueryRow(query).Scan(&count); err != nil || count != 1 {
			t.Fatal(query, count, err)
		}
	}

}

func TestCompleteOccurrence(t *testing.T) {
	path := filepath.Join(t.TempDir(), "workspace.sqlite")
	if !CreateLocalWorkspace(path, "abc02969-5ed5-4df6-bcc9-20d9ae9b19b4", "Test") {
		t.Fatal("create")
	}
	s := CreateService()
	assertOK(t, s.Open(path, true))
	defer s.Close()
	assertOK(t, s.Call("workspace.mutate", `{"commandId":"fixture-rule","payload":{"projectCreates":[{"id":"p","title":"Project"}],"boardCreates":[{"id":"b","projectId":"p","title":"Kanban"}],"cards":{"patches":[],"creates":[{"id":"rule","kind":"task","cardType":"recurrence_rule","boardId":"b","title":"Daily","status":"in_progress","isDirectory":true,"repeatEnabled":true,"repeatStart":"2040-01-01T08:00:00Z","repeatUnit":"day","repeatInterval":1,"repeatPolicy":"{\"count\":2}"}]}}}`))
	complete := func(id, trigger, version string) string {
		return s.Call("workspace.mutate", `{"commandId":"complete-`+id+`","payload":{"cards":{"patches":[],"creates":[],"completeOccurrence":{"ruleId":"rule","expectedVersion":`+version+`,"triggerAt":"`+trigger+`"}}}}`)
	}
	for _, bad := range []string{complete("bad", "2040-01-01T08:01:00Z", "1"), complete("stale", "2040-01-01T08:00:00Z", "2"), complete("late", "2040-01-03T08:00:00Z", "1")} {
		if !strings.Contains(bad, `"ok":false`) {
			t.Fatal(bad)
		}
	}
	for _, id := range []string{"first", "first", "second"} {
		raw := complete(id, "2040-01-01T08:00:00Z", "1")
		assertOK(t, raw)
		if !strings.Contains(raw, `"status":"done"`) {
			t.Fatal(raw)
		}
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var count int
	if err = db.QueryRow("SELECT count(*) FROM cards WHERE parent_id='rule'").Scan(&count); err != nil || count != 1 {
		t.Fatal(count, err)
	}
	if _, err = db.Exec(`INSERT OR REPLACE INTO app_state(key,value_json,updated_at) VALUES('schedule_settings','{"repeatEarlyCompletionLimit":1}','2026-01-01T00:00:00Z')`); err != nil {
		t.Fatal(err)
	}
	if raw := complete("limit", "2040-01-02T08:00:00Z", "1"); !strings.Contains(raw, "kernel.error.earlyCompletionLimit") {
		t.Fatal(raw)
	}

}

func TestRestoreOwnerRulesAndPurgeTag(t *testing.T) {
	path := filepath.Join(t.TempDir(), "workspace.sqlite")
	if !CreateLocalWorkspace(path, "abc02969-5ed5-4df6-bcc9-20d9ae9b19b4", "Test") {
		t.Fatal("create")
	}
	s := CreateService()
	assertOK(t, s.Open(path, true))
	defer s.Close()
	call := func(id, payload string) string {
		t.Helper()
		raw := s.Call("workspace.mutate", `{"commandId":"restore-`+id+`","payload":`+payload+`}`)
		assertOK(t, raw)
		return raw
	}
	call("create", `{"projectCreates":[{"id":"p","title":"Project"}],"boardCreates":[{"id":"b","projectId":"p","title":"Active"},{"id":"a","projectId":"p","title":"Archived"}],"tagCreates":[{"id":"parent","title":"Parent"},{"id":"middle","parentId":"parent","title":"Middle"},{"id":"child","parentId":"middle","title":"Child"}],"cards":{"patches":[],"creates":[{"id":"first","kind":"task","cardType":"recurrence_rule","boardId":"b","title":"Daily","status":"in_progress","isDirectory":true,"repeatEnabled":true,"repeatStart":"2020-01-01T08:00:00Z","repeatUnit":"day","repeatInterval":1},{"id":"second","kind":"task","cardType":"recurrence_rule","boardId":"a","title":"Daily","status":"in_progress","isDirectory":true,"repeatEnabled":true,"repeatStart":"2020-01-01T08:00:00Z","repeatUnit":"day","repeatInterval":1}]}}`)
	call("hide", `{"boards":[{"boardId":"a","patch":{"status":"archived"}}],"projectLifecycles":[{"projectId":"p","archivedAt":"2021-01-01T00:00:00Z"}],"cards":{"patches":[],"creates":[]}}`)
	raw := call("show", `{"projectLifecycles":[{"projectId":"p","archivedAt":null,"deletedAt":null}],"cards":{"patches":[],"creates":[]}}`)
	if !strings.Contains(raw, `"id":"first"`) || strings.Contains(raw, `"id":"second"`) {
		t.Fatal(raw)
	}
	call("trash", `{"tags":[{"tagId":"middle","patch":{"deletedAt":"2026-01-01T00:00:00Z"}}],"cards":{"patches":[],"creates":[]}}`)
	call("purge", `{"permanentDeletes":[{"type":"tag","id":"middle"}],"cards":{"patches":[],"creates":[]}}`)
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, query := range []string{
		"SELECT count(*) FROM cards WHERE id='first' AND repeat_start>'2020-01-02'",
		"SELECT count(*) FROM cards WHERE id='second' AND repeat_start LIKE '2020-01-01%'",
		"SELECT count(*) FROM tags WHERE id='child' AND parent_id='parent' AND record_version=2",
		"SELECT count(*) FROM kernel_events WHERE entity_id='child' AND command_id='restore-purge'",
	} {
		var count int
		if err = db.QueryRow(query).Scan(&count); err != nil || count != 1 {
			t.Fatal(query, count, err)
		}
	}
}

// Separate databases prevent a replay receipt on one transport from masking
// a missing write on the other. Only server-generated times and event IDs vary.
func TestBusinessWrites(t *testing.T) {
	open := func() string {
		path := filepath.Join(t.TempDir(), "workspace.sqlite")
		if !CreateLocalWorkspace(path, "abc02969-5ed5-4df6-bcc9-20d9ae9b19b4", "Test") {
			t.Fatal("create")
		}
		return path
	}
	mac, ios := open(), open()
	s := CreateService()
	assertOK(t, s.Open(ios, true))
	defer s.Close()
	r, err := workspace.OpenReadWrite(mac)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	h := server.New(server.Config{Token: "test", Workspace: r})
	var normalize func(any)
	normalize = func(value any) {
		switch v := value.(type) {
		case map[string]any:
			for _, key := range []string{"eventId", "createdAt", "updatedAt", "occurredAt"} {
				if _, ok := v[key]; ok {
					v[key] = "<generated>"
				}
			}
			for _, item := range v {
				normalize(item)
			}
		case []any:
			for _, item := range v {
				normalize(item)
			}
		}
	}
	for _, c := range []struct{ id, method, path, operation, target, payload, want string }{
		{"createProject", "POST", "/v1/projects", "projects.create", "", `"payload":{"id":"p","title":"Project"}`, "Project"},
		{"patchProject", "PATCH", "/v1/projects/p", "projects.patch", `"projectId":"p"`, `"expectedRecordVersion":1,"payload":{"title":"Updated"}`, "Updated"},
		{"createKanban", "POST", "/v1/kanbans", "kanbans.create", "", `"payload":{"id":"b","projectId":"p","title":"Board"}`, "Board"},
		{"patchKanban", "PATCH", "/v1/kanbans/b", "kanbans.patch", `"kanbanId":"b"`, `"expectedRecordVersion":1,"payload":{"title":"Renamed"}`, "Renamed"},
		{"createTag", "POST", "/v1/tags", "tags.create", "", `"payload":{"id":"tag","title":"Initial"}`, "Initial"},
		{"patchTag", "PATCH", "/v1/tags/tag", "tags.patch", `"tagId":"tag"`, `"expectedRecordVersion":1,"payload":{"title":"Edited"}`, "Edited"},
		{"createCards", "POST", "/v1/cards/batch", "cards.create", "", `"payload":[{"id":"one","boardId":"b","kind":"task","cardType":"task","title":"One","startedAt":"2026-01-01T00:00:00Z"},{"id":"two","boardId":"b","kind":"task","cardType":"task","title":"Two","startedAt":"2026-01-01T00:00:00Z"}]`, "Two"},
		{"patchCard", "PATCH", "/v1/cards/one", "cards.patch", `"cardId":"one"`, `"expectedRecordVersion":1,"payload":{"title":"Changed"}`, "Changed"},
		{"setCardReference", "POST", "/v1/cards/one/references", "references.card.set", `"cardId":"one"`, `"targetType":"card","targetId":"two","kind":"related","add":true`, "applied"},
		{"saveNoteDocument", "PUT", "/v1/notes/ys-home-v1:kanban:b/document", "notes.document.save", `"noteId":"ys-home-v1:kanban:b"`, `"expectedRevision":0,"document":{"version":1,"documentId":"ys-home-v1:kanban:b","blocks":[{"id":"paragraph","type":"paragraph","content":[{"type":"text","text":"Hello"}]}]}`, "Hello"},
		{"getNoteDocument", "GET", "/v1/notes/ys-home-v1:kanban:b/document", "notes.document.get", `"noteId":"ys-home-v1:kanban:b"`, "", "Hello"},
	} {
		t.Run(c.id, func(t *testing.T) {
			body := `{"commandId":"compare-` + c.id + `",` + c.payload + `}`
			mobile := body
			if c.target != "" {
				mobile = "{" + c.target + "," + body[1:]
			}
			if c.method == "GET" {
				mobile = "{" + c.target + "}"
				body = ""
			}
			req := httptest.NewRequest(c.method, c.path, strings.NewReader(body))
			req.Header.Set("Authorization", "Bearer test")
			req.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			h.ServeHTTP(w, req)
			decode := func(raw string) any {
				t.Helper()
				var v struct {
					OK   bool
					Data any
				}
				if json.Unmarshal([]byte(raw), &v) != nil || !v.OK || !strings.Contains(raw, c.want) {
					t.Fatal(raw)
				}
				normalize(v.Data)
				return v.Data
			}
			left, right := decode(w.Body.String()), decode(s.Call(c.operation, mobile))
			if !reflect.DeepEqual(left, right) {
				t.Fatalf("%#v vs %#v", left, right)
			}
		})
	}
	for _, path := range []string{mac, ios} {
		db, e := sql.Open("sqlite", path)
		if e != nil {
			t.Fatal(e)
		}
		var count int
		err = db.QueryRow("SELECT count(*) FROM entity_references WHERE source_id='one' AND target_id='two' AND reference_kind='related'").Scan(&count)
		db.Close()
		if err != nil || count != 1 {
			t.Fatal(count, err)
		}
	}
}
