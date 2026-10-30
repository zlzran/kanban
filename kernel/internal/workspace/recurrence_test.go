package workspace

import (
	"database/sql"
	"path/filepath"
	"testing"
	"time"
)

func recurrenceTestLocation(t *testing.T) *time.Location {
	t.Helper()
	location, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	return location
}

func TestDueRecurrenceRuleCursorMakesStableProgress(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "due-recurrence.sqlite")
	createCardFixture(t, filename)
	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	_, err = repository.db.Exec(`INSERT INTO cards
		(id,board_id,title,card_type,status,execution_status,repeat_enabled,is_directory,repeat_interval,repeat_unit,
		repeat_start,sort,created_at,updated_at) VALUES
		('rule-a','kanban-a','A','recurrence_rule','in_progress','in_progress',1,1,1,'hour','2026-01-01T08:00:00Z',10,'2026-01-01','2026-01-01'),
		('rule-b','kanban-a','B','recurrence_rule','in_progress','in_progress',1,1,1,'hour','2026-01-01T08:00:00Z',11,'2026-01-01','2026-01-01')`)
	if err != nil {
		t.Fatal(err)
	}
	first, err := repository.ListDueRecurrenceRules("2026-01-02T10:00", "", 1)
	if err != nil || len(first) != 1 || first[0].ID != "rule-a" {
		t.Fatalf("unexpected first due page: %#v (%v)", first, err)
	}
	second, err := repository.ListDueRecurrenceRules("2026-01-02T10:00", first[0].ID, 1)
	if err != nil || len(second) != 1 || second[0].ID != "rule-b" {
		t.Fatalf("unexpected second due page: %#v (%v)", second, err)
	}
	end, err := repository.ListDueRecurrenceRules("2026-01-02T10:00", second[0].ID, 1)
	if err != nil || len(end) != 0 {
		t.Fatalf("cursor did not reach the end: %#v (%v)", end, err)
	}
}

func TestCompletedAncestorSuppressesRecurrenceDiscoveryAndExpansion(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "blocked-recurrence.sqlite")
	createCardFixture(t, filename)
	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	_, err = repository.db.Exec(`INSERT INTO cards
		(id,board_id,parent_id,title,card_type,status,execution_status,repeat_enabled,is_directory,repeat_interval,repeat_unit,
		repeat_start,sort,created_at,updated_at) VALUES
		('completed-parent','kanban-a',NULL,'Completed','directory','done','done',0,1,1,'day',NULL,10,'2026-01-01','2026-01-01'),
		('nested-rule','kanban-a','completed-parent','Nested','recurrence_rule','in_progress','in_progress',1,1,1,'day',
		'2026-01-01T08:00:00Z',11,'2026-01-01','2026-01-01')`)
	if err != nil {
		t.Fatal(err)
	}
	due, err := repository.ListDueRecurrenceRules("2026-01-02T10:00:00Z", "", 10)
	if err != nil || len(due) != 0 {
		t.Fatalf("completed ancestor exposed nested recurrence: %#v (%v)", due, err)
	}
	result, err := repository.ExpandRecurrenceRule("22222222-2222-4222-8222-222222222222", "nested-rule", 1, "2026-01-02T10:00:00Z")
	if err != nil || len(result.Cards) != 0 || len(result.Events) != 0 {
		t.Fatalf("completed ancestor allowed recurrence expansion: %#v (%v)", result, err)
	}
	var generated int
	if err := repository.db.QueryRow(`SELECT COUNT(*) FROM cards WHERE generated_by_rule_id='nested-rule'`).Scan(&generated); err != nil || generated != 0 {
		t.Fatalf("unexpected generated instances: %d (%v)", generated, err)
	}
}

func TestExpandRecurrenceRuleCommitsInstancesExpirationAndIdempotency(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "recurrence.sqlite")
	createCardFixture(t, filename)
	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	_, err = repository.db.Exec(`CREATE TABLE sync_outbox (operation_id TEXT PRIMARY KEY,entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,
		operation TEXT NOT NULL,payload_json TEXT NOT NULL,created_at TEXT NOT NULL,synced_at TEXT,coalesce_key TEXT,
		base_revision INTEGER NOT NULL DEFAULT 0,entity_version INTEGER NOT NULL DEFAULT 1,device_id TEXT,
		retry_count INTEGER NOT NULL DEFAULT 0,next_attempt_at TEXT,last_error TEXT);
		CREATE UNIQUE INDEX idx_sync_outbox_pending_entity ON sync_outbox(coalesce_key) WHERE synced_at IS NULL AND coalesce_key IS NOT NULL;
		CREATE TABLE tags (id TEXT PRIMARY KEY);
		INSERT INTO tags(id) VALUES ('tag-a');
		INSERT INTO cards
		(id,board_id,parent_id,title,card_type,status,execution_status,repeat_enabled,is_directory,repeat_interval,repeat_unit,
		repeat_start,repeat_auto_abandon_enabled,repeat_auto_abandon_after,repeat_due_enabled,repeat_due_interval,repeat_due_unit,
		child_mode,sort,created_at,updated_at)
		VALUES ('rule','kanban-a',NULL,'Hourly','recurrence_rule','in_progress','in_progress',1,1,1,'hour',
		'2026-02-01T08:00:00Z',1,1,1,30,'minute','serial',10,'2026-02-01T08:00:00Z','2026-02-01T08:00:00Z');
		INSERT INTO cards
		(id,board_id,parent_id,title,card_type,status,execution_status,generated_by_rule_id,repeat_instance,trigger_at,
		repeat_cycle_interval,repeat_cycle_unit,sort,created_at,updated_at)
		VALUES ('old-instance','kanban-a','rule','Hourly','task','in_progress','in_progress','rule',1,'2026-02-01T08:00:00Z',
		1,'hour',11,'2026-02-01T08:00:00Z','2026-02-01T08:00:00Z');
		INSERT INTO card_tags(card_id,tag_id) VALUES ('rule','tag-a')`)
	if err != nil {
		t.Fatal(err)
	}
	result, err := repository.ExpandRecurrenceRule("11111111-1111-4111-8111-111111111111", "rule", 1, "2026-02-01T10:00:00Z")
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Cards) != 4 || len(result.Events) != 4 {
		t.Fatalf("unexpected expansion result: %#v", result)
	}
	var pausedStatus, pausedExecution string
	if err := repository.db.QueryRow(`SELECT status,execution_status FROM cards WHERE id='old-instance'`).Scan(&pausedStatus, &pausedExecution); err != nil {
		t.Fatal(err)
	}
	if pausedStatus != "abandoned" || pausedExecution != "paused" {
		t.Fatalf("expired instance was not paused: %s/%s", pausedStatus, pausedExecution)
	}
	var generated, tagged int
	if err := repository.db.QueryRow(`SELECT COUNT(*) FROM cards WHERE generated_by_rule_id='rule'`).Scan(&generated); err != nil {
		t.Fatal(err)
	}
	if err := repository.db.QueryRow(`SELECT COUNT(*) FROM card_tags ct JOIN cards c ON c.id=ct.card_id WHERE c.generated_by_rule_id='rule' AND ct.tag_id='tag-a'`).Scan(&tagged); err != nil {
		t.Fatal(err)
	}
	if generated != 4 || tagged != 3 {
		t.Fatalf("unexpected generated/tag counts: %d/%d", generated, tagged)
	}
	replayed, err := repository.ExpandRecurrenceRule("11111111-1111-4111-8111-111111111111", "rule", 1, "2026-02-01T10:00:00Z")
	if err != nil || len(replayed.Cards) != len(result.Cards) {
		t.Fatalf("idempotent replay failed: %#v (%v)", replayed, err)
	}
}

func TestGeneratedRecurrenceInstanceDoesNotInheritRuleContent(t *testing.T) {
	rule := Card{ID: "rule", BoardID: "kanban-a", Title: "Daily review", Content: "Rule-only instructions",
		RepeatInterval: 1, RepeatUnit: "day"}
	instance := generatedCardFromRule(rule, "2026-02-01T08:00:00Z", 1, "2026-02-01T08:00:00Z")
	if instance.Title != rule.Title || instance.Content != "" || instance.GeneratedByRuleID == nil || *instance.GeneratedByRuleID != rule.ID {
		t.Fatalf("unexpected generated recurrence instance: %#v", instance)
	}
}

func TestRecurrenceRuleLifecycleIncludesDetachedGeneratedInstances(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "recurrence-lifecycle.sqlite")
	createCardFixture(t, filename)
	database, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = database.Exec(`CREATE TABLE sync_outbox (operation_id TEXT PRIMARY KEY,entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,
		operation TEXT NOT NULL,payload_json TEXT NOT NULL,created_at TEXT NOT NULL,synced_at TEXT,coalesce_key TEXT,
		base_revision INTEGER NOT NULL DEFAULT 0,entity_version INTEGER NOT NULL DEFAULT 1,device_id TEXT,
		retry_count INTEGER NOT NULL DEFAULT 0,next_attempt_at TEXT,last_error TEXT);
		CREATE UNIQUE INDEX idx_sync_outbox_pending_entity ON sync_outbox(coalesce_key) WHERE synced_at IS NULL AND coalesce_key IS NOT NULL;
		INSERT INTO cards (id,board_id,parent_id,title,card_type,status,execution_status,lifecycle_status,status_before_delete,
		status_changed_at,repeat_enabled,is_directory,repeat_interval,repeat_unit,repeat_start,sort,created_at,updated_at)
		VALUES ('deleted-rule','kanban-a',NULL,'Rule','recurrence_rule','deleted','in_progress','deleted','in_progress',
		'2026-02-01T10:00:00Z',1,1,1,'day','2026-02-01T08:00:00Z',20,'2026-02-01','2026-02-01');
		INSERT INTO cards (id,board_id,parent_id,title,card_type,status,execution_status,lifecycle_status,status_before_delete,
		status_changed_at,generated_by_rule_id,repeat_instance,trigger_at,repeat_cycle_interval,repeat_cycle_unit,sort,created_at,updated_at)
		VALUES ('detached-instance','kanban-a',NULL,'Rule','task','deleted','in_progress','deleted','in_progress',
		'2026-02-01T10:00:00Z','deleted-rule',1,'2026-02-01T08:00:00Z',1,'day',21,'2026-02-01','2026-02-01')`)
	_ = database.Close()
	if err != nil {
		t.Fatal(err)
	}
	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	restored, err := repository.RestoreTaskCard("33333333-3333-4333-8333-333333333333", "deleted-rule", 1)
	if err != nil || len(restored.Events) != 2 {
		t.Fatalf("recurrence branch restore failed: %#v (%v)", restored, err)
	}
	var ruleStatus, instanceStatus string
	if err := repository.db.QueryRow(`SELECT status FROM cards WHERE id='deleted-rule'`).Scan(&ruleStatus); err != nil {
		t.Fatal(err)
	}
	if err := repository.db.QueryRow(`SELECT status FROM cards WHERE id='detached-instance'`).Scan(&instanceStatus); err != nil {
		t.Fatal(err)
	}
	if ruleStatus != "in_progress" || instanceStatus != "in_progress" {
		t.Fatalf("unexpected restored statuses: %s/%s", ruleStatus, instanceStatus)
	}
	if _, err := repository.db.Exec(`UPDATE cards SET status='deleted',lifecycle_status='deleted',status_before_delete='in_progress',
		status_changed_at='2026-02-01T11:00:00Z',record_version=record_version+1 WHERE id IN ('deleted-rule','detached-instance')`); err != nil {
		t.Fatal(err)
	}
	deleted, err := repository.PermanentlyDeleteTaskCard("44444444-4444-4444-8444-444444444444", "deleted-rule", 3)
	if err != nil || len(deleted.Events) != 2 {
		t.Fatalf("recurrence branch deletion failed: %#v (%v)", deleted, err)
	}
	var remaining int
	if err := repository.db.QueryRow(`SELECT COUNT(*) FROM cards WHERE id IN ('deleted-rule','detached-instance')`).Scan(&remaining); err != nil || remaining != 0 {
		t.Fatalf("recurrence branch was not permanently removed: %d (%v)", remaining, err)
	}
}

func TestRecurrenceOccurrenceClampsMonthEnd(t *testing.T) {
	location := recurrenceTestLocation(t)
	result, err := recurrenceOccurrence(time.Date(2025, 1, 31, 8, 0, 0, 0, location), 1, 1, "month")
	if err != nil || result.Year() != 2025 || result.Month() != 2 || result.Day() != 28 || result.Hour() != 8 {
		t.Fatalf("unexpected occurrence: %v (%v)", result, err)
	}
}

func TestNextHourlyRecurrenceIsStrictlyAfterCursor(t *testing.T) {
	location := recurrenceTestLocation(t)
	start := time.Date(2026, 5, 10, 8, 15, 0, 0, location)
	result, err := nextRecurrenceOccurrence(recurrenceSchedule{Interval: 2, Unit: "hour"}, start,
		time.Date(2026, 5, 10, 10, 15, 0, 0, location))
	expected := time.Date(2026, 5, 10, 12, 15, 0, 0, location)
	if err != nil || !result.Equal(expected) {
		t.Fatalf("expected %v, got %v (%v)", expected, result, err)
	}
}

func TestNextWeeklyRecurrenceHonorsSelectedDaysAndCycle(t *testing.T) {
	location := recurrenceTestLocation(t)
	start := time.Date(2026, 1, 5, 8, 0, 0, 0, location)
	schedule := recurrenceSchedule{Interval: 2, Unit: "week", Weekdays: []int{1, 3}}
	first, err := nextRecurrenceOccurrence(schedule, start, start.Add(-time.Nanosecond))
	if err != nil || first.Day() != 5 {
		t.Fatalf("expected January 5, got %v (%v)", first, err)
	}
	second, _ := nextRecurrenceOccurrence(schedule, start, first)
	third, _ := nextRecurrenceOccurrence(schedule, start, second)
	fourth, _ := nextRecurrenceOccurrence(schedule, start, third)
	if second.Day() != 7 || third.Day() != 19 || fourth.Day() != 21 {
		t.Fatalf("unexpected weekly sequence: %v, %v, %v, %v", first, second, third, fourth)
	}
}

func TestNextMonthlyRecurrenceSkipsMissingSelectedDay(t *testing.T) {
	location := recurrenceTestLocation(t)
	start := time.Date(2026, 1, 31, 8, 0, 0, 0, location)
	schedule := recurrenceSchedule{Interval: 1, Unit: "month", MonthDays: []int{31}}
	first, err := nextRecurrenceOccurrence(schedule, start, start.Add(-time.Nanosecond))
	second, secondErr := nextRecurrenceOccurrence(schedule, start, first)
	if err != nil || secondErr != nil || first.Month() != 1 || first.Day() != 31 || second.Month() != 3 || second.Day() != 31 {
		t.Fatalf("unexpected monthly sequence: %v, %v (%v, %v)", first, second, err, secondErr)
	}
}

func TestRecurrenceInstanceExpirationUsesCapturedCycle(t *testing.T) {
	location := recurrenceTestLocation(t)
	trigger := time.Date(2026, 1, 1, 8, 0, 0, 0, location)
	if recurrenceInstanceExpired(trigger, trigger.Add(5*time.Hour+59*time.Minute), 3, 2, "hour") {
		t.Fatal("instance expired before three captured two-hour cycles")
	}
	if !recurrenceInstanceExpired(trigger, trigger.Add(6*time.Hour), 3, 2, "hour") {
		t.Fatal("instance did not expire at three captured two-hour cycles")
	}
	monthTrigger := time.Date(2026, 1, 31, 8, 0, 0, 0, location)
	if !recurrenceInstanceExpired(monthTrigger, time.Date(2026, 2, 28, 8, 0, 0, 0, location), 1, 1, "month") {
		t.Fatal("month-end instance did not use clamped captured cycle")
	}
}

func TestLargeRecurrenceIntervalDoesNotOverflowDuration(t *testing.T) {
	location := recurrenceTestLocation(t)
	start := time.Date(2026, 1, 1, 8, 0, 0, 0, location)
	result, err := nextRecurrenceOccurrence(recurrenceSchedule{Interval: 1_000_000, Unit: "minute"}, start, start)
	if err != nil || !result.After(start) {
		t.Fatalf("large interval failed: %v (%v)", result, err)
	}
	if recurrenceInstanceExpired(start, start.Add(24*time.Hour), 1, 1_000_000, "minute") {
		t.Fatal("large captured interval overflowed into an expired state")
	}
}

func TestExpansionPlanUsesExistingTriggersAndCapturedExpirationCycle(t *testing.T) {
	location := recurrenceTestLocation(t)
	start := time.Date(2026, 1, 1, 8, 0, 0, 0, location)
	at := start.Add(3 * time.Hour)
	ruleID := "rule"
	cycle := int64(2)
	cycleUnit := "hour"
	triggerOne := start.Format(time.RFC3339Nano)
	triggerTwo := start.Add(time.Hour).Format(time.RFC3339Nano)
	rule := Card{ID: ruleID, RepeatEnabled: true, Status: "in_progress", RepeatInterval: 1,
		RepeatUnit: "hour", RepeatAutoAbandonEnabled: true, RepeatAutoAbandonAfter: 1}
	children := []Card{
		{ID: "old", GeneratedByRuleID: &ruleID, RepeatInstance: true, Status: "in_progress", TriggerAt: &triggerOne,
			RepeatCycleInterval: &cycle, RepeatCycleUnit: &cycleUnit},
		{ID: "existing", GeneratedByRuleID: &ruleID, RepeatInstance: true, Status: "in_progress", TriggerAt: &triggerTwo,
			RepeatCycleInterval: &cycle, RepeatCycleUnit: &cycleUnit},
	}
	plan, err := planRecurrenceExpansion(rule, children, start, at)
	if err != nil {
		t.Fatal(err)
	}
	if len(plan.ExpiredInstanceIDs) != 2 || plan.ExpiredInstanceIDs[0] != "old" || plan.ExpiredInstanceIDs[1] != "existing" {
		t.Fatalf("unexpected expired instances: %#v", plan.ExpiredInstanceIDs)
	}
	if len(plan.MissingOccurrences) != 3 {
		t.Fatalf("expected current history plus two active/future occurrences, got %#v", plan.MissingOccurrences)
	}
	wantHours := []int{10, 11, 12}
	for index, occurrence := range plan.MissingOccurrences {
		if occurrence.Hour() != wantHours[index] {
			t.Fatalf("unexpected occurrence %d: %v", index, occurrence)
		}
	}
}
