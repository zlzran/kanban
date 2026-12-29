package workspace

import (
	"fmt"
	"slices"
	"testing"
)

func TestNowOverdueQuota(t *testing.T) {
	r := openSlotFixture(t, "now-shortlist")
	for i := 0; i <= nowPoolLimit; i++ {
		due := "2026-12-23T08:00"
		if i == 0 {
			due = "2025-12-23T08:00"
		}
		if _, err := r.db.Exec("INSERT INTO cards (id,board_id,title,sort,due_at,created_at,updated_at) VALUES(?, 'board','Task',?,?,'2026-01-01','2026-01-01')", fmt.Sprint("item", i), i, due); err != nil {
			t.Fatal(err)
		}
	}
	q := NowCardQuery{Now: "2026-12-25T14:00"}
	now, _ := parseGlobalTime(q.Now)
	check := func(want bool, b nowBatch, excluded ...string) {
		t.Helper()
		ids, err := r.nowShortlist(q, now, b, true, nil, excluded, "")
		if err != nil {
			t.Fatal(err)
		}
		if slices.Contains(ids, "item0") != want {
			t.Fatalf("old task expected %v, got %v", want, ids)
		}
	}
	check(false, nowBatch{})
	check(true, nowBatch{}, "item1")
	check(true, nowBatch{IDs: []string{"item0"}})
	check(true, nowBatch{Seen: []string{"item1"}})
	old := "item0"
	q.FocusCardID = &old
	check(true, nowBatch{})
}

func TestNowShortlistWaitingMatchesGlobal(t *testing.T) {
	r := openSlotFixture(t, "now-waiting")
	if _, err := r.ExpandRecurrenceRule("now-generated", "rule", 1, "2020-01-02T00:00:00Z", 3); err != nil {
		t.Fatal(err)
	}
	for _, status := range []string{"in_progress", "staged"} {
		if _, err := r.db.Exec("UPDATE workspace_items SET status=? WHERE id='rule'", status); err != nil {
			t.Fatal(err)
		}
		full := waitingSQL("c", "b", "workspace_items", true, globalWaiting)
		scoped := waitingPredicate("c", "b", "workspace_items", true, globalWaiting, true)
		stamp := "2026-12-25T14:00"
		var count, mismatch int
		err := r.db.QueryRow("SELECT count(*),sum(("+full+") IS NOT ("+scoped+")) FROM cards c JOIN boards b ON b.id=c.board_id WHERE c.parent_id='rule'", stamp, stamp, stamp, stamp).Scan(&count, &mismatch)
		if err != nil || count != 3 || mismatch != 0 {
			t.Fatalf("%s: rows=%d mismatches=%d error=%v", status, count, mismatch, err)
		}
	}
}

func TestNowIndexedShortlistMatchesFallback(t *testing.T) {
	r := openSlotFixture(t, "now-index")
	_, err := r.db.Exec(`WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<60)
 INSERT INTO cards(id,board_id,title,created_at,updated_at,due_at,flagged)
 SELECT 'item'||i,'board','Task','2026','2026',
 CASE WHEN i<=24 THEN '2026-12-23T08:00' WHEN i=25 THEN NULL WHEN i=26 THEN '2026-01-01T00:00:00+08:00'
 ELSE '2025-01-01T08:00' END,i=27 FROM seq`)
	if err != nil {
		t.Fatal(err)
	}
	q := NowCardQuery{Now: "2026-12-25T14:00"}
	now, _ := parseGlobalTime(q.Now)
	read := func(skip []string) []string {
		ids, err := r.nowShortlist(q, now, nowBatch{IDs: []string{"item28"}}, false, nil, skip, "")
		if err != nil {
			t.Fatal(err)
		}
		slices.Sort(ids)
		if !slices.Contains(ids, "item25") || !slices.Contains(ids, "item27") || !slices.Contains(ids, "item28") {
			t.Fatal(ids)
		}
		return ids
	}
	full, short := read(nil), read([]string{"item1"})
	if _, err = r.db.Exec("DROP INDEX local_now_exceptions"); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(full, read(nil)) || !slices.Equal(short, read([]string{"item1"})) {
		t.Fatal("indexed candidates differ from fallback")
	}
}
