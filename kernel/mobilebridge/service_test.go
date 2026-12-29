package mobilebridge

import (
	"database/sql"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"

	_ "modernc.org/sqlite"
)

func TestMobileAtomicTaskBatchReplay(t *testing.T) {
	path := filepath.Join(t.TempDir(), "mixed.sqlite")
	if !CreateLocalWorkspace(path, "abc02969-5ed5-4df6-bcc9-20d9ae9b19b4", "Shared") {
		t.Fatal("create")
	}
	service := CreateService()
	assertOK(t, service.Open(path, true))
	defer service.Close()
	assertOK(t, service.Call("cards.create", `{"commandId":"create-first","payload":[{"id":"first","kind":"task","cardType":"task","boardId":"__yishankanban_inbox__","title":"Before"}]}`))
	command := `{"commandId":"mobile-mixed-001","payload":{"patches":[{"cardId":"first","expectedVersion":1,"patch":{"title":"After"}}],"creates":[{"id":"next","kind":"task","cardType":"task","boardId":"__yishankanban_inbox__","title":"Next"}],"positions":[{"id":"first","parentId":null,"boardId":"__yishankanban_inbox__","sort":17}],"positionVersions":{"first":1}}}`
	result := service.Call("cards.mutate", command)
	assertOK(t, result)
	if service.Call("cards.mutate", command) != result {
		t.Fatal("replay changed result")
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var n int
	if err = db.QueryRow("SELECT COUNT(*) FROM cards WHERE (id='first' AND title='After' AND sort=17) OR id='next'").Scan(&n); err != nil || n != 2 {
		t.Fatalf("batch not persisted %d %v", n, err)
	}
	add := `{"commandId":"reference-add","cardId":"first","targetType":"card","targetId":"next","add":true}`
	assertOK(t, service.Call("references.card.set", add))
	assertOK(t, service.Call("references.card.set", `{"commandId":"reference-delete","cardId":"first","targetType":"card","targetId":"next","add":false}`))
	assertOK(t, service.Call("references.card.set", add))
	if err = db.QueryRow("SELECT reference_count FROM cards WHERE id='first'").Scan(&n); err != nil || n != 0 {
		t.Fatalf("reference replay %d %v", n, err)
	}
}

func TestSharedFocusStatisticsAndDueRules(t *testing.T) {
	path := filepath.Join(t.TempDir(), "kernel.sqlite")
	if !CreateLocalWorkspace(path, "abc02969-5ed5-4df6-bcc9-20d9ae9b19b4", "Shared") {
		t.Fatal("failed to create mobile workspace")
	}
	service := CreateService()
	assertOK(t, service.Open(path, true))
	defer service.Close()
	assertOK(t, service.Call("recurrence.due", `{"at":"2026-01-02T00:00:00Z"}`))
	assertOK(t, service.Call("statistics.tasks", `{"projectIds":[],"now":"2026-01-02T00:00:00Z","todayStart":"2026-01-02T00:00:00Z","weekStart":"2025-12-26T00:00:00Z","monthStart":"2025-12-02T00:00:00Z","yearStart":"2025-01-02T00:00:00Z"}`))
	command := `{"commandId":"mobile-focus-001","payload":{"id":"shared-credit","targetType":"global","targetId":"__global_focus__","completedAt":"2026-01-02T00:00:00Z","minutes":5,"pomodoros":0.25}}`
	assertOK(t, service.Call("focus.record", command))
	assertOK(t, service.Call("focus.record", command))
	raw := service.Call("statistics.focus", `{"globalOnly":true}`)
	assertOK(t, raw)
	var result struct {
		Data struct{ TotalMinutes, TotalPomodoros float64 }
	}
	if json.Unmarshal([]byte(raw), &result) != nil || result.Data.TotalMinutes != 5 || result.Data.TotalPomodoros != 0.25 {
		t.Fatal(raw)
	}
}

func TestEmbeddedServiceLifecycleAndProjectRead(t *testing.T) {
	service := CreateService()
	assertOK(t, service.Call("health", `{}`))
	filename := filepath.Join(t.TempDir(), "mobile.sqlite")
	database, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = database.Exec(`
		CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
		CREATE TABLE projects(id TEXT PRIMARY KEY,title TEXT NOT NULL,title_auto_generated INTEGER NOT NULL,color TEXT NOT NULL,
			sort INTEGER NOT NULL,focus_minutes REAL NOT NULL,pomodoro_count REAL NOT NULL,record_version INTEGER NOT NULL,
			sync_revision INTEGER NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,deleted_at TEXT,archived_at TEXT);
		CREATE TABLE boards(id TEXT PRIMARY KEY);
		CREATE TABLE cards(id TEXT PRIMARY KEY);
		CREATE TABLE board_card_metrics(board_id TEXT PRIMARY KEY);
		INSERT INTO projects VALUES('project-ios','iOS',0,'#000',0,0,0,1,0,'2026-01-01','2026-01-01',NULL,NULL);
	`)
	if err != nil {
		t.Fatal(err)
	}
	_ = database.Close()
	assertOK(t, service.Open(filename, false))
	read := service.NewPageRead()
	read.Cancel()
	if result := read.Run("projects.list", "{}"); !strings.Contains(result, `"ok":false`) {
		t.Fatal("cancelled snapshot accepted")
	}
	if result := service.NewPageRead().Run("cards.patch", "{}"); !strings.Contains(result, "invalid_request") {
		t.Fatal("page cancellation path accepted a mutation")
	}
	read.Cancel()
	assertOK(t, service.NewPageRead().Run("projects.list", `{"limit":10}`))
	var response struct {
		OK   bool `json:"ok"`
		Data struct {
			Items []struct {
				ID string `json:"id"`
			} `json:"items"`
		} `json:"data"`
	}
	if err := json.Unmarshal([]byte(service.Call("projects.list", `{"cursor":null,"limit":20}`)), &response); err != nil {
		t.Fatal(err)
	}
	if !response.OK || len(response.Data.Items) != 1 || response.Data.Items[0].ID != "project-ios" {
		t.Fatalf("unexpected mobile response: %#v", response)
	}
	assertOK(t, service.Close())
}

func TestEmbeddedServiceReadsSharedAppState(t *testing.T) {
	service := CreateService()
	filename := filepath.Join(t.TempDir(), "mobile-app-state.sqlite")
	database, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = database.Exec(`
		CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
		CREATE TABLE projects(id TEXT PRIMARY KEY);
		CREATE TABLE boards(id TEXT PRIMARY KEY);
		CREATE TABLE cards(id TEXT PRIMARY KEY);
		CREATE TABLE board_card_metrics(board_id TEXT PRIMARY KEY);
		CREATE TABLE app_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT NOT NULL,
			record_version INTEGER NOT NULL DEFAULT 1,sync_revision INTEGER NOT NULL DEFAULT 0);
		INSERT INTO app_state VALUES('schedule_settings','{"defaultStartTime":"09:15"}',
			'2026-10-11T00:00:00Z',1,0);
	`)
	if err != nil {
		t.Fatal(err)
	}
	_ = database.Close()
	assertOK(t, service.Open(filename, false))
	var response struct {
		OK   bool `json:"ok"`
		Data struct {
			DefaultStartTime string `json:"defaultStartTime"`
		} `json:"data"`
	}
	value := service.Call("app-state.get", `{"key":"schedule_settings"}`)
	if err = json.Unmarshal([]byte(value), &response); err != nil {
		t.Fatal(err)
	}
	if !response.OK || response.Data.DefaultStartTime != "09:15" {
		t.Fatalf("unexpected app-state response: %s", value)
	}
	assertOK(t, service.Close())
}

func TestEmbeddedServiceAcceptsHabitListRequest(t *testing.T) {
	service := CreateService()
	filename := filepath.Join(t.TempDir(), "mobile-habits.sqlite")
	database, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = database.Exec(`
		CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
		CREATE TABLE projects(id TEXT PRIMARY KEY,title TEXT NOT NULL,title_auto_generated INTEGER NOT NULL,color TEXT NOT NULL,
			sort INTEGER NOT NULL,focus_minutes REAL NOT NULL,pomodoro_count REAL NOT NULL,record_version INTEGER NOT NULL,
			sync_revision INTEGER NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,deleted_at TEXT,archived_at TEXT);
		CREATE TABLE boards(id TEXT PRIMARY KEY);
		CREATE TABLE cards(id TEXT PRIMARY KEY);
		CREATE TABLE board_card_metrics(board_id TEXT PRIMARY KEY);
		CREATE TABLE habits(id TEXT PRIMARY KEY,title TEXT NOT NULL,kind TEXT NOT NULL DEFAULT 'boolean',
			target_value REAL NOT NULL DEFAULT 1,unit TEXT NOT NULL DEFAULT '',color TEXT NOT NULL DEFAULT '#4f9688',
			weekdays_json TEXT NOT NULL DEFAULT '[0,1,2,3,4,5,6]',month_days_json TEXT NOT NULL DEFAULT '[]',
			start_date TEXT NOT NULL,end_date TEXT,project_id TEXT,archived_at TEXT,deleted_at TEXT,
			record_version INTEGER NOT NULL DEFAULT 1,sync_revision INTEGER NOT NULL DEFAULT 0,
			last_modified_device_id TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
		CREATE TABLE habit_checkins(habit_id TEXT NOT NULL,date TEXT NOT NULL,value REAL NOT NULL DEFAULT 0,
			completed INTEGER NOT NULL DEFAULT 0,note TEXT NOT NULL DEFAULT '',completed_at TEXT,
			record_version INTEGER NOT NULL DEFAULT 1,sync_revision INTEGER NOT NULL DEFAULT 0,
			last_modified_device_id TEXT,updated_at TEXT NOT NULL,PRIMARY KEY(habit_id,date));
	`)
	if err != nil {
		t.Fatal(err)
	}
	_ = database.Close()
	assertOK(t, service.Open(filename, true))
	var response struct {
		OK    bool `json:"ok"`
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	value := service.Call("habits.list", `{"start":"2026-09-08","end":"2026-10-09"}`)
	if err = json.Unmarshal([]byte(value), &response); err != nil || response.Error.Code == "invalid_request" {
		t.Fatalf("habit list request was rejected: %s (%v)", value, err)
	}
	assertOK(t, service.Close())
}

func TestEmbeddedServiceAcceptsSystemInboxRequest(t *testing.T) {
	service := CreateService()
	filename := filepath.Join(t.TempDir(), "mobile-inbox.sqlite")
	database, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = database.Exec(`
		CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
		CREATE TABLE projects(id TEXT PRIMARY KEY);
		CREATE TABLE boards(id TEXT PRIMARY KEY);
		CREATE TABLE cards(id TEXT PRIMARY KEY);
		CREATE TABLE board_card_metrics(board_id TEXT PRIMARY KEY);
	`)
	if err != nil {
		t.Fatal(err)
	}
	_ = database.Close()
	assertOK(t, service.Open(filename, false))
	var response struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	value := service.Call("inbox.cards.list", `{"cursor":null,"limit":40,"statuses":["waiting","staged","in_progress","done","abandoned"],"cardTypes":["task","directory","recurrence_rule","note"],"now":"2026-10-08T12:00:00Z"}`)
	if err = json.Unmarshal([]byte(value), &response); err != nil || response.Error.Code == "invalid_request" {
		t.Fatalf("system inbox request was rejected: %s (%v)", value, err)
	}
	assertOK(t, service.Close())
}

func TestEmbeddedServicePersistsFocusState(t *testing.T) {
	service := CreateService()
	filename := filepath.Join(t.TempDir(), "mobile-focus.sqlite")
	if !CreateLocalWorkspace(filename, "abc02969-5ed5-4df6-bcc9-20d9ae9b19b4", "Focus") {
		t.Fatal("create focus workspace")
	}
	assertOK(t, service.Open(filename, true))
	assertOK(t, service.Call("focus.state.save", `{"commandId":"focus-save-1","payload":{"cardId":"card-1","targetType":"card","startedAt":1000,"endsAt":1501000,"remainingMs":1500000,"durationMs":1500000,"running":true}}`))

	var response struct {
		OK   bool `json:"ok"`
		Data struct {
			CardID  string `json:"cardId"`
			Running bool   `json:"running"`
		} `json:"data"`
	}
	value := service.Call("focus.state.get", `{}`)
	if err := json.Unmarshal([]byte(value), &response); err != nil || !response.OK || response.Data.CardID != "card-1" || !response.Data.Running {
		t.Fatalf("unexpected focus state response: %s (%v)", value, err)
	}
	assertOK(t, service.Close())
}

func TestEmbeddedServiceSavesCardReminders(t *testing.T) {
	service := CreateService()
	filename := filepath.Join(t.TempDir(), "mobile-reminders.sqlite")
	database, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = database.Exec(`
		CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
		CREATE TABLE projects(id TEXT PRIMARY KEY,deleted_at TEXT,archived_at TEXT);
		CREATE TABLE boards(id TEXT PRIMARY KEY,project_id TEXT,status TEXT,deleted_at TEXT);
		CREATE TABLE cards(id TEXT PRIMARY KEY,board_id TEXT,parent_id TEXT,title TEXT,card_type TEXT,
			execution_status TEXT,lifecycle_status TEXT,status TEXT,deleted_at TEXT,generated_by_rule_id TEXT,
			trigger_at TEXT,available_at TEXT,due_at TEXT);
		CREATE TABLE board_card_metrics(board_id TEXT PRIMARY KEY);
		INSERT INTO projects VALUES('project-reminder',NULL,NULL);
		INSERT INTO boards VALUES('board-reminder','project-reminder','active',NULL);
		INSERT INTO cards VALUES('card-reminder','board-reminder',NULL,'Review','task','in_progress','normal','in_progress',NULL,NULL,NULL,
			'2099-01-01T08:00:00Z','2099-01-01T09:00:00Z');
	`)
	if err != nil {
		t.Fatal(err)
	}
	_ = database.Close()
	assertOK(t, service.Open(filename, true))
	assertOK(t, service.Call("reminders.card.save", `{"cardId":"card-reminder","payload":[{"anchor":"start","offsetMinutes":10},{"anchor":"due","offsetMinutes":0}]}`))

	var response struct {
		OK   bool `json:"ok"`
		Data []struct {
			Anchor        string `json:"anchor"`
			OffsetMinutes int64  `json:"offsetMinutes"`
		} `json:"data"`
	}
	value := service.Call("reminders.card.get", `{"cardId":"card-reminder"}`)
	if err = json.Unmarshal([]byte(value), &response); err != nil || !response.OK || len(response.Data) != 2 {
		t.Fatalf("unexpected reminder settings response: %s (%v)", value, err)
	}
	var pending struct {
		OK   bool `json:"ok"`
		Data []struct {
			CardID string `json:"cardId"`
			Title  string `json:"title"`
		} `json:"data"`
	}
	value = service.Call("reminders.pending.list", `{"limit":64}`)
	if err = json.Unmarshal([]byte(value), &pending); err != nil || !pending.OK || len(pending.Data) != 2 ||
		pending.Data[0].CardID != "card-reminder" || pending.Data[0].Title != "Review" {
		t.Fatalf("unexpected pending reminder response: %s (%v)", value, err)
	}
	assertOK(t, service.Call("reminders.activity.record", `{"reminderId":"native-reminder-1","cardId":"card-reminder","title":"Review","anchor":"due","scheduledAt":"2099-01-01T09:00:00Z","occurredAt":"2099-01-01T09:00:01Z","kind":"delivered"}`))
	var activity struct {
		OK   bool `json:"ok"`
		Data struct {
			UnreadCount int64 `json:"unreadCount"`
			Items       []struct {
				CardID string  `json:"cardId"`
				ReadAt *string `json:"readAt"`
			} `json:"items"`
		} `json:"data"`
	}
	value = service.Call("reminders.activity.list", `{"limit":20}`)
	if err = json.Unmarshal([]byte(value), &activity); err != nil || !activity.OK || activity.Data.UnreadCount != 1 ||
		len(activity.Data.Items) != 1 || activity.Data.Items[0].CardID != "card-reminder" {
		t.Fatalf("unexpected reminder activity response: %s (%v)", value, err)
	}
	assertOK(t, service.Call("reminders.activity.read", `{}`))
	value = service.Call("reminders.activity.list", `{"limit":20}`)
	if err = json.Unmarshal([]byte(value), &activity); err != nil || activity.Data.UnreadCount != 0 || activity.Data.Items[0].ReadAt == nil {
		t.Fatalf("reminder activity was not marked read: %s (%v)", value, err)
	}
	assertOK(t, service.Call("reminders.activity.clear", `{}`))
	value = service.Call("reminders.activity.list", `{"limit":20}`)
	if err = json.Unmarshal([]byte(value), &activity); err != nil || len(activity.Data.Items) != 0 {
		t.Fatalf("reminder activity was not cleared: %s (%v)", value, err)
	}
	assertOK(t, service.Close())
}

func assertOK(t *testing.T, value string) {
	t.Helper()
	var response struct {
		OK bool `json:"ok"`
	}
	if err := json.Unmarshal([]byte(value), &response); err != nil || !response.OK {
		t.Fatalf("unexpected response %s: %v", value, err)
	}
}

func TestSharedRuleBridgeAndConcurrentFocusAssignment(t *testing.T) {
	path := filepath.Join(t.TempDir(), "shared-rules.sqlite")
	if !CreateLocalWorkspace(path, "abc02969-5ed5-4df6-bcc9-20d9ae9b19b4", "Shared") {
		t.Fatal("create")
	}
	a, b := CreateService(), CreateService()
	assertOK(t, a.Open(path, true))
	defer a.Close()
	assertOK(t, b.Open(path, true))
	defer b.Close()
	assertOK(t, a.Call("tags.move.plan", `{"categories":["dim"],"targets":["tag"],"current":[],"tags":[{"id":"tag","parentId":"dim"}],"mappings":{"tag":"done"}}`))
	assertOK(t, a.Call("reminders.plan", `{"zone":"Asia/Shanghai","now":"2026-01-01T12:00:00Z","triggers":["2026-01-01T13:00:00Z"]}`))
	assertOK(t, a.Call("cards.create", `{"commandId":"create-targets","payload":[{"id":"first","kind":"task","cardType":"task","boardId":"__yishankanban_inbox__","title":"First"},{"id":"second","kind":"task","cardType":"task","boardId":"__yishankanban_inbox__","title":"Second"}]}`))
	assertOK(t, a.Call("focus.record", `{"commandId":"record-global","payload":{"id":"credit","targetType":"global","targetId":"__global_focus__","completedAt":"2026-01-01T10:00:00Z","minutes":7,"pomodoros":0.25}}`))
	first := `{"commandId":"assign-first","recordId":"credit","targetType":"card","targetId":"first"}`
	second := `{"commandId":"assign-second","recordId":"credit","targetType":"card","targetId":"second"}`
	results := make(chan string, 2)
	go func() { results <- a.Call("focus.assign", first) }()
	go func() { results <- b.Call("focus.assign", second) }()
	successes := 0
	for range 2 {
		raw := <-results
		var response struct {
			OK bool `json:"ok"`
		}
		if err := json.Unmarshal([]byte(raw), &response); err != nil {
			t.Fatal(err)
		}
		if response.OK {
			successes++
		}
	}
	if successes != 1 {
		t.Fatal(successes)
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var target string
	if err = db.QueryRow("SELECT target_id FROM focus_records WHERE id='credit'").Scan(&target); err != nil {
		t.Fatal(err)
	}
	if target == "first" {
		assertOK(t, b.Call("focus.assign", first))
	} else {
		assertOK(t, a.Call("focus.assign", second))
	}
	var total, credited float64
	if err = db.QueryRow("SELECT SUM(focus_minutes),SUM(CASE WHEN id=? THEN focus_minutes ELSE 0 END) FROM cards", target).Scan(&total, &credited); err != nil || total != 7 || credited != 7 {
		t.Fatal(total, credited, err)
	}
	var count int
	if err = db.QueryRow("SELECT COUNT(*) FROM sync_outbox WHERE json_extract(payload_json,'$.focusMinutesDelta')=7").Scan(&count); err != nil || count != 1 {
		t.Fatal(count, err)
	}
}

func TestHomeTodoCompoundReplayAndRollback(t *testing.T) {
	path := filepath.Join(t.TempDir(), "home.sqlite")
	if !CreateLocalWorkspace(path, "abc02969-5ed5-4df6-bcc9-20d9ae9b19b4", "Shared") {
		t.Fatal("create")
	}
	s := CreateService()
	assertOK(t, s.Open(path, true))
	defer s.Close()
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	const home = "ys-home-v1:kanban:__yishankanban_inbox__"
	doc := map[string]any{"version": 1, "documentId": home, "blocks": []any{map[string]any{"id": "todo", "type": "task_list_item", "props": map[string]any{"checked": false, "boundTaskId": "task"}, "content": []any{map[string]any{"type": "text", "text": "Hello"}}}}}
	cmd := map[string]any{"commandId": "create-home", "noteId": home, "expectedRevision": 0, "document": doc, "createdBoundTasks": []any{map[string]any{"id": "task", "boardId": "__yishankanban_inbox__", "kind": "task", "cardType": "task", "title": "Hello", "sourceNoteId": home, "sourceNoteBlockId": "todo"}}}
	save := func() string { raw, _ := json.Marshal(cmd); return s.Call("notes.document.save", string(raw)) }
	first := save()
	assertOK(t, first)
	if first != save() {
		t.Fatal("replay changed result")
	}
	var rev int
	check := func(expected int, status string) {
		var got string
		if e := db.QueryRow("SELECT revision,status FROM note_documents JOIN cards ON cards.id='task' WHERE note_id=?", home).Scan(&rev, &got); e != nil || rev != expected || got != status {
			t.Fatal(e, rev, got)
		}
	}
	check(1, "in_progress")
	update := `{"commandId":"edit-bound","cardId":"task","expectedRecordVersion":1,"payload":{"title":"Updated","content":"Body"}}`
	assertOK(t, s.Call("cards.patch", update))
	assertOK(t, s.Call("cards.patch", update))
	check(2, "in_progress")
	var title string
	if err = db.QueryRow("SELECT json_extract(document_json,'$.blocks[0].content[0].text') FROM note_documents WHERE note_id=?", home).Scan(&title); err != nil || title != "Updated | Body" {
		t.Fatal(err, title)
	}

	delete(cmd, "createdBoundTasks")
	cmd["expectedRevision"] = 2
	cmd["commandId"] = "remove-todo"
	doc["blocks"] = []any{map[string]any{"id": "para", "type": "paragraph", "content": []any{}}}
	removal := map[string]any{"blockId": "todo", "taskId": "task", "expectedVersion": 99}
	cmd["removedBoundTasks"] = []any{removal}
	save()
	check(2, "in_progress")
	removal["expectedVersion"] = 2
	assertOK(t, save())
	check(3, "deleted")
	var version string
	if err = db.QueryRow("SELECT id FROM note_versions WHERE note_id=? AND kind='automatic'", home).Scan(&version); err != nil {
		t.Fatal(err)
	}
	cmd = map[string]any{"commandId": "restore-home", "noteId": home, "expectedRevision": 3, "restoreVersionId": version}
	assertOK(t, save())
	check(4, "deleted")
	var n int
	if err = db.QueryRow("SELECT COUNT(*) FROM note_versions WHERE note_id=? AND kind='protection'", home).Scan(&n); err != nil || n != 1 {
		t.Fatal(n, err)
	}
}

func TestPausedFocusJournalIsOptionalAndIdempotent(t *testing.T) {
	path := filepath.Join(t.TempDir(), "journal.sqlite")
	if !CreateLocalWorkspace(path, "abc02969-5ed5-4df6-bcc9-20d9ae9b19b4", "Journal") {
		t.Fatal("create")
	}
	a := CreateService()
	assertOK(t, a.Open(path, true))
	defer a.Close()
	assertOK(t, a.Call("focus.state.save", `{"commandId":"save-journal-state","payload":{"cardId":"__global_focus__","targetType":"global","startedAt":1000,"endsAt":1501000,"remainingMs":900000,"durationMs":1500000,"running":false}}`))
	command := `{"commandId":"finish-journal","payload":{"recordId":"log1","cardId":"__global_focus__","targetType":"global","endsAt":1501000,"durationMs":1500000,"completedAt":"2026-01-01T10:00:00Z","journal":"完成初稿"}}`
	assertOK(t, a.Call("focus.complete", command))
	assertOK(t, a.Call("focus.complete", command))
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var minutes, pomodoros float64
	var journal string
	if err = db.QueryRow("SELECT SUM(minutes), SUM(pomodoros), journal FROM focus_records WHERE id='log1'").Scan(&minutes, &pomodoros, &journal); err != nil || minutes != 10 || pomodoros != 1 || journal != "完成初稿" {
		t.Fatalf("got %v %v %q %v", minutes, pomodoros, journal, err)
	}
}

func TestFocusMinimumAndStopwatch(t *testing.T) {
	path := filepath.Join(t.TempDir(), "focus-minimum.sqlite")
	if !CreateLocalWorkspace(path, "abc02969-5ed5-4df6-bcc9-20d9ae9b19b4", "Focus") {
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
	for _, c := range []struct {
		id, clock string
		want      int
	}{
		{"short", `"remainingMs":1740001`, 0},
		{"exact", `"remainingMs":1740000`, 1},
		{"long", `"remainingMs":1200001`, 1},
		{"watch-short", `"remainingMs":0,"elapsedMs":59999`, 0},
		{"watch-exact", `"remainingMs":0,"elapsedMs":60000`, 1},
	} {
		assertOK(t, service.Call("focus.state.save", `{"commandId":"save-`+c.id+`","payload":{"cardId":"__global_focus__","targetType":"global","startedAt":1000,"endsAt":1801000,"durationMs":1800000,"running":false,`+c.clock+`}}`))
		command := `{"commandId":"finish-` + c.id + `","payload":{"recordId":"` + c.id + `","cardId":"__global_focus__","targetType":"global","endsAt":1801000,"durationMs":1800000,"completedAt":"2026-01-01T10:00:00Z"}}`
		assertOK(t, service.Call("focus.complete", command))
		assertOK(t, service.Call("focus.complete", command))
		var records, ops int
		var state string
		if err = db.QueryRow("SELECT (SELECT count(*) FROM focus_records WHERE id=?),(SELECT count(*) FROM sync_outbox WHERE entity_type='focus_record' AND entity_id=?),value_json FROM app_state WHERE key='focus'", c.id, c.id).Scan(&records, &ops, &state); err != nil || records != c.want || ops != c.want || state != "null" {
			t.Fatal(c.id, err, records, ops, state)
		}
	}
}
