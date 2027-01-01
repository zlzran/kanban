package workspace

import "database/sql"

// A rule move owns the board change. Preserve content timestamps (also
// used by legacy completion statistics), but reject stale card edits.
func moveEditedInstances(tx *sql.Tx, rule, dest string) error {
	if handled, e := inheritBoard(tx, rule, dest); handled || e != nil {
		return e
	}
	// The rule itself invalidates global statistics. Coalesce the additional
	// child invalidations, leaving metrics and constraint triggers active.
	var indexed bool
	if err := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='local_stats_rule_move')").Scan(&indexed); err != nil {
		return err
	}
	if indexed {
		if _, err := tx.Exec("INSERT INTO local_stats_rule_move VALUES(?,?)", rule, dest); err != nil {
			return err
		}
	}
	result, err := tx.Exec(`UPDATE workspace_items SET board_id=?,record_version=record_version+1
 WHERE parent_id=? AND generated_by_rule_id=? AND repeat_instance=1 AND board_id<>?`, dest, rule, rule, dest)
	if err != nil || !indexed {
		return err
	}
	if n, e := result.RowsAffected(); e != nil {
		return e
	} else if n > 0 {
		if _, err = tx.Exec("UPDATE local_stats_revision SET rev=random() WHERE board=''"); err != nil {
			return err
		}
	}
	_, err = tx.Exec("DELETE FROM local_stats_rule_move WHERE rule=?", rule)
	return err
}

// Compact instances are leaves. Move their runs, retaining the original
// token for replay. Only live slots count (edited instances leave holes).
func moveRuleRuns(tx *sql.Tx, rule, dest string) error {
	enabled, err := hasSlots(tx)
	if err != nil || !enabled {
		return err
	}
	if err = ensureRunCounts(tx); err != nil {
		return err
	}
	// Old workspaces and invalidated batches are counted once, in this transaction.
	if _, err = tx.Exec(`INSERT INTO local_run_counts
 SELECT b.seq,(SELECT count(*) FROM ys_slots s WHERE s.id BETWEEN b.lo AND b.hi AND +s.batch=b.seq)
 FROM ys_runs b WHERE b.rule=? AND b.board<>? AND NOT EXISTS(SELECT 1 FROM local_run_counts c WHERE c.seq=b.seq)`, rule, dest); err != nil {
		return err
	}
	rows, err := tx.Query(`SELECT b.board,sum(c.live) FROM ys_runs b JOIN local_run_counts c ON c.seq=b.seq WHERE b.rule=? AND b.board<>? GROUP BY b.board`, rule, dest)
	if err != nil {
		return err
	}
	defer rows.Close()
	counts := map[string]int64{}
	for rows.Next() {
		var source string
		var n int64
		if err = rows.Scan(&source, &n); err != nil {
			return err
		}
		counts[source] = n
	}
	if err = rows.Err(); err != nil {
		return err
	}
	if len(counts) == 0 {
		return nil
	}
	if _, err = tx.Exec("UPDATE ys_runs SET board=? WHERE rule=? AND board<>?", dest, rule, dest); err != nil {
		return err
	}
	adjust := func(board string, delta int64) error {
		if delta == 0 {
			return nil
		}
		result, e := tx.Exec(`UPDATE board_card_metrics SET active_card_count=active_card_count+?,version=version+1
 WHERE board_id=? AND active_card_count+?>=0`, delta, board, delta)
		if e != nil {
			return e
		}
		n, e := result.RowsAffected()
		if e != nil {
			return e
		}
		if n != 1 {
			return ErrInvalidWorkspace
		}
		return nil
	}
	// Discard empty source partitions so visits to new boards do not
	// accumulate obsolete statistics entries.
	var chunks bool
	if err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='local_stats_chunks')").Scan(&chunks); err != nil {
		return err
	}
	var total int64
	for source, n := range counts {
		if err = adjust(source, -n); err != nil {
			return err
		}
		if chunks {
			if _, err = tx.Exec(`DELETE FROM local_stats_chunks WHERE board=? AND part>0
 AND part IN (SELECT seq/16+1 FROM ys_runs WHERE rule=?)
 AND NOT EXISTS (SELECT 1 FROM ys_runs b WHERE b.seq BETWEEN (local_stats_chunks.part-1)*16 AND local_stats_chunks.part*16-1 AND b.board=local_stats_chunks.board)`, source, rule); err != nil {
				return err
			}
		}
		total += n
	}
	return adjust(dest, total)
}

const runCountsReadySQL = `SELECT count(*)=7 FROM sqlite_schema WHERE
 (type='table' AND name='local_free_runs') OR (type='trigger' AND name IN ('local_free_delete','local_free_update')) OR
 (type='table' AND name='local_run_counts') OR
 (type='trigger' AND tbl_name='ys_slots' AND name IN ('local_run_insert','local_run_delete','local_run_update'))`

// Disposable derived data. Losing any invalidator makes the whole cache suspect.
func ensureRunCounts(tx *sql.Tx) error {
	var ready bool
	if err := tx.QueryRow(runCountsReadySQL).Scan(&ready); err != nil || ready {
		return err
	}
	_, err := tx.Exec(`DROP TABLE IF EXISTS local_run_counts;
 CREATE TABLE IF NOT EXISTS local_free_runs(seq INTEGER PRIMARY KEY REFERENCES ys_runs(seq) ON DELETE CASCADE,rule TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS local_free_rules ON local_free_runs(rule);
 CREATE TRIGGER IF NOT EXISTS local_free_delete AFTER DELETE ON ys_slots BEGIN
 INSERT OR IGNORE INTO local_free_runs SELECT seq,rule FROM ys_runs r WHERE seq=OLD.batch
 AND NOT EXISTS(SELECT 1 FROM ys_slots s WHERE s.id BETWEEN r.lo AND r.hi AND s.batch=r.seq); END;
 CREATE TRIGGER IF NOT EXISTS local_free_update AFTER UPDATE OF batch ON ys_slots WHEN OLD.batch<>NEW.batch BEGIN
 INSERT OR IGNORE INTO local_free_runs SELECT seq,rule FROM ys_runs r WHERE seq=OLD.batch
 AND NOT EXISTS(SELECT 1 FROM ys_slots s WHERE s.id BETWEEN r.lo AND r.hi AND s.batch=r.seq); END;
 CREATE TABLE local_run_counts(seq INTEGER PRIMARY KEY REFERENCES ys_runs(seq) ON DELETE CASCADE,live INTEGER NOT NULL);
 CREATE TRIGGER IF NOT EXISTS local_run_insert AFTER INSERT ON ys_slots BEGIN DELETE FROM local_run_counts WHERE seq=NEW.batch; END;
 CREATE TRIGGER IF NOT EXISTS local_run_delete AFTER DELETE ON ys_slots BEGIN DELETE FROM local_run_counts WHERE seq=OLD.batch; END;
 CREATE TRIGGER IF NOT EXISTS local_run_update AFTER UPDATE OF batch,id ON ys_slots BEGIN DELETE FROM local_run_counts WHERE seq IN (OLD.batch,NEW.batch); END;`)
	return err
}
