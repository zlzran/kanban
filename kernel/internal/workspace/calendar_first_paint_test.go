package workspace

import (
	"reflect"
	"testing"
	"time"
)

func TestCalendarDenseFirstPaint(t *testing.T) {
	r := openSlotFixture(t, "first-paint")
	_, err := r.db.Exec(`UPDATE workspace_items SET repeat_paused=1 WHERE id='rule';
 WITH RECURSIVE seq(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM seq WHERE n<9999)
 INSERT INTO cards(id,board_id,title,created_at,updated_at,available_at,flagged)
 SELECT printf('bench-%05d',n),'board','task','2026','2026',printf('2026-05-%02dT%02d:%02d',1+n%7,(n/7)%24,(n/168)%60),n%13=0 FROM seq`)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Date(2026, 5, 1, 0, 0, 0, 0, time.Local)
	q := CalendarCardQuery{
		Now: start.Format(time.RFC3339), RangeStart: start.Format(time.RFC3339),
		RangeEnd: start.AddDate(0, 0, 7).Add(-time.Millisecond).Format(time.RFC3339Nano),
		Statuses: []string{"waiting", "in_progress", "done", "staged", "abandoned"},
		SlotMode: "time", SlotLimit: 2, Limit: 120,
	}
	read := func(query CalendarCardQuery) GlobalCardPage {
		t.Helper()
		s, end, err := r.ReadSnapshot(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		defer end()
		began := time.Now()
		got, err := s.LoadCalendarCards(query)
		if err != nil {
			t.Fatal(err)
		}
		t.Logf("mode=%s capacity=%d cursor=%v elapsed=%v", query.SlotMode, query.SlotLimit, query.Cursor, time.Since(began))
		// A repository without shared stats always seeks via SQLite.
		want, err := (&Repository{db: s.db}).LoadCalendarCards(query)
		if err != nil || !reflect.DeepEqual(got, want) {
			t.Fatal("calendar differs from direct SQL", err)
		}
		return got
	}
	week := q
	seen := map[string]bool{}
	for {
		page := read(week)
		if page.Total != 10000 || len(r.stats.calendar.pages) != 1 {
			t.Fatal("expected one week ranking", page.Total)
		}
		for _, card := range page.Cards {
			if seen[card.ID] {
				t.Fatal("duplicate", card.ID)
			}
			seen[card.ID] = true
		}
		if page.NextCursor == nil {
			break
		}
		week.Cursor, week.Limit = page.NextCursor, 240
	}
	if len(seen) != 7*48*2 {
		t.Fatal("incomplete week", len(seen))
	}

	// More than 2048 visible rows. A deep cursor must use the SQL tail,
	// and must never poison a subsequent first page.
	wide := q
	wide.SlotLimit = 9
	first := read(wide)
	deep := wide
	deep.Cursor = &GlobalCardCursor{Time: "2026", ID: "bench-06400"}
	if len(read(deep).Cards) == 0 || !reflect.DeepEqual(first, read(wide)) {
		t.Fatal("lost tail or first page")
	}

	month := q
	month.SlotMode = "month"
	month.RangeEnd = start.AddDate(0, 0, 42).Add(-time.Millisecond).Format(time.RFC3339Nano)
	page := read(month)
	if len(page.Cards) != 14 || page.Total != 10000 || len(page.CalendarSlotCounts) != 7 {
		t.Fatal("wrong month preview")
	}
	if _, err := r.db.Exec("UPDATE workspace_items SET available_at='2027-05-01T09:00' WHERE id='bench-00000'"); err != nil {
		t.Fatal(err)
	}
	for _, query := range []CalendarCardQuery{q, month} {
		if read(query).Total != 9999 {
			t.Fatal("rescheduled card retained", query.SlotMode)
		}
	}
}
