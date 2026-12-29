package workspace

import (
	"path/filepath"
	"testing"
	"time"
)

func TestCalendarPreviewIsReadOnlyAndSkipsGeneratedTasks(t *testing.T) {
	file := filepath.Join(t.TempDir(), "preview.sqlite")
	createCardFixture(t, file)
	r, err := OpenReadWrite(file)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	_, err = r.db.Exec(`UPDATE cards SET card_type='recurrence_rule',status='in_progress',execution_status='in_progress',repeat_enabled=1,is_directory=1,repeat_interval=1,repeat_unit='hour',repeat_start='2026-02-01T08:00:00Z',repeat_due_enabled=1,repeat_due_interval=30,repeat_due_unit='minute' WHERE id='root-1';
 UPDATE cards SET repeat_instance=1,generated_by_rule_id='root-1',trigger_at='2026-02-01T09:00:00Z' WHERE id='root-2'`)
	if err != nil {
		t.Fatal(err)
	}
	q := CalendarPreviewQuery{RuleIDs: []string{"root-1"}, From: "2026-02-01T07:00:00Z", Until: "2026-02-01T11:00:00Z", Mode: "today"}
	for i := 0; i < 2; i++ {
		page, e := r.CalendarPreviews(q)
		if e != nil || len(page.Items) != 2 {
			t.Fatalf("preview: %v, %d", e, len(page.Items))
		}
		if *page.Items[0].DueAt != "2026-02-01T08:30:00Z" || *page.Items[1].TriggerAt != "2026-02-01T10:00:00Z" {
			t.Fatal("wrong forecast times")
		}
	}
	var n int
	if err = r.db.QueryRow("SELECT count(*) FROM cards WHERE generated_by_rule_id='root-1'").Scan(&n); err != nil || n != 1 {
		t.Fatal("preview wrote instances")
	}
}

func TestPreviewUsesVisibleDeadlineAndExcludesPriorGeneratedTrigger(t *testing.T) {
	file := filepath.Join(t.TempDir(), "deadlines.sqlite")
	createCardFixture(t, file)
	r, err := OpenReadWrite(file)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	from := time.Date(2026, 2, 11, 0, 0, 0, 0, time.Local)
	anchor := from.AddDate(0, 0, -10)
	_, err = r.db.Exec(`UPDATE cards SET card_type='recurrence_rule',status='in_progress',execution_status='in_progress',
		repeat_enabled=1,is_directory=1,repeat_interval=1,repeat_unit='hour',repeat_start=?,
		repeat_due_enabled=1,repeat_due_interval=10,repeat_due_unit='day' WHERE id='root-1'`, anchor.Format(time.RFC3339))
	if err != nil {
		t.Fatal(err)
	}
	_, err = r.db.Exec(`UPDATE cards SET repeat_instance=1,generated_by_rule_id='root-1',trigger_at=? WHERE id='root-2'`,
		anchor.Add(time.Hour).Format(time.RFC3339))
	if err != nil {
		t.Fatal(err)
	}
	page, err := r.CalendarPreviews(CalendarPreviewQuery{RuleIDs: []string{"root-1"}, Mode: "today",
		From: from.Format(time.RFC3339), Until: from.AddDate(0, 0, 1).Format(time.RFC3339)})
	if err != nil || len(page.Items) != 23 || page.Limited {
		t.Fatalf("expected 23 prior triggers, got %d (%v)", len(page.Items), err)
	}
	if *page.Items[0].DueAt != from.UTC().Format(time.RFC3339) ||
		*page.Items[1].DueAt != from.Add(2*time.Hour).UTC().Format(time.RFC3339) {
		t.Fatal("occupied trigger or deadline mismatch")
	}
}

func TestCalendarPreviewsUseDeviceZoneAtMidnight(t *testing.T) {
	file := filepath.Join(t.TempDir(), "device-zone.sqlite")
	createCardFixture(t, file)
	r, err := OpenReadWrite(file)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	_, err = r.db.Exec(`UPDATE cards SET card_type='recurrence_rule',status='in_progress',execution_status='in_progress',
		repeat_enabled=1,is_directory=1,repeat_interval=1,repeat_unit='minute',repeat_start='2026-01-01T00:00:00Z',
		repeat_due_enabled=1,repeat_due_interval=60,repeat_due_unit='second' WHERE id='root-1'`)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ zone, day string }{
		{"Asia/Shanghai", "2026-02-01"}, {"Asia/Kathmandu", "2026-02-01"},
		{"America/New_York", "2026-11-01"}, {"GMT+0530", "2026-02-01"},
		{"America/New_York", "2026-03-08"},
		{"Australia/Lord_Howe", "2026-04-05"}, {"Australia/Lord_Howe", "2026-10-04"},
	} {
		zone, err := time.LoadLocation(tc.zone)
		if tc.zone == "GMT+0530" {
			zone = time.FixedZone(tc.zone, 19800)
		} else if err != nil {
			t.Fatal(err)
		}
		from, err := time.ParseInLocation(time.DateOnly, tc.day, zone)
		if err != nil {
			t.Fatal(err)
		}
		until := from.AddDate(0, 0, 1)
		page, err := r.CalendarPreviews(CalendarPreviewQuery{RuleIDs: []string{"root-1"}, Mode: "today",
			Zone: tc.zone, From: from.Format(time.RFC3339), Until: until.Format(time.RFC3339)})
		if err != nil || page.Limited || len(page.Items) != int(until.Sub(from)/time.Minute) {
			t.Fatalf("%s %s: %d slots, limited=%v (%v)", tc.zone, tc.day, len(page.Items), page.Limited, err)
		}
		for index, item := range page.Items {
			want := from.Add(time.Duration(index) * time.Minute).UTC().Format(time.RFC3339)
			if item.DueAt == nil || *item.DueAt != want {
				t.Fatalf("%s %s: slot %d should be due at %s, got %v", tc.zone, tc.day, index, want, item)
			}
		}
	}
}

func TestCalendarPreviewClampedMonthlyDeadlines(t *testing.T) {
	start := "2026-01-01T00:00"
	policy := `{"date":"2026-01-31"}`
	rule := Card{ID: "monthly-due", Status: "in_progress", RepeatEnabled: true, RepeatStart: &start, RepeatPolicy: &policy,
		RepeatUnit: "hour", RepeatInterval: 1, RepeatDueEnabled: true, RepeatDueInterval: 1, RepeatDueUnit: "month"}
	from := time.Date(2026, 2, 28, 0, 0, 0, 0, time.UTC)
	var out CalendarForecast
	appendCalendarForecast(&out, rule, from, from.AddDate(0, 0, 1), "today", nil)
	if len(out.Items) != 4*24 || out.Limited {
		t.Fatalf("missing month-end triggers: %d", len(out.Items))
	}
	for _, item := range out.Items {
		if item.DueAt == nil || (*item.DueAt)[:10] != "2026-02-28" {
			t.Fatalf("unexpected deadline: %v", item.DueAt)
		}
	}
}

func TestMinutePreviewCoversLocalDayThroughMidnight(t *testing.T) {
	zone, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	raw := "2026-01-01T00:00"
	rule := Card{ID: "minute", Status: "in_progress", RepeatEnabled: true, RepeatStart: &raw,
		RepeatUnit: "minute", RepeatInterval: 1, RepeatDueEnabled: true, RepeatDueInterval: 60, RepeatDueUnit: "second"}
	for _, day := range []string{"2026-02-01", "2026-03-08", "2026-11-01"} {
		from, _ := time.ParseInLocation(time.DateOnly, day, zone)
		until := from.AddDate(0, 0, 1)
		var out CalendarForecast
		appendCalendarForecast(&out, rule, from, until, "today", nil)
		if out.Limited || len(out.Items) != int(until.Sub(from)/time.Minute) ||
			*out.Items[0].DueAt != from.UTC().Format(time.RFC3339) ||
			*out.Items[len(out.Items)-1].DueAt != until.Add(-time.Minute).UTC().Format(time.RFC3339) {
			t.Fatalf("%s: %d slots, limited=%v", day, len(out.Items), out.Limited)
		}
	}
}

func TestRecurrenceThroughUsesLastInstantOfCivilDate(t *testing.T) {
	for _, tc := range []struct{ zone, day, last string }{
		{"America/Santiago", "2026-09-05", "2026-09-06T03:59:59.999Z"},
		{"America/Santiago", "2026-09-06", "2026-09-07T02:59:59.999Z"},
		{"America/Nuuk", "2026-03-28", "2026-03-29T00:59:59.999Z"},
		{"America/Nuuk", "2026-10-24", "2026-10-25T01:59:59.999Z"},
		{"Pacific/Apia", "2011-12-30", ""},
	} {
		zone, err := time.LoadLocation(tc.zone)
		if err != nil {
			t.Fatal(err)
		}
		raw := `{"date":"` + tc.day + `"}`
		policy, err := decodeRecurrencePolicy(&raw, zone)
		if tc.last == "" {
			if err == nil {
				t.Fatalf("accepted skipped date %s", tc.day)
			}
		} else if err != nil || policy.Through == nil || policy.Through.UTC().Format(time.RFC3339Nano) != tc.last {
			t.Fatalf("%s %s: %v (%v)", tc.zone, tc.day, policy.Through, err)
		}
	}
}

func TestCalendarForecastBoundsAndFold(t *testing.T) {
	zone, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	from := time.Date(2026, 11, 1, 0, 0, 0, 0, zone)
	raw := "2026-11-01T00:00"
	policy := `{"count":4}`
	rule := Card{ID: "r", RepeatStart: &raw, Status: "in_progress", RepeatEnabled: true, RepeatUnit: "hour", RepeatInterval: 1, RepeatPolicy: &policy}
	var out CalendarForecast
	appendCalendarForecast(&out, rule, from, from.AddDate(0, 0, 1), "today", nil)
	if len(out.Items) != 4 || out.Items[1].ID == out.Items[2].ID {
		t.Fatal("fold or count lost")
	}
	out = CalendarForecast{}
	rule.RepeatPolicy = nil
	rule.RepeatUnit = "minute"
	appendCalendarForecast(&out, rule, from, from.AddDate(0, 0, 2), "month", nil)
	if !out.Limited || len(out.Items) != 48 {
		t.Fatal("daily quota", len(out.Items))
	}
	out = CalendarForecast{}
	rule.RepeatPaused = true
	appendCalendarForecast(&out, rule, from, from.AddDate(0, 0, 1), "today", nil)
	if len(out.Items) > 0 {
		t.Fatal("paused rule")
	}
}
