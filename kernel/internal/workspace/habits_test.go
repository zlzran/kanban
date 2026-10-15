package workspace

import (
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
)

func TestHabitCommandsAreAtomicIdempotentAndSyncable(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "habits.sqlite")
	createHabitFixture(t, filename)
	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	input := HabitInput{Title: "Read", Kind: "count", TargetValue: 10, Unit: "pages", Color: "#4f9688", Weekdays: []int{1, 2, 3, 4, 5}, StartDate: "2026-10-01"}
	created, err := repository.CreateHabit("habit-create-1", input)
	if err != nil {
		t.Fatal(err)
	}
	if created.Habit.RecordVersion != 1 || created.Event == nil {
		t.Fatalf("unexpected habit: %#v", created)
	}
	replayInput := input
	replayInput.Title = "Ignored"
	replayed, err := repository.CreateHabit("habit-create-1", replayInput)
	if err != nil || replayed.Habit.ID != created.Habit.ID {
		t.Fatalf("idempotency failed: %#v %v", replayed, err)
	}
	input.Title = "Read books"
	updated, err := repository.UpdateHabit("habit-update-1", created.Habit.ID, 1, input)
	if err != nil {
		t.Fatal(err)
	}
	if updated.Habit.RecordVersion != 2 || updated.Habit.Title != "Read books" {
		t.Fatalf("unexpected update: %#v", updated)
	}
	if _, err = repository.UpdateHabit("habit-stale-1", created.Habit.ID, 1, input); !errors.Is(err, ErrConflict) {
		t.Fatalf("expected conflict, got %v", err)
	}
	checkin, err := repository.SetHabitCheckin("habit-checkin-1", created.Habit.ID, "2026-10-05", 10, "done")
	if err != nil {
		t.Fatal(err)
	}
	if !checkin.Checkin.Completed || checkin.Checkin.RecordVersion != 1 {
		t.Fatalf("unexpected check-in: %#v", checkin)
	}
	page, err := repository.LoadHabitPage("2026-10-01", "2026-10-07", "all", "2026-10-07")
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Habits) != 1 || len(page.Checkins) != 1 {
		t.Fatalf("unexpected page: %#v", page)
	}
	stats := page.Habits[0]
	if stats.StatisticsPlannedDays != 5 || stats.StatisticsCompletedDays != 1 || stats.StatisticsCompletionRate != .2 || stats.StatisticsTotalValue != 10 || stats.StatisticsAverageValue != 2 {
		t.Fatalf("unexpected all-time range statistics: %#v", stats)
	}
	var count int
	if err = repository.db.QueryRow(`SELECT COUNT(*) FROM sync_outbox WHERE entity_type IN ('habit','habit_checkin')`).Scan(&count); err != nil || count != 2 {
		t.Fatalf("unexpected outbox count %d: %v", count, err)
	}
}

func TestMonthlyHabitUsesMonthDaysInsteadOfWeekdays(t *testing.T) {
	input, err := normalizeHabitInput(HabitInput{Title: "Monthly review", Kind: "boolean", TargetValue: 1,
		Color: "#4f9688", MonthDays: []int{1, 15, 31}, StartDate: "2026-10-01"})
	if err != nil {
		t.Fatal(err)
	}
	habit := Habit{Weekdays: input.Weekdays, MonthDays: input.MonthDays, StartDate: input.StartDate}
	if !habitScheduled(habit, "2026-10-15") || habitScheduled(habit, "2026-10-16") {
		t.Fatalf("unexpected monthly schedule: %#v", habit)
	}
	if _, err = normalizeHabitInput(HabitInput{Title: "Invalid", Kind: "boolean", TargetValue: 1,
		Color: "#4f9688", Weekdays: []int{1}, MonthDays: []int{1}, StartDate: "2026-10-01"}); !errors.Is(err, ErrInvalidTaskCard) {
		t.Fatalf("expected mutually exclusive schedule validation, got %v", err)
	}
}

func TestHabitKindsNormalizeCountAndMeasurementUnits(t *testing.T) {
	count, err := normalizeHabitInput(HabitInput{Title: "Read", Kind: "count", TargetValue: 3,
		Unit: "pages", Color: "#4f9688", Weekdays: []int{1}, StartDate: "2026-10-01"})
	if err != nil || count.Unit != "次" {
		t.Fatalf("count unit should be fixed to 次: %#v %v", count, err)
	}
	measurement, err := normalizeHabitInput(HabitInput{Title: "Run", Kind: "duration", TargetValue: 5,
		Unit: "公里", Color: "#4f9688", Weekdays: []int{1}, StartDate: "2026-10-01"})
	if err != nil || measurement.Unit != "公里" {
		t.Fatalf("measurement unit should be preserved: %#v %v", measurement, err)
	}
	if _, err = normalizeHabitInput(HabitInput{Title: "Run", Kind: "duration", TargetValue: 5,
		Color: "#4f9688", Weekdays: []int{1}, StartDate: "2026-10-01"}); !errors.Is(err, ErrInvalidTaskCard) {
		t.Fatalf("expected an explicit measurement unit, got %v", err)
	}
}

func createHabitFixture(t *testing.T, filename string) {
	t.Helper()
	createTagFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, err = db.Exec(`CREATE TABLE habits(id TEXT PRIMARY KEY,title TEXT NOT NULL,kind TEXT NOT NULL DEFAULT 'boolean',target_value REAL NOT NULL DEFAULT 1,unit TEXT NOT NULL DEFAULT '',color TEXT NOT NULL DEFAULT '#4f9688',weekdays_json TEXT NOT NULL DEFAULT '[0,1,2,3,4,5,6]',month_days_json TEXT NOT NULL DEFAULT '[]',start_date TEXT NOT NULL,end_date TEXT,project_id TEXT,archived_at TEXT,deleted_at TEXT,record_version INTEGER NOT NULL DEFAULT 1,sync_revision INTEGER NOT NULL DEFAULT 0,last_modified_device_id TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
	CREATE TABLE habit_checkins(habit_id TEXT NOT NULL REFERENCES habits(id) ON DELETE CASCADE,date TEXT NOT NULL,value REAL NOT NULL DEFAULT 0,completed INTEGER NOT NULL DEFAULT 0,note TEXT NOT NULL DEFAULT '',completed_at TEXT,record_version INTEGER NOT NULL DEFAULT 1,sync_revision INTEGER NOT NULL DEFAULT 0,last_modified_device_id TEXT,updated_at TEXT NOT NULL,PRIMARY KEY(habit_id,date));`)
	if err != nil {
		t.Fatal(err)
	}
}
