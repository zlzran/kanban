package workspace

import (
	"path/filepath"
	"testing"
)

func TestSlotRunExchange(t *testing.T) {
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	a, b := openSlotFixture(t, "sender"), openSlotFixture(t, "receiver")
	objects := map[string][]byte{}
	turn := mixedExchange(t, objects, check)
	pump := func(r *Repository) {
		s := &SyncStage{Store: r.v2}
		for i := 0; i < 40; i++ {
			if !turn(s) {
				return
			}
		}
		t.Fatal("no convergence")
	}
	run := func(r *Repository, cmd string, limit int) CardBatchMutationResult {
		out, e := r.ExpandRecurrenceRule(cmd, "rule", 1, "2020-01-02T00:00:00Z", limit)
		check(e)
		return out
	}
	batch := run(a, "create-run", 500)
	if len(batch.Cards) != 500 {
		t.Fatal("size")
	}
	id := batch.Cards[0].ID
	verify := func(r *Repository, n int, status string) {
		var total, distinct, metric int
		var actual string
		check(r.db.QueryRow("SELECT count(*),count(DISTINCT id) FROM cards WHERE repeat_instance=1").Scan(&total, &distinct))
		check(r.db.QueryRow("SELECT active_card_count FROM board_card_metrics WHERE board_id='board'").Scan(&metric))
		check(r.db.QueryRow("SELECT execution_status FROM cards WHERE id=?", id).Scan(&actual))
		if total != n || distinct != n || actual != status || metric != n+1 {
			t.Fatal(total, distinct, actual, metric)
		}
	}
	verify(a, 500, "in_progress")
	refs, err := a.SearchReferenceTargets("Daily", 10)
	check(err)
	if len(refs) != 10 {
		t.Fatal("missing compact search targets", len(refs))
	}
	if _, e := a.PatchTaskCard("stale-edit", id, 33, map[string]any{"title": "Bad"}); e == nil {
		t.Fatal("stale")
	}
	run(b, "overlap-b", 200)
	_, e := b.PatchTaskCard("complete-one", id, 1, map[string]any{"lifecycleStatus": "normal", "executionStatus": "done", "status": "done", "statusChangedAt": "2020-01-01T01:00:00Z"})
	check(e)
	pump(a)
	pump(b)
	pump(a)
	pump(b)
	verify(a, 500, "done")
	verify(b, 500, "done")
	c := openSlotFixture(t, "fresh")
	pump(c)
	pump(c)
	verify(c, 500, "done")
	_, e = c.PatchTaskCard("rename-one", batch.Cards[400].ID, 1, map[string]any{"title": "individual"})
	check(e)
	pump(c)
	pump(b)
	var title string
	check(b.db.QueryRow("SELECT title FROM cards WHERE id=?", batch.Cards[400].ID).Scan(&title))
	if title != "individual" {
		t.Fatal(title)
	}

	// A newly referenced slot must materialize before the physical FK is checked.
	ref := batch.Cards[350].ID
	tx, e := c.db.Begin()
	check(e)
	defer tx.Rollback()
	_, e = tx.Exec("INSERT INTO card_reminder_settings(card_id,specs_json,updated_at) VALUES(?,'[]','2020')", ref)
	check(e)
	var count int
	check(tx.QueryRow("SELECT count(*) FROM workspace_items WHERE id=?", ref).Scan(&count))
	if count != 1 {
		t.Fatal("missing referenced row")
	}
	check(tx.Rollback())
	check(c.db.QueryRow("SELECT count(*) FROM ys_slots WHERE id=?", ref).Scan(&count))
	if count != 1 {
		t.Fatal("rollback lost slot")
	}
	// The physical and compact rows must survive an independent bootstrap.
	path := filepath.Join(t.TempDir(), "copy.sqlite")
	check(c.RestoreBootstrap(path, nil))
	copy, e := OpenReadWrite(path)
	check(e)
	defer copy.Close()
	verify(copy, 500, "done")
	_, e = copy.db.Exec("UPDATE cards SET title='New title' WHERE id='rule'")
	check(e)
	check(copy.db.QueryRow("SELECT title FROM cards WHERE id=?", ref).Scan(&title))
	if title != "Daily review" {
		t.Fatal("rule edit changed an existing slot")
	}
	// A failed enqueue must not leave a visible slot or advance the rule.
	_, e = copy.db.Exec("CREATE TRIGGER fail_run BEFORE INSERT ON v2_outbox BEGIN SELECT RAISE(ABORT,'fault'); END")
	check(e)
	if _, e = copy.ExpandRecurrenceRule("failed-run", "rule", 1, "2020-01-02T00:00:00Z", 500); e == nil {
		t.Fatal("failed outbox accepted")
	}
	verify(copy, 500, "done")
	_, e = copy.db.Exec("DROP TRIGGER fail_run")
	check(e)
	retried := run(copy, "failed-run", 500)
	if !retried.HasMore || len(retried.Cards) == 0 {
		t.Fatal("retry failed")
	}
	verify(copy, 500+len(retried.Cards), "done")
	check(copy.db.QueryRow("SELECT title FROM cards WHERE id=?", retried.Cards[0].ID).Scan(&title))
	if title != "New title" {
		t.Fatal("new instance did not inherit rename")
	}
}

func TestSlotRunCalendar(t *testing.T) {
	for _, tc := range []struct{ unit, first, next string }{
		{"day", "2024-02-28T12:00", "2024-02-29T12:00"},
		{"week", "2024-02-28T12:00", "2024-03-06T12:00"},
		{"hour", "2024-12-31T23:45:00Z", "2025-01-01T00:45:00Z"},
	} {
		b := slotRun{Rule: "rule", Board: "board", Created: "2020-01-01T00:00:00Z", First: tc.first, Unit: tc.unit, Interval: 1, Count: 2}
		rows, e := b.rows()
		if e != nil || rows[1][1] != tc.next || rows[1][0] != occurrenceID("rule", tc.next) {
			t.Fatal(rows, e)
		}
		b.Count = 501
		if _, e = b.rows(); e == nil {
			t.Fatal("unbounded batch")
		}
	}
}
func openSlotFixture(t *testing.T, device string) *Repository {
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	path := filepath.Join(t.TempDir(), "data.sqlite")
	s, e := CreateSyncStage(path, stageWorkspace, device)
	check(e)
	_, e = s.db.Exec(`UPDATE metadata SET value='2' WHERE key='sync_protocol';
 INSERT INTO metadata VALUES('sync_v2_generation','slots1-test');
 INSERT INTO boards(id,project_id,title,created_at,updated_at) VALUES('board','','Demo','2020','2020');
 INSERT INTO cards(id,board_id,title,card_type,repeat_enabled,is_directory,repeat_unit,repeat_start,created_at,updated_at)
 VALUES('rule','board','Daily review','recurrence_rule',1,1,'minute','2020-01-01T00:00:00Z','2020','2020')`)
	check(e)
	check(s.Close())
	r, e := OpenReadWrite(path)
	check(e)
	t.Cleanup(func() { r.Close() })
	return r
}
