package workspace

import (
	"database/sql"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

func TestTaskTrend(t *testing.T) {
	path := filepath.Join(t.TempDir(), "trend.sqlite")
	createCardFixture(t, path)
	r, e := OpenReadWrite(path)
	if e != nil {
		t.Fatal(e)
	}
	defer r.Close()
	_, e = r.db.Exec(`UPDATE cards SET status='done',status_changed_at='2026-01-02T00:00:00.000Z',repeat_instance=1 WHERE id='root-1';
 WITH RECURSIVE nums(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM nums WHERE n<52)
 INSERT INTO cards(id,board_id,created_at,updated_at) SELECT 'extra'||n,'kanban-a','2026-01-03T00:00:00.000Z','2026-01-03T00:00:00.000Z' FROM nums`)
	if e != nil {
		t.Fatal(e)
	}
	bounds := []string{}
	for i := 0; i <= 365; i++ {
		bounds = append(bounds, time.Date(2026, 1, 1+i, 0, 0, 0, 0, time.UTC).Format("2006-01-02T15:04:05.000Z"))
	}
	q := TaskStatisticsRequest{Now: bounds[3], TodayStart: bounds[2], WeekStart: bounds[0], MonthStart: bounds[0], YearStart: bounds[0], Trend: &TaskTrendRequest{Bounds: bounds}}
	read := func() TaskStatisticsSummary {
		t.Helper()
		v, e := r.LoadTaskStatistics(q)
		if e != nil {
			t.Fatal(e)
		}
		return v
	}
	s := read()
	days := map[int]TaskTrendDay{}
	for _, d := range s.Trend.Days {
		days[d.Index] = d
	}
	if days[0].Generated != 1 || days[1].Completed != 1 || s.WeekCompletedCards-s.TodayCompletedCards != 1 || days[2].Created != 52 {
		t.Fatalf("%+v %+v", days, s)
	}
	q.Trend = &TaskTrendRequest{Bounds: bounds[1:3], Metric: "completed"}
	if items := read().Trend.Items; len(items) != 1 || items[0].ID != "root-1" || !items[0].Generated {
		t.Fatal(items)
	}
	q.Trend = &TaskTrendRequest{Bounds: bounds[2:4], Metric: "created"}
	var hidden string
	if err := r.db.QueryRow("SELECT project_id FROM boards WHERE id='kanban-a'").Scan(&hidden); err != nil {
		t.Fatal(err)
	}
	q.LockedProjectIDs = []string{hidden}
	if len(read().Trend.Items) != 0 {
		t.Fatal("locked details")
	}
	q.Trend = &TaskTrendRequest{Bounds: bounds}
	for _, day := range read().Trend.Days {
		if day.Index == 2 && day.Created > 0 {
			t.Fatal("locked totals")
		}
	}
	q.LockedProjectIDs = nil
	q.Trend = &TaskTrendRequest{Bounds: bounds[2:4], Metric: "created"}
	a := read().Trend
	if len(a.Items) != 50 || a.Next == nil {
		t.Fatal(a)
	}
	q.Trend.Before = a.Next
	b := read().Trend
	if len(b.Items) != 2 || b.Next != nil || b.Items[0].ID >= a.Next.ID {
		t.Fatal(b)
	}
	// Reopening removes the old completion. Completing again moves it to its new day.
	q.Trend = &TaskTrendRequest{Bounds: bounds}
	for _, status := range []string{"in_progress", "done"} {
		if _, e = r.db.Exec("UPDATE cards SET status=?,status_changed_at=? WHERE id='root-1'", status, bounds[3]); e != nil {
			t.Fatal(e)
		}
		got := read()
		count := 0
		for _, day := range got.Trend.Days {
			if day.Completed > 0 && day.Index != 3 {
				t.Fatal(day)
			}
			count += day.Completed
		}
		if (status == "done" && count != 1) || (status == "in_progress" && count != 0) {
			t.Fatal(status, count)
		}
	}
	q.Trend = &TaskTrendRequest{Bounds: bounds[2:4], Metric: "created"}
	q.ProjectIDs = []string{"hidden"}
	if len(read().Trend.Items) != 0 {
		t.Fatal("scope")
	}
	q.Trend.Bounds = []string{bounds[1], bounds[0]}
	if _, e = r.LoadTaskStatistics(q); e == nil {
		t.Fatal("invalid range")
	}
}

func BenchmarkTaskTrend(b *testing.B) {
	path := filepath.Join(b.TempDir(), "trend.sqlite")
	raw, e := os.ReadFile("empty_workspace.sql")
	if e != nil {
		b.Fatal(e)
	}
	db, e := sql.Open("sqlite", path)
	if e != nil {
		b.Fatal(e)
	}
	_, e = db.Exec(string(raw) + `
 INSERT INTO metadata(key,value) VALUES('replica_id','trend-test');
 INSERT INTO projects(id,title,created_at,updated_at) VALUES('p','P','now','now');
 INSERT INTO boards(id,project_id,title,created_at,updated_at) VALUES('b','p','B','now','now');
 WITH RECURSIVE nums(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM nums WHERE n<100000)
 INSERT INTO cards(id,board_id,title,created_at,updated_at,status,execution_status)
 SELECT 't'||n,'b','Task',date('2026-01-01','+'||(n%365)||' days')||'T10:00:00.000Z','2026-12-31T10:00:00.000Z','done','done' FROM nums;`)
	if e != nil {
		b.Fatal(e)
	}
	db.Close()
	r, e := OpenReadWrite(path)
	if e != nil {
		b.Fatal(e)
	}
	defer r.Close()
	b.Run("cumulative-page", func(b *testing.B) {
		now := "2027-01-01T00:00:00.000Z"
		q := TaskStatisticsRequest{Now: now, TodayStart: now, WeekStart: now, MonthStart: now, YearStart: now, Trend: &TaskTrendRequest{Metric: "totalCompletedCards"}}
		for i := 0; i < b.N; i++ {
			s, e := r.LoadTaskStatistics(q)
			if e != nil || len(s.Trend.Items) != 50 || s.Trend.Next == nil {
				b.Fatal(e)
			}
		}
	})
	for _, n := range []int{0, 7, 365} {
		b.Run(strconv.Itoa(n), func(b *testing.B) {
			now := "2027-01-01T00:00:00.000Z"
			q := TaskStatisticsRequest{Now: now, TodayStart: now, WeekStart: now, MonthStart: now, YearStart: now}
			if n > 0 {
				q.Trend = &TaskTrendRequest{}
				for i := n; i >= 0; i-- {
					q.Trend.Bounds = append(q.Trend.Bounds, time.Date(2027, 1, 1-i, 0, 0, 0, 0, time.UTC).Format("2006-01-02T15:04:05.000Z"))
				}
			}
			for i := 0; i < b.N; i++ {
				s, e := r.LoadTaskStatistics(q)
				if e != nil || s.TotalCompletedCards != 100000 {
					b.Fatal(e, s.TotalCompletedCards)
				}
			}
		})
	}
}

func TestStatisticsCurrentDetailsMatchCounters(t *testing.T) {
	path := filepath.Join(t.TempDir(), "current.sqlite")
	createCardFixture(t, path)
	r, e := OpenReadWrite(path)
	if e != nil {
		t.Fatal(e)
	}
	defer r.Close()
	_, e = r.db.Exec(`UPDATE cards SET flagged=1,due_at='2026-01-01T08:00',available_at='2026-01-10T08:00' WHERE id='root-1';
 UPDATE cards SET status='done',status_changed_at='2020-01-01T00:00:00.000Z' WHERE id='root-2';
 INSERT INTO cards(id,board_id,created_at,updated_at) VALUES('ready','kanban-a','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');`)
	if e != nil {
		t.Fatal(e)
	}
	now := "2026-01-04T00:00:00.000Z"
	q := TaskStatisticsRequest{Now: now, TodayStart: now, WeekStart: now, MonthStart: now, YearStart: now}
	s, e := r.LoadTaskStatistics(q)
	if e != nil {
		t.Fatal(e)
	}
	for metric, want := range map[string]int64{"important": s.Important, "started": s.Started, "overdue": s.Overdue, "importantOverdue": s.ImportantOverdue, "totalCompletedCards": s.TotalCompletedCards} {
		q.Trend = &TaskTrendRequest{Metric: metric}
		page, e := r.LoadTaskStatistics(q)
		if e != nil {
			t.Fatal(metric, e)
		}
		if want == 0 || int64(len(page.Trend.Items)) != want {
			t.Fatal(metric, want, page.Trend.Items)
		}
		for _, v := range page.Trend.Items {
			if metric == "started" && v.ID == "root-1" {
				t.Fatal("waiting task counted as started")
			}
			if metric == "importantOverdue" && v.ID != "root-1" {
				t.Fatal("unexpected important overdue task")
			}
		}
	}
}

func TestTaskDetailsShareParentEligibilityAcrossPages(t *testing.T) {
	path := filepath.Join(t.TempDir(), "siblings.sqlite")
	createCardFixture(t, path)
	r, err := OpenReadWrite(path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	_, err = r.db.Exec(`UPDATE cards SET flagged=0;
 WITH RECURSIVE nums(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM nums WHERE n<75)
 INSERT INTO cards(id,board_id,parent_id,flagged,created_at,updated_at)
 SELECT 'sibling-'||n,'kanban-a','root-1',1,'2026-01-05T00:00:00.000Z','2026-01-05T00:00:00.000Z' FROM nums`)
	if err != nil {
		t.Fatal(err)
	}
	now := "2026-01-06T00:00:00.000Z"
	q := TaskStatisticsRequest{Now: now, TodayStart: now, WeekStart: now, MonthStart: now, YearStart: now, Trend: &TaskTrendRequest{Bounds: []string{"2026-01-05T00:00:00.000Z", now}}}
	read := func() TaskStatisticsSummary {
		t.Helper()
		s, e := r.LoadTaskStatistics(q)
		if e != nil {
			t.Fatal(e)
		}
		return s
	}
	s := read()
	if !s.Trend.SupportsDetails || s.Important != 75 {
		t.Fatal(s)
	}
	q.Trend = &TaskTrendRequest{Metric: "important"}
	first := read().Trend
	if len(first.Items) != 50 || first.Next == nil {
		t.Fatal(first)
	}
	q.Trend.Before = first.Next
	if second := read().Trend; len(second.Items) != 25 || second.Next != nil {
		t.Fatal(second)
	}
	_, err = r.db.Exec("UPDATE cards SET status='done' WHERE id='root-1'")
	if err != nil {
		t.Fatal(err)
	}
	q.Trend.Before = nil
	if len(read().Trend.Items) != 0 {
		t.Fatal("filtered parent must still hide children")
	}
}

func TestTaskBacklog(t *testing.T) {
	path := filepath.Join(t.TempDir(), "backlog.sqlite")
	createCardFixture(t, path)
	r, e := OpenReadWrite(path)
	if e != nil {
		t.Fatal(e)
	}
	defer r.Close()
	_, e = r.db.Exec(`CREATE TABLE IF NOT EXISTS focus_records(target_type TEXT,target_id TEXT,completed_at TEXT);
 UPDATE cards SET flagged=1,created_at='2025-01-01T00:00:00Z',due_at='2026-01-01T08:00',available_at='2026-01-10T08:00' WHERE id='root-1';
 UPDATE cards SET repeat_instance=1,due_at='2026-01-04T08:00' WHERE id='root-2';`)
	if e != nil {
		t.Fatal(e)
	}
	now := "2026-01-04T12:00"
	q := TaskStatisticsRequest{Now: now, TodayStart: now, WeekStart: now, MonthStart: now, YearStart: now, Trend: &TaskTrendRequest{Metric: "backlog"}}
	s, e := r.LoadTaskStatistics(q)
	if e != nil {
		t.Fatal(e)
	}
	b := s.Trend.Backlog
	if b.Counts["today"] != 1 || b.Counts["d1"] != 1 || b.Counts["stale"] != 1 || b.Counts["future"] != 2 || len(b.Groups) == 0 {
		t.Fatal(b)
	}
	for k, n := range b.Counts {
		q.Trend.Bucket = k
		d, e := r.LoadTaskStatistics(q)
		if e != nil || len(d.Trend.Items) != n {
			t.Fatal(k, n, e)
		}
	}
	for _, g := range b.Groups {
		q.Trend.Bucket = g.Kind
		q.Trend.GroupID = g.ID
		d, e := r.LoadTaskStatistics(q)
		if e != nil || len(d.Trend.Items) != g.Count {
			t.Fatal(g, e)
		}
	}
	q.Trend = &TaskTrendRequest{Metric: "backlog", Scope: "ordinary"}
	s, e = r.LoadTaskStatistics(q)
	if e != nil || s.Trend.Backlog.Counts["today"] != 0 {
		t.Fatal(e)
	}
}

func TestTaskBacklogRecurring(t *testing.T) {
	path := filepath.Join(t.TempDir(), "rules.sqlite")
	createCardFixture(t, path)
	r, err := OpenReadWrite(path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	_, err = r.db.Exec(`CREATE TABLE IF NOT EXISTS focus_records(target_type TEXT,target_id TEXT,completed_at TEXT);
 INSERT INTO cards(id,board_id,card_type,created_at,updated_at) VALUES('generator','kanban-a','recurrence_rule','2025-01-01','2025-01-01');
 UPDATE cards SET flagged=1,created_at='2025-01-01T00:00:00Z',generated_by_rule_id='generator',due_at='2026-01-01T09:00' WHERE id IN ('root-1','root-2');
 INSERT INTO focus_records(target_type,target_id,completed_at) VALUES('card','root-1','2026-01-07T10:00:00.000Z');`)
	if err != nil {
		t.Fatal(err)
	}
	now := "2026-01-08T12:00"
	q := TaskStatisticsRequest{Now: now, TodayStart: now, WeekStart: now, MonthStart: now, YearStart: now, Trend: &TaskTrendRequest{Metric: "backlog", Scope: "recurring"}}
	s, err := r.LoadTaskStatistics(q)
	if err != nil {
		t.Fatal(err)
	}
	b := s.Trend.Backlog
	if b.Counts["d4"] != 2 || b.Counts["stale"] != 1 || len(b.Groups) != 3 {
		t.Fatal(b)
	}
	q.Trend.Bucket = "rule"
	q.Trend.GroupID = "generator"
	d, err := r.LoadTaskStatistics(q)
	if err != nil || len(d.Trend.Items) != 2 {
		t.Fatal(d, err)
	}
	q.Trend.Scope = "ordinary"
	d, err = r.LoadTaskStatistics(q)
	if err != nil || len(d.Trend.Items) != 0 {
		t.Fatal(d, err)
	}
}
