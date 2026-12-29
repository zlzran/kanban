package workspace

import (
	"database/sql"
	"os"
	"path/filepath"
	"testing"
)

func TestFocusDistribution(t *testing.T) {
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	path := filepath.Join(t.TempDir(), "distribution.sqlite")
	schema, e := os.ReadFile("empty_workspace.sql")
	check(e)
	db, e := sql.Open("sqlite", path)
	check(e)
	_, e = db.Exec(string(schema) + `
 INSERT INTO metadata(key,value) VALUES('replica_id','distribution');
 INSERT INTO projects(id,title,created_at,updated_at) VALUES('a','A','now','now'),('b','B','now','now');
 INSERT INTO boards(id,project_id,title,created_at,updated_at) VALUES('bb','b','Moved','now','now');
 INSERT INTO cards(id,board_id,title,created_at,updated_at) VALUES('t','bb','Moved too','now','now');
 INSERT INTO focus_records(id,target_type,target_id,project_id,completed_at,minutes) VALUES
 ('1','project','a','a','2026-01-01T00:00:00.000Z',30),
 ('2','board','bb','a','2026-01-01T02:00:00.000Z',10),
 ('3','card','t','a','2026-01-01T03:00:00.000Z',15),
 ('legacy-project-a','project','a','a','2026-01-01T03:00:00.000Z',5),
 ('4','project','b','b','2026-01-01T04:00:00.000Z',30),
 ('5','global','global',NULL,'2026-01-01T05:00:00.000Z',10),
 ('6','project','a','a','2026-01-02T00:00:00.000Z',1);`)
	check(e)
	check(db.Close())
	r, e := OpenReadWrite(path)
	check(e)
	defer r.Close()
	start, end := "2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z"
	q := FocusStatisticsRequest{Distribution: &FocusDistributionRange{Start: start, End: end}, TodayStart: end, WeekStart: start, MonthStart: start, YearStart: start, IncludeJournals: true}
	verify := func(want map[string]float64, sessions int64) {
		t.Helper()
		s, e := r.LoadFocusStatistics(q)
		check(e)
		var total float64
		var count int64
		if len(s.ProjectTotals) != len(want) {
			t.Fatal(s)
		}
		for _, v := range s.ProjectTotals {
			if want[v.ProjectID] != v.Minutes {
				t.Fatal(v)
			}
			total += v.Minutes
			count += v.Sessions
		}
		var minutes float64
		var visits int64
		for _, day := range s.Days {
			if len(day.Date) != 10 {
				t.Fatal(day)
			}
			minutes += day.Minutes
			visits += day.Sessions
		}
		if minutes != total || visits != count {
			t.Fatal(s.Days, s.ProjectTotals)
		}
		if total != s.WeekMinutes-s.TodayMinutes || count != sessions || count != s.WeekSessions-s.TodaySessions {
			t.Fatal(s)
		}
	}
	verify(map[string]float64{"a": 60, "b": 30, "": 10}, 5)
	rows, err := r.FocusHistory(FocusHistoryQuery{Start: start, End: end, UnassignedOnly: true})
	check(err)
	if len(rows) != 1 || rows[0].ID != "5" {
		t.Fatal(rows)
	}
	rows, err = r.FocusHistory(FocusHistoryQuery{Start: start, End: end, ProjectIDs: []string{"a"}, LockedProjectIDs: []string{"b"}})
	check(err)
	if len(rows) != 1 || rows[0].ID != "1" {
		t.Fatal(rows)
	}
	q.ProjectIDs = []string{"a", "b"}
	verify(map[string]float64{"a": 60, "b": 30}, 4)
	q.ProjectIDs = []string{"a"}
	verify(map[string]float64{"a": 60}, 3)
	q.LockedProjectIDs = []string{"b"}
	verify(map[string]float64{"a": 35}, 1)
	q.LockedProjectIDs = []string{"a"}
	verify(map[string]float64{}, 0)
	q.LockedProjectIDs = nil
	q.ProjectIDs = nil
	_, e = r.db.Exec("UPDATE focus_records SET project_id='b',target_type='project',target_id='b' WHERE id='5'")
	check(e)
	verify(map[string]float64{"a": 60, "b": 40}, 5)
}

func BenchmarkFocusDistribution(b *testing.B) {
	path := filepath.Join(b.TempDir(), "distribution.sqlite")
	schema, err := os.ReadFile("empty_workspace.sql")
	if err != nil {
		b.Fatal(err)
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		b.Fatal(err)
	}
	_, err = db.Exec(string(schema) + `
 INSERT INTO metadata(key,value) VALUES('replica_id','distribution');
 WITH RECURSIVE nums(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM nums WHERE n<20)
 INSERT INTO projects(id,title,created_at,updated_at) SELECT 'p'||n,'P'||n,'now','now' FROM nums;
 WITH RECURSIVE nums(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM nums WHERE n<100000)
 INSERT INTO focus_records(id,target_type,target_id,project_id,completed_at,minutes)
 SELECT 'f'||n,'project','p'||(1+n%20),'p'||(1+n%20),date('2026-01-01','+'||(n%365)||' days')||'T10:00:00.000Z',1 FROM nums;`)
	if err != nil {
		b.Fatal(err)
	}
	db.Close()
	r, err := OpenReadWrite(path)
	if err != nil {
		b.Fatal(err)
	}
	defer r.Close()
	end := "2027-01-01T00:00:00.000Z"
	for _, start := range []string{"", "2026-12-25T00:00:00.000Z", "2026-01-01T00:00:00.000Z"} {
		b.Run("from"+start, func(b *testing.B) {
			q := FocusStatisticsRequest{TodayStart: end, WeekStart: "2026-12-25T00:00:00.000Z", MonthStart: "2026-12-01T00:00:00.000Z", YearStart: "2026-01-01T00:00:00.000Z"}
			if start != "" {
				q.Distribution = &FocusDistributionRange{Start: start, End: end}
			}
			for i := 0; i < b.N; i++ {
				s, err := r.LoadFocusStatistics(q)
				if err != nil || s.TotalSessions != 100000 || (start != "" && len(s.ProjectTotals) != 20) {
					b.Fatal(err, s)
				}
			}
		})
	}
}
