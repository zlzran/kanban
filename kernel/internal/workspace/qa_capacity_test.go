package workspace

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

// Capacity run on an independent workspace. Normal tests never access the
// user's profile, bucket or workspace. Pending operations are not discarded.
func TestCapacityBackfill(t *testing.T) {
	raw := os.Getenv("YS_QA_BACKFILL")
	if raw == "" {
		t.Skip("set YS_QA_BACKFILL to a multiple of 1000")
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1000 || n%1000 != 0 || n > 1000000 {
		t.Fatal("size")
	}
	path := filepath.Join(t.TempDir(), "data.sqlite")
	pendingQuery := "SELECT count(*) FROM sync_outbox WHERE synced_at IS NULL AND entity_type='card'"
	compact := os.Getenv("YS_QA_V2") == "slots"
	if os.Getenv("YS_QA_V2") == "1" || compact {
		stage, e := CreateSyncStage(path, stageWorkspace, "capacity")
		if e != nil {
			t.Fatal(e)
		}
		if e = stage.CompactCards(); e != nil {
			t.Fatal(e)
		}
		if _, e = stage.db.Exec("UPDATE metadata SET value='2' WHERE key='sync_protocol';INSERT INTO metadata VALUES('sync_v2_generation','capacity')"); e != nil {
			t.Fatal(e)
		}
		if compact {
			generation := "slots1-capacity"
			if os.Getenv("YS_QA_INHERIT") == "1" {
				generation = "slots2-capacity"
			}
			if _, e = stage.db.Exec("UPDATE metadata SET value=? WHERE key='sync_v2_generation'", generation); e != nil {
				t.Fatal(e)
			}
		}
		if e = stage.Close(); e != nil {
			t.Fatal(e)
		}
		pendingQuery = "SELECT count(*) FROM v2_outbox"
	} else if !CreateLocalWorkspace(path, stageWorkspace, "capacity") {
		t.Fatal("create")
	}
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	r, err := OpenReadWrite(path)
	check(err)
	defer func() { r.Close() }()
	const rule = "0a8b04ba-2d38-4b79-9ca9-cbaf14423e07"
	const board = "40b86b3a-e88c-4719-bc15-db52b506da2c"
	start := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
	stamp := func(i int) string { return start.Add(time.Duration(i) * time.Minute).Format(time.RFC3339) }
	exec := func(q string, args ...any) { t.Helper(); _, err := r.db.Exec(q, args...); check(err) }
	number := func(q string, args ...any) int {
		t.Helper()
		var x int
		check(r.db.QueryRow(q, args...).Scan(&x))
		return x
	}
	exec("INSERT INTO boards(id,project_id,title,created_at,updated_at) VALUES(?,'','Load',?,?)", board, stamp(0), stamp(0))
	exec(`INSERT INTO cards(id,board_id,title,card_type,repeat_enabled,is_directory,repeat_unit,repeat_start,created_at,updated_at)
 VALUES(?,?, 'Daily review','recurrence_rule',1,1,'minute',?,?,?)`, rule, board, stamp(0), stamp(0), stamp(0))
	withDue := os.Getenv("YS_QA_SLOT_DUE") == "1"
	if withDue {
		exec("UPDATE cards SET repeat_due_enabled=1,repeat_due_interval=50,repeat_due_unit='minute' WHERE id=?", rule)
	}
	var peer *Repository
	if compact {
		peerPath := filepath.Join(t.TempDir(), "peer.sqlite")
		check(r.RestoreBootstrap(peerPath, nil))
		peer, err = OpenReadWrite(peerPath)
		check(err)
		defer peer.Close()
	}
	started := time.Now()
	var peak int64
	measure := func(rows int) int64 {
		wal, err := os.Stat(path + "-wal")
		check(err)
		peak = max(peak, wal.Size())
		var busy, pages, written int
		check(r.db.QueryRow("PRAGMA wal_checkpoint(TRUNCATE)").Scan(&busy, &pages, &written))
		if busy != 0 {
			t.Fatal("incomplete checkpoint")
		}
		info, err := os.Stat(path)
		check(err)
		t.Logf("rows=%d bytes=%d walPeak=%d elapsed=%s", rows, info.Size(), peak, time.Since(started))
		return info.Size()
	}
	base := measure(0)
	count := 0
	var last CardBatchMutationResult
	var lastStep int
	at := stamp(n - 2)
	step := func(i int) CardBatchMutationResult {
		t.Helper()
		batch, err := r.ExpandRecurrenceRule(fmt.Sprintf("capacity:yc1:%013d", 1800000000000+i), rule, 1, at, 500)
		check(err)
		if len(batch.Cards) > 500 || len(batch.Events) != len(batch.Cards) {
			t.Fatal("unbounded or missing events")
		}
		return batch
	}
	for i := 0; i < n/500+4; i++ {
		b := step(i)
		if len(b.Cards) > 0 {
			last = b
			lastStep = i
		}
		count += len(b.Cards)
		if count%10000 == 0 && len(b.Cards) > 0 {
			measure(count)
		}
		if !b.HasMore {
			break
		}
	}
	if count != n {
		t.Fatalf("created %d, want %d", count, n)
	}
	check(r.Close())
	r, err = OpenReadWrite(path)
	check(err)
	again := step(lastStep)
	if len(again.Cards) != len(last.Cards) || again.Events[0].EventID != last.Events[0].EventID || again.Cards[len(again.Cards)-1].ID != last.Cards[len(last.Cards)-1].ID {
		t.Fatal("command replay")
	}
	if b := step(n); b.HasMore || len(b.Cards) != 0 {
		t.Fatal("reopen duplicate")
	}
	steady := measure(n)
	if compact {
		if number("SELECT count(DISTINCT trigger_at) FROM cards WHERE generated_by_rule_id=?", rule) != n || number("SELECT count(*) FROM ys_slots") != n || number(pendingQuery) != n/500 {
			t.Fatal("compact slot count or pending")
		}
	} else if number("SELECT count(DISTINCT trigger_at) FROM workspace_items WHERE generated_by_rule_id=?", rule) != n || number("SELECT count(*) FROM local_rule_slots") != n {
		t.Fatal("missing slot")
	}
	if !compact && number(pendingQuery) != n {
		t.Fatal("missing outbound changes")
	}
	if compact {
		var peakTotal int64
		peakTotal = steady + peak
		if n == 1000000 && peakTotal-base > 150000000 {
			t.Error("default and WAL exceed budget")
		}
		t.Logf("default with WAL upper bound=%d", peakTotal-base)
		for i := 0; i < n; i += 100 {
			id := occurrenceID(rule, stamp(i))
			_, e := r.PatchTaskCard(fmt.Sprintf("complete:yc1:%013d", 1800005000000+i), id, 1, map[string]any{"status": "done", "executionStatus": "done", "lifecycleStatus": "normal", "statusChangedAt": at})
			check(e)
			if i%100000 == 0 {
				t.Logf("completion %d elapsed=%s", i/100+1, time.Since(started))
			}
		}
		if number(pendingQuery) != n/500+n/100 {
			t.Fatal("lost edits")
		}
	} else {
		for low := 0; low < n; low += 10000 {
			exec("UPDATE cards SET status='done',execution_status='done',record_version=record_version+1 WHERE board_id=? AND sort>? AND sort<=? AND repeat_instance=1 AND CAST(sort AS INTEGER)%100=1", board, low, low+10000)
		}
	}
	for i := 0; i < n/100+1; i++ {
		// Command suffixes are logical milliseconds. Keep these after the
		// preceding completion commands, including after the replay window rolls.
		b := step(7000000 + i + 1)
		if len(b.Cards) != 0 {
			t.Fatal("duplicate on edit")
		}
		if !b.HasMore {
			break
		}
	}
	if compact {
		if number("SELECT count(*) FROM ys_slots") != n-n/100 || number("SELECT count(*) FROM cards WHERE execution_status='done'") != n/100 {
			t.Fatal("compact completion")
		}
	} else if number("SELECT count(*) FROM cards WHERE execution_status='done'") != n/100 || number("SELECT count(*) FROM local_rule_slots WHERE active_at IS NOT NULL") != n-n/100 {
		t.Fatal("completion")
	}
	if number("SELECT count(*) FROM pragma_foreign_key_check") != 0 {
		t.Fatal("foreign keys")
	}
	var ok string
	check(r.db.QueryRow("PRAGMA quick_check").Scan(&ok))
	if ok != "ok" {
		t.Fatal(ok)
	}
	edited := measure(n)
	t.Logf("pending=%d replayBytes=%d free=%d", number(pendingQuery), number("SELECT sum(length(response_json)) FROM kernel_commands"), number("PRAGMA freelist_count"))
	t.Logf("increment=%d editDelta=%d", steady-base, edited-steady)
	if compact {
		objects := map[string][]byte{}
		turn := mixedExchange(t, objects, check)
		pump := func(repo *Repository) {
			for i := 0; i < 2000; i++ {
				if !turn(&SyncStage{Store: repo.v2}) {
					return
				}
			}
			t.Fatal("exchange did not drain")
		}
		pump(r)
		t.Logf("uploaded %d objects elapsed=%s", len(objects), time.Since(started))
		pump(peer)
		pump(peer)
		if number(pendingQuery) != 0 {
			t.Fatal("pending after exchange")
		}
		var count, distinct, done int
		check(peer.db.QueryRow("SELECT count(*),count(distinct trigger_at),sum(execution_status='done') FROM cards WHERE repeat_instance=1").Scan(&count, &distinct, &done))
		var mismatches int
		check(peer.db.QueryRow("SELECT count(*) FROM cards WHERE repeat_instance=1 AND (execution_status='done')<>(CAST(sort AS INTEGER)%100=1)").Scan(&mismatches))
		if mismatches != 0 {
			t.Fatal("wrong completed slots", mismatches)
		}
		if count != n || distinct != n || done != n/100 {
			t.Fatal("peer mismatch", count, distinct, done)
		}
		var violations int
		check(peer.db.QueryRow("SELECT count(*) FROM pragma_foreign_key_check").Scan(&violations))
		if violations != 0 {
			t.Fatal("peer foreign keys")
		}
		if withDue {
			for _, repo := range []*Repository{r, peer} {
				var wrong int
				check(repo.db.QueryRow("SELECT count(*) FROM cards WHERE repeat_instance=1 AND due_at IS NOT strftime('%Y-%m-%dT%H:%M:%SZ',trigger_at,'+50 minutes')").Scan(&wrong))
				if wrong != 0 {
					t.Fatal("incorrect deadline", wrong)
				}
			}
			t.Logf("verified all %d deadlines per peer", n)
		}
		t.Logf("verified peer rows=%d done=%d objects=%d elapsed=%s", count, done, len(objects), time.Since(started))
	}
	if n == 1000000 && steady-base > 150000000 {
		t.Fatal("SG-05 default instance capacity exceeded with outstanding operations retained")
	}
}
