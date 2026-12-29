package workspace

import (
	"fmt"
	"testing"
)

func TestSerialRemoteAppendKeepsStatsPartitions(t *testing.T) {
	a, b := openSlotFixture(t, "send"), openSlotFixture(t, "receive")
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	for _, r := range []*Repository{a, b} {
		_, err := r.db.Exec("UPDATE task_cards SET child_mode='serial' WHERE id='rule'")
		check(err)
	}
	turn := mixedExchange(t, map[string][]byte{}, check)
	pump := func(r *Repository) {
		s := &SyncStage{Store: r.v2}
		for i := 0; i < 40; i++ {
			if !turn(s) {
				return
			}
		}
		t.Fatal("not converged")
	}
	expand := func(id string) {
		_, err := a.ExpandRecurrenceRule(id, "rule", 1, "2020-01-02T00:00:00Z", 25)
		check(err)
		pump(a)
		pump(b)
		compareStats(t, b, statsQuery())
	}
	expand("first-run")
	epoch := b.stats.epoch
	expand("second-run")
	if b.stats.epoch != epoch {
		t.Fatal("append reset global epoch")
	}
	var n int
	check(b.db.QueryRow("SELECT count(*) FROM ys_slots").Scan(&n))
	if n != 50 {
		t.Fatal(n)
	}
	var head, stamp string
	var batch, pos int64
	check(b.db.QueryRow("SELECT id,stamp,batch,pos FROM ys_slots ORDER BY id LIMIT 1").Scan(&head, &stamp, &batch, &pos))
	_, e := b.db.Exec("DELETE FROM ys_slots WHERE id=(SELECT min(id) FROM ys_slots)")
	check(e)
	compareStats(t, b, statsQuery())
	if b.stats.epoch == epoch {
		t.Fatal("serial head removal needs revalidation")
	}
	epoch = b.stats.epoch
	_, e = b.db.Exec("INSERT INTO ys_slots(id,batch,pos,stamp) VALUES(?,?,?,?)", head, batch, pos, stamp)
	check(e)
	compareStats(t, b, statsQuery())
	if b.stats.epoch == epoch {
		t.Fatal("earlier backfill must revalidate serial successors")
	}
}

func TestSerialAppendAcrossStatsChunks(t *testing.T) {
	r := openSlotFixture(t, "serial-chunks")
	if _, e := r.db.Exec("UPDATE task_cards SET child_mode='serial' WHERE id='rule'"); e != nil {
		t.Fatal(e)
	}
	q := statsQuery()
	q.Trend.Bounds = []string{"2019-12-01T00:00:00.000Z", "2021-01-01T00:00:00.000Z"}
	var first *boardStatistics
	for i := 1; i <= 17; i++ {
		res, e := r.ExpandRecurrenceRule(fmt.Sprintf("serial-test-%d", i), "rule", 1, "2020-01-02T00:00:00Z", 10)
		if e != nil || len(res.Cards) != 10 {
			t.Fatal(i, e, len(res.Cards))
		}
		if i < 15 {
			continue
		}
		compareStats(t, r, q)
		part := r.stats.boards[statsPartition{"board", 1}]
		if part == nil || first != nil && part != first {
			t.Fatal("unchanged partition was rebuilt")
		}
		first = part
		got := indexedRead(t, r, q)
		if got.Started != 1 || int(got.Trend.Days[0].Generated) != 10*i {
			t.Fatal(i, got.Started, got.Trend.Days)
		}
	}
}

func TestSerialBatchReassignmentAndBoardModeAreScoped(t *testing.T) {
	r := openSlotFixture(t, "overlap")
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	_, e := r.db.Exec("UPDATE task_cards SET child_mode='serial' WHERE id='rule'; INSERT INTO cards(id,board_id,title,created_at,updated_at,sort) VALUES('root-a','board','a','2020','2020',1),('root-b','board','b','2020','2020',2)")
	check(e)
	_, e = r.ExpandRecurrenceRule("overlap-test", "rule", 1, "2020-01-02T00:00:00Z", 25)
	check(e)
	q := statsQuery()
	compareStats(t, r, q)
	epoch := r.stats.epoch
	old := r.stats.boards[statsPartition{"board", 1}]
	_, e = r.db.Exec("UPDATE boards SET execution_mode='serial' WHERE id='board'")
	check(e)
	compareStats(t, r, q)
	if old == nil || old != r.stats.boards[statsPartition{"board", 1}] || epoch != r.stats.epoch {
		t.Fatal("board mode invalidated generated siblings")
	}
	_, e = r.db.Exec(`INSERT INTO ys_runs(token,rule,board,title,auto,created,interval,unit,first_sort,last_sort,due_seconds,lo,hi)
 SELECT 'overlap',rule,board,title,auto,created,interval,unit,first_sort+1,last_sort+1,due_seconds,lo,hi FROM ys_runs LIMIT 1;
 UPDATE ys_slots SET batch=(SELECT seq FROM ys_runs WHERE token='overlap') WHERE pos=3`)
	check(e)
	compareStats(t, r, q)
	if epoch != r.stats.epoch || old == r.stats.boards[statsPartition{"board", 1}] {
		t.Fatal("overlap did not refresh just the affected part")
	}
	_, e = r.db.Exec("UPDATE ys_slots SET pos=-10 WHERE pos=3")
	check(e)
	compareStats(t, r, q)
	if epoch == r.stats.epoch {
		t.Fatal("moving ahead of the head must recheck siblings")
	}
}

func TestStatsTriggerUpgradeOnce(t *testing.T) {
	r := openSlotFixture(t, "stats-trigger-upgrade")
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	_, err := r.ExpandRecurrenceRule("make-run", "rule", 1, "2020-01-02T00:00:00Z", 10)
	check(err)
	var file string
	check(r.db.QueryRow("SELECT file FROM pragma_database_list WHERE name='main'").Scan(&file))
	_, err = r.db.Exec(`DROP TRIGGER local_stats_v2_ys_slots_UPDATE;
 CREATE TRIGGER local_stats_v2_ys_slots_UPDATE AFTER UPDATE ON ys_slots
 BEGIN UPDATE local_stats_revision SET rev=random() WHERE board=''; END`)
	check(err)
	var ready bool
	check(r.db.QueryRow(statsObserversReady).Scan(&ready))
	if ready {
		t.Fatal("legacy observer not detected")
	}
	var previous int64
	for i := 0; i < 2; i++ {
		reopened, e := OpenReadWrite(file)
		check(e)
		check(reopened.db.QueryRow(statsObserversReady).Scan(&ready))
		if !ready {
			t.Fatal("missing observer after upgrade")
		}
		compareStats(t, reopened, statsQuery())
		if i > 0 && reopened.stats.epoch != previous {
			t.Fatal("unexpected second rebuild")
		}
		previous = reopened.stats.epoch
		var count int
		check(reopened.db.QueryRow("SELECT count(*) FROM ys_slots").Scan(&count))
		if count != 10 {
			t.Fatal(count)
		}
		check(reopened.Close())
	}
}
