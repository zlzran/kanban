package mobilebridge

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"yishankanban/kernel/internal/server"
	"yishankanban/kernel/internal/workspace"
)

type workflowOp struct{ ID, Method, Path, Mobile string }
type fixtureObject = map[string]any

// Every side owns a separate database, including receipts and outbox.
// Resolve IDs returned by each platform before constructing the next command.
func TestWorkflowParity(t *testing.T) {
	raw, err := os.ReadFile("../../contracts/kernel/v1/schema.json")
	if err != nil {
		t.Fatal(err)
	}
	var schema struct {
		Ops []workflowOp `json:"x-operations"`
	}
	if err = json.Unmarshal(raw, &schema); err != nil {
		t.Fatal(err)
	}
	ops := map[string]workflowOp{}
	for _, o := range schema.Ops {
		ops[o.ID] = o
	}
	reference := map[string][]any{}
	for _, side := range []string{"mac", "ios"} {
		path := filepath.Join(t.TempDir(), "w.sqlite")
		if !CreateLocalWorkspace(path, "abc02969-5ed5-4df6-bcc9-20d9ae9b19b4", "Test") {
			t.Fatal("create")
		}
		db, err := sql.Open("sqlite", path)
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		var invoke func(workflowOp, fixtureObject) string
		if side == "mac" {
			repo, e := workspace.OpenReadWrite(path)
			if e != nil {
				t.Fatal(e)
			}
			defer repo.Close()
			h := server.New(server.Config{Token: "test", Workspace: repo})
			invoke = func(o workflowOp, input fixtureObject) string {
				path := o.Path
				if o.ID == "resolveSyncConflict" {
					input["conflictId"] = input["id"]
					delete(input, "id")
				}
				for k, v := range input {
					if strings.Contains(path, "{"+k+"}") {
						path = strings.ReplaceAll(path, "{"+k+"}", fmt.Sprint(v))
						delete(input, k)
					}
				}
				if o.Method == "GET" && len(input) > 0 {
					q := url.Values{}
					for k, v := range input {
						q.Set(k, fmt.Sprint(v))
					}
					path += "?" + q.Encode()
				}
				body, _ := json.Marshal(input)
				if o.Method == "GET" {
					body = nil
				}
				req := httptest.NewRequest(o.Method, path, strings.NewReader(string(body)))
				req.Header.Set("Content-Type", "application/json")
				req.Header.Set("Authorization", "Bearer test")
				w := httptest.NewRecorder()
				h.ServeHTTP(w, req)
				return w.Body.String()
			}
		} else {
			service := CreateService()
			assertOK(t, service.Open(path, true))
			defer service.Close()
			invoke = func(o workflowOp, input fixtureObject) string {
				body, _ := json.Marshal(input)
				return service.Call(o.Mobile, string(body))
			}
		}
		seq := 0
		habit := ""
		counts := map[string]int{}
		call := func(id, body string) any {
			t.Helper()
			seq++
			var input fixtureObject
			if err := json.Unmarshal([]byte(strings.ReplaceAll(body, "$habit", habit)), &input); err != nil {
				t.Fatal(body, err)
			}
			if _, ok := input["commandId"]; ok {
				input["commandId"] = fmt.Sprintf("workflow-%03d:yc1:%013d", seq, 1800000000000+seq)
			}
			op, ok := ops[id]
			if !ok {
				t.Fatal(id)
			}
			answer := invoke(op, input)
			var env struct {
				OK   bool
				Data any
			}
			if json.Unmarshal([]byte(answer), &env) != nil || !env.OK {
				t.Fatalf("%s %s %s", side, id, answer)
			}
			return env.Data
		}
		check := func(id string, got any, want string) {
			t.Helper()
			var clean func(any) any
			clean = func(v any) any {
				switch x := v.(type) {
				case string:
					if habit != "" {
						return strings.ReplaceAll(x, habit, "$habit")
					}
				case fixtureObject:
					if id == "B049" && x["anchor"] != nil {
						if x["id"] == nil || x["id"] == "" {
							t.Fatal("missing reminder identity")
						}
						x["id"] = "generated"
					}
					for k, val := range x {
						switch k {
						case "createdAt", "updatedAt", "occurredAt", "eventId", "completedAt", "deletedAt", "archivedAt", "statusChangedAt", "startedAt":
							if val != nil {
								x[k] = "generated"
							}
						default:
							x[k] = clean(val)
						}
					}
				case []any:
					for i, a := range x {
						x[i] = clean(a)
					}
				}
				return v
			}
			got = clean(got)
			encoded, _ := json.Marshal(got)
			if !strings.Contains(string(encoded), want) {
				t.Fatalf("%s %s want %q in %s", id, side, want, encoded)
			}
			if side == "mac" {
				reference[id] = append(reference[id], got)
			} else {
				i := counts[id]
				if i >= len(reference[id]) || !reflect.DeepEqual(reference[id][i], got) {
					t.Errorf("%s mismatch: %v vs %v", id, reference[id], got)
				}
			}
			counts[id]++
		}
		row := func(query string) string {
			t.Helper()
			var value string
			if err := db.QueryRow(query).Scan(&value); err != nil {
				t.Fatal(query, err)
			}
			return value
		}
		reject := func(id, body string) {
			t.Helper()
			var input fixtureObject
			if err := json.Unmarshal([]byte(body), &input); err != nil {
				t.Fatal(err)
			}
			answer := invoke(ops[id], input)
			var env struct{ OK *bool }
			if json.Unmarshal([]byte(answer), &env) != nil || env.OK == nil || *env.OK {
				t.Fatal(id, answer)
			}
		}
		reject("mutateWorkspace", `{"commandId":"broken-inbox","payload":{"projectCreates":[{"id":"failed","title":"Fail"}],"boardCreates":[{"id":"__yishankanban_project_inbox__:wrong","projectId":"failed","title":"Inbox"}],"cards":{"creates":[],"patches":[]}}}`)
		check("B024", row("SELECT count(*) FROM projects WHERE id='failed'"), "0")
		check("B024", row("SELECT count(*) FROM sync_outbox"), "0")
		createdPair := call("mutateWorkspace", `{"commandId":"","payload":{"projectCreates":[{"id":"p","title":"Project"}],"boardCreates":[{"id":"__yishankanban_project_inbox__:p","projectId":"p","title":"Inbox","sort":-1}],"cards":{"creates":[],"patches":[]}}}`).(fixtureObject)
		check("B002", createdPair["createdProjects"], "Project")
		check("B024", createdPair["boardIds"], "__yishankanban_project_inbox__:p")
		reject("patchKanban", `{"commandId":"rename-inbox","kanbanId":"__yishankanban_project_inbox__:p","expectedRecordVersion":1,"payload":{"title":"Oops"}}`)
		check("B092", row("SELECT title||record_version FROM boards WHERE id='__yishankanban_project_inbox__:p'"), "Inbox1")
		check("B002", row("SELECT title||record_version FROM projects WHERE id='p'"), "Project1")
		claimed := call("claimSyncOperations", `{"limit":10}`).([]any)
		if len(claimed) != 2 {
			t.Fatal(claimed)
		}
		op := claimed[0].(fixtureObject)
		check("B085", op["entityId"], "p")
		check("B085", row("SELECT count(*) FROM sync_outbox WHERE coalesce_key IS NULL AND synced_at IS NULL"), "2")
		check("B085", call("ackSyncOutbox", fmt.Sprintf(`{"operationId":%q,"revision":9}`, op["operationId"])), "true")
		check("B085", row("SELECT count(*) FROM sync_outbox WHERE synced_at IS NULL"), "1")
		call("createKanban", `{"commandId":"","payload":{"id":"b","title":"Board","projectId":"p"}}`)
		if side == "mac" {
			call("mutateWorkspace", `{"commandId":"","payload":{"cards":{"creates":[{"id":"a","boardId":"b","kind":"task","cardType":"task","title":"Alpha"}],"patches":[]}}}`)
		} else {
			call("createCards", `{"commandId":"","payload":[{"id":"a","boardId":"b","kind":"task","cardType":"task","title":"Alpha"}]}`)
		}
		check("B021", row("SELECT title||board_id||record_version FROM cards WHERE id='a'"), "Alphab1")
		check("B021", row("SELECT count(*) FROM sync_outbox WHERE entity_type='card' AND entity_id='a'"), "1")
		check("B023", call("reorderCards", `{"commandId":"","payload":[{"id":"a","boardId":"b","parentId":null,"sort":12}]}`), "a")
		check("B023", row("SELECT sort FROM cards WHERE id='a'"), "12")
		check("B042", call("planTagMove", `{"categories":["priority"],"targets":["high"],"current":["low"],"tags":[{"id":"high","parentId":"priority"},{"id":"low","parentId":"priority"}],"mappings":{}}`), "high")
		check("B052", call("focusStatistics", `{"projectIds":["p"],"todayStart":"2026-10-01T00:00:00Z","weekStart":"2026-09-28T00:00:00Z","monthStart":"2026-10-01T00:00:00Z","yearStart":"2026-01-01T00:00:00Z"}`), "total")
		check("B055", call("saveFocusState", `{"commandId":"","payload":{"cardId":"b","targetType":"board","startedAt":1234,"endsAt":61234,"remainingMs":60000,"durationMs":60000,"running":true}}`), "true")
		check("B056", call("completeFocus", `{"commandId":"","payload":{"recordId":"record","targetType":"board","cardId":"b","durationMs":60000,"endsAt":61234,"completedAt":"2026-01-01T00:00:00Z"}}`), "record")
		check("B079", call("patchAppState", `{"commandId":"","key":"schedule_settings","patch":{"repeatEarlyCompletionLimit":3}}`), "true")
		check("B079", call("loadAppState", `{"key":"schedule_settings"}`), "repeatEarlyCompletionLimit")
		check("B079", call("patchAppState", `{"commandId":"","key":"page_filter_settings","patch":{"nowTodayCardIds":["one"]},"expected":{"nowTodayCardIds":null}}`), "true")
		check("B079", call("patchAppState", `{"commandId":"","key":"page_filter_settings","patch":{"nowTodayCardIds":["stale"]},"expected":{"nowTodayCardIds":null}}`), "false")
		check("B079", call("loadAppState", `{"key":"page_filter_settings"}`), "one")
		check("B079", call("patchAppState", `{"commandId":"","key":"note_block_folds:sample","patch":{"ids":["local"]}}`), "true")
		check("B079", call("loadAppState", `{"key":"note_block_folds:sample"}`), "local")
		call("createCards", `{"commandId":"","payload":[{"id":"note","kind":"note","cardType":"note","boardId":"b","title":"Notebook"}]}`)
		check("B065", call("hasActiveProjectNotes", `{"projectId":"p"}`), "true")
		check("B067", call("saveNoteDocument", `{"commandId":"","noteId":"note","expectedRevision":0,"document":{"version":1,"documentId":"note","blocks":[{"id":"x","type":"paragraph","content":[{"type":"text","text":"hello"}]}]}}`), "hello")
		call("noteHistory", `{"noteId":"note","id":"v1","action":"capture","name":"First"}`)
		check("B072", call("noteHistory", `{"noteId":"note","action":"list","limit":100}`).(fixtureObject)["items"].([]any)[0].(fixtureObject)["plainText"], "hello")
		call("saveNoteDocument", `{"commandId":"","noteId":"note","expectedRevision":1,"document":{"version":1,"documentId":"note","blocks":[{"id":"x","type":"paragraph","content":[{"type":"text","text":"newer"}]}]}}`)
		reject("saveNoteDocument", `{"commandId":"stale-restore","noteId":"note","expectedRevision":1,"restoreVersionId":"v1","document":{}}`)
		check("B073", row("SELECT content FROM cards WHERE id='note'"), "newer")
		call("saveNoteDocument", `{"commandId":"","noteId":"note","expectedRevision":2,"restoreVersionId":"v1","document":{}}`)
		check("B073", row("SELECT content FROM cards WHERE id='note'"), "hello")
		check("B073", row("SELECT revision FROM note_documents WHERE note_id='note'"), "3")
		version := row("SELECT record_version FROM cards WHERE id='note'")
		if side == "mac" {
			call("mutateWorkspace", fmt.Sprintf(`{"commandId":"","payload":{"note":{"id":"note","expectedVersion":%s,"action":"rename","title":"Updated"},"cards":{"creates":[],"patches":[]}}}`, version))
		} else {
			call("patchCard", fmt.Sprintf(`{"commandId":"","cardId":"note","expectedRecordVersion":%s,"payload":{"title":"Updated","titleAutoGenerated":false}}`, version))
		}
		check("B071", row("SELECT title||':'||record_version||':'||content FROM cards WHERE id='note'"), "Updated:")
		check("B071", row("SELECT revision FROM note_documents WHERE note_id='note'"), "3")
		if _, err = db.Exec("UPDATE workspace_items SET source_note_id='note',source_note_block_id='x',source_note_missing=0 WHERE id='a'"); err != nil {
			t.Fatal(err)
		}
		check("B070", call("noteTaskGroups", `{"boardId":"b","now":"2026-01-01T00:00:00Z"}`), `"directChildCount":1`)
		if _, err = db.Exec("UPDATE workspace_items SET source_note_id=NULL,source_note_block_id=NULL WHERE id='a'"); err != nil {
			t.Fatal(err)
		}
		check("B078", call("setCardReference", `{"commandId":"","cardId":"a","targetType":"note","targetId":"note","add":true}`), "true")
		check("B075", call("listBacklinks", `{"targetType":"note","targetId":"note"}`), "Alpha")
		check("B078", call("setCardReference", `{"commandId":"","cardId":"a","targetType":"note","targetId":"note","kind":"inline","add":false}`), "true")
		check("B078", row("SELECT reference_count FROM cards WHERE id='a'"), "0")
		call("createCards", `{"commandId":"","payload":[{"id":"nt","kind":"note","cardType":"note","boardId":"b","title":"Tasks"}]}`)
		todo := `{"commandId":"","noteId":"nt","expectedRevision":0,"reconcileTodos":true,"newTodos":{"tb":"todo-1","nested":"todo-2"},"document":{"version":1,"documentId":"nt","blocks":[{"id":"tb","type":"task_list_item","props":{"checked":false,"bindingState":"active","boundTaskId":"todo-1"},"content":[{"type":"text","text":"Title｜Body"}],"children":[{"id":"nested","type":"task_list_item","props":{"checked":false,"bindingState":"active","boundTaskId":"todo-2"},"content":[{"type":"text","text":"Child"}]}]}]}}`
		call("saveNoteDocument", todo)
		check("B069", row("SELECT title||':'||content FROM cards WHERE id='todo-1'"), "Title:Body")
		check("B069", row("SELECT parent_id FROM cards WHERE id='todo-2'"), "todo-1")
		edit := strings.NewReplacer(`"expectedRevision":0`, `"expectedRevision":1`, "Title｜Body", "New | Body", `"checked":false`, `"checked":true`).Replace(todo)
		call("saveNoteDocument", edit)
		check("B069", row("SELECT title||':'||status||':'||execution_status FROM cards WHERE id='todo-1'"), "New:done:done")
		call("patchCard", `{"commandId":"","cardId":"todo-1","expectedRecordVersion":2,"payload":{"title":"Reverse"}}`)
		check("B069", row("SELECT markdown_projection FROM note_documents WHERE note_id='nt'"), "Reverse")
		drop := `{"commandId":"","noteId":"nt","expectedRevision":3,"reconcileTodos":true,"removedBoundTasks":[{"blockId":"tb","taskId":"todo-1"},{"blockId":"nested","taskId":"todo-2"}],"document":{"version":1,"documentId":"nt","blocks":[{"id":"blank","type":"paragraph","content":[]}]}}`
		reject("saveNoteDocument", strings.Replace(drop, `"expectedRevision":3`, `"expectedRevision":2`, 1))
		check("B069", row("SELECT count(*) FROM cards WHERE id IN ('todo-1','todo-2') AND status='done'"), "2")
		call("saveNoteDocument", drop)
		check("B069", row("SELECT count(*) FROM cards WHERE id IN ('todo-1','todo-2') AND status='deleted'"), "2")

		call("createTag", `{"commandId":"","payload":{"id":"tag","title":"Tag"}}`)
		for _, step := range []struct {
			version int
			deleted string
		}{{1, `"2026-01-01T00:00:00Z"`}, {2, "null"}, {3, `"2026-01-02T00:00:00Z"`}} {
			check("B043", call("patchTag", fmt.Sprintf(`{"commandId":"","tagId":"tag","expectedRecordVersion":%d,"payload":{"deletedAt":%s}}`, step.version, step.deleted)), "deletedAt")
		}
		if side == "mac" {
			call("mutateWorkspace", `{"commandId":"","payload":{"cards":{"creates":[],"patches":[]},"permanentDeletes":[{"type":"tag","id":"tag"}]}}`)
		} else {
			call("deleteTag", `{"commandId":"","tagId":"tag","expectedRecordVersion":4}`)
		}
		check("B044", row("SELECT count(*) FROM tags WHERE id='tag'"), "0")
		created := call("createHabit", `{"commandId":"","payload":{"title":"Read","kind":"count","targetValue":10,"unit":"pages","color":"#4f9688","weekdays":[1,2,3,4,5],"startDate":"2026-10-01"}}`)
		habit = created.(fixtureObject)["habit"].(fixtureObject)["id"].(string)
		check("B059", created, "Read")
		check("B058", call("habitStatistics", `{"projectIds":[],"today":"2026-10-01","todayStart":"2026-10-01","weekStart":"2026-09-28","monthStart":"2026-10-01","yearStart":"2026-01-01"}`), `"habitCount":1`)
		check("B060", call("updateHabit", `{"commandId":"","habitId":"$habit","expectedRecordVersion":1,"payload":{"title":"More","kind":"count","targetValue":12,"unit":"pages","color":"#4f9688","weekdays":[1,2,3,4,5],"startDate":"2026-10-01"}}`), "More")
		check("B064", call("setHabitCheckin", `{"commandId":"","habitId":"$habit","date":"2026-10-05","value":12,"note":"done"}`), `"completed":true`)
		check("B061", call("setHabitLifecycle", `{"commandId":"","habitId":"$habit","expectedRecordVersion":2,"archived":false}`), "deletedAt")
		check("B062", call("restoreHabit", `{"commandId":"","habitId":"$habit","expectedRecordVersion":3}`), `"recordVersion":4`)
		check("B062", row("SELECT count(*) FROM habits WHERE deleted_at IS NULL AND archived_at IS NULL"), "1")
		call("setHabitLifecycle", `{"commandId":"","habitId":"$habit","expectedRecordVersion":4,"archived":false}`)
		if side == "mac" {
			call("mutateWorkspace", `{"commandId":"","payload":{"cards":{"creates":[],"patches":[]},"permanentDeletes":[{"type":"habit","id":"$habit"}]}}`)
		} else {
			call("deleteHabit", `{"commandId":"","habitId":"$habit","expectedRecordVersion":5}`)
		}
		check("B063", row("SELECT count(*) FROM habits"), "0")
		check("B049", call("saveCardReminders", `{"cardId":"a","commandId":"","payload":[{"anchor":"at","at":"2035-03-05T00:00:00.000Z","offsetMinutes":0}]}`), "2035")
		delay := fmt.Sprintf(`{"id":%q,"triggerAt":"2035-03-05T00:00:00.000Z","minutes":10,"occurredAt":"2035-03-04T23:00:00Z"}`, row("SELECT id FROM reminders WHERE card_id='a'"))
		check("B050", call("delayReminder", delay), "true")
		check("B050", call("delayReminder", delay), "false")
		check("B050", row("SELECT count(*) FROM reminder_activity WHERE kind='snoozed' AND card_id='a'"), "1")
		check("B050", row("SELECT trigger_at FROM reminders WHERE card_id='a'"), "2035-03-05T00:10:00.000Z")
		if side == "mac" {
			trigger := row("SELECT trigger_at FROM reminders WHERE card_id='a'")
			plan := call("planReminders", fmt.Sprintf(`{"zone":"UTC","now":"2035-03-05T00:01:00Z","triggers":[%q]}`, trigger)).(fixtureObject)
			check("B047", plan["buckets"].([]any)[0].(fixtureObject)["fire"], "2035-03-05T00:10:00.000Z")
		} else {
			items := call("planReminders", `{"zone":"UTC","now":"2035-03-05T00:01:00Z","cardIds":["a"]}`).([]any)
			if len(items) != 1 || items[0].(fixtureObject)["status"] != "pending" {
				t.Fatal(items)
			}
			check("B047", items[0].(fixtureObject)["triggerAt"], "2035-03-05T00:10:00.000Z")
		}
		check("B090", call("privacyAccess", `{"action":"setup","password":"fixture-personal-09"}`), `"unlocked":true`)
		check("B090", call("privacyAccess", `{"action":"set","projectId":"p","isPrivate":true}`), `"privateProjectIds":["p"]`)
		check("B090", call("privacyAccess", `{"action":"lock"}`), `"unlocked":false`)
		reject("privacyAccess", `{"action":"unlock","password":"bad"}`)
		reject("privacyAccess", `{"action":"set","projectId":"p","isPrivate":false}`)
		hidden := call("cardEntities", `{"cardIds":["a"]}`)
		check("B090", hidden, "[]")
		for _, query := range []struct{ op, body string }{
			{"searchWorkspace", `{"query":"Alpha","filters":{},"limit":30,"now":"2026-01-03T12:00:00Z"}`},
			{"listNowCards", `{"projectIds":["p"],"smartVisible":true,"now":"2026-12-24T01:00:00Z","limit":6}`},
			{"taskStatistics", `{"projectIds":["p"],"now":"2030-01-02T00:00:00Z","todayStart":"2030-01-02T00:00:00Z","weekStart":"2029-12-31T00:00:00Z","monthStart":"2030-01-01T00:00:00Z","yearStart":"2030-01-01T00:00:00Z"}`},
			{"focusStatistics", `{"projectIds":["p"],"todayStart":"2026-10-01T00:00:00Z","weekStart":"2026-09-28T00:00:00Z","monthStart":"2026-10-01T00:00:00Z","yearStart":"2026-01-01T00:00:00Z"}`},
		} {
			result := call(query.op, query.body)
			if strings.Contains(fmt.Sprint(result), "Alpha") {
				t.Fatal("private card escaped", query.op)
			}
			check("B090", result, "{")
		}
		check("B090", call("planReminders", `{"zone":"UTC","now":"2035-03-05T00:01:00Z","cardIds":["a"]}`), "[]")
		check("B090", call("privacyAccess", `{"action":"unlock","password":"fixture-personal-09"}`), `"unlocked":true`)
		check("B090", call("cardEntities", `{"cardIds":["a"]}`), "Alpha")
		check("B090", row("SELECT count(*) FROM sync_outbox WHERE entity_id='project_privacy_access' AND payload_json LIKE '%passwordHash%' AND payload_json NOT LIKE '%fixture-personal%'"), "1")
		check("B034", call("listNowCards", `{"projectIds":["p"],"smartVisible":true,"now":"2026-12-24T01:00:00Z","limit":6}`), "Alpha")
		skipped := call("listNowCards", `{"projectIds":["p"],"smartVisible":true,"now":"2026-12-24T01:01:00Z","limit":6,"rotate":false,"batchAction":{"kind":"skip","cardId":"a"}}`)
		check("B035", skipped, "cards")
		if fmt.Sprint(skipped.(fixtureObject)["smartIds"]) != "[]" || skipped.(fixtureObject)["hasBatchSkips"] != true {
			t.Fatal(skipped)
		}
		check("B086", call("stageSyncInbox", `{"changes":[{"changeId":"device-b-1","deviceId":"device-b","entityType":"tag","entityId":"remote","operation":"upsert","changedAt":"2026-01-02T00:00:00Z","revision":1,"baseRevision":0,"entityVersion":1,"payload":{"title":"Peer","sort":0,"createdAt":"2026-01-02T00:00:00Z","updatedAt":"2026-01-02T00:00:00Z"}}],"nextCursor":"1","hasMore":false}`), "true")
		check("B086", call("applyCoreSyncInbox", `{"limit":10}`), "remote")
		check("B086", row("SELECT title FROM tags WHERE id='remote'"), "Peer")
		call("patchTag", fmt.Sprintf(`{"commandId":"","tagId":"remote","expectedRecordVersion":%s,"payload":{"title":"Local"}}`, row("SELECT record_version FROM tags WHERE id='remote'")))
		call("stageSyncInbox", `{"changes":[{"changeId":"stale","deviceId":"device-c","entityType":"tag","entityId":"remote","operation":"patch","changedAt":"2026-01-03T00:00:00Z","revision":2,"baseRevision":0,"entityVersion":2,"payload":{"title":"Incoming"}}],"nextCursor":"2","hasMore":false}`)
		call("applyCoreSyncInbox", `{"limit":10}`)
		conflict := row("SELECT id FROM sync_conflicts WHERE change_id='stale' AND resolved_at IS NULL")
		check("B081", row("SELECT title FROM tags WHERE id='remote'"), "Local")
		call("resolveSyncConflict", fmt.Sprintf(`{"id":%q,"resolution":"use_remote"}`, conflict))
		check("B081", row("SELECT title FROM tags WHERE id='remote'"), "Incoming")
		check("B081", row("SELECT count(*) FROM sync_conflicts WHERE resolved_at IS NULL"), "0")
		call("createCards", `{"commandId":"","payload":[{"id":"r","kind":"task","cardType":"recurrence_rule","boardId":"b","title":"Repeat","status":"in_progress","isDirectory":true,"repeatEnabled":true,"repeatStart":"2030-01-01T08:00:00Z","repeatUnit":"day","repeatInterval":1}]}`)
		check("B045", call("listDueRecurrence", `{"at":"2030-01-01T08:00:00Z","after":"","limit":8}`), `"id":"r"`)
		check("B045", call("expandRecurrence", `{"commandId":"","cardId":"r","at":"2030-01-01T08:00:00Z","expectedRecordVersion":1,"maxChanges":32}`), "occ_r")
		check("B019", call("cardHierarchyStatistics", `{"cardIds":["r"],"now":"2030-01-02T00:00:00Z"}`), `"descendantCount":2`)
		check("B020", call("kanbanStatistics", `{"boardIds":["b"]}`), `"noteCardCount":2`)
		check("B051", call("taskStatistics", `{"projectIds":["p"],"now":"2030-01-02T00:00:00Z","todayStart":"2030-01-02T00:00:00Z","weekStart":"2029-12-31T00:00:00Z","monthStart":"2030-01-01T00:00:00Z","yearStart":"2030-01-01T00:00:00Z"}`), "todayCompletedCards")
		// Exercise the same grouped and backlog requests on desktop and mobile.
		for _, dimension := range []string{"project", "tag"} {
			report := call("taskStatistics", fmt.Sprintf(`{"projectIds":["p"],"lockedProjectIds":["private"],"now":"2030-01-02T00:00:00","todayStart":"2030-01-02T00:00:00Z","weekStart":"2029-12-31T00:00:00Z","monthStart":"2030-01-01T00:00:00Z","yearStart":"2030-01-01T00:00:00Z","trend":{"dimension":%q,"taskScope":"recurring","bounds":["2000-01-01T00:00:00.000Z","2099-01-01T00:00:00.000Z"]}}`, dimension)).(fixtureObject)
			check("B051", report["trend"], "groups")
		}
		check("B051", call("taskStatistics", `{"projectIds":["p"],"now":"2030-01-02T00:00:00","todayStart":"2030-01-02T00:00:00Z","weekStart":"2029-12-31T00:00:00Z","monthStart":"2030-01-01T00:00:00Z","yearStart":"2030-01-01T00:00:00Z","trend":{"metric":"backlog","bounds":[]}}`).(fixtureObject)["trend"].(fixtureObject)["backlog"].(fixtureObject)["counts"], "waiting")

		check("B045", row("SELECT count(*) FROM cards WHERE generated_by_rule_id='r'"), "2")
		slot := row("SELECT trigger_at FROM cards WHERE generated_by_rule_id='r' AND status='in_progress' ORDER BY trigger_at DESC LIMIT 1")
		if side == "mac" {
			call("mutateWorkspace", fmt.Sprintf(`{"commandId":"","payload":{"cards":{"creates":[],"patches":[],"completeOccurrence":{"ruleId":"r","expectedVersion":%s,"triggerAt":%q}}}}`, row("SELECT record_version FROM cards WHERE id='r'"), slot))
		} else {
			instance := row("SELECT id FROM cards WHERE generated_by_rule_id='r' AND status='in_progress' ORDER BY trigger_at DESC LIMIT 1")
			call("patchCard", fmt.Sprintf(`{"commandId":"","cardId":%q,"expectedRecordVersion":1,"payload":{"status":"done","executionStatus":"done","lifecycleStatus":"normal","statusChangedAt":"2026-01-01T00:00:00.000Z"}}`, instance))
		}
		check("B046", row("SELECT trigger_at||':'||record_version||':'||execution_status FROM cards WHERE generated_by_rule_id='r' AND status='done'"), slot+":2:done")
		for _, version := range []int{2, 4} {
			payload := `{"status":"deleted","executionStatus":"in_progress","lifecycleStatus":"deleted","statusBeforeDelete":"in_progress","statusChangedAt":"2026-01-01T00:00:00Z"}`
			if side == "mac" {
				call("mutateWorkspace", fmt.Sprintf(`{"commandId":"","payload":{"cards":{"patches":[{"cardId":"a","expectedVersion":%d,"patch":%s}],"creates":[]}}}`, version, payload))
			} else {
				call("patchCard", fmt.Sprintf(`{"commandId":"","cardId":"a","expectedRecordVersion":%d,"payload":%s}`, version, payload))
			}
			check("B025", row("SELECT status||':'||lifecycle_status||':'||record_version FROM cards WHERE id='a'"), "deleted:deleted")
			if version == 2 {
				check("B026", call("restoreCard", `{"cardId":"a","commandId":"","expectedRecordVersion":3}`), "applied")
				check("B026", row("SELECT status||':'||lifecycle_status FROM cards WHERE id='a'"), "in_progress:normal")
			}
		}
		if side == "mac" {
			call("mutateWorkspace", `{"commandId":"","payload":{"cards":{"creates":[],"patches":[]},"permanentDeletes":[{"type":"card","id":"a"}]}}`)
		} else {
			call("deleteCard", `{"cardId":"a","commandId":"","expectedRecordVersion":5}`)
		}
		check("B027", row("SELECT count(*) FROM cards WHERE id='a'"), "0")
		for i, status := range []string{"archived", "active", "archived"} {
			check("B010", call("patchKanban", fmt.Sprintf(`{"commandId":"","kanbanId":"b","expectedRecordVersion":%d,"payload":{"status":"%s"}}`, i+2, status)), status)
		}
		if side == "mac" {
			call("mutateWorkspace", `{"commandId":"","payload":{"cards":{"creates":[],"patches":[]},"permanentDeletes":[{"type":"board","id":"b"}]}}`)
		} else {
			call("deleteKanban", `{"commandId":"","kanbanId":"b","expectedRecordVersion":5}`)
		}
		check("B011", row("SELECT count(*) FROM boards WHERE id='b'"), "0")
		for i, date := range []string{`"2026-01-01T00:00:00Z"`, "null", `"2026-01-02T00:00:00Z"`} {
			check("B004", call("patchProject", fmt.Sprintf(`{"commandId":"","projectId":"p","expectedRecordVersion":%d,"payload":{"archivedAt":%s,"deletedAt":null}}`, i+1, date)), "archivedAt")
		}
		if side == "mac" {
			call("mutateWorkspace", `{"commandId":"","payload":{"cards":{"creates":[],"patches":[]},"permanentDeletes":[{"type":"project","id":"p"}]}}`)
		} else {
			call("deleteProject", `{"commandId":"","projectId":"p","expectedRecordVersion":4}`)
		}
		check("B005", row("SELECT count(*) FROM projects WHERE id='p'"), "0")

		for _, tc := range []struct {
			name, data string
			ok         bool
		}{
			{"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad.png", "abc", true},
			{"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad.png", "corrupt", false},
			{"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad.exe", "abc", false},
		} {
			valid := false
			if side == "mac" {
				req := httptest.NewRequest("POST", "/v1/sync/image?name="+tc.name, strings.NewReader(tc.data))
				req.Header.Set("Authorization", "Bearer test")
				req.Header.Set("Content-Type", "application/octet-stream")
				w := httptest.NewRecorder()
				server.New(server.Config{Token: "test"}).ServeHTTP(w, req)
				var env struct{ OK, Data bool }
				if json.Unmarshal(w.Body.Bytes(), &env) != nil || !env.OK {
					t.Fatal(w.Body.String())
				}
				valid = env.Data
			} else {
				valid = ValidateSyncImage(tc.name, []byte(tc.data))
			}
			check("B087", valid, fmt.Sprint(tc.ok))
		}
		call("createCards", `{"commandId":"","payload":[{"id":"in","boardId":"__yishankanban_inbox__","kind":"task","cardType":"task","title":"Unassigned"}]}`)
		inbox := call("listRootCards", `{"kanbanId":"__yishankanban_inbox__","limit":30,"statuses":["in_progress","staged"],"cardTypes":["task"],"now":"2026-01-01T00:00:00Z"}`)
		check("B091", inbox, "Unassigned")
		if strings.Contains(fmt.Sprint(inbox), "Alpha") {
			t.Fatal("project leaked into system inbox")
		}
		// Mac credits a confirmed duration. iOS derives the same duration when the timer ends.
		if side == "mac" {
			call("recordFocus", `{"commandId":"","payload":{"id":"global-session","targetType":"global","targetId":"__global_focus__","completedAt":"2026-01-01T00:00:00Z","minutes":1,"pomodoros":1}}`)
		} else {
			call("saveFocusState", `{"commandId":"","payload":{"cardId":"__global_focus__","targetType":"global","startedAt":1234,"endsAt":61234,"remainingMs":60000,"durationMs":60000,"running":true}}`)
			call("completeFocus", `{"commandId":"","payload":{"recordId":"global-session","targetType":"global","cardId":"__global_focus__","durationMs":60000,"endsAt":61234,"completedAt":"2026-01-01T00:00:00Z"}}`)
		}
		check("B054", row("SELECT count(*) FROM focus_records WHERE id='global-session' AND minutes=1 AND pomodoros=1 AND target_type='global'"), "1")
		check("B054", row("SELECT count(*) FROM sync_outbox WHERE entity_type='focus_record' AND entity_id='global-session'"), "1")
		call("mutateWorkspace", `{"commandId":"","payload":{"freeEdition":true,"projectCreates":[{"id":"q1","title":"A","archivedAt":"2026-01-01T00:00:00Z"},{"id":"q2","title":"B"},{"id":"q3","title":"C"},{"id":"deleted","title":"D","deletedAt":"2026-01-01T00:00:00Z"}],"cards":{"creates":[],"patches":[]}}}`)
		reject("mutateWorkspace", `{"commandId":"reject-quota","payload":{"freeEdition":true,"projectCreates":[{"id":"q4","title":"D"}],"cards":{"creates":[],"patches":[]}}}`)
		reject("patchProject", `{"commandId":"reject-restore","freeEdition":true,"projectId":"deleted","expectedRecordVersion":1,"payload":{"deletedAt":null}}`)
		check("B006", row("SELECT count(*) FROM projects WHERE deleted_at IS NULL"), "3")
		check("B006", row("SELECT count(*) FROM sync_outbox WHERE entity_id='q4'"), "0")
		call("createProject", `{"commandId":"","payload":{"id":"q4","title":"D"}}`)
		call("patchProject", `{"commandId":"","freeEdition":true,"projectId":"q4","expectedRecordVersion":1,"payload":{"title":"Existing"}}`)
		check("B006", row("SELECT title FROM projects WHERE id='q4'"), "Existing")
		name := strings.Repeat("a", 64) + ".png"
		call("createCards", fmt.Sprintf(`{"commandId":"","payload":[{"id":"image","boardId":"__yishankanban_inbox__","kind":"task","cardType":"task","title":"Image","content":"yishankanban-attachment://image/%s"}]}`, name))
		identity := call("syncIdentity", `{}`).(fixtureObject)["workspaceId"].(string)
		var files []string
		if side == "mac" {
			files, err = workspace.InspectBootstrapImages(path, identity)
		} else {
			var encoded string
			encoded, err = BootstrapImageNames(path, identity)
			if err == nil {
				err = json.Unmarshal([]byte(encoded), &files)
			}
		}
		if err != nil || len(files) != 1 {
			t.Fatal(files, err)
		}
		check("B088", files, name)
		if _, err := BootstrapImageNames(path, "wrong"); err == nil {
			t.Fatal("accepted foreign workspace")
		}
		check("B083", identity, "abc02969")
		for page := 0; page < 30; page++ {
			if call("seedSyncBaseline", `{"limit":500}`) == false {
				break
			}
		}
		check("B083", row("SELECT count(*) FROM metadata WHERE key='sync_baseline_complete'"), "1")
		check("B083", call("seedSyncBaseline", `{"limit":500}`), "false")
		check("B053", call("focusStatistics", `{"globalOnly":true}`), "global-session")
		for n := 0; n < 2; n++ {
			check("B053", call("assignFocus", `{"commandId":"","recordId":"global-session","targetType":"project","targetId":"q4"}`), "q4")
		}
		check("B053", row("SELECT count(*) FROM projects WHERE id='q4' AND focus_minutes=1"), "1")
		reject("assignFocus", `{"commandId":"reassign","recordId":"global-session","targetType":"project","targetId":"q3"}`)
		publication := fixtureObject{"deviceId": "this-device", "checkpointId": "new-checkpoint", "through": fixtureObject{}, "chunkCount": 0, "entityCount": 0, "createdAt": "2026-01-01T00:00:00Z"}
		query := fixtureObject{"workspaceId": identity, "phase": "project", "lastId": "", "limit": 2, "publication": publication}
		page := func() fixtureObject {
			body, _ := json.Marshal(query)
			return call("syncCheckpointPage", string(body)).(fixtureObject)
		}
		check("B084", page()["deferred"], "true")
		if _, err = db.Exec("UPDATE sync_outbox SET synced_at='ok';UPDATE sync_conflicts SET resolved_at='ok';UPDATE sync_inbox SET applied_at='ok'"); err != nil {
			t.Fatal(err)
		}
		publication["through"] = fixtureObject{"missing": 9}
		if _, err = db.Exec("INSERT OR REPLACE INTO metadata(key,value) VALUES('sync_pull_cursor','{}')"); err != nil {
			t.Fatal(err)
		}
		check("B084", page()["deferred"], "true")
		publication["through"] = fixtureObject{}
		chunks, total := 0, 0
		for step := 0; step < 200; step++ {
			p := page()
			objects, ok := p["objects"].(fixtureObject)
			if !ok {
				t.Fatal(p)
			}
			if chunk, ok := objects["chunk"].(string); ok {
				if page()["objects"].(fixtureObject)["chunk"] != chunk {
					t.Fatal("retry differed")
				}
				var payload fixtureObject
				if json.Unmarshal([]byte(chunk), &payload) != nil || payload["index"] != float64(chunks) || payload["workspaceId"] != identity {
					t.Fatal(chunk)
				}
				total += len(payload["entities"].([]any))
				chunks++
				publication["entityCount"], publication["chunkCount"] = total, chunks
			}
			next, ok := p["nextCursor"].(fixtureObject)
			if !ok {
				var manifest, latest fixtureObject
				if json.Unmarshal([]byte(objects["manifest"].(string)), &manifest) != nil || json.Unmarshal([]byte(objects["latest"].(string)), &latest) != nil || chunks < 2 || manifest["chunkCount"] != float64(chunks) || manifest["entityCount"] != float64(total) {
					t.Fatal(objects)
				}
				check("B084", manifest, "new-checkpoint")
				check("B084", latest, "new-checkpoint/manifest.json")
				break
			}
			if step == 199 {
				t.Fatal("cursor never ended")
			}
			query["phase"], query["lastId"] = next["phase"], next["lastId"]
		}
		copyPath := filepath.Join(t.TempDir(), "published.sqlite")
		if err = ExportCheckpoint(path, identity, copyPath); err != nil {
			t.Fatal(err)
		}
		if err = ExportCheckpoint(path, identity, copyPath); err == nil {
			t.Fatal("overwrote checkpoint")
		}
		if side == "mac" {
			catalog := call("workspaceCatalog", `{}`).(fixtureObject)
			for _, item := range catalog["projects"].([]any) {
				p := item.(fixtureObject)
				if p["deletedAt"] == nil && p["archivedAt"] == nil {
					check("B001", p, "title")
				}
			}
			for _, item := range catalog["tags"].([]any) {
				tag := item.(fixtureObject)
				if tag["deletedAt"] == nil {
					check("B039", tag, "Incoming")
				}
			}
		} else {
			for _, item := range call("listProjects", `{"limit":30}`).(fixtureObject)["items"].([]any) {
				check("B001", item, "title")
			}
			for _, item := range call("listTags", `{}`).([]any) {
				check("B039", item, "Incoming")
			}
		}
		call("createKanban", `{"commandId":"","payload":{"id":"bulk","title":"Unlimited","projectId":"q2"}}`)
		for _, kind := range []string{"task", "note"} {
			for i := 0; i < 101; i++ {
				call("mutateWorkspace", fmt.Sprintf(`{"commandId":"","payload":{"freeEdition":true,"cards":{"creates":[{"id":"bulk-%[1]s-%[2]d","kind":"%[1]s","cardType":"%[1]s","boardId":"bulk","title":"Item"}],"patches":[]}}}`, kind, i))
			}
			check("B006", row("SELECT count(*) FROM cards WHERE board_id='bulk' AND card_type='"+kind+"'"), "101")
		}
		if side == "ios" {
			for id, values := range reference {
				if counts[id] != len(values) {
					t.Error(id, "missing checks")
				} else {
					t.Logf("verified %s", id)
				}
			}
		}
	}
}
