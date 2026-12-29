package workspace

import (
	"database/sql"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"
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
	q := HabitStatisticsQuery{Today: "2026-10-02", TodayStart: "2026-10-02", WeekStart: "2026-09-28", MonthStart: "2026-10-01", YearStart: "2026-01-01"}
	if s, e := repository.HabitStatistics(q); e != nil || s.HabitCount != 1 || s.Month.Planned != 2 {
		t.Fatalf("habit stats %+v %v", s, e)
	}
	q.LockedProjectIDs = []string{"hidden"}
	if s, e := repository.HabitStatistics(q); e != nil || s.HabitCount != 1 {
		t.Fatalf("unassigned habit %+v %v", s, e)
	}
	if _, e := repository.db.Exec("UPDATE habits SET project_id='hidden'"); e != nil {
		t.Fatal(e)
	}
	if s, e := repository.HabitStatistics(q); e != nil || s.HabitCount != 0 || s.Month.Planned != 0 {
		t.Fatalf("locked habit %+v %v", s, e)
	}
	if _, e := repository.db.Exec("UPDATE habits SET project_id=NULL"); e != nil {
		t.Fatal(e)
	}
	q.LockedProjectIDs = nil
	q.ProjectIDs = []string{"other"}
	if s, e := repository.HabitStatistics(q); e != nil || s.HabitCount != 0 {
		t.Fatalf("habit scope %+v %v", s, e)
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
	CREATE TABLE habit_checkins(habit_id TEXT NOT NULL REFERENCES habits(id) ON DELETE CASCADE,date TEXT NOT NULL,value REAL NOT NULL DEFAULT 0,completed INTEGER NOT NULL DEFAULT 0,note TEXT NOT NULL DEFAULT '',completed_at TEXT,target_at_checkin REAL,record_version INTEGER NOT NULL DEFAULT 1,sync_revision INTEGER NOT NULL DEFAULT 0,last_modified_device_id TEXT,updated_at TEXT NOT NULL,PRIMARY KEY(habit_id,date));`)
	if err != nil {
		t.Fatal(err)
	}
}

func TestHabitWindowAndStreaks(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "habits.sqlite")
	createHabitFixture(t, filename)
	r, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	now := time.Now()
	date := func(i int) string { return now.AddDate(0, 0, i).Format(time.DateOnly) }
	input := HabitInput{Title: strings.Repeat("跑", 100), Kind: "duration", Unit: "分钟", TargetValue: 5, Weekdays: []int{0, 1, 2, 3, 4, 5, 6}, StartDate: date(-13)}
	if _, err := r.db.Exec(`CREATE TABLE IF NOT EXISTS app_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT NOT NULL,record_version INTEGER NOT NULL DEFAULT 1,sync_revision INTEGER NOT NULL DEFAULT 0)`); err != nil {
		t.Fatal(err)
	}
	tomorrow := date(1)
	input.EndDate = &tomorrow
	created, err := r.CreateHabit("create-review", input)
	if err != nil {
		t.Fatal(err)
	}
	id := created.Habit.ID
	for i := -13; i <= 0; i++ {
		if _, err := r.SetHabitCheckin("check-"+date(i), id, date(i), 5, ""); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := r.SetHabitCheckin("tomorrow", id, date(1), 5, ""); err == nil {
		t.Fatal("future check-in accepted")
	}
	for _, allowed := range []bool{true, false} {
		if ok, err := r.PatchAppState("schedule_settings", map[string]any{"allowFutureHabitCheckins": allowed}); err != nil || !ok {
			t.Fatalf("patch future preference: %v %v", ok, err)
		}
		if allowed {
			if _, err := r.SetHabitCheckin("tomorrow-on", id, date(1), 5, "early"); err != nil {
				t.Fatal(err)
			}
			if _, err := r.SetHabitCheckin("after-end", id, date(2), 5, ""); !errors.Is(err, ErrInvalidTaskCard) {
				t.Fatal("allowed a date after plan end")
			}
		} else if _, err := r.SetHabitCheckin("tomorrow-off", id, date(1), 0, ""); !errors.Is(err, ErrInvalidTaskCard) {
			t.Fatal("future edit accepted after disabling")
		}
	}
	var note string
	if err := r.db.QueryRow("SELECT note FROM habit_checkins WHERE habit_id=? AND date=?", id, date(1)).Scan(&note); err != nil || note != "early" {
		t.Fatalf("future entry lost: %s %v", note, err)
	}
	read := func() HabitWithStats {
		p, e := r.LoadHabitPage(date(-6), date(6), "7d", date(6))
		if e != nil {
			t.Fatal(e)
		}
		return p.Habits[0]
	}
	h := read()
	if h.CurrentStreak != 14 || h.LongestStreak != 14 || h.CompletionRate30 != 1 || h.StatisticsCompletedDays != 7 || h.StatisticsTotalValue != 35 {
		t.Fatalf("%+v", h)
	}
	end := date(-7)
	input.EndDate = &end
	if _, err = r.UpdateHabit("end-review", id, 1, input); err != nil {
		t.Fatal(err)
	}
	if h = read(); h.StatisticsPlannedDays != 0 || h.LongestStreak != 7 {
		t.Fatalf("%+v", h)
	}
}

func TestHabitCivilRanges(t *testing.T) {
	for _, h := range []Habit{{StartDate: "2020-02-10", MonthDays: []int{1, 29, 30, 31}}, {StartDate: "2020-02-10", Weekdays: []int{1, 3, 6}}} {
		var want int64
		for d := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC); d.Year() < 2022; d = d.AddDate(0, 0, 1) {
			key := d.Format(time.DateOnly)
			if habitScheduled(h, key) {
				want++
			}
			if got := plannedDays(h, "2020-01-01", key); got != want {
				t.Fatalf("%s: %d != %d", key, got, want)
			}
		}
	}
}

func TestScopedHabitRefreshAndLongStreak(t *testing.T) {
	path := filepath.Join(t.TempDir(), "scope.sqlite")
	createHabitFixture(t, path)
	r, err := OpenReadWrite(path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	plan := HabitInput{Title: "Read", Kind: "boolean", StartDate: "2000-01-01", Weekdays: []int{0, 1, 2, 3, 4, 5, 6}}
	var id string
	for _, cmd := range []string{"habit-first", "habit-second"} {
		row, e := r.CreateHabit(cmd, plan)
		if e != nil {
			t.Fatal(e)
		}
		id = row.Habit.ID
		if _, e = r.SetHabitCheckin("check-"+cmd, id, "2001-01-01", 1, ""); e != nil {
			t.Fatal(e)
		}
	}
	p, err := r.ScopedHabitPage("2001-01-01", "2001-01-01", "all", "2001-01-01", HabitScope{HabitID: id})
	if err != nil || len(p.Habits) != 1 || p.Habits[0].ID != id || len(p.Checkins) != 1 || p.Checkins[0].HabitID != id {
		t.Fatal(err, p)
	}
	stats := p.Habits[0]
	stats = HabitWithStats{Habit: stats.Habit}
	a := newHabitAccumulator(&stats, "2011-01-01", "2011-01-01", "2011-01-01")
	for d := time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC); d.Year() < 2011; d = d.AddDate(0, 0, 1) {
		a.add(d.Format(time.DateOnly), 1, true)
	}
	a.finish()
	if stats.CurrentStreak != 4018 || stats.LongestStreak != 4018 {
		t.Fatal(stats)
	}
}

func TestHabitHistoryCorrectAndClearAtOriginalTarget(t *testing.T) {
	path := filepath.Join(t.TempDir(), "history.sqlite")
	createHabitFixture(t, path)
	r, err := OpenReadWrite(path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	plan := HabitInput{Title: "Read", Kind: "count", TargetValue: 10, Unit: "pages", StartDate: "2024-02-01", Weekdays: []int{0, 1, 2, 3, 4, 5, 6}}
	row, err := r.CreateHabit("history-create", plan)
	if err != nil {
		t.Fatal(err)
	}
	id := row.Habit.ID
	if _, err = r.SetHabitCheckin("history-first", id, "2024-02-29", 4, "partial"); err != nil {
		t.Fatal(err)
	}
	plan.TargetValue = 20
	if _, err = r.UpdateHabit("history-edit", id, row.Habit.RecordVersion, plan); err != nil {
		t.Fatal(err)
	}
	for _, op := range []struct {
		key, day string
		value    float64
		note     string
		done     bool
		target   float64
	}{
		{"history-new", "2024-03-01", 12, "new", false, 20},
		{"history-correct", "2024-02-29", 12, "corrected", true, 10},
		{"history-clear", "2024-02-29", 0, "", false, 10},
		{"history-redo", "2024-02-29", 10, "again", true, 10},
	} {
		if _, err = r.SetHabitCheckin(op.key, id, op.day, op.value, op.note); err != nil {
			t.Fatal(err)
		}
		p, e := r.ScopedHabitPage(op.day, op.day, "7d", op.day, HabitScope{HabitID: id})
		if e != nil || len(p.Checkins) != 1 {
			t.Fatal(e, p)
		}
		c := p.Checkins[0]
		if c.Date != op.day || c.Completed != op.done || c.Note != op.note || c.Value != op.value || c.TargetAtCheckin == nil || *c.TargetAtCheckin != op.target {
			t.Fatal(op.key, c)
		}
	}
}

func TestHabitCheckinGuardRejectsStaleEditBeforeEnqueue(t *testing.T) {
	path := filepath.Join(t.TempDir(), "checkin-guard.sqlite")
	createHabitFixture(t, path)
	r, err := OpenReadWrite(path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	h, err := r.CreateHabit("guarded-habit", HabitInput{Title: "Read", Kind: "count", Unit: "pages", TargetValue: 10, Weekdays: []int{4}, StartDate: "2024-02-29"})
	if err != nil {
		t.Fatal(err)
	}
	save := func(id string, value float64, note string, expected HabitCheckinExpectation) error {
		_, err := r.SetHabitCheckinChecked(id, h.Habit.ID, "2024-02-29", value, note, &expected)
		return err
	}
	empty := HabitCheckinExpectation{Target: 10}
	if err := save("guard-insert", 9, "Mac", empty); err != nil {
		t.Fatal(err)
	}
	if err := save("guard-insert", 9, "Mac", empty); err != nil {
		t.Fatal("replay must precede expectation check", err)
	}
	for _, stale := range []HabitCheckinExpectation{empty, {Value: 9, Note: "iOS", Target: 10}, {Value: 9, Note: "Mac", Target: 20}, {Value: 8, Note: "Mac", Target: 10}} {
		if err := save("guard-rejected", 0, "", stale); !errors.Is(err, ErrConflict) {
			t.Fatal(err)
		}
	}
	page, err := r.ScopedHabitPage("2024-02-29", "2024-02-29", "7d", "2024-02-29", HabitScope{HabitID: h.Habit.ID})
	if err != nil || len(page.Checkins) != 1 || page.Checkins[0].RecordVersion != 1 || page.Checkins[0].Note != "Mac" || page.Checkins[0].Value != 9 {
		t.Fatal(err, page)
	}
	if err := save("guard-correct", 12, "iOS", HabitCheckinExpectation{Value: 9, Note: "Mac", Target: 10}); err != nil {
		t.Fatal(err)
	}
}
