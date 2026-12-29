package workspace

import (
	"strings"
	"testing"
	"time"
)

func TestCalendarModifierKeepsZoneTransitions(t *testing.T) {
	t.Setenv("TZ", "America/New_York")
	spring := time.Date(2026, 3, 8, 0, 0, 0, 0, time.UTC)
	if m := calendarModifier(spring, spring.Add(24*time.Hour))("stamp", "utc"); m != "'utc'" {
		t.Fatal(m)
	}
	winter := spring.AddDate(0, -1, 0)
	mod := calendarModifier(winter, winter.Add(24*time.Hour))
	if !strings.Contains(mod("stamp", "localtime"), "-18000 seconds") {
		t.Fatal("no winter offset")
	}
}

// Run this comparison in the process timezone. SQLite initializes its
// environment on first use, before any test-local TZ overrides.
func TestCalendarModifierMatchesSQLite(t *testing.T) {
	winter := time.Date(2026, 2, 8, 0, 0, 0, 0, time.UTC)
	mod := calendarModifier(winter, winter.Add(24*time.Hour))
	r := openSlotFixture(t, "zone")
	for _, stamp := range []string{"2026-02-08T00:10:00", "2026-07-10T04:20:00"} {
		var same bool
		err := r.db.QueryRow("WITH sample(stamp) AS (VALUES(?)) SELECT datetime(stamp,"+mod("stamp", "utc")+")=datetime(stamp,'utc') AND datetime(stamp,"+mod("stamp", "localtime")+")=datetime(stamp,'localtime') FROM sample", stamp).Scan(&same)
		if err != nil || !same {
			t.Fatal(stamp, err)
		}
	}
}

func TestProjectStatusSerialWitnessWithMixedStorage(t *testing.T) {
	r := openSlotFixture(t, "witness")
	_, err := r.db.Exec(`INSERT INTO projects(id,title,created_at,updated_at) VALUES('p','P','now','now');
 UPDATE boards SET project_id='p' WHERE id='board';
 UPDATE task_cards SET child_mode='serial' WHERE id='rule'`)
	if err != nil {
		t.Fatal(err)
	}
	res, err := r.ExpandRecurrenceRule("generate", "rule", 1, "2020-01-02T00:00:00Z", 4)
	if err != nil {
		t.Fatal(err)
	}
	for _, i := range []int{1, 3} {
		if _, err = r.PatchTaskCard(res.Cards[i].ID, res.Cards[i].ID, 1, map[string]any{"flagged": true}); err != nil {
			t.Fatal(err)
		}
	}
	q := ProjectStatusCardQuery{ProjectID: "p", Now: "2020-01-03T00:00:00.000Z", Statuses: []string{"waiting", "in_progress"}}
	for _, merged := range []bool{false, true} {
		q.MergeWaitingRepeats = merged
		page, err := r.LoadProjectStatusCards(q)
		want := int64(3)
		if merged {
			want = 1
		}
		if err != nil || page.StatusCounts["waiting"] != want || page.StatusCounts["in_progress"] != 1 {
			t.Fatal(page.StatusCounts, err)
		}
	}
}
