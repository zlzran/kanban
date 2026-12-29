package workspace

import (
	"context"
	"crypto/sha256"
	"fmt"
	"os"
	"testing"
	"time"
)

func addMoveBoard(t *testing.T, r *Repository) {
	t.Helper()
	if _, err := r.db.Exec("INSERT INTO boards(id,project_id,title,created_at,updated_at) VALUES('dest','','Destination','2020','2020')"); err != nil {
		t.Fatal(err)
	}
}

func TestMixedRuleMove(t *testing.T) {
	testEditedMove(t, 10)
}
func TestFullyEditedRuleMove(t *testing.T) {
	testEditedMove(t, 1)
}
func testEditedMove(t *testing.T, stride int) {
	r, add := querySlotFixture(t)
	addMoveBoard(t, r)
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	batches := 2
	if os.Getenv("YS_QUERY_MILLION") == "1" {
		batches = 2000
	}
	for i := 0; i < batches; i += 100 {
		add(i, min(100, batches-i))
	}
	n := batches * 500
	t.Log("generated", n)
	// Promote selected instances through the real view, then populate
	// distinct overrides in the disposable fixture without outbox traffic.
	for i := 0; i < batches; i += 100 {
		_, e := r.db.Exec(`UPDATE cards SET record_version=2 WHERE id IN (SELECT id FROM ys_slots WHERE pos%?=0 AND batch>? AND batch<=?)`, stride, i, i+100)
		check(e)
		if i%500 == 0 {
			t.Log("promoted through batch", min(i+100, batches))
		}
	}
	_, e := r.db.Exec(`UPDATE ys_instance SET title='T'||id,content='C'||id,flagged=1;
 UPDATE workspace_items SET status='done',execution_status='done' WHERE repeat_instance=1 AND sort%50=0;
 UPDATE workspace_items SET status='deleted',lifecycle_status='deleted',deleted_at='2025' WHERE repeat_instance=1 AND sort%100=10;
 CREATE TABLE expected_edits AS SELECT id,trigger_at,status,updated_at,deleted_at,sort FROM workspace_items WHERE repeat_instance=1;
 CREATE UNIQUE INDEX expected_edits_id ON expected_edits(id);`)
	check(e)
	t.Log("edited", n/stride)
	verify := func(board, other string, v, events int) {
		t.Helper()
		var edited, compact, metric, empty, ev, pending int
		items, e := itemMetadataTable(r.db)
		check(e)
		check(r.db.QueryRow(`SELECT count(*) FROM expected_edits a JOIN `+items+` w ON w.id=a.id JOIN ys_instance o ON o.id=w.id
 WHERE w.board_id=? AND w.parent_id='rule' AND w.generated_by_rule_id='rule' AND w.record_version=?
 AND w.trigger_at=a.trigger_at AND w.status=a.status AND w.deleted_at IS a.deleted_at AND w.updated_at=a.updated_at AND w.sort=a.sort
 AND o.rule='rule' AND o.title='T'||w.id AND o.content='C'||w.id AND o.flagged=1`, board, v).Scan(&edited))
		check(r.db.QueryRow(`SELECT count(*) FROM ys_slots s JOIN ys_runs b ON b.seq=s.batch WHERE b.board=? AND b.rule='rule'`, board).Scan(&compact))
		check(r.db.QueryRow(`SELECT (SELECT active_card_count FROM board_card_metrics WHERE board_id=?),
 coalesce((SELECT active_card_count FROM board_card_metrics WHERE board_id=?),0),
 (SELECT count(*) FROM kernel_events),(SELECT count(*) FROM v2_outbox)`, board, other).Scan(&metric, &empty, &ev, &pending))
		var guards int
		check(r.db.QueryRow("SELECT count(*) FROM local_stats_rule_move").Scan(&guards))
		if guards != 0 || edited != n/stride || compact != n-n/stride || metric != n+1-n/100 || empty != 0 || ev != events || pending > events || events > 0 && pending == 0 {
			t.Fatal(edited, compact, metric, empty, ev, pending)
		}
		if batches == 2 {
			compareStats(t, r, statsQuery())
		}
	}
	verify("board", "dest", 2, 0)
	_, e = r.db.Exec("CREATE TRIGGER no_rewrite BEFORE UPDATE OF board_id,record_version ON workspace_items WHEN OLD.repeat_instance=1 BEGIN SELECT RAISE(ABORT,'individual rewrite'); END")
	check(e)
	move := func(cmd, board string) error {
		start := time.Now()
		result, e := r.ReorderTaskCards(cmd, []CardPosition{{ID: "rule", BoardID: board, Sort: 1}})
		t.Log(cmd, time.Since(start), len(result.Events), "events")
		if e == nil && len(result.Events) != 1 {
			t.Fatal("per-instance events", len(result.Events))
		}
		return e
	}
	check(move("mixed-forward", "dest"))
	check(move("mixed-forward", "dest"))
	verify("dest", "board", 3, 1)
	var sample string
	check(r.db.QueryRow("SELECT id FROM expected_edits WHERE deleted_at IS NULL LIMIT 1").Scan(&sample))
	if _, e = r.PatchTaskCard("stale-after-move", sample, 2, map[string]any{"title": "stale"}); e != ErrConflict {
		t.Fatal("stale edit", e)
	}
	_, e = r.db.Exec(`CREATE TRIGGER stop_mixed AFTER UPDATE OF board ON ys_locations BEGIN SELECT RAISE(ABORT,'mixed fault'); END`)
	check(e)
	if move("mixed-return", "board") == nil {
		t.Fatal("fault ignored")
	}
	verify("dest", "board", 3, 1)
	_, e = r.db.Exec("DROP TRIGGER stop_mixed")
	check(e)
	check(move("mixed-return", "board"))
	verify("board", "dest", 4, 2)
}

func TestCompactRuleMove(t *testing.T) {
	r, add := querySlotFixture(t)
	addMoveBoard(t, r)
	batches := 2
	if os.Getenv("YS_QUERY_MILLION") == "1" {
		batches = 2000
	}
	for i := 0; i < batches; i += 100 {
		add(i, min(100, batches-i))
	}
	t.Log("instances", 500*batches)
	var original string
	verify := func(board, other string) {
		t.Helper()
		var metric, empty, physical, runs int
		if err := r.db.QueryRow(`SELECT (SELECT active_card_count FROM board_card_metrics WHERE board_id=?),coalesce((SELECT active_card_count FROM board_card_metrics WHERE board_id=?),0),(SELECT count(*) FROM workspace_items),(SELECT count(*) FROM ys_runs WHERE board=? AND rule='rule')`, board, other, board).Scan(&metric, &empty, &physical, &runs); err != nil {
			t.Fatal(err)
		}
		if metric != 500*batches+1 || empty != 0 || physical != 1 || runs != batches {
			t.Fatal(board, metric, empty, physical, runs)
		}
		rows, e := r.db.Query(`SELECT s.id,s.stamp,s.pos,b.token FROM ys_slots s JOIN ys_runs b ON b.seq=s.batch AND s.id BETWEEN b.lo AND b.hi WHERE b.board=? AND b.rule='rule' ORDER BY s.id`, board)
		if e != nil {
			t.Fatal(e)
		}
		defer rows.Close()
		h := sha256.New()
		n := 0
		for rows.Next() {
			var id, stamp, token string
			var pos int
			if e = rows.Scan(&id, &stamp, &pos, &token); e != nil {
				t.Fatal(e)
			}
			fmt.Fprintln(h, id, stamp, pos, token)
			n++
		}
		if rows.Err() != nil || n != 500*batches {
			t.Fatal(n, rows.Err())
		}
		digest := string(h.Sum(nil))
		if original != "" && digest != original {
			t.Fatal("instance identity changed")
		}
		original = digest
	}
	verify("board", "dest")
	old, end, e := r.ReadSnapshot(context.Background())
	if e != nil {
		t.Fatal(e)
	}
	defer end()
	checkPosition := func(reader *Repository, board string, events int) {
		t.Helper()
		var matches bool
		var count, pending int
		if err := reader.db.QueryRow(`SELECT
 (SELECT board_id FROM workspace_items WHERE id='rule')=? AND NOT EXISTS(SELECT 1 FROM ys_runs WHERE board<>?),
 (SELECT count(*) FROM kernel_events WHERE entity_id='rule'),(SELECT count(*) FROM v2_outbox)`, board, board).Scan(&matches, &count, &pending); err != nil {
			t.Fatal(err)
		}
		if !matches || count != events || pending > events || (events > 0 && pending == 0) {
			t.Fatal(board, matches, count, pending)
		}
	}
	checkPosition(old, "board", 0)
	move := func(cmd, board string) error {
		start := time.Now()
		result, e := r.ReorderTaskCards(cmd, []CardPosition{{ID: "rule", BoardID: board, Sort: 1}})
		t.Log(cmd, time.Since(start), len(result.Events), "events", result.Status)
		if e == nil && len(result.Events) != 1 {
			t.Fatal("expanded move")
		}
		return e
	}
	if e := move("move-forward", "dest"); e != nil {
		t.Fatal(e)
	}
	if e := move("move-forward", "dest"); e != nil {
		t.Fatal(e)
	}
	checkPosition(old, "board", 0)
	checkPosition(r, "dest", 1)
	verify("dest", "board")
	if _, e := r.db.Exec("CREATE TRIGGER interrupt_move BEFORE UPDATE OF board ON ys_runs WHEN OLD.seq=2 BEGIN SELECT RAISE(ABORT,'injected'); END"); e != nil {
		t.Fatal(e)
	}
	if move("move-backward", "board") == nil {
		t.Fatal("fault ignored")
	}
	checkPosition(old, "board", 0)
	checkPosition(r, "dest", 1)
	verify("dest", "board")
	if _, e := r.db.Exec("DROP TRIGGER interrupt_move"); e != nil {
		t.Fatal(e)
	}
	if e := move("move-backward", "board"); e != nil {
		t.Fatal(e)
	}
	checkPosition(r, "board", 2)
	verify("board", "dest")
	if _, e = r.db.Exec("DELETE FROM local_run_counts"); e != nil {
		t.Fatal(e)
	}
	if e = move("move-without-cache", "dest"); e != nil {
		t.Fatal(e)
	}
	checkPosition(r, "dest", 3)
	verify("dest", "board")
}

func TestRuleMoveExchange(t *testing.T) {
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	a, b := openSlotFixture(t, "sender"), openSlotFixture(t, "receiver")
	for _, peer := range []*Repository{a, b} {
		_, e := peer.db.Exec("UPDATE metadata SET value='slots2-test' WHERE key='sync_v2_generation'")
		check(e)
	}
	addMoveBoard(t, a)
	addMoveBoard(t, b)
	turn := mixedExchange(t, map[string][]byte{}, check)
	pump := func(r *Repository) {
		s := &SyncStage{Store: r.v2}
		for i := 0; i < 40; i++ {
			if !turn(s) {
				return
			}
		}
		t.Fatal("no convergence")
	}
	batch, e := a.ExpandRecurrenceRule("generate-test", "rule", 1, "2020-01-02T00:00:00Z", 500)
	check(e)
	pump(a)
	pump(b)
	id := batch.Cards[5].ID
	_, e = b.PatchTaskCard("individual-edit", id, 1, map[string]any{"title": "Custom"})
	check(e)
	second := batch.Cards[6].ID
	_, e = a.PatchTaskCard("sender-edit", second, 1, map[string]any{"title": "Sender"})
	check(e)
	_, e = a.ReorderTaskCards("move-to-dest", []CardPosition{{ID: "rule", BoardID: "dest", Sort: 1}})
	check(e)
	pump(a)
	pump(b)
	pump(a)
	pump(b)
	for _, r := range []*Repository{a, b} {
		var total, metric, old int
		var title string
		check(r.db.QueryRow("SELECT count(*) FROM cards WHERE board_id='dest' AND parent_id='rule'").Scan(&total))
		check(r.db.QueryRow("SELECT active_card_count FROM board_card_metrics WHERE board_id='dest'").Scan(&metric))
		check(r.db.QueryRow("SELECT active_card_count FROM board_card_metrics WHERE board_id='board'").Scan(&old))
		check(r.db.QueryRow("SELECT title FROM cards WHERE id=?", id).Scan(&title))
		var senderTitle string
		check(r.db.QueryRow("SELECT title FROM cards WHERE id=? AND board_id='dest' AND parent_id='rule'", second).Scan(&senderTitle))
		if senderTitle != "Sender" {
			t.Fatal(senderTitle)
		}
		if total != 500 || metric != 501 || old != 0 || title != "Custom" {
			t.Fatal(total, metric, old, title)
		}
	}
}

// A folder move must include edited exceptions without counting them twice.
// Delayed and replayed runs still carry the board at creation.
func TestFolderMoveDelayedRuns(t *testing.T) {
	r, add := querySlotFixture(t)
	addMoveBoard(t, r)
	add(0, 2)
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	id := occurrenceID("rule", "2024-01-01T00:05:00Z")
	_, e := r.PatchTaskCard("promote-slot", id, 1, map[string]any{"title": "Custom"})
	check(e)
	_, e = r.db.Exec(`INSERT INTO cards(id,board_id,title,card_type,is_directory,created_at,updated_at) VALUES('folder','board','Folder','directory',1,'2020','2020');
 UPDATE workspace_items SET parent_id='folder' WHERE id='rule';
 DELETE FROM cards WHERE id=(SELECT id FROM ys_slots WHERE pos=7 LIMIT 1);
 DROP TRIGGER local_run_delete;
 UPDATE local_run_counts SET live=9999`)
	check(e)
	_, e = r.ReorderTaskCards("move-folder", []CardPosition{{ID: "folder", BoardID: "dest", Sort: 1}})
	check(e)
	add(0, 3)
	var total, metric, old, compact int
	var title string
	check(r.db.QueryRow("SELECT count(*) FROM cards WHERE board_id='dest' AND parent_id='rule'").Scan(&total))
	check(r.db.QueryRow("SELECT active_card_count FROM board_card_metrics WHERE board_id='dest'").Scan(&metric))
	check(r.db.QueryRow("SELECT active_card_count FROM board_card_metrics WHERE board_id='board'").Scan(&old))
	check(r.db.QueryRow("SELECT count(*) FROM ys_slots").Scan(&compact))
	check(r.db.QueryRow("SELECT title FROM cards WHERE id=?", id).Scan(&title))
	if total != 1499 || metric != 1501 || old != 0 || compact != 1498 || title != "Custom" {
		t.Fatal(total, metric, old, compact, title)
	}
}
