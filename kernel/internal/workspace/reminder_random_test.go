package workspace

import (
	"fmt"
	"math/rand"
	"path/filepath"
	"testing"
	"time"
)

func TestReminderRandomQuietWindows(t *testing.T) {
	const seed = 20261225
	rng := rand.New(rand.NewSource(seed))
	for _, zone := range []string{"UTC", "Asia/Shanghai", "America/New_York", "Europe/Berlin", "Australia/Lord_Howe"} {
		loc, err := time.LoadLocation(zone)
		if err != nil {
			t.Fatal(err)
		}
		for i := 0; i < 4000; i++ {
			now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC).Add(time.Duration(rng.Intn(365*1440)) * time.Minute)
			a, b := rng.Intn(1440), rng.Intn(1440)
			if zone == "America/New_York" && i == 0 {
				now = time.Date(2026, 11, 1, 6, 10, 0, 0, time.UTC)
				a, b = 1320, 90
			}
			minute := now.In(loc).Hour()*60 + now.In(loc).Minute()
			inside := a < b && minute >= a && minute < b || a > b && (minute >= a || minute < b)
			hm := func(n int) string { return time.Date(2000, 1, 1, n/60, n%60, 0, 0, time.UTC).Format("15:04") }
			stamp := now.Format(time.RFC3339)
			q := ReminderPlanQuery{Now: stamp, Zone: zone, Quiet: true, Start: hm(a), End: hm(b), Group: rng.Intn(2) == 1, Triggers: []string{stamp, stamp}}
			p, e := PlanReminders(q)
			if e != nil || len(p.Buckets) == 0 || inside != (p.Until != "") {
				t.Fatalf("seed %d %+v %+v %v", seed, q, p, e)
			}
			fire, e := time.Parse(time.RFC3339Nano, p.Buckets[0].Fire)
			if e != nil || fire.Before(now) || inside && (!fire.After(now) || p.Until != p.Buckets[0].Fire) || !inside && !fire.Equal(now) || fire.Sub(now) > 26*time.Hour || ((inside || q.Group) != (len(p.Buckets) == 1)) {
				t.Fatalf("seed %d %+v %+v", seed, q, p)
			}
		}
	}
}

func TestReminderRandomLifecycle(t *testing.T) {
	f := filepath.Join(t.TempDir(), "random.sqlite")
	createCardFixture(t, f)
	r, e := OpenReadWrite(f)
	if e != nil {
		t.Fatal(e)
	}
	defer r.Close()
	rng := rand.New(rand.NewSource(2207))
	const card = "root-1"
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	due := time.Date(2099, 1, 1, 10, 0, 0, 0, time.UTC)
	active, enabled := true, false
	offset := 0
	var last PendingReminder
	var snooze time.Time
	for step := 0; step < 1500; step++ {
		switch rng.Intn(6) {
		case 0:
			active = !active
		case 1:
			due = due.Add(time.Duration(1+rng.Intn(300)) * time.Minute)
			snooze = time.Time{}
		case 2:
			enabled = !enabled
			snooze = time.Time{}
		case 3:
			n := rng.Intn(120)
			if offset != n {
				snooze = time.Time{}
			}
			offset = n
		case 4:
			if last.ID != "" {
				d := ReminderDelay{ID: last.ID, TriggerAt: last.TriggerAt, Minutes: 10}
				ok, err := r.DelayReminder(d)
				check(err)
				if !ok {
					t.Fatal(step, "delay")
				}
				again, err := r.DelayReminder(d)
				check(err)
				if again {
					t.Fatal(step, "duplicate delay")
				}
				prev, err := time.Parse(time.RFC3339Nano, last.TriggerAt)
				check(err)
				snooze = prev.Add(10 * time.Minute)
			}
		}
		status := "in_progress"
		if !active {
			status = "done"
		}
		_, err := r.db.Exec("UPDATE cards SET due_at=?,execution_status=?,status=? WHERE id=?", due.Format(time.RFC3339), status, status, card)
		check(err)
		specs := []ReminderSpec{}
		if enabled {
			specs = append(specs, ReminderSpec{Anchor: "due", OffsetMinutes: int64(offset)})
		}
		_, err = r.SaveCardReminderSettings(card, specs)
		check(err)
		items, err := r.LoadPendingReminders(64)
		check(err)
		last = PendingReminder{}
		if !enabled || !active {
			if len(items) != 0 {
				t.Fatal(step, "inactive", items)
			}
			continue
		}
		if len(items) != 1 {
			t.Fatal(step, items)
		}
		last = items[0]
		want := due.Add(-time.Duration(offset) * time.Minute)
		if !snooze.IsZero() {
			want = snooze
		}
		actual, err := time.Parse(time.RFC3339Nano, last.TriggerAt)
		check(err)
		if !actual.Equal(want) {
			t.Fatal(step, want, actual)
		}
	}
}

func TestReminderReceiptReplayAfterSnooze(t *testing.T) {
	f := filepath.Join(t.TempDir(), "receipt.sqlite")
	createCardFixture(t, f)
	r, err := OpenReadWrite(f)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	_, err = r.db.Exec("UPDATE cards SET due_at='2099-01-01T12:00:00Z' WHERE id='root-1'")
	if err != nil {
		t.Fatal(err)
	}
	rows, err := r.SaveCardReminderSettings("root-1", []ReminderSpec{{Anchor: "due"}})
	if err != nil || len(rows) != 1 {
		t.Fatal(rows, err)
	}
	row := rows[0]
	input := ReminderActivityInput{ReminderID: row.ID, CardID: "root-1", Anchor: "due", ScheduledAt: row.TriggerAt, OccurredAt: row.TriggerAt, Title: "test", Kind: "delivered"}
	input.ScheduledAt = "2099-01-01T12:00:00Z"
	done := make(chan error, 16)
	for i := 0; i < 16; i++ {
		go func() { _, e := r.RecordReminderActivity(input); done <- e }()
	}
	for i := 0; i < 16; i++ {
		if e := <-done; e != nil {
			t.Fatal(e)
		}
	}
	var n int
	if err = r.db.QueryRow("SELECT count(*) FROM reminder_activity").Scan(&n); err != nil || n != 1 {
		t.Fatal(n, err)
	}
	pending, err := r.LoadPendingReminders(64)
	if err != nil || len(pending) != 0 {
		t.Fatal(pending, err)
	}
	ok, err := r.DelayReminder(ReminderDelay{ID: row.ID, TriggerAt: row.TriggerAt, Minutes: 10})
	if err != nil || !ok {
		t.Fatal(err)
	}
	input.ScheduledAt = row.TriggerAt
	_, err = r.RecordReminderActivity(input)
	if err != nil {
		t.Fatal(err)
	}
	pending, err = r.LoadPendingReminders(64)
	if err != nil || len(pending) != 1 || pending[0].TriggerAt != "2099-01-01T12:10:00.000Z" {
		t.Fatal(pending, err)
	}
}

func TestReminderDenseReloadAndRefill(t *testing.T) {
	r := openSlotFixture(t, "reminder-load")
	_, err := r.ExpandRecurrenceRule("dense-slots", "rule", 1, "2020-01-01T01:00:00Z", 100)
	if err != nil {
		t.Fatal(err)
	}
	_, err = r.db.Exec(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<20000)
 INSERT INTO cards(id,board_id,title,created_at,updated_at)
 SELECT printf('task-%05d',n),'board','task','2026','2026' FROM seq;
 INSERT INTO reminders(id,card_id,anchor,offset_minutes,trigger_at,status,created_at,updated_at)
 SELECT id,id,'due',0,'2099-01-01T00:00:00.000Z','pending','2026','2026' FROM workspace_items WHERE id LIKE 'task-%'`)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 3; i++ {
		t0 := time.Now()
		page, err := r.LoadPendingReminders(64)
		if err != nil || len(page) != 64 {
			t.Fatal(err, len(page))
		}
		t.Log("20k queue", i, time.Since(t0))
		for j, item := range page {
			if item.ID != fmt.Sprintf("task-%05d", i*64+j+1) {
				t.Fatal(item.ID)
			}
		}
		_, err = r.db.Exec("UPDATE reminders SET status='cancelled' WHERE id<=?", page[63].ID)
		if err != nil {
			t.Fatal(err)
		}
	}
}
