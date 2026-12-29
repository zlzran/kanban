package workspace

import (
	"reflect"
	"testing"
)

func TestSlotViews(t *testing.T) {
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	a, b := openSlotFixture(t, "packed"), openSlotFixture(t, "full")
	_, e := b.db.Exec("UPDATE metadata SET value='plain' WHERE key='sync_v2_generation'")
	check(e)
	now := "2020-01-01T01:00:00Z"
	var sets [][][]string
	for _, r := range []*Repository{a, b} {
		batch, e := r.ExpandRecurrenceRule("slot-views", "rule", 1, now, 100)
		check(e)
		if len(batch.Cards) != 62 {
			t.Fatal(len(batch.Cards))
		}
		id := batch.Cards[0].ID
		_, e = r.PatchTaskCard("slot-flag", id, 1, map[string]any{"flagged": true, "title": "Solo", "content": "body"})
		check(e)
		other := batch.Cards[1].ID
		_, e = r.PatchTaskCard("slot-delete", other, 1, map[string]any{"status": "deleted", "lifecycleStatus": "deleted", "executionStatus": "in_progress", "statusBeforeDelete": "in_progress"})
		check(e)
		_, e = r.RestoreTaskCard("slot-restore", other, 2)
		check(e)
		q := CalendarCardQuery{Statuses: []string{"in_progress", "waiting", "staged", "done", "abandoned"}, Now: now, RangeStart: "2019-12-31T00:00:00Z", RangeEnd: "2020-01-02T23:59:59Z", Limit: 20}
		var pages [][]string
		add := func(p GlobalCardPage, e error) {
			check(e)
			var ids []string
			for _, c := range p.Cards {
				ids = append(ids, c.ID)
			}
			pages = append(pages, ids)
		}
		for i := 0; i < 6; i++ {
			page, e := r.LoadCalendarCards(q)
			add(page, e)
			if page.NextCursor == nil {
				break
			}
			q.Cursor = page.NextCursor
		}
		q.Cursor = nil
		q.SlotMode = "month"
		q.SlotLimit = 3
		add(r.LoadCalendarCards(q))
		for _, merge := range []bool{true, false} {
			add(r.LoadScheduleCards(ScheduleCardQuery{Now: now, Statuses: q.Statuses, MergeRepeats: merge, Limit: 100}))
		}
		if len(pages[0]) == 0 {
			t.Fatal("no calendar")
		}
		sets = append(sets, pages)
	}
	if !reflect.DeepEqual(sets[0], sets[1]) {
		for i, p := range sets[0] {
			if i >= len(sets[1]) || !reflect.DeepEqual(p, sets[1][i]) {
				t.Errorf("page %d differs", i)
			}
		}
		t.Fail()
	}
}

func TestSlotFloatingDueParity(t *testing.T) {
	for _, unit := range []string{"minute", "hour", "day"} {
		t.Run(unit, func(t *testing.T) {
			a, b := openSlotFixture(t, "packed"), openSlotFixture(t, "full")
			check := func(e error) {
				t.Helper()
				if e != nil {
					t.Fatal(e)
				}
			}
			_, e := b.db.Exec("UPDATE metadata SET value='plain' WHERE key='sync_v2_generation'")
			check(e)
			var expected []string
			for _, r := range []*Repository{a, b} {
				_, e = r.db.Exec("UPDATE cards SET repeat_unit=?,repeat_start='2020-01-01T23:50', repeat_due_enabled=1,repeat_due_interval=50,repeat_due_unit='minute' WHERE id='rule'", unit)
				check(e)
				batch, e := r.ExpandRecurrenceRule("floating-run", "rule", 1, "2020-01-11T23:50", 100)
				check(e)
				if len(batch.Cards) < 10 {
					t.Fatal("too few cards")
				}
				if r == a {
					var slots int
					check(r.db.QueryRow("SELECT count(*) FROM ys_slots").Scan(&slots))
					if slots != len(batch.Cards) {
						t.Fatal(slots)
					}
				}
				var got []string
				for _, c := range batch.Cards {
					var due, trigger string
					check(r.db.QueryRow("SELECT trigger_at,due_at FROM cards WHERE id=?", c.ID).Scan(&trigger, &due))
					if due != *c.DueAt || trigger != *c.TriggerAt {
						t.Fatal("schedule mismatch")
					}
					got = append(got, c.ID, trigger, due)
				}
				if r == a {
					expected = got
				} else if !reflect.DeepEqual(got, expected) {
					t.Fatal("full and compact differ")
				}
			}
		})
	}
}

func TestMonthlyPreviewWithCompactOccurrencesHidden(t *testing.T) {
	r := openSlotFixture(t, "month")
	now := "2020-01-01T01:00:00Z"
	if _, err := r.ExpandRecurrenceRule("month-slots", "rule", 1, now, 100); err != nil {
		t.Fatal(err)
	}
	_, err := r.db.Exec(`WITH RECURSIVE seq(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM seq WHERE n<167)
 INSERT INTO cards(id,board_id,title,available_at,created_at,updated_at)
 SELECT 'event-'||n,'board','Ordinary',date('2020-01-01','+'||(n/4)||' days')||'T10:00','2020','2020' FROM seq;
 INSERT INTO cards(id,board_id,title,status,execution_status,created_at,updated_at) VALUES('closed','board','Closed','done','done','2020','2020');
 INSERT INTO cards(id,board_id,parent_id,title,available_at,created_at,updated_at) VALUES('hidden-child','board','closed','Hidden','2020-01-01T08:00','2020','2020')`)
	if err != nil {
		t.Fatal(err)
	}
	q := CalendarCardQuery{Statuses: []string{"in_progress", "waiting"}, Now: now, RangeStart: "2019-12-31T00:00:00Z", RangeEnd: "2020-02-12T23:59:59Z", Limit: 126, SlotMode: "month", SlotLimit: 3, ExcludeRepeats: true}
	page, err := r.LoadCalendarCards(q)
	if err != nil {
		t.Fatal(err)
	}
	if page.Total != 168 || len(page.Cards) != 126 || len(page.CalendarSlotCounts) != 42 || page.NextCursor != nil {
		t.Fatalf("total %d, previews %d, days %d, cursor %v", page.Total, len(page.Cards), len(page.CalendarSlotCounts), page.NextCursor)
	}
	for _, count := range page.CalendarSlotCounts {
		if count != 4 {
			t.Fatalf("unexpected day count %d", count)
		}
	}
	q.DetailSlot = "2020-01-01"
	page, err = r.LoadCalendarCards(q)
	if err != nil || len(page.Cards) != 4 {
		t.Fatalf("detail: %d %v", len(page.Cards), err)
	}
}
