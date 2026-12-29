package workspace

import (
	"bytes"
	"encoding/json"
	"path/filepath"
	"testing"
	"time"
)

func TestCompactIndexUpgrade(t *testing.T) {
	path := filepath.Join(t.TempDir(), "upgrade.sqlite")
	if !CreateLocalWorkspace(path, stageWorkspace, "upgrade") {
		t.Fatal("create")
	}
	r, err := OpenReadWrite(path)
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	check(err)
	_, err = r.db.Exec(`DROP INDEX idx_cards_parent_board_order;
 CREATE INDEX idx_cards_parent ON workspace_items(parent_id);
 CREATE TABLE local_rule_progress(rule TEXT PRIMARY KEY);
 INSERT INTO local_rule_progress VALUES('old');
 CREATE TABLE local_rule_slots(rule TEXT,id TEXT);
 INSERT INTO local_rule_slots VALUES('old','legacy');`)
	check(err)
	check(r.Close())
	r, err = OpenReadWrite(path)
	check(err)
	defer r.Close()
	tx, err := r.db.Begin()
	check(err)
	defer tx.Rollback()
	var count int
	check(tx.QueryRow("SELECT count(*) FROM sqlite_schema WHERE name='idx_cards_parent_board_order'").Scan(&count))
	if count != 1 {
		t.Fatal("partial index upgrade")
	}
	check(ensureRecurrenceIndex(tx))
	check(tx.Rollback())
	check(r.db.QueryRow("SELECT count(*) FROM local_rule_slots WHERE id='legacy'").Scan(&count))
	if count != 1 {
		t.Fatal("rollback lost old cache")
	}
	tx, err = r.db.Begin()
	check(err)
	defer tx.Rollback()
	check(ensureRecurrenceIndex(tx))
	rule := "规则_一"
	_, err = tx.Exec("INSERT INTO boards(id,project_id,title,created_at,updated_at) VALUES('test','','Test','2020','2020')")
	check(err)
	_, err = tx.Exec("INSERT INTO local_rule_progress(rule,signature) VALUES(?,'test')", rule)
	check(err)
	for _, id := range []string{"occ_规则_一_123", "123", "occ_规则_一_a\x00b"} {
		_, err = tx.Exec(`INSERT INTO cards(id,board_id,title,repeat_instance,generated_by_rule_id,created_at,updated_at) VALUES(?,'test','sample',1,?,'2020','2020')`, id, rule)
		check(err)
		var got string
		check(tx.QueryRow("SELECT "+slotIDProjection+" FROM local_rule_slots s JOIN local_rule_progress p ON s.rule=p.slot_key WHERE p.rule=? AND s.id=?", rule, slotKeyID(rule, id)).Scan(&got))
		if got != id {
			t.Fatalf("changed id %q", got)
		}
	}
	check(tx.QueryRow("SELECT count(*) FROM local_rule_slots").Scan(&count))
	if count != 3 {
		t.Fatal("slot collision")
	}
}

func TestCompactReplay(t *testing.T) {
	rule := "rule"
	b := CardBatchMutationResult{HasMore: true}
	for i := 0; i < 8; i++ {
		at := time.Unix(int64(i), 0).UTC().Format(time.RFC3339)
		id := occurrenceID(rule, at)
		b.Cards = append(b.Cards, Card{GeneratedByRuleID: &rule, TriggerAt: &at, ID: id, Sort: float64(i)})
		b.Events = append(b.Events, ChangeEvent{Sequence: int64(i + 1), EntityID: id, EventID: "change" + id})
	}
	for _, mixed := range []bool{false, true} {
		if mixed {
			b.Cards[2].Title = "distinct"
		}
		raw, e := encodeOccurrenceReceipt(b)
		if e != nil || bytes.Contains(raw, []byte(`"occurrenceBatch"`)) == mixed {
			t.Fatal("encoding", e)
		}
		got, e := decodeOccurrenceReceipt(raw)
		want, _ := json.Marshal(b)
		actual, _ := json.Marshal(got)
		if e != nil || !bytes.Equal(actual, want) {
			t.Fatal("inexact replay", e)
		}
	}
}
