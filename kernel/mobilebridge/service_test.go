package mobilebridge

import (
	"database/sql"
	"encoding/json"
	"path/filepath"
	"testing"

	_ "modernc.org/sqlite"
)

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
			record_version INTEGER NOT NULL DEFAULT 1);
		CREATE TABLE kernel_commands(command_id TEXT PRIMARY KEY,response_json TEXT NOT NULL,created_at TEXT NOT NULL);
	`)
	if err != nil {
		t.Fatal(err)
	}
	_ = database.Close()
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
	if err = json.Unmarshal([]byte(value), &response); err != nil || !response.OK || response.Data.CardID != "card-1" || !response.Data.Running {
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
