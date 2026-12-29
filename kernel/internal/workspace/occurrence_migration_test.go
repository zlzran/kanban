package workspace

import (
	"database/sql"
	"net/url"
	"os"
	"path/filepath"
	"testing"
)

func TestSlotStaged(t *testing.T) {
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	r := openSlotFixture(t, "legacy")
	batch, e := r.ExpandRecurrenceRule("before-upgrade", "rule", 1, "2020-01-02T00:00:00Z", 3)
	check(e)
	id := batch.Cards[0].ID
	_, e = r.PatchTaskCard("custom-history", id, 1, map[string]any{"content": "saved"})
	check(e)
	tx, e := r.db.Begin()
	check(e)
	if PrepareInheritedSlots(tx) == nil {
		t.Fatal("accepted live generation")
	}
	check(tx.Rollback())
	rehearseSlotUpgrade(t, r.db)
	_, e = r.db.Exec("UPDATE metadata SET value='2' WHERE key='sync_protocol'")
	check(e)
	_, e = r.PatchTaskCard("parent-rename", "rule", 1, map[string]any{"title": "renamed", "content": "new body"})
	check(e)
	old, e := r.PatchTaskCard("promote-old", batch.Cards[1].ID, 1, map[string]any{"flagged": true})
	check(e)
	if old.Card.Title != "Daily review" || old.Card.Content != "" {
		t.Fatal("legacy promotion changed text")
	}
	next, e := r.ExpandRecurrenceRule("after-upgrade", "rule", 2, "2020-01-02T00:00:00Z", 3)
	check(e)
	if len(next.Cards) != 3 || next.Cards[0].Content != "new body" {
		t.Fatal("missing new body")
	}
	var n int
	check(r.db.QueryRow("SELECT count(*) FROM cards WHERE id=? AND content='saved'", id).Scan(&n))
	if n != 1 {
		t.Fatal("lost historical edit")
	}
}

func TestSlotStagedBackup(t *testing.T) {
	src := os.Getenv("YS_HISTORY")
	if src == "" {
		t.Skip("no read-only source")
	}
	d, e := sql.Open("sqlite", (&url.URL{Scheme: "file", Path: src, RawQuery: "mode=ro"}).String())
	if e != nil {
		t.Fatal(e)
	}
	defer d.Close()
	path := filepath.Join(t.TempDir(), "copy.sqlite")
	if _, e = d.Exec("VACUUM INTO ?", path); e != nil {
		t.Fatal(e)
	}
	db, e := sql.Open("sqlite", path)
	if e != nil {
		t.Fatal(e)
	}
	defer db.Close()
	rehearseSlotUpgrade(t, db)
}

func rehearseSlotUpgrade(t *testing.T, db database) {
	t.Helper()
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	tx, e := db.Begin()
	check(e)
	defer tx.Rollback()
	_, e = tx.Exec(`CREATE TEMP TABLE before_cards AS SELECT * FROM cards;
 CREATE TEMP TABLE before_tags AS SELECT * FROM card_tags;
 UPDATE metadata SET value='2-stage' WHERE key='sync_protocol';
 UPDATE metadata SET value='slots2-rehearsal' WHERE key='sync_v2_generation';
 SAVEPOINT rehearsal`)
	check(e)
	check(PrepareInheritedSlots(tx))
	_, e = tx.Exec("ROLLBACK TO rehearsal")
	check(e)
	check(PrepareInheritedSlots(tx))
	check(PrepareInheritedSlots(tx))
	for _, table := range []string{"cards", "card_tags"} {
		old := "before_cards"
		if table == "card_tags" {
			old = "before_tags"
		}
		for _, pair := range [][2]string{{old, table}, {table, old}} {
			var diff bool
			check(tx.QueryRow("SELECT EXISTS(SELECT * FROM " + pair[0] + " EXCEPT SELECT * FROM " + pair[1] + ")").Scan(&diff))
			if diff {
				t.Fatal("migration changed", table)
			}
		}
	}
	var n, bad int
	var ok string
	check(tx.QueryRow("SELECT count(*) FROM cards").Scan(&n))
	check(tx.QueryRow("SELECT count(*) FROM pragma_foreign_key_check").Scan(&bad))
	check(tx.QueryRow("PRAGMA quick_check").Scan(&ok))
	if ok != "ok" || bad != 0 {
		t.Fatal("database checks failed", bad)
	}
	check(tx.Commit())
	t.Log("verified cards", n)
}
