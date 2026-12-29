package workspace

import (
	"context"
	"runtime"
	"testing"
)

func TestStatisticsFlatShards(t *testing.T) {
	r := openSlotFixture(t, "flat-shards")
	r.stats.disk = &statsDisk{root: t.TempDir()}
	// Exercise the large-scan branch without a large fixture. The estimate
	// can only select a plan, it must never contribute to any result.
	if _, err := r.db.Exec(`PRAGMA journal_mode=WAL;
 WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<63)
 INSERT INTO cards(id,board_id,title,created_at,updated_at,due_at,flagged)
 SELECT 'a'||i,'board','A','2025-01-01','2026','2025-02-01',i%2 FROM n;
 UPDATE board_card_metrics SET active_card_count=100000 WHERE board_id='board'`); err != nil {
		t.Fatal(err)
	}
	q := statsQuery()
	compareStats(t, r, q)
	b := r.stats.boards[statsPartition{board: "board"}]
	if runtime.GOMAXPROCS(0) > 1 && len(b.groups) != 2 {
		t.Fatalf("expected two partial timelines, got %d", len(b.groups))
	}
	for _, dim := range []string{"board", "tag", "project"} {
		q.Trend = &TaskTrendRequest{Dimension: dim, Bounds: statsQuery().Trend.Bounds[:2]}
		compareStats(t, r, q)
	}
	q.Trend = &TaskTrendRequest{Metric: "backlog"}
	compareStats(t, r, q)
	verifyRestart(t, r, q)
}

func TestStatisticsFlatConcurrentSnapshot(t *testing.T) {
	r := openSlotFixture(t, "flat-pinned")
	if _, err := r.db.Exec(`PRAGMA journal_mode=WAL;
 INSERT INTO cards(id,board_id,title,created_at,updated_at) VALUES
 ('a','board','A','2025','2025'),('b','board','B','2025','2025'),('c','board','C','2025','2025');
 UPDATE board_card_metrics SET active_card_count=100000 WHERE board_id='board'`); err != nil {
		t.Fatal(err)
	}
	reader, release, err := r.ReadSnapshot(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	var n int
	if err = reader.db.QueryRow("SELECT count(*) FROM workspace_items").Scan(&n); err != nil {
		t.Fatal(err)
	}
	// The second half of the table changes after the original view is pinned.
	if _, err = r.db.Exec("UPDATE workspace_items SET flagged=1 WHERE id='c'"); err != nil {
		t.Fatal(err)
	}
	old, err := reader.LoadTaskStatistics(statsQuery())
	if err != nil || old.Important != 0 || old.Started != 3 {
		t.Fatal(old, err)
	}
	if got := indexedRead(t, r, statsQuery()); got.Important != 1 {
		t.Fatal(got)
	}
}
