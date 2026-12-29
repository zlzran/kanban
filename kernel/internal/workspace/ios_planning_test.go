package workspace

import (
	"database/sql"
	"path/filepath"
	"testing"
)

func TestIOSMonthPreviewAndExpandedDate(t *testing.T) {
	file := filepath.Join(t.TempDir(), "month.sqlite")
	createCardFixture(t, file)
	db, err := sql.Open("sqlite", file)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`UPDATE cards SET available_at='2026-04-04T10:00', due_at='2026-04-04T12:00', updated_at='2026-04-03T10:00:00Z' WHERE id IN ('root-1','root-2','root-3');`)
	db.Close()
	if err != nil {
		t.Fatal(err)
	}
	r, err := OpenReadOnly(file)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	q := CalendarCardQuery{Statuses: []string{"in_progress", "waiting", "staged", "done", "abandoned"}, Now: "2026-04-01T12:00:00Z", RangeStart: "2026-04-01T00:00:00Z", RangeEnd: "2026-04-30T23:59:59Z", SlotMode: "month", SlotLimit: 2, Limit: 120}
	month, err := r.LoadCalendarCards(q)
	if err != nil {
		t.Fatal(err)
	}
	if len(month.Cards) != 2 || month.CalendarSlotCounts["2026-04-04"] != 3 {
		t.Fatalf("preview %d counts %v", len(month.Cards), month.CalendarSlotCounts)
	}
	q.DetailSlot = "2026-04-04"
	q.Limit = 2
	day, err := r.LoadCalendarCards(q)
	if err != nil || len(day.Cards) != 2 || day.NextCursor == nil {
		t.Fatalf("detail %d %v", len(day.Cards), err)
	}
	q.Cursor = day.NextCursor
	last, err := r.LoadCalendarCards(q)
	if err != nil || len(last.Cards) != 1 || last.NextCursor != nil || last.Cards[0].ID == day.Cards[0].ID || last.Cards[0].ID == day.Cards[1].ID {
		t.Fatalf("last %d %v", len(last.Cards), err)
	}
}
