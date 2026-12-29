package workspace

import (
	"context"
	"path/filepath"
	"testing"
)

func TestOwnedBoardScope(t *testing.T) {
	r, add := querySlotFixture(t)
	add(0, 1)
	addMoveBoard(t, r)
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	_, e := r.db.Exec(`INSERT INTO projects(id,title,created_at,updated_at) VALUES('private','P','2020','2020');
 UPDATE boards SET project_id='private' WHERE id='dest'`)
	check(e)
	id := occurrenceID("rule", "2024-01-01T00:05:00Z")
	_, e = r.PatchTaskCard("owned-edit", id, 1, map[string]any{"title": "private instance"})
	check(e)
	_, e = r.ReorderTaskCards("move-private", []CardPosition{{ID: "rule", BoardID: "dest"}})
	check(e)
	// Later promotions start at the version visible at the time of editing.
	second := occurrenceID("rule", "2024-01-01T00:07:00Z")
	_, e = r.PatchTaskCard("second-edit", second, 1, map[string]any{"title": "new instance"})
	check(e)
	path := filepath.Join(t.TempDir(), "reopen.sqlite")
	turn := mixedExchange(t, map[string][]byte{}, check)
	stage := &SyncStage{Store: r.v2}
	for i := 0; turn(stage); i++ {
		if i >= 40 {
			t.Fatal("outbox did not drain")
		}
	}
	check(r.RestoreBootstrap(path, nil))
	copy, e := OpenReadWrite(path)
	check(e)
	defer copy.Close()
	_, e = copy.db.Exec("DELETE FROM boards WHERE id='board'")
	check(e)
	var n int
	check(copy.db.QueryRow(`SELECT count(*) FROM cards WHERE board_id='dest' AND ((id=? AND record_version=3) OR (id=? AND record_version=2))`, id, second).Scan(&n))
	if n != 2 {
		t.Fatal("former board deletion lost edits", n)
	}
	check(copy.db.QueryRow("SELECT count(*) FROM pragma_foreign_key_check").Scan(&n))
	if n != 0 {
		t.Fatal("broken FK", n)
	}
	yes := true
	for _, q := range []PrivacyRequest{{Action: "setup", Password: "test-only"}, {Action: "set", ProjectID: "private", Private: &yes}, {Action: "lock"}} {
		_, e = r.PrivacyAccess(q)
		check(e)
	}
	reader, end, e := r.ReadSnapshot(context.Background())
	check(e)
	defer end()
	for _, table := range []string{"cards", "workspace_items", "ys_owned_items"} {
		check(reader.db.QueryRow("SELECT count(*) FROM "+table+" WHERE id=?", id).Scan(&n))
		if n != 0 {
			t.Fatal("locked instance visible", table)
		}
	}
}

func TestInheritedBoardLifecycle(t *testing.T) {
	r, add := querySlotFixture(t)
	add(0, 1)
	addMoveBoard(t, r)
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	id := occurrenceID("rule", "2024-01-01T00:05:00Z")
	_, e := r.PatchTaskCard("title-before", id, 1, map[string]any{"title": "kept"})
	check(e)
	// Exercise the on-demand upgrade of an already populated slots2 file.
	_, e = r.db.Exec(`DROP TRIGGER ys_live_INSERT; DROP TRIGGER ys_live_DELETE; DROP TRIGGER ys_live_UPDATE;
 DROP TRIGGER ys_seed_location; DROP TABLE ys_locations; DROP INDEX ys_branch`)
	check(e)
	move := func(cmd, board string) {
		_, e := r.ReorderTaskCards(cmd, []CardPosition{{ID: "rule", BoardID: board, Sort: 1}})
		check(e)
	}
	verify := func(board string, v int) {
		t.Helper()
		var title, actual string
		var version, count int
		check(r.db.QueryRow("SELECT board_id,title,record_version FROM cards WHERE id=?", id).Scan(&actual, &title, &version))
		check(r.db.QueryRow("SELECT active_card_count FROM board_card_metrics WHERE board_id=?", board).Scan(&count))
		if actual != board || title != "kept" || version != v || count != 501 {
			t.Fatal(actual, title, version, count)
		}
		compareStats(t, r, statsQuery())
	}
	move("forward-first", "dest")
	verify("dest", 3)
	_, e = r.PatchTaskCard("content-after", id, 3, map[string]any{"content": "new"})
	check(e)
	verify("dest", 4)
	_, e = r.PatchTaskCard("finish-after", id, 4, map[string]any{"status": "done", "lifecycleStatus": "normal", "executionStatus": "done", "statusChangedAt": "2025-01-01T00:00:00Z"})
	check(e)
	verify("dest", 5)
	move("return-second", "board")
	verify("board", 6)
	_, e = r.db.Exec("DELETE FROM boards WHERE id='dest'")
	check(e)
	verify("board", 6)
	var broken int
	check(r.db.QueryRow("SELECT count(*) FROM pragma_foreign_key_check").Scan(&broken))
	if broken != 0 {
		t.Fatal("broken references", broken)
	}
	_, e = r.db.Exec("DELETE FROM cards WHERE id=?", id)
	check(e)
	var live int
	check(r.db.QueryRow("SELECT live FROM ys_locations WHERE rule='rule'").Scan(&live))
	if live != 0 {
		t.Fatal("deleted instance counted", live)
	}
}
