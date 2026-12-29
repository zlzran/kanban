package workspace

import (
	"database/sql"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestPlanningVolume(t *testing.T) {
	if testing.Short() {
		t.Skip()
	}
	f := filepath.Join(t.TempDir(), "volume.sqlite")
	createCardFixture(t, f)
	db, err := sql.Open("sqlite", f)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<190000)
 INSERT INTO cards(id,board_id,parent_id,repeat_instance,due_at,created_at,updated_at)
 SELECT 'v'||n,board_id,CASE WHEN n<=148000 THEN 'root-1' END,n<=148000,strftime('%Y-%m-%dT%H:%M:00Z','2026-01-01','+'||n||' minutes'),created_at,updated_at FROM seq,cards WHERE id='root-1';
 CREATE INDEX volume_available ON cards(available_at); CREATE INDEX volume_trigger ON cards(trigger_at); CREATE INDEX volume_rule ON cards(repeat_start); CREATE INDEX volume_parent ON cards(parent_id);
 CREATE INDEX volume_due ON cards(due_at,id);
 CREATE INDEX volume_schedule ON cards(CASE WHEN repeat_instance=1 THEN COALESCE(trigger_at,available_at,due_at) ELSE COALESCE(available_at,due_at) END DESC,id);`)
	if err == nil {
		_, err = db.Exec(strings.ReplaceAll(calendarOrdinaryIndexes, "workspace_items", "cards"))
	}
	db.Close()
	if err != nil {
		t.Fatal(err)
	}
	r, err := OpenReadOnly(f)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	// A week with 9,760 instances followed by 320 ordinary tasks.
	for _, exclude := range []bool{false, true} {
		q := CalendarCardQuery{Now: "2026-04-07T00:00:00Z", RangeStart: "2026-04-07T00:01:00Z", RangeEnd: "2026-04-14T00:00:00Z", Statuses: []string{"waiting", "in_progress"}, ExcludeRepeats: exclude, Limit: 120}
		start := time.Now()
		page, err := r.LoadCalendarCards(q)
		if err != nil {
			t.Fatal(err)
		}
		t.Log("week first page", exclude, page.Total, time.Since(start))
		want := int64(10080)
		if exclude {
			want = 320
		}
		var byDay int64
		for _, count := range page.CalendarDayCounts {
			byDay += count
		}
		if byDay != want || page.Total != want || len(page.Cards) != 120 || page.NextCursor == nil {
			t.Fatalf("unexpected week total %d", page.Total)
		}
		if exclude {
			seen := map[string]bool{}
			for {
				for _, card := range page.Cards {
					if card.RepeatInstance || seen[card.ID] {
						t.Fatalf("unexpected week card %s", card.ID)
					}
					seen[card.ID] = true
				}
				if page.NextCursor == nil {
					break
				}
				q.Cursor = page.NextCursor
				q.Limit = 240
				page, err = r.LoadCalendarCards(q)
				if err != nil {
					t.Fatal(err)
				}
			}
			if len(seen) != 320 {
				t.Fatalf("missing ordinary tasks: %d", len(seen))
			}
			t.Log("week full filtered", len(seen), time.Since(start))
		}
	}
	var reference []GlobalCardPage
	for pass, merge := range []bool{false, true, true} {
		if pass == 2 {
			writer, e := sql.Open("sqlite", f)
			if e != nil {
				t.Fatal(e)
			}
			_, e = writer.Exec(strings.ReplaceAll(timelineIndexes, "workspace_items", "cards"))
			writer.Close()
			if e != nil {
				t.Fatal(e)
			}
		}
		q := OverdueCardQuery{Statuses: []string{"waiting", "in_progress"}, Now: "2026-12-01T00:00:00Z", MergeRepeats: merge, Limit: 60}
		start := time.Now()
		p, err := r.LoadOverdueCards(q)
		if err != nil {
			t.Fatal(err)
		}
		t.Log("overdue", merge, "indexed", pass == 2, p.Total, time.Since(start))
		start = time.Now()
		s, err := r.LoadScheduleCards(ScheduleCardQuery{Now: q.Now, Statuses: q.Statuses, MergeRepeats: merge, Limit: 60})
		if err != nil {
			t.Fatal(err)
		}
		t.Log("schedule", merge, "indexed", pass == 2, s.Total, time.Since(start))
		if pass == 1 {
			reference = []GlobalCardPage{p, s}
		}
		if pass == 2 && !reflect.DeepEqual(reference, []GlobalCardPage{p, s}) {
			t.Fatal("timeline index changed large pages")
		}
		want := int64(190000)
		if merge {
			want = 42001
		}
		if len(p.Cards) != 60 || len(s.Cards) != 60 || p.Total != want || s.Total != want {
			t.Fatal("unexpected page")
		}
	}
}

func TestPlanningPagesAcrossAnchor(t *testing.T) {
	f := filepath.Join(t.TempDir(), "pages.sqlite")
	createCardFixture(t, f)
	db, err := sql.Open("sqlite", f)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`UPDATE cards SET status='done' WHERE id='root-2';
 INSERT INTO cards(id,board_id,parent_id,due_at,created_at,updated_at)
 SELECT x,board_id,CASE WHEN x='hidden' THEN 'root-2' END,
 CASE WHEN x IN ('a','b') THEN '2026-01-02T00:00' ELSE '2026-01-01T09:00' END,created_at,updated_at
 FROM cards CROSS JOIN (SELECT 'a' x UNION ALL SELECT 'b' UNION ALL SELECT 'c' UNION ALL SELECT 'd' UNION ALL SELECT 'hidden') WHERE id='root-1'`)
	db.Close()
	if err != nil {
		t.Fatal(err)
	}
	r, err := OpenReadOnly(f)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	for _, merge := range []bool{false, true} {
		q := ScheduleCardQuery{Now: "2026-01-02T12:00:00Z", Statuses: []string{"waiting", "in_progress"}, MergeRepeats: merge, Limit: 1}
		for i, id := range []string{"a", "b", "c", "d"} {
			page, err := r.LoadScheduleCards(q)
			if err != nil {
				t.Fatal(err)
			}
			if len(page.Cards) != 1 || page.Cards[0].ID != id || (page.NextCursor == nil) != (i == 3) || (i == 0 && page.Total != 4) {
				t.Fatalf("merge %v, expected %s, got %#v", merge, id, page)
			}
			q.Cursor = page.NextCursor
		}
	}
}

func TestTimelineIndexPreservesFamilyWinners(t *testing.T) {
	f := filepath.Join(t.TempDir(), "family.sqlite")
	createCardFixture(t, f)
	db, err := sql.Open("sqlite", f)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, err = db.Exec(`INSERT INTO cards(id,board_id,parent_id,repeat_instance,generated_by_rule_id,status,due_at,created_at,updated_at)
 SELECT k,board_id,'root-1',1,CASE WHEN k<>'a' THEN 'root-1' END,
 CASE WHEN k='d' THEN 'done' ELSE 'in_progress' END,
 CASE WHEN k='c' THEN '2026-02-01T09:00' ELSE '2026-01-02T09:00' END,created_at,
 CASE WHEN k IN ('a','b') THEN '2026-01-02' ELSE '2026-01-03' END
 FROM cards CROSS JOIN (SELECT 'a' k UNION ALL SELECT 'b' UNION ALL SELECT 'c' UNION ALL SELECT 'd') WHERE id='root-1'`)
	if err != nil {
		t.Fatal(err)
	}
	read := func() []GlobalCardPage {
		r, e := OpenReadOnly(f)
		if e != nil {
			t.Fatal(e)
		}
		defer r.Close()
		q := OverdueCardQuery{Now: "2026-03-01T00:00:00Z", Statuses: []string{"waiting", "in_progress"}, ProjectIDs: []string{"project-a"}, MergeRepeats: true, DueFrom: "2026-01-01", DueThrough: "2026-01-31"}
		overdue, e := r.LoadOverdueCards(q)
		if e != nil {
			t.Fatal(e)
		}
		schedule, e := r.LoadScheduleCards(ScheduleCardQuery{Now: q.Now, Statuses: q.Statuses, MergeRepeats: true})
		if e != nil {
			t.Fatal(e)
		}
		if overdue.Total != 1 || schedule.Total != 1 || overdue.Cards[0].ID != "a" || schedule.Cards[0].ID != "c" {
			t.Fatal("incorrect family winner", overdue.Total, schedule.Total)
		}
		return []GlobalCardPage{overdue, schedule}
	}
	want := read()
	if _, err = db.Exec(strings.ReplaceAll(timelineIndexes, "workspace_items", "cards")); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(read(), want) {
		t.Fatal("index changed merged pages")
	}
}
