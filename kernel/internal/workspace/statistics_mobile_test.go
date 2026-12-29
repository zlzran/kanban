package workspace

import (
	"fmt"
	"os"
	"testing"
	"time"
)

// Exercise the same snapshot path as mobilebridge without desktop disk caching.
func TestStatisticsMobileVolume(t *testing.T) {
	if os.Getenv("YS_STATS_MOBILE") != "1" {
		t.Skip("set YS_STATS_MOBILE=1")
	}
	r := openSlotFixture(t, "mobile-stats")
	for n := 0; n < 10; n++ {
		_, err := r.db.Exec(fmt.Sprintf(`INSERT INTO projects(id,title,created_at,updated_at) VALUES('p%[1]d','P','2020','2020');
 INSERT INTO boards(id,project_id,title,created_at,updated_at) VALUES('k%[1]d','p%[1]d','K','2020','2020');
 WITH RECURSIVE nums(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM nums WHERE i<10000)
 INSERT INTO workspace_items(id,board_id,status,sort,created_at,updated_at,due_at,flagged)
 SELECT 't%[1]d-'||i,'k%[1]d',CASE WHEN i%%4=0 THEN 'done' ELSE 'in_progress' END,i,'2026-01-01T12:00:00.000Z','2026-01-02T12:00:00.000Z','2026-01-01T09:00',i%%3=0 FROM nums;
 INSERT INTO task_cards(id,title) SELECT id,'Test' FROM workspace_items WHERE board_id='k%[1]d'`, n))
		if err != nil {
			t.Fatal(err)
		}
	}
	q := statsQuery()
	for _, days := range []int{7, 365} {
		q.Trend = &TaskTrendRequest{}
		for i := 0; i <= days; i++ {
			q.Trend.Bounds = append(q.Trend.Bounds, time.Date(2026, 1, 3-days+i, 0, 0, 0, 0, time.UTC).Format("2006-01-02T15:04:05.000Z"))
		}
		q.ProjectIDs = nil
		r.stats = &statisticsIndex{} // Measure both ranges without an earlier request warming the index.
		start := time.Now()
		if indexedRead(t, r, q).TotalCompletedCards != 25000 {
			t.Fatal("wrong total")
		}
		t.Log(days, "days initial", time.Since(start))
		q.ProjectIDs = []string{"p2", "p8"}
		start = time.Now()
		for i := 0; i < 20; i++ {
			if indexedRead(t, r, q).TotalCompletedCards != 5000 {
				t.Fatal("wrong selection")
			}
		}
		t.Log(days, "days two projects mean", time.Since(start)/20)
	}
	for _, metric := range []string{"started", "overdue", "backlog"} {
		q.Trend = &TaskTrendRequest{Metric: metric}
		start := time.Now()
		result := indexedRead(t, r, q)
		t.Log(metric, time.Since(start))
		if metric != "backlog" && len(result.Trend.Items) != 50 {
			t.Fatal(metric)
		}
	}
	// Do not rely on the uniform timestamps or flat hierarchy of the first sample.
	if _, err := r.db.Exec(`UPDATE workspace_items SET
 created_at=strftime('%Y-%m-%dT%H:%M:%fZ','2025-01-01','+'||(rowid*307%31536000)||' seconds'),
 due_at=strftime('%Y-%m-%dT%H:%M','2025-01-02','+'||(rowid*307%31536000)||' seconds'),
 parent_id=CASE WHEN sort%10=2 THEN 't'||substr(board_id,2)||'-'||(cast(sort as integer)-1) END
 WHERE card_type='task';
 INSERT INTO tags(id,title,created_at,updated_at) VALUES('t','Work','2025','2025');
 INSERT INTO card_tags SELECT id,'t' FROM workspace_items WHERE sort%5=0 AND card_type='task'`); err != nil {
		t.Fatal(err)
	}
	r.stats = &statisticsIndex{}
	q = statsQuery()
	start := time.Now()
	indexedRead(t, r, q)
	t.Log("mixed cold", time.Since(start))
	compareStats(t, r, q)

}

func TestStatisticsFlatScopeAndFallback(t *testing.T) {
	r := openSlotFixture(t, "flat-scope")
	exec := func(s string) {
		t.Helper()
		if _, err := r.db.Exec(s); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO projects(id,title,created_at,updated_at) VALUES('p','A','2020','2020'),('q','B','2020','2020');
 UPDATE boards SET project_id='p' WHERE id='board';
 INSERT INTO boards(id,project_id,title,created_at,updated_at) VALUES('other','q','Other','2020','2020');
 INSERT INTO cards(id,board_id,title,created_at,updated_at,flagged,due_at) VALUES
 ('a','board','A','2025-01-01','2026',1,'2025-02-01'),
 ('b','board','B','2026-01-01T10:00:00.000Z','2026',0,NULL),
 ('c','other','C','2025-01-01','2026',1,NULL);
 INSERT INTO tags(id,title,created_at,updated_at) VALUES('red','Red','2020','2020');
 INSERT INTO card_tags VALUES('a','red');
 UPDATE workspace_items SET available_at='2027-01-01' WHERE id='b'`)
	check := func(flat bool) {
		t.Helper()
		if got, e := r.flatStatistics(`["board","other"]`, false); e != nil || got != flat {
			t.Fatal(got, e)
		}
		for _, scope := range []string{"", "ordinary", "recurring"} {
			q := statsQuery()
			q.Trend.Scope = scope
			q.LockedProjectIDs = []string{"q"}
			compareStats(t, r, q)
			q.LockedProjectIDs = nil
			q.ProjectIDs = []string{"p", "q"}
			compareStats(t, r, q)
			q.Trend = &TaskTrendRequest{Scope: scope, Dimension: "tag", Bounds: q.Trend.Bounds[:2]}
			compareStats(t, r, q)
			q.Trend = &TaskTrendRequest{Scope: scope, Metric: "backlog"}
			compareStats(t, r, q)
		}
	}
	check(true)
	exec("UPDATE projects SET archived_at='2026' WHERE id='q'")
	check(true)
	exec("UPDATE boards SET execution_mode='serial' WHERE id='board'")
	check(false)
	exec("UPDATE boards SET execution_mode='parallel' WHERE id='board';UPDATE workspace_items SET parent_id='a' WHERE id='b'")
	check(false)
}

func TestStatisticsInitialRun(t *testing.T) {
	for _, values := range [][]string{nil, {""}, {"", "", ""}, {"b", "b", "b", "a", "b", "c"}, {"c", "c", "a", "b", "a"}, {"a", "a", "b", "b", "c"}} {
		var series stampSeries
		for _, s := range values {
			series.push(s)
		}
		series.seal()
		for _, cut := range []string{"", "a", "b", "c", "d"} {
			want := 0
			for _, s := range values {
				if s < cut {
					want++
				}
			}
			if series.count != len(values) || series.before(cut) != want {
				t.Fatalf("%q before %s: %+v, want %d", values, cut, series, want)
			}
		}
	}
}
