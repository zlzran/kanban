package workspace

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestWALSnapshotFenceAndCancellation(t *testing.T) {
	path := filepath.Join(t.TempDir(), "concurrent.sqlite")
	createCardFixture(t, path)
	r, err := OpenReadWrite(path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	tx, err := r.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err = tx.Exec("UPDATE cards SET title='committed' WHERE id='root-1'"); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	first, done, err := r.ReadSnapshot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer done()
	read := func(repo *Repository, want string) {
		t.Helper()
		var title string
		if e := repo.db.QueryRow("SELECT title FROM cards WHERE id='root-1'").Scan(&title); e != nil || title != want {
			t.Fatalf("title %q, want %q, err %v", title, want, e)
		}
	}
	read(first, "First")
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	read(first, "First")
	second, release, err := r.ReadSnapshot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	read(second, "committed")
	third, release3, err := r.ReadSnapshot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer release3()
	read(third, "committed")
	waiting, stop := context.WithTimeout(ctx, 20*time.Millisecond)
	defer stop()
	if _, _, err = r.ReadSnapshot(waiting); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("pool wait: %v", err)
	}
	if _, err = first.db.Exec("DELETE FROM cards"); err == nil {
		t.Fatal("read connection allowed mutation")
	}
}

func TestIncrementalRuleIndex(t *testing.T) {
	path := filepath.Join(t.TempDir(), "progress.sqlite")
	createCardFixture(t, path)
	r, err := OpenReadWrite(path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { r.Close() }()
	exec := func(q string, args ...any) {
		t.Helper()
		if _, e := r.db.Exec(q, args...); e != nil {
			t.Fatal(e)
		}
	}
	exec(recurrenceOutboxSchema + "CREATE TABLE tags (id TEXT PRIMARY KEY); CREATE INDEX idx_cards_board_sort ON cards(board_id, sort, id)")
	n := 600
	if os.Getenv("YISHAN_STRESS_100K") == "1" {
		n = 100000
	}
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	stamp := func(i int) string { return start.Add(time.Duration(i) * time.Minute).Format(time.RFC3339) }
	exec(`INSERT INTO cards(id,board_id,card_type,repeat_enabled,is_directory,repeat_unit,repeat_start,sort,created_at,updated_at)
 VALUES('rule','kanban-a','recurrence_rule',1,1,'minute',?,1,'a','a')`, stamp(0))
	exec(`WITH RECURSIVE seq(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM seq WHERE i+1<?)
 INSERT INTO cards(id,board_id,generated_by_rule_id,repeat_instance,trigger_at,sort,created_at,updated_at)
 SELECT printf('child-%08d',i),'kanban-a','rule',1,strftime('%Y-%m-%dT%H:%M:%SZ',?,'+'||i||' minutes'),i,'a','a' FROM seq`, n, stamp(0))
	calls := 0
	expand := func(at int) CardBatchMutationResult {
		t.Helper()
		calls++
		result, e := r.ExpandRecurrenceRule(fmt.Sprintf("progress-%d", calls), "rule", 1, stamp(at), 24)
		if e != nil || len(result.Cards) > 24 {
			t.Fatalf("step %d: %v, %d", calls, e, len(result.Cards))
		}
		return result
	}
	drain := func(at int) int {
		t.Helper()
		total := 0
		for step := 0; step < n/100+40; step++ {
			result := expand(at)
			total += len(result.Cards)
			if !result.HasMore {
				return total
			}
		}
		t.Fatal("no progress")
		return 0
	}
	before := time.Now()
	if first := expand(n); !first.HasMore || len(first.Cards) != 0 {
		t.Fatal("expected bounded rebuild")
	}
	if err = r.Close(); err != nil {
		t.Fatal(err)
	}
	r, err = OpenReadWrite(path)
	if err != nil {
		t.Fatal(err)
	}
	if changes := drain(n); changes != 2 {
		t.Fatalf("resume created %d", changes)
	}
	t.Logf("%d persisted instances, rebuild %v, %d transactions", n, time.Since(before), calls)
	if due, e := r.ListDueRecurrenceRules(stamp(n), "", 10); e != nil || len(due) != 0 {
		t.Fatalf("unnecessary verification: %+v %v", due, e)
	}
	// Abort if an already verified slot is re-indexed during a normal tick.
	exec(`CREATE TRIGGER no_history_rewrite BEFORE UPDATE ON local_rule_slots WHEN OLD.id LIKE 'child-%' BEGIN SELECT RAISE(ABORT,'reindexed history'); END`)
	before = time.Now()
	if next := expand(n + 1); next.HasMore || len(next.Cards) != 1 {
		t.Fatalf("unexpected tick: %+v", next)
	}
	t.Logf("one new minute %v", time.Since(before))
	exec("DROP TRIGGER no_history_rewrite")
	exec("DELETE FROM cards WHERE id='child-00000010'")
	if changes := drain(n + 1); changes != 1 {
		t.Fatalf("hole repair: %d", changes)
	}
	exec("DELETE FROM local_rule_progress")
	if changes := drain(n + 1); changes != 0 {
		t.Fatalf("lost checkpoint duplicated %d", changes)
	}
	exec("UPDATE cards SET repeat_interval=2 WHERE id='rule'")
	if changes := drain(n + 2); changes != 1 {
		t.Fatalf("schedule reset: %d", changes)
	}
}

// A failed outbox insert must not move the checkpoint or leave an instance
// without its sync operation. A retry should use precisely the same slots.
func TestProgressRollsBackWithOutboxAndTracksExpiry(t *testing.T) {
	path := filepath.Join(t.TempDir(), "rollback.sqlite")
	createCardFixture(t, path)
	r, err := OpenReadWrite(path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	exec := func(q string) {
		t.Helper()
		if _, e := r.db.Exec(q); e != nil {
			t.Fatal(e)
		}
	}
	exec(recurrenceOutboxSchema + `CREATE TABLE tags(id TEXT PRIMARY KEY);
 INSERT INTO cards(id,board_id,card_type,repeat_enabled,is_directory,repeat_unit,repeat_start,sort,created_at,updated_at,repeat_auto_abandon_enabled,repeat_auto_abandon_after)
 VALUES('rule','kanban-a','recurrence_rule',1,1,'minute','2026-01-01T00:00:00Z',1,'a','a',1,1)`)
	run := func(command, at string) CardBatchMutationResult {
		t.Helper()
		result, e := r.ExpandRecurrenceRule(command, "rule", 1, at, 24)
		if e != nil || result.HasMore {
			t.Fatalf("expand %s: %v", command, e)
		}
		return result
	}
	if first := run("first-tick", "2026-01-01T00:00:00Z"); len(first.Cards) != 2 {
		t.Fatal("missing preview")
	}
	exec(`CREATE TRIGGER fail_outbox BEFORE INSERT ON sync_outbox BEGIN SELECT RAISE(ABORT,'injected'); END`)
	const now = "2026-01-01T00:01:00Z"
	if _, err = r.ExpandRecurrenceRule("next-tick", "rule", 1, now, 24); err == nil {
		t.Fatal("expected outbox error")
	}
	var through string
	var n int
	if err = r.db.QueryRow("SELECT through,(SELECT count(*) FROM local_rule_slots WHERE rule=local_rule_progress.slot_key) FROM local_rule_progress WHERE rule='rule'").Scan(&through, &n); err != nil || through != "2026-01-01T00:00:00.000000000Z" || n != 2 {
		t.Fatalf("checkpoint escaped rollback: %s %d %v", through, n, err)
	}
	exec("DROP TRIGGER fail_outbox")
	if next := run("next-tick", now); len(next.Cards) != 2 || next.Cards[0].Status != "abandoned" {
		t.Fatalf("expiry or preview missing: %+v", next)
	}
	exec("UPDATE cards SET status='done' WHERE trigger_at='2026-01-01T00:02:00Z'")
	due, err := r.ListDueRecurrenceRules(now, "", 10)
	if err != nil || len(due) != 1 {
		t.Fatal("completion did not invalidate wake time", err)
	}
	if next := run("refill-tick", now); len(next.Cards) != 1 || *next.Cards[0].TriggerAt != "2026-01-01T00:03:00Z" {
		t.Fatalf("unexpected refill %+v", next)
	}
}
