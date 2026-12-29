package workspace

// Migration rehearsal, intentionally restricted to disposable databases.
// One immutable rule snapshot per bounded batch, one slot per ID. A first edit
// promotes a slot to the normal card schema in the edit transaction. Until
// all current readers and V2 peers understand the ledger, never convert a
// user's live workspace or interpret these measurements as release results.

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

const stagedLedger = `
CREATE TABLE occurrence_batch(
 seq INTEGER PRIMARY KEY, rule TEXT NOT NULL REFERENCES workspace_items(id),
 board TEXT NOT NULL REFERENCES boards(id), snapshot TEXT NOT NULL, created TEXT NOT NULL,
 first_id TEXT NOT NULL, last_id TEXT NOT NULL, first_sort INTEGER NOT NULL, size INTEGER NOT NULL CHECK(size BETWEEN 1 AND 500)
);
CREATE INDEX occurrence_batch_rule ON occurrence_batch(rule,first_id);
CREATE INDEX occurrence_batch_page ON occurrence_batch(board,first_sort);
CREATE TABLE occurrence_slot(
 id TEXT PRIMARY KEY, batch INTEGER NOT NULL REFERENCES occurrence_batch(seq),
 offset INTEGER NOT NULL, stamp TEXT NOT NULL
) WITHOUT ROWID;
CREATE TRIGGER occurrence_no_shadow BEFORE INSERT ON workspace_items
 WHEN EXISTS(SELECT 1 FROM occurrence_slot WHERE id=NEW.id)
 BEGIN SELECT RAISE(ABORT,'duplicate slot'); END;
CREATE TRIGGER occurrence_no_duplicate BEFORE INSERT ON occurrence_slot
 WHEN EXISTS(SELECT 1 FROM workspace_items WHERE id=NEW.id)
 BEGIN SELECT RAISE(ABORT,'duplicate card'); END;
CREATE VIEW occurrence_page AS
 SELECT s.id,b.board AS board_id,b.rule AS parent_id,b.first_sort+s.offset AS sort,s.stamp AS trigger_at,
 json_extract(b.snapshot,'$.title') AS title,'in_progress' AS execution_status,1 AS record_version
 FROM occurrence_batch b JOIN occurrence_slot s
 ON s.id BETWEEN b.first_id AND b.last_id AND s.batch=b.seq
 UNION ALL SELECT id,board_id,parent_id,sort,trigger_at,title,execution_status,record_version FROM cards WHERE repeat_instance=1;
`

func writeLedgerBatch(tx *sql.Tx, rule Card, now string, first int, slots []time.Time) error {
	if len(slots) == 0 || len(slots) > 500 || rule.RepeatDueEnabled || rule.RepeatAutoAbandonEnabled || len(rule.TagIDs) > 0 {
		return ErrInvalidTaskCard
	}
	type row [2]string
	batch := make([]row, len(slots))
	for i, at := range slots {
		trigger := occurrenceTimestamp(rule, at)
		batch[i] = row{occurrenceID(rule.ID, trigger), trigger}
		if i > 0 && batch[i][0] <= batch[i-1][0] {
			return ErrInvalidTaskCard
		}
	}
	template, err := json.Marshal(rule)
	if err != nil {
		return err
	}
	data, err := json.Marshal(batch)
	if err != nil {
		return err
	}
	info, err := tx.Exec("INSERT INTO occurrence_batch(rule,board,snapshot,created,first_id,last_id,first_sort,size) VALUES (?,?,?,?,?,?,?,?)", rule.ID, rule.BoardID, string(template), now, batch[0][0], batch[len(batch)-1][0], first, len(slots))
	if err != nil {
		return err
	}
	seq, err := info.LastInsertId()
	if err != nil {
		return err
	}
	_, err = tx.Exec("INSERT INTO occurrence_slot SELECT value->>0,?,key,value->>1 FROM json_each(?)", seq, string(data))
	return err
}

func promoteLedgerSlot(tx *sql.Tx, id string) error {
	var snapshot, now, stamp string
	var sort float64
	if err := tx.QueryRow(`SELECT b.snapshot,b.created,s.stamp,b.first_sort+s.offset
 FROM occurrence_slot s JOIN occurrence_batch b ON b.seq=s.batch WHERE s.id=?`, id).Scan(&snapshot, &now, &stamp, &sort); err != nil {
		return err
	}
	var rule Card
	if err := json.Unmarshal([]byte(snapshot), &rule); err != nil {
		return err
	}
	card := generatedCardFromRule(rule, stamp, sort, now)
	if card.ID != id {
		return ErrConflict
	}
	if _, err := tx.Exec("DELETE FROM occurrence_slot WHERE id=?", id); err != nil {
		return err
	}
	return insertGeneratedCardsTx(tx, []Card{card})
}

func TestStagedOccurrenceLedger(t *testing.T) {
	n := 1000
	if value := os.Getenv("YS_QA_LEDGER"); value != "" {
		var err error
		if n, err = strconv.Atoi(value); err != nil || n < 1000 || n > 1000000 || n%1000 != 0 {
			t.Fatal("size")
		}
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "data.sqlite")
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	if !CreateLocalWorkspace(path, stageWorkspace, "ledger") {
		t.Fatal("create")
	}
	r, err := OpenReadWrite(path)
	check(err)
	defer func() { r.Close() }()
	exec := func(q string, args ...any) { t.Helper(); _, e := r.db.Exec(q, args...); check(e) }
	scalar := func(q string, args ...any) int {
		t.Helper()
		var result int
		check(r.db.QueryRow(q, args...).Scan(&result))
		return result
	}
	const board = "40b86b3a-e88c-4719-bc15-db52b506da2c"
	const id = "0a8b04ba-2d38-4b79-9ca9-cbaf14423e07"
	start := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
	stamp := func(i int) string { return start.Add(time.Duration(i) * time.Minute).Format(time.RFC3339) }
	now := stamp(n - 2)
	exec("INSERT INTO boards(id,project_id,title,created_at,updated_at) VALUES(?,'','Load',?,?)", board, now, now)
	exec(`INSERT INTO cards(id,board_id,title,card_type,repeat_enabled,is_directory,repeat_unit,repeat_start,created_at,updated_at)
 VALUES(?,?, 'Daily review','recurrence_rule',1,1,'minute',?,?,?)`, id, board, stamp(0), now, now)
	exec(stagedLedger)
	measure := func() int64 {
		exec("PRAGMA wal_checkpoint(TRUNCATE)")
		f, e := os.Stat(path)
		check(e)
		return f.Size()
	}
	base := measure()
	tx, err := r.db.Begin()
	check(err)
	rule, err := readCardFieldsTx(tx, id)
	check(err)
	check(tx.Commit())
	cursor := start.Add(-time.Nanosecond)
	limit := start.Add(time.Duration(n-2) * time.Minute)
	before := time.Now()
	var peak int64
	for i := 0; i < n; i += 500 {
		var plan recurrenceExpansionPlan
		tx, e := r.db.Begin()
		check(e)
		stmt, e := tx.Prepare("SELECT EXISTS(SELECT 1 FROM occurrence_slot WHERE id=?)")
		check(e)
		exists := func(trigger string) (bool, error) {
			var found bool
			err := stmt.QueryRow(occurrenceID(id, trigger)).Scan(&found)
			return found, err
		}
		cursor, _, e = fillSlots(&plan, rule, recurrenceSchedule{Interval: 1, Unit: "minute"}, recurrencePolicy{}, start, limit, cursor, 2, false, 500, 512, exists)
		check(e)
		check(stmt.Close())
		if len(plan.MissingOccurrences) != 500 {
			t.Fatal("incorrect generation", i, len(plan.MissingOccurrences))
		}
		check(writeLedgerBatch(tx, rule, now, i+1, plan.MissingOccurrences))
		check(tx.Commit())
		if (i+500)%10000 == 0 {
			wal, e := os.Stat(path + "-wal")
			check(e)
			f, e := os.Stat(path)
			check(e)
			peak = max(peak, f.Size()+wal.Size())
			t.Logf("staged rows=%d bytes=%d elapsed=%v", i+500, measure()-base, time.Since(before))
		}
	}
	steady := measure()
	check(r.Close())
	r, err = OpenReadWrite(path)
	check(err)
	if scalar("SELECT count(*) FROM occurrence_slot") != n || scalar("SELECT count(DISTINCT stamp) FROM occurrence_slot") != n {
		t.Fatal("slot count")
	}
	tx, err = r.db.Begin()
	check(err)
	if writeLedgerBatch(tx, rule, now, 1, []time.Time{start}) == nil {
		t.Fatal("duplicate accepted")
	}
	check(tx.Rollback())
	exec("UPDATE cards SET title='Changed rule' WHERE id=?", id)
	first := occurrenceID(id, stamp(0))
	tx, err = r.db.Begin()
	check(err)
	check(promoteLedgerSlot(tx, first))
	if _, e := patchTaskTx(tx, "stale", first, 33, map[string]any{"title": "bad"}); e == nil {
		t.Fatal("stale edit accepted")
	}
	check(tx.Rollback())
	if scalar("SELECT count(*) FROM occurrence_slot WHERE id=?", first) != 1 {
		t.Fatal("rollback lost original")
	}
	for i := 0; i < n; i += 100 {
		tx, err = r.db.Begin()
		check(err)
		child := occurrenceID(id, stamp(i))
		check(promoteLedgerSlot(tx, child))
		_, err = patchTaskTx(tx, fmt.Sprintf("change-%d", i), child, 1, map[string]any{"status": "done", "executionStatus": "done", "statusChangedAt": now})
		check(err)
		check(tx.Commit())
	}
	edited := measure()
	if scalar("SELECT count(*) FROM occurrence_page WHERE title='Daily review' AND parent_id=?", id) != n ||
		scalar("SELECT count(*) FROM occurrence_page WHERE execution_status='done'") != n/100 ||
		scalar("SELECT count(*) FROM occurrence_page WHERE sort BETWEEN 10 AND 20") != 11 ||
		scalar("SELECT count(*) FROM pragma_foreign_key_check") != 0 {
		t.Fatal("projection or completion mismatch")
	}
	peer := filepath.Join(dir, "peer.sqlite")
	check(r.RestoreBootstrap(peer, nil))
	second, e := OpenReadOnly(peer)
	check(e)
	defer second.Close()
	var rows, done int
	check(second.db.QueryRow("SELECT count(*),sum(execution_status='done') FROM occurrence_page").Scan(&rows, &done))
	if rows != n || done != n/100 {
		t.Fatal("peer mismatch")
	}
	t.Logf("staged rows=%d defaultBytes=%d peak=%d editedDelta=%d elapsed=%v", n, steady-base, peak, edited-steady, time.Since(before))
	if n == 1000000 && steady-base > 150000000 {
		t.Fatal("staged default capacity exceeded")
	}
}
