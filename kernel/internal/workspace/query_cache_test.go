package workspace

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func TestStatusFileRecoveryAndStaleBoard(t *testing.T) {
	r := openSlotFixture(t, "status-file")
	path, root := statsPath(t, r), t.TempDir()
	if _, err := r.db.Exec(`INSERT INTO projects(id,title,created_at,updated_at) VALUES('p','P','now','now');
 UPDATE boards SET project_id='p' WHERE id='board';
 INSERT INTO cards(id,board_id,title,created_at,updated_at,status) VALUES('one','board','One','now','now','done')`); err != nil {
		t.Fatal(err)
	}
	r.stats.disk = &statsDisk{root: root}
	q := ProjectStatusCardQuery{ProjectID: "p", Now: "2026-01-01T00:00:00Z", Limit: 10, IncludeTagSetCounts: true}
	compareStatusSnapshot(t, r, q)
	r.stats.disk.close()
	f := statusFile("p", r.stats.status.scope)
	if r.stats.disk.readStatus(f) == nil || r.stats.disk.readStatus(statusFile("p", "different")) != nil {
		t.Fatal("status cache key")
	}
	next := statsReopen(t, path, root)
	snap, end, err := next.ReadSnapshot(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	b, err := snap.prepareStatus(q)
	end()
	if err != nil || b == nil || len(b.dirty) != 0 {
		t.Fatal("unchanged status partition not restored", err)
	}
	compareStatusSnapshot(t, next, q)
	if _, err := r.db.Exec("UPDATE workspace_items SET status='in_progress' WHERE id='one'"); err != nil {
		t.Fatal(err)
	}
	next = statsReopen(t, path, root)
	compareStatusSnapshot(t, next, q)
	next.stats.disk.close()
	if err := os.WriteFile(filepath.Join(root, f.name), []byte("partial"), 0600); err != nil {
		t.Fatal(err)
	}
	if next.stats.disk.readStatus(f) != nil {
		t.Fatal("damaged cache accepted")
	}
	compareStatusSnapshot(t, statsReopen(t, path, root), q)
}

func TestCalendarWindowCacheChanges(t *testing.T) {
	r := openSlotFixture(t, "calendar-window")
	q := CalendarCardQuery{Now: "2026-01-01T00:00:00Z", RangeStart: "2019-12-31T00:00:00Z", RangeEnd: "2020-01-31T23:59:59.999Z", Statuses: []string{"in_progress", "waiting", "done", "staged", "abandoned"}, SlotMode: "month", SlotLimit: 2}
	read := func() GlobalCardPage {
		t.Helper()
		s, end, e := r.ReadSnapshot(t.Context())
		if e != nil {
			t.Fatal(e)
		}
		defer end()
		actual, e := s.LoadCalendarCards(q)
		if e != nil {
			t.Fatal(e)
		}
		ref := &Repository{db: s.db}
		expected, e := ref.LoadCalendarCards(q)
		if e != nil || !reflect.DeepEqual(actual, expected) {
			t.Fatal("calendar differs from uncached snapshot", e)
		}
		return actual
	}
	exec := func(stmt string) {
		t.Helper()
		if _, e := r.db.Exec(stmt); e != nil {
			t.Fatal(e)
		}
	}
	exec("INSERT INTO cards(id,board_id,title,created_at,updated_at,due_at) VALUES('one','board','One','now','now','2020-01-02T12:00:00Z')")
	p := read()
	if len(r.stats.calendar.pages) != 1 || p.Total == 0 {
		t.Fatal("missing calendar cache")
	}
	p.CalendarSlotCounts["bad"] = 10
	q.Now = "2026-01-01T00:01:00Z"
	read()
	if len(r.stats.calendar.pages) != 1 {
		t.Fatal("clock-only refresh invalidated full status selection")
	}
	exec("UPDATE workspace_items SET due_at='2021-03-03T12:00:00Z' WHERE id='one'")
	if read().Total != p.Total-1 {
		t.Fatal("old due date retained")
	}
	exec("UPDATE workspace_items SET repeat_paused=1 WHERE id='rule'")
	read()
	exec("UPDATE workspace_items SET repeat_paused=0 WHERE id='rule'")
	read()
	if _, e := r.ExpandRecurrenceRule("generate", "rule", 1, "2020-01-02T00:00:00Z", 20); e != nil {
		t.Fatal(e)
	}
	read()
	q.SlotMode = ""
	read()
	read()
}

func TestCalendarDiskAndCursorCache(t *testing.T) {
	r := openSlotFixture(t, "calendar-disk")
	root := t.TempDir()
	r.stats.disk = &statsDisk{root: root}
	if _, err := r.ExpandRecurrenceRule("generate", "rule", 1, "2020-01-02T00:00:00Z", 40); err != nil {
		t.Fatal(err)
	}
	q := CalendarCardQuery{Now: "2026-01-01T00:00:00Z", RangeStart: "2019-12-31T00:00:00Z", RangeEnd: "2020-01-31T23:59:59.999Z", Statuses: []string{"in_progress", "waiting", "done", "staged", "abandoned"}, SlotMode: "month", SlotLimit: 2, Limit: 1}
	read := func(r *Repository) GlobalCardPage {
		t.Helper()
		s, end, e := r.ReadSnapshot(t.Context())
		if e != nil {
			t.Fatal(e)
		}
		defer end()
		got, e := s.LoadCalendarCards(q)
		if e != nil {
			t.Fatal(e)
		}
		ref := &Repository{db: s.db}
		want, e := ref.LoadCalendarCards(q)
		if e != nil || !reflect.DeepEqual(got, want) {
			t.Fatal("cached page differs from reference", e)
		}
		return got
	}
	first := read(r)
	r.stats.disk.close()
	if first.NextCursor == nil {
		t.Fatal("missing cursor")
	}
	next := statsReopen(t, statsPath(t, r), root)
	s, end, e := next.ReadSnapshot(t.Context())
	if e != nil {
		t.Fatal(e)
	}
	key, ok := s.calendarKey(q, false)
	end()
	if _, hit := next.stats.disk.readCalendar(key); !ok || !hit {
		t.Fatal("month not restored")
	}
	if !reflect.DeepEqual(read(next), first) {
		t.Fatal("month changed on restore")
	}
	q.Cursor = first.NextCursor
	read(next)
	read(next)
	if len(next.stats.calendar.pages) != 2 {
		t.Fatal("cursor not cached independently")
	}
	q.Cursor = nil
	if _, err := r.db.Exec("UPDATE workspace_items SET repeat_paused=1 WHERE id='rule'"); err != nil {
		t.Fatal(err)
	}
	after := statsReopen(t, statsPath(t, r), root)
	read(after)
	after.stats.disk.close()
	if err := os.WriteFile(filepath.Join(root, "month.calendar"), []byte("damaged"), 0600); err != nil {
		t.Fatal(err)
	}
	read(statsReopen(t, statsPath(t, r), root))
}
