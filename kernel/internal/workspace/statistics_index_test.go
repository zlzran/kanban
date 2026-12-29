package workspace

import (
	"context"
	"fmt"
	"os"
	"reflect"
	"testing"
	"time"
)

func statsQuery() TaskStatisticsRequest {
	const day = "2026-01-01T00:00:00.000Z"
	return TaskStatisticsRequest{Now: "2026-01-02T00:00", TodayStart: day, WeekStart: day, MonthStart: day, YearStart: day, Trend: &TaskTrendRequest{Bounds: []string{day, "2026-01-02T00:00:00.000Z", "2026-01-03T00:00:00.000Z"}}}
}
func indexedRead(t *testing.T, r *Repository, q TaskStatisticsRequest) TaskStatisticsSummary {
	t.Helper()
	reader, release, e := r.ReadSnapshot(context.Background())
	if e != nil {
		t.Fatal(e)
	}
	defer release()
	if reader.stats == nil {
		t.Fatal("missing index")
	}
	got, e := reader.LoadTaskStatistics(q)
	if e != nil {
		t.Fatal(e)
	}
	return got
}
func compareStats(t *testing.T, r *Repository, q TaskStatisticsRequest) {
	t.Helper()
	want, e := r.LoadTaskStatistics(q)
	if e != nil {
		t.Fatal(e)
	}
	got := indexedRead(t, r, q)
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v %+v want %+v %+v", got, got.Trend, want, want.Trend)
	}
}
func TestStatisticsIndex(t *testing.T) {
	r := openSlotFixture(t, "index")
	exec := func(sql string) {
		t.Helper()
		if _, e := r.db.Exec(sql); e != nil {
			t.Fatal(e)
		}
	}
	exec(`INSERT INTO boards(id,project_id,title,created_at,updated_at) VALUES('b','','Demo','2020','2020');
 INSERT INTO cards(id,board_id,title,created_at,updated_at,due_at,flagged) VALUES
 ('x','b','X','2026-01-01T01:00:00.000Z','2026','2026-01-02T00:00',1),
 ('y','board','Y','2026-01-02T01:00:00.000Z','2026',NULL,0);`)
	q := statsQuery()
	compareStats(t, r, q)
	old := r.stats.boards[statsPartition{"b", 0}]
	if old == nil {
		t.Fatal("expected indexed path")
	}
	exec("UPDATE task_cards SET title='rename' WHERE id='x'")
	q.Now = "2026-01-02T00:01"
	compareStats(t, r, q)
	exec("UPDATE workspace_items SET available_at='2026-01-04T00:00' WHERE id='y'")
	compareStats(t, r, q)
	if r.stats.boards[statsPartition{"b", 0}] != old {
		t.Fatal("unrelated kanban rebuilt")
	}
	exec("BEGIN; UPDATE workspace_items SET status='done' WHERE id='x'; ROLLBACK")
	compareStats(t, r, q)
	if r.stats.boards[statsPartition{"b", 0}] != old {
		t.Fatal("rollback invalidated index")
	}
	exec("UPDATE workspace_items SET status='done',status_changed_at='2026-01-02T01:00:00.000Z' WHERE id='x'")
	compareStats(t, r, q)
	if _, e := r.ExpandRecurrenceRule("generate", "rule", 1, "2020-01-02T00:00:00Z", 3); e != nil {
		t.Fatal(e)
	}
	for _, s := range []string{"", "recurring", "ordinary"} {
		q.Trend.Scope = s
		compareStats(t, r, q)
	}
	q.Trend.Scope = ""
	exec("UPDATE task_cards SET child_mode='serial' WHERE id='rule'")
	compareStats(t, r, q)
	exec("UPDATE workspace_items SET status='done' WHERE id='rule'")
	compareStats(t, r, q)
	q.LockedProjectIDs = []string{""}
	compareStats(t, r, q)
	q.LockedProjectIDs = nil
	exec("DELETE FROM workspace_items WHERE id='x'")
	compareStats(t, r, q)
}

func TestStatisticsMillion(t *testing.T) {
	if os.Getenv("YS_STATS_MILLION") != "1" {
		t.Skip("set YS_STATS_MILLION=1")
	}
	r := openSlotFixture(t, "million")
	r.stats.disk = &statsDisk{root: t.TempDir()}
	exec := func(sql string) {
		t.Helper()
		if _, e := r.db.Exec(sql); e != nil {
			t.Fatal(e)
		}
	}
	exec(`WITH RECURSIVE n(i) AS(VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<100)
 INSERT INTO boards(id,project_id,title,created_at,updated_at) SELECT 'k'||i,'','Tasks','2020','2020' FROM n`)
	q := statsQuery()
	start := time.Now()
	for i := 1; i <= 100; i++ {
		exec(fmt.Sprintf(`WITH RECURSIVE n(i) AS(VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<10000)
 INSERT INTO workspace_items(id,board_id,status,sort,created_at,updated_at,due_at,flagged)
 SELECT 't%[1]d-'||i,'k%[1]d',CASE WHEN i%%4=0 THEN 'done' ELSE 'in_progress' END,i,'2026-01-01T12:00:00.000Z','2026-01-02T12:00:00.000Z','2026-01-01T09:00',i%%3=0 FROM n;
 INSERT INTO task_cards(id,title) SELECT id,'Test' FROM workspace_items WHERE board_id='k%[1]d'`, i))
		if i == 1 || i == 10 || i == 100 {
			t.Log("generated", i*10000, time.Since(start))
			s := time.Now()
			got := indexedRead(t, r, q)
			t.Log("build", time.Since(s))
			if got.TotalCompletedCards != int64(i*2500) {
				t.Fatal(got.TotalCompletedCards)
			}
			compareStats(t, r, q)
			s = time.Now()
			for j := 0; j < 20; j++ {
				q.Now = fmt.Sprintf("2026-01-02T00:%02d", j)
				indexedRead(t, r, q)
			}
			mean := time.Since(s) / 20
			t.Log("mean warm", mean)
			if mean > 200*time.Millisecond {
				t.Fatal("warm query exceeded 200 ms")
			}
			s = time.Now()
			exec("UPDATE workspace_items SET flagged=1-flagged WHERE id='t1-1'")
			indexedRead(t, r, q)
			elapsed := time.Since(s)
			t.Log("change to read", elapsed)
			if elapsed > 200*time.Millisecond {
				t.Fatal("incremental query exceeded 200 ms")
			}
			compareStats(t, r, q)
		}
	}
	verifyRestart(t, r, q)
	// A restart with a new cache directory measures a true index miss.
	// Do not count the earlier incremental expansion as a full cold build.
	cold := statsReopen(t, statsPath(t, r), t.TempDir())
	start = time.Now()
	got := indexedRead(t, cold, q)
	t.Log("million ordinary cold", time.Since(start))
	if cold.stats.disk.hits != 0 || !reflect.DeepEqual(got, indexedRead(t, r, q)) {
		t.Fatal("cold build used cached parts or returned different statistics")
	}
}

// One kanban, one rule, 2,000 full batches. Include a subsequent remote
// append and replay, and compare to a fresh query over all one million rows.
func TestStatisticsCompactMillion(t *testing.T) {
	if os.Getenv("YS_STATS_MILLION") != "1" {
		t.Skip("set YS_STATS_MILLION=1")
	}
	r, add := querySlotFixture(t)
	r.stats.disk = &statsDisk{root: t.TempDir()}
	s := time.Now()
	for i := 0; i < 2000; i += 100 {
		add(i, 100)
	}
	t.Log("million compact generated", time.Since(s))
	q := statsQuery()
	s = time.Now()
	got := indexedRead(t, r, q)
	if got.Started != 1000000 {
		t.Fatal(got.Started)
	}
	t.Log("cold", time.Since(s))
	tags := q
	tags.Trend = &TaskTrendRequest{Dimension: "tag", Bounds: q.Trend.Bounds[:2]}
	groups := indexedRead(t, r, tags).Trend.Groups
	if len(groups) != 1 || groups[0].ID != "red" || groups[0].Started != 1000000 {
		t.Fatal("inherited tags")
	}
	s = time.Now()
	for i := 0; i < 20; i++ {
		indexedRead(t, r, q)
	}
	mean := time.Since(s) / 20
	t.Log("mean warm", mean)
	if mean > 200*time.Millisecond {
		t.Fatal("warm query exceeded 200 ms")
	}
	s = time.Now()
	add(2000, 1)
	got = indexedRead(t, r, q)
	if got.Started != 1000500 {
		t.Fatal(got.Started)
	}
	delta := time.Since(s)
	t.Log("remote append + read", delta)
	if delta > 200*time.Millisecond {
		t.Fatal("append regression")
	}
	add(2000, 1)
	compareStats(t, r, q)
	verifyRestart(t, r, q)
	for _, metric := range []string{"backlog", "review"} {
		q.Trend = &TaskTrendRequest{Metric: metric}
		if metric == "review" {
			q.Trend.Bounds = statsQuery().Trend.Bounds[:2]
		}
		s = time.Now()
		indexedRead(t, r, q)
		first := time.Since(s)
		t.Log(metric, "first", first)
		if metric == "backlog" && first > 200*time.Millisecond {
			t.Fatal("backlog scan regression")
		}
		s = time.Now()
		indexedRead(t, r, q)
		t.Log(metric, "repeat", time.Since(s))
		compareStats(t, r, q)
	}
}

func TestStatisticsIndexReports(t *testing.T) {
	r := openSlotFixture(t, "stats-reports")
	exec := func(s string) {
		t.Helper()
		if _, e := r.db.Exec(s); e != nil {
			t.Fatal(e)
		}
	}
	exec(`INSERT INTO projects(id,title,created_at,updated_at) VALUES('p','P','2020','2020');
 UPDATE boards SET project_id='p' WHERE id='board';
 INSERT INTO cards(id,board_id,title,created_at,updated_at,due_at,flagged) VALUES
 ('a','board','A','2025-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z','2026-01-01T12:00',1),
 ('b','board','B','2026-01-01T01:00:00.000Z','2026-01-01T03:00:00.000Z',NULL,0);
 INSERT INTO tags(id,title,created_at,updated_at) VALUES('red','Red','2020','2020'),('blue','Blue','2020','2020');
 INSERT INTO card_tags VALUES('a','red'),('a','blue');`)
	if _, e := r.ExpandRecurrenceRule("report-gen", "rule", 1, "2020-01-02T00:00:00Z", 3); e != nil {
		t.Fatal(e)
	}
	check := func() {
		t.Helper()
		for _, s := range []string{"", "ordinary", "recurring"} {
			q := statsQuery()
			q.ProjectIDs = []string{"p"}
			q.Trend.Scope = s
			compareStats(t, r, q)
			bounds := q.Trend.Bounds[:2]
			for _, d := range []string{"tag", "project", "board"} {
				q.Trend = &TaskTrendRequest{Scope: s, Bounds: bounds, Dimension: d}
				compareStats(t, r, q)
			}
			q.Trend = &TaskTrendRequest{Scope: s, Metric: "review", Bounds: bounds}
			compareStats(t, r, q)
			q.Trend = &TaskTrendRequest{Scope: s, Metric: "backlog"}
			compareStats(t, r, q)
			compareStats(t, r, q)
		}
	}
	check()
	exec("INSERT INTO focus_records(id,target_type,target_id,project_id,completed_at,minutes) VALUES('f','card','a','p','2026-01-01T12:00:00.000Z',25); UPDATE workspace_items SET status='done' WHERE id='b';UPDATE tags SET deleted_at='2026' WHERE id='red'")
	check()
	exec("UPDATE boards SET status='archived' WHERE id='board'")
	check()
}

func TestStatisticsIndexIsolation(t *testing.T) {
	r := openSlotFixture(t, "iso-stats")
	if _, err := r.db.Exec(`INSERT INTO projects(id,title,created_at,updated_at) VALUES('private','P','2020','2020');
 UPDATE boards SET project_id='private' WHERE id='board';
 INSERT INTO cards(id,board_id,title,created_at,updated_at,flagged) VALUES('x','board','X','2020','2020',1)`); err != nil {
		t.Fatal(err)
	}
	q := statsQuery()
	first := indexedRead(t, r, q)
	if first.Important != 1 {
		t.Fatal(first)
	}
	old, release, err := r.ReadSnapshot(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	if _, err = old.LoadTaskStatistics(q); err != nil {
		t.Fatal(err)
	}
	if _, err = r.db.Exec("UPDATE workspace_items SET flagged=0 WHERE id='x'"); err != nil {
		t.Fatal(err)
	}
	compareStats(t, r, q)
	if got, e := old.LoadTaskStatistics(q); e != nil || got.Important != 1 {
		t.Fatal(got, e)
	}
	compareStats(t, r, q)
	release()
	access := func(request PrivacyRequest) {
		t.Helper()
		if _, e := r.PrivacyAccess(request); e != nil {
			t.Fatal(e)
		}
	}
	yes := true
	access(PrivacyRequest{Action: "setup", Password: "test-only"})
	access(PrivacyRequest{Action: "set", ProjectID: "private", Private: &yes})
	if indexedRead(t, r, q).Started != 1 {
		t.Fatal("unlocked")
	}
	access(PrivacyRequest{Action: "lock"})
	if indexedRead(t, r, q).Started != 0 {
		t.Fatal("locked project in statistics")
	}
	access(PrivacyRequest{Action: "unlock", Password: "test-only"})
	if indexedRead(t, r, q).Started != 1 {
		t.Fatal("unlock")
	}
}

func TestStatisticsIndexAncestorsAndClock(t *testing.T) {
	r := openSlotFixture(t, "stats-clock")
	exec := func(sql string) {
		t.Helper()
		if _, err := r.db.Exec(sql); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO cards(id,board_id,title,created_at,updated_at,available_at) VALUES('root','board','Parent','2020','2020','2026-01-02T00:01');
 INSERT INTO cards(id,board_id,parent_id,title,flagged,sort,created_at,updated_at,due_at) VALUES
 ('first','board','root','A',1,1,'2020-02-12T00:00:00.000Z','2020','2026-01-01T00:00'),
 ('second','board','root','B',1,2,'2020-02-12T00:00:00.000Z','2020','2026-01-02T00:01');
 UPDATE task_cards SET child_mode='serial' WHERE id='root';
 INSERT INTO card_dependencies VALUES('second','first','2020');`)
	check := func() {
		t.Helper()
		for _, now := range []string{"2026-01-01T23:59", "2026-01-02T00:01", "2026-01-02T00:02", "2026-02-04T00:00"} {
			q := statsQuery()
			q.Now = now
			compareStats(t, r, q)
			q.Trend = &TaskTrendRequest{Metric: "backlog"}
			compareStats(t, r, q)
		}
	}
	check()
	exec("INSERT INTO focus_records(id,target_type,target_id,completed_at,minutes) VALUES('focus','card','first','2026-01-01T12:00:00.000Z',10)")
	check()
	exec("UPDATE workspace_items SET status='done' WHERE id='first'")
	check()
	exec("UPDATE workspace_items SET lifecycle_status='deleted' WHERE id='root'")
	check()
	exec("UPDATE workspace_items SET lifecycle_status='normal' WHERE id='root'")
	check()
}

func TestStatisticsRebuild(t *testing.T) {
	r := openSlotFixture(t, "stats-rebuild")
	if _, e := r.db.Exec("INSERT INTO cards(id,board_id,title,created_at,updated_at) VALUES('a','board','a','2020','2020')"); e != nil {
		t.Fatal(e)
	}
	if e := r.WarmStatistics(context.Background()); e != nil {
		t.Fatal(e)
	}
	if len(r.stats.boards) == 0 {
		t.Fatal("warmup skipped")
	}
	if _, e := r.db.Exec("DROP TRIGGER local_stats_v2_workspace_items_UPDATE; UPDATE workspace_items SET flagged=1 WHERE id='a'"); e != nil {
		t.Fatal(e)
	}
	compareStats(t, r, statsQuery())
	tx, e := r.db.Begin()
	if e != nil {
		t.Fatal(e)
	}
	defer tx.Rollback()
	if e = installStatsTriggers(tx); e != nil {
		t.Fatal(e)
	}
	if e = tx.Commit(); e != nil {
		t.Fatal(e)
	}
	compareStats(t, r, statsQuery())
}

func TestStatisticsReopenInheritedTags(t *testing.T) {
	r := openSlotFixture(t, "stats-inherit")
	if _, err := r.db.Exec(`UPDATE metadata SET value='slots2-stats' WHERE key='sync_v2_generation';
 INSERT INTO tags(id,title,created_at,updated_at) VALUES('red','Red','2020','2020');
 INSERT INTO card_tags VALUES('rule','red')`); err != nil {
		t.Fatal(err)
	}
	result, err := r.ExpandRecurrenceRule("inherit-gen", "rule", 1, "2020-01-02T00:00:00Z", 3)
	if err != nil {
		t.Fatal(err)
	}
	var path string
	if err = r.db.QueryRow("SELECT file FROM pragma_database_list WHERE name='main'").Scan(&path); err != nil {
		t.Fatal(err)
	}
	reopened, err := OpenReadWrite(path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	q := statsQuery()
	q.Trend = &TaskTrendRequest{Dimension: "tag", Bounds: q.Trend.Bounds[:2]}
	compareStats(t, reopened, q)
	if len(reopened.stats.boards) == 0 {
		t.Fatal("inherited workspace skipped indexing")
	}
	if _, err = r.PatchTaskCard("stats-flag", result.Cards[0].ID, 1, map[string]any{"flagged": true}); err != nil {
		t.Fatal(err)
	}
	compareStats(t, reopened, q)
	if _, err = r.db.Exec("DELETE FROM card_tags WHERE card_id='rule'"); err != nil {
		t.Fatal(err)
	}
	compareStats(t, reopened, q)
}

func TestStatisticsIndexConcurrent(t *testing.T) {
	r := openSlotFixture(t, "stats-concurrent")
	if _, err := r.db.Exec("INSERT INTO cards(id,board_id,title,created_at,updated_at) VALUES('x','board','X','2020','2020')"); err != nil {
		t.Fatal(err)
	}
	const readers = 3
	start := make(chan struct{})
	errors := make(chan error, readers)
	for i := 0; i < readers; i++ {
		go func() {
			<-start
			q := statsQuery()
			for range 8 {
				view, release, err := r.ReadSnapshot(context.Background())
				if err != nil {
					errors <- err
					return
				}
				got, err := view.LoadTaskStatistics(q)
				view.stats = nil
				ref, other := view.LoadTaskStatistics(q)
				release()
				if err != nil || other != nil || !reflect.DeepEqual(got, ref) {
					errors <- fmt.Errorf("same-snapshot comparison failed: %v %v", err, other)
					return
				}
			}
			errors <- nil
		}()
	}
	close(start)
	for range 16 {
		if _, err := r.db.Exec("UPDATE workspace_items SET flagged=1-flagged WHERE id='x'"); err != nil {
			t.Error(err)
			break
		}
	}
	for range readers {
		if err := <-errors; err != nil {
			t.Error(err)
		}
	}
}

func querySlotFixture(t *testing.T) (*Repository, func(int, int)) {
	r := openSlotFixture(t, "million-slots")
	if _, err := r.db.Exec(`UPDATE metadata SET value='slots2-million' WHERE key='sync_v2_generation';
 INSERT INTO tags(id,title,created_at,updated_at) VALUES('red','Red','2020','2020');
 INSERT INTO card_tags VALUES('rule','red');`); err != nil {
		t.Fatal(err)
	}
	base := time.Date(2024, 1, 1, 0, 0, 0, 0, time.UTC)
	add := func(first, n int) {
		tx, e := r.db.Begin()
		if e != nil {
			t.Fatal(e)
		}
		defer tx.Rollback()
		for i := first; i < first+n; i++ {
			stamp := base.Add(time.Duration(i*500) * time.Minute).Format(time.RFC3339)
			e = applyRun(tx, slotRun{Inherit: true, Board: "board", Rule: "rule", First: stamp, Created: stamp, Count: 500, Interval: 1, Unit: "minute", Sort: float64(i * 500), DueSeconds: 60}, true)
			if e != nil {
				t.Fatal(e)
			}
		}
		if e = tx.Commit(); e != nil {
			t.Fatal(e)
		}
	}
	return r, add
}

func TestStatisticsMixedDetailPages(t *testing.T) {
	r, add := querySlotFixture(t)
	add(0, 1)
	if _, err := r.db.Exec(`UPDATE cards SET flagged=1 WHERE id='rule';
 WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<65)
 INSERT INTO cards(id,board_id,title,created_at,updated_at,due_at,flagged)
 SELECT 'row'||i,'board','Task','2024-01-01T00:00:00Z','2024','2024-01-01T00:01:00Z',1 FROM n;`); err != nil {
		t.Fatal(err)
	}
	q := statsQuery()
	for _, query := range []TaskTrendRequest{
		{Metric: "started"}, {Metric: "overdue"}, {Metric: "important"}, {Metric: "importantOverdue"},
		{Metric: "backlog", Bucket: "d31"}, {Metric: "started", Scope: "ordinary"},
		{Metric: "started", Scope: "recurring"}, {Metric: "started", Dimension: "tag", GroupID: "red"},
	} {
		q.Trend = &query
		for page := 0; page < 12; page++ {
			compareStats(t, r, q)
			got := indexedRead(t, r, q)
			if query.Metric == "started" && query.Scope == "" && query.Dimension == "" {
				expected := 50
				if page == 11 {
					expected = 15
				}
				if len(got.Trend.Items) != expected || (got.Trend.Next != nil) != (page < 11) {
					t.Fatalf("page %d returned %d rows, next %v", page, len(got.Trend.Items), got.Trend.Next)
				}
			}
			if got.Trend.Next == nil {
				break
			}
			query.Before = got.Trend.Next
		}
	}
}

func TestStatisticsIdleWaitingAndFocus(t *testing.T) {
	r := openSlotFixture(t, "idle-waiting")
	_, err := r.db.Exec(`INSERT INTO cards(id,board_id,title,created_at,updated_at,available_at,status) VALUES
 ('wait','board','Waiting','2025-01-01','2025','2027-01-01T12:00','in_progress'),
 ('mid','board','Middle','2025-01-01','2025',NULL,'in_progress'),
 ('young','board','Young','2025-12-23','2025',NULL,'in_progress'),
 ('paused','board','Paused','2025-01-01','2025',NULL,'paused'),
 ('stage','board','Staged','2025-01-01','2025',NULL,'staged');
 INSERT INTO focus_records(id,target_type,target_id,project_id,completed_at,minutes) VALUES
 ('one','card','mid','','2025-12-21T12:00:00.000Z',5),
 ('two','card','mid','','2025-12-22T12:00:00.000Z',5);`)
	if err != nil {
		t.Fatal(err)
	}
	q := statsQuery()
	q.Trend = &TaskTrendRequest{Metric: "backlog", Scope: "ordinary"}
	compareStats(t, r, q)
	counts := indexedRead(t, r, q).Trend.Backlog.Counts
	for bucket, want := range map[string]int{"idle7": 3, "idle14": 1, "idle30": 1} {
		q.Trend.Bucket = bucket
		compareStats(t, r, q)
		items := indexedRead(t, r, q).Trend.Items
		if counts[bucket] != want || len(items) != want || (want == 1 && items[0].ID != "wait") {
			t.Fatalf("%s: %d / %v", bucket, counts[bucket], items)
		}
	}
}
