package workspace

import (
	"database/sql"
	"strings"
)

const statsObserversReady = `SELECT
 (SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name GLOB 'local_stats_v2_*')
 = 26+8*EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ys_slots')+3*EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ys_instance')
 AND EXISTS(SELECT 1 FROM sqlite_schema WHERE name='local_stats_v2_directories_UPDATE')
 AND EXISTS(SELECT 1 FROM sqlite_schema WHERE name='local_stats_v2_status_order')
 AND EXISTS(SELECT 1 FROM sqlite_schema WHERE name='local_status_order' AND type='table')
 AND NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE name IN ('local_stats_v2_ys_slots_INSERT','local_stats_v2_ys_slots_DELETE','local_stats_v2_ys_slots_UPDATE') AND instr(sql,'earlier_run')=0)
 AND EXISTS(SELECT 1 FROM sqlite_schema WHERE name='local_stats_v2_boards_UPDATE' AND instr(sql,'INSERT INTO local_stats_revision SELECT NEW.id')>0)
 AND (SELECT count(*) FROM sqlite_schema WHERE type='table' AND name IN ('local_stats_revision','local_stats_chunks','local_stats_rule_move'))=3`

// Device-local invalidation only. No task data or unbounded event log.
// A rollback also rolls back these counters. Writers in other processes and
// remote apply use exactly the same triggers as the local command handler.
func installStatisticsVersions(db *sql.DB) error {
	// A normal restart needs no write lock or scan of occurrence runs.
	var ready bool
	if err := db.QueryRow(statsObserversReady).Scan(&ready); err != nil || ready {
		return err
	}
	var supported bool
	if err := db.QueryRow(`SELECT count(*)=10 FROM sqlite_schema WHERE type='table' AND name IN
 ('workspace_items','task_cards','directories','boards','projects','card_dependencies','metadata','tags','card_tags','ys_direct_tags','focus_records')`).Scan(&supported); err != nil || !supported {
		return err
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = dropStatsTriggers(tx, "local_stats_v1_*"); err != nil {
		return err
	}
	if err = dropStatsTriggers(tx, "local_stats_v2_*"); err != nil {
		return err
	}
	if err = installStatsTriggers(tx); err != nil {
		return err
	}
	// A missing observer may have allowed untracked changes before repair.
	if _, err = tx.Exec("UPDATE local_stats_revision SET rev=random() WHERE board=''"); err != nil {
		return err
	}
	return tx.Commit()
}
func installStatsTriggers(tx *sql.Tx) error {
	var err error
	if _, err = tx.Exec(`CREATE TABLE IF NOT EXISTS local_stats_revision(
 board TEXT PRIMARY KEY,rev INTEGER NOT NULL) WITHOUT ROWID`); err != nil {
		return err
	}
	if _, err = tx.Exec(`CREATE TABLE IF NOT EXISTS local_stats_chunks(
 board TEXT NOT NULL, part INTEGER NOT NULL,rev INTEGER NOT NULL,PRIMARY KEY(board,part)) WITHOUT ROWID`); err != nil {
		return err
	}
	const all = "DELETE FROM local_stats_revision WHERE board<>''; UPDATE local_stats_revision SET rev=random() WHERE board='';"
	// Populated only within the same write transaction as a rule move.
	if _, err = tx.Exec("CREATE TABLE IF NOT EXISTS local_stats_rule_move(rule TEXT PRIMARY KEY,dest TEXT NOT NULL) WITHOUT ROWID"); err != nil {
		return err
	}
	// Never rely on an outer INSERT OR IGNORE to perform an UPSERT.
	bump := func(key string) string {
		return "INSERT INTO local_stats_revision SELECT " + key + ",0 WHERE NOT EXISTS(SELECT 1 FROM local_stats_revision WHERE board=" + key + "); UPDATE local_stats_revision SET rev=random() WHERE board=" + key + ";"
	}
	var ddl strings.Builder
	// Title changes can reorder a status page without changing statistics.
	// Keep a separate, bounded token per board, outside the sync payload.
	ddl.WriteString(`CREATE TABLE IF NOT EXISTS local_status_order(board TEXT PRIMARY KEY REFERENCES boards(id) ON DELETE CASCADE, rev INTEGER NOT NULL) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS local_stats_v2_status_order AFTER UPDATE ON workspace_items
    WHEN OLD.updated_at IS NOT NEW.updated_at OR OLD.repeat_enabled IS NOT NEW.repeat_enabled
    BEGIN
      INSERT INTO local_status_order SELECT id,0 FROM boards WHERE id IN (NEW.board_id,
        (SELECT board_id FROM workspace_items WHERE NEW.repeat_instance=1 AND id=NEW.generated_by_rule_id))
        AND NOT EXISTS(SELECT 1 FROM local_status_order WHERE board=boards.id);
      UPDATE local_status_order SET rev=random() WHERE board IN (NEW.board_id,
        (SELECT board_id FROM workspace_items WHERE NEW.repeat_instance=1 AND id=NEW.generated_by_rule_id));
      UPDATE local_stats_revision SET rev=random() WHERE board='' AND OLD.repeat_enabled IS NOT NEW.repeat_enabled;
    END;`)

	watch := func(table, fields, insert, update, remove string) {
		for i, op := range []string{"INSERT", "UPDATE", "DELETE"} {
			body := []string{insert, update, remove}[i]
			if body == "" {
				continue
			}
			condition := ""
			if op == "UPDATE" && fields != "" {
				tests := []string{}
				for _, field := range strings.Fields(fields) {
					tests = append(tests, "OLD."+field+" IS NOT NEW."+field)
				}
				condition = " WHEN " + strings.Join(tests, " OR ")
				if table == "workspace_items" {
					condition = " WHEN (" + strings.Join(tests, " OR ") + ") AND NOT (OLD.board_id IS NOT NEW.board_id AND NEW.repeat_instance=1 AND EXISTS(SELECT 1 FROM local_stats_rule_move WHERE rule=NEW.generated_by_rule_id AND dest=NEW.board_id))"
				}
			}
			ddl.WriteString("CREATE TRIGGER IF NOT EXISTS local_stats_v2_" + table + "_" + op + " AFTER " + op + " ON " + table + condition + " BEGIN " + body + " END;\n")
		}
	}
	// An ancestor, a dependency target or a rule can affect other kanbans.
	// Foreign-key cascades, reparenting and previously missing targets count too.
	item := func(row string) string {
		id := row + ".id"
		return bump(row+".board_id") + "UPDATE local_stats_revision SET rev=random() WHERE board='' AND (" + row + ".card_type='recurrence_rule' OR EXISTS(SELECT 1 FROM task_cards WHERE id=" + row + ".parent_id AND child_mode='serial') OR EXISTS(SELECT 1 FROM directories WHERE id=" + row + ".parent_id AND child_mode='serial') OR EXISTS(SELECT 1 FROM workspace_items WHERE parent_id=" + id + ") OR EXISTS(SELECT 1 FROM card_dependencies WHERE prerequisite_card_id=" + id + "));"
	}
	if _, err = tx.Exec("INSERT OR IGNORE INTO local_stats_revision VALUES('',random())"); err != nil {
		return err
	}
	// Heading/body edits can change updated_at. It is a completion timestamp
	// only for legacy done rows without an explicit transition time.
	watch("workspace_items", "id board_id parent_id status flagged due_at trigger_at available_at sort created_at status_changed_at generated_by_rule_id repeat_instance card_type is_directory deleted_at lifecycle_status note_archived_at",
		item("NEW"), item("OLD")+item("NEW"), item("OLD"))
	ddl.WriteString(`CREATE TRIGGER IF NOT EXISTS local_stats_v2_completion AFTER UPDATE OF updated_at ON workspace_items
 WHEN NEW.status='done' AND NEW.status_changed_at IS NULL AND OLD.updated_at IS NOT NEW.updated_at
 BEGIN ` + bump("NEW.board_id") + ` END;`)
	for _, table := range []string{"task_cards", "directories"} {
		watch(table, "child_mode", "UPDATE local_stats_revision SET rev=random() WHERE board='' AND NEW.child_mode='serial';", all, "UPDATE local_stats_revision SET rev=random() WHERE board='' AND OLD.child_mode='serial';")
	}
	watch("tags", "id deleted_at", all, all, all)
	watch("card_tags", "card_id tag_id", all, all, all)
	// Only root tasks depend on the board execution mode. Compact
	// occurrences always have a parent. Membership changes remain global.
	boardUpdate := bump("NEW.id") + `UPDATE local_stats_revision SET rev=random() WHERE board='' AND
      (OLD.id IS NOT NEW.id OR OLD.status IS NOT NEW.status OR OLD.project_id IS NOT NEW.project_id);`
	watch("boards", "id project_id status execution_mode", all, boardUpdate, all)
	watch("projects", "id archived_at deleted_at", all, all, all)
	watch("card_dependencies", "card_id prerequisite_card_id", all, all, all)
	var slots, inherit bool
	if err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ys_slots'),EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ys_instance')").Scan(&slots, &inherit); err != nil {
		return err
	}
	if slots {
		// Each partition covers at most 16 immutable runs (8,000 slots).
		// Compact leaves of parallel rules cannot change another slot's wait.
		// A serial rule or dependency can, so invalidate the entire snapshot.
		if _, err = tx.Exec(`INSERT OR IGNORE INTO local_stats_chunks SELECT board,seq/16+1,0 FROM ys_runs`); err != nil {
			return err
		}
		watch("ys_runs", "",
			"INSERT INTO local_stats_chunks VALUES(NEW.board,NEW.seq/16+1,random()) ON CONFLICT(board,part) DO UPDATE SET rev=random();",
			all+"INSERT OR IGNORE INTO local_stats_chunks VALUES(NEW.board,NEW.seq/16+1,random());",
			all+"DELETE FROM local_stats_chunks WHERE board=OLD.board AND part=OLD.seq/16+1 AND NOT EXISTS(SELECT 1 FROM ys_runs WHERE board=OLD.board AND seq/16=OLD.seq/16);")
		slot := func(row string, moving bool) string {
			// An older, still present sibling on the same board already blocks
			// every serial successor this insertion could affect. Probe only
			// live run heads. Holes, earlier backfills and deletes fall back
			// to full invalidation when there is no such proof.
			// On a batch reassignment the moving slot cannot serve as its
			// own earlier sibling, even if its new position precedes its old one.
			exclude := ""
			if moving {
				exclude = " AND head.id<>NEW.id AND head.id<>OLD.id"
			}
			// Project waiting also orders by deadline. A sort-only witness
			// must not hide a newly earlier deadline on another partition.
			due := func(run, slot string) string {
				return "COALESCE(" + strings.NewReplacer("b.", run+".", "s.", slot+".").Replace(slotDueSQL) + ",'9999-12-31T23:59:59.999Z')"
			}
			guard := ` AND NOT EXISTS (
                  SELECT 1 FROM ys_runs earlier_run CROSS JOIN ys_slots head ON head.id=earlier_run.lo AND head.batch=earlier_run.seq
                  WHERE earlier_run.rule=u.rule AND earlier_run.board=u.board` + exclude + `
                  AND ` + due("earlier_run", "head") + `<=` + due("u", row) + `
                  AND (earlier_run.first_sort+head.pos,earlier_run.created)<(u.first_sort+` + row + `.pos,u.created))`
			return `UPDATE local_stats_chunks SET rev=random() WHERE board=(SELECT board FROM ys_runs WHERE seq=` + row + `.batch) AND part=` + row + `.batch/16+1;
                UPDATE local_stats_revision SET rev=random() WHERE board='' AND (
                  EXISTS(SELECT 1 FROM card_dependencies WHERE prerequisite_card_id=` + row + `.id)
                  OR EXISTS(SELECT 1 FROM ys_runs u JOIN task_cards t ON t.id=u.rule
                    WHERE u.seq=` + row + `.batch AND t.child_mode='serial'` + guard + `));`
		}
		watch("ys_slots", "", slot("NEW", false), slot("OLD", true)+slot("NEW", true), slot("OLD", false))
		// Hierarchy totals depend only on live slots, unlike the statistics
		// epoch which also changes when a promoted item gains overrides.
		// In-place edits must invalidate both original and destination parts.
		ddl.WriteString(`
CREATE TRIGGER IF NOT EXISTS local_stats_v2_slot_parts AFTER UPDATE ON ys_slots BEGIN
 UPDATE local_stats_chunks SET rev=random() WHERE (board,part) IN
 (SELECT board,seq/16+1 FROM ys_runs WHERE seq IN (OLD.batch,NEW.batch));
END;
CREATE TRIGGER IF NOT EXISTS local_stats_v2_run_parts AFTER UPDATE ON ys_runs BEGIN
 UPDATE local_stats_chunks SET rev=random() WHERE (board,part) IN
 ((OLD.board,OLD.seq/16+1),(NEW.board,NEW.seq/16+1));
END;
`)
	}
	if inherit {
		watch("ys_instance", "id rule flagged tags", all, all, all)
	}
	triggers := ddl.String()
	if inherit {
		// Keep trigger names stable across ALTER TABLE card_tags RENAME.
		triggers = strings.ReplaceAll(triggers, " ON card_tags ", " ON ys_direct_tags ")
	}
	if _, err = tx.Exec(triggers); err != nil {
		return err
	}
	return nil
}

// Only called on the installation transaction or a disposable export.
func dropStatsTriggers(tx *sql.Tx, pattern string) error {
	rows, err := tx.Query("SELECT name FROM sqlite_schema WHERE type='trigger' AND name GLOB ?", pattern)
	if err != nil {
		return err
	}
	var names []string
	for rows.Next() {
		var name string
		if err = rows.Scan(&name); err != nil {
			rows.Close()
			return err
		}
		names = append(names, name)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return err
	}
	for _, name := range names {
		if _, err = tx.Exec(`DROP TRIGGER "` + strings.ReplaceAll(name, `"`, `""`) + `"`); err != nil {
			return err
		}
	}
	if len(names) > 0 && pattern == "local_stats_v1_*" {
		_, err = tx.Exec("UPDATE local_stats_revision SET rev=random() WHERE board=''")
	}
	return err
}
