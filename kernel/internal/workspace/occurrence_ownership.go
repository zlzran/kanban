package workspace

import (
	"database/sql"
	"strings"
)

// Only slots2 workspaces have the stable inheritance projection. Older
// generations continue to use physical positions until their cutover.
func inheritBoard(tx *sql.Tx, rule, dest string) (bool, error) {
	var linked, installed bool
	if e := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ys_instance'),EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ys_owned_items')").Scan(&linked, &installed); e != nil || !linked {
		return false, e
	}
	if !installed {
		var any bool
		if e := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM workspace_items WHERE parent_id=? AND repeat_instance=1 AND generated_by_rule_id=?)", rule, rule).Scan(&any); e != nil {
			return false, e
		}
		if !any {
			if e := prepareLocations(tx); e != nil {
				return false, e
			}
			_, e := tx.Exec("UPDATE ys_locations SET board=? WHERE rule=? AND live=0", dest, rule)
			return true, e
		}
		if e := installOwnership(tx); e != nil {
			return false, e
		}
	}
	// The rule has already changed in this transaction. Bootstrap only this
	// rule's live count. Insert/delete/status triggers maintain it thereafter.
	var source string
	var live int64
	err := tx.QueryRow("SELECT board,live FROM ys_locations WHERE rule=?", rule).Scan(&source, &live)
	if err == sql.ErrNoRows {
		var last string
		if err = tx.QueryRow(`SELECT coalesce(min(board_id),''),coalesce(max(board_id),''),coalesce(sum(`+liveItem+`),0)
 FROM workspace_items WHERE generated_by_rule_id=? AND parent_id=? AND repeat_instance=1`, rule, rule).Scan(&source, &last, &live); err != nil {
			return false, err
		}
		if source == "" {
			return true, nil
		}
		if source != last {
			return false, nil
		}
	} else if err != nil {
		return false, err
	}
	if source == dest {
		return true, nil
	}
	if _, err = tx.Exec(`INSERT INTO ys_locations(rule,board,epoch,live) VALUES(?,?,1,?)
 ON CONFLICT(rule) DO UPDATE SET board=excluded.board,epoch=epoch+1`, rule, dest, live); err != nil {
		return false, err
	}
	for _, x := range []struct {
		board string
		delta int64
	}{{source, -live}, {dest, live}} {
		res, e := tx.Exec(`UPDATE board_card_metrics SET active_card_count=active_card_count+?,version=version+1,updated_at=datetime('now')
 WHERE board_id=? AND active_card_count+?>=0`, x.delta, x.board, x.delta)
		if e != nil {
			return false, e
		}
		if n, e := res.RowsAffected(); e != nil || n != 1 {
			return false, ErrInvalidWorkspace
		}
	}
	return true, nil
}

const liveItem = "deleted_at IS NULL AND lifecycle_status='normal' AND status<>'deleted' AND note_archived_at IS NULL"

func installOwnership(tx *sql.Tx) error {
	// Preserve the installed cards projection (including unknown columns) and
	// its exact INSTEAD OF triggers. Never replace an unfamiliar layout.
	var view, ins, upd, del string
	for name, out := range map[string]*string{"cards": &view, "cards_insert": &ins, "cards_update": &upd, "cards_delete": &del} {
		if e := tx.QueryRow("SELECT sql FROM sqlite_schema WHERE name=?", name).Scan(out); e != nil {
			return e
		}
	}
	var n int
	if e := tx.QueryRow("SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND tbl_name='cards'").Scan(&n); e != nil {
		return e
	}
	if n != 3 || !strings.Contains(view, "i.rowid AS rowid,i.*") || !strings.Contains(view, "FROM workspace_items i LEFT JOIN notes") {
		return ErrInvalidWorkspace
	}
	view = strings.Replace(view, "i.rowid AS rowid,i.*", "i.*", 1)
	view = strings.Replace(view, "FROM workspace_items i LEFT JOIN notes", "FROM ys_owned_items i LEFT JOIN notes", 1)
	rows, e := tx.Query("SELECT name FROM pragma_table_info('workspace_items') ORDER BY cid")
	if e != nil {
		return e
	}
	defer rows.Close()
	cols := []string{"w.rowid AS rowid"}
	for rows.Next() {
		var k string
		if e = rows.Scan(&k); e != nil {
			return e
		}
		expr := "w.\"" + strings.ReplaceAll(k, "\"", "\"\"") + "\""
		switch k {
		case "board_id":
			expr = "coalesce(loc.board,w.board_id) AS board_id"
		case "record_version":
			expr = "w.record_version+coalesce(loc.epoch-coalesce(base.epoch,0),0) AS record_version"
		}
		cols = append(cols, expr)
	}
	if e = rows.Err(); e != nil {
		return e
	}
	if e = prepareLocations(tx); e != nil {
		return e
	}
	_, e = tx.Exec(`CREATE TABLE ys_location_base(id TEXT PRIMARY KEY REFERENCES workspace_items(id) ON DELETE CASCADE,epoch INTEGER NOT NULL) WITHOUT ROWID;
 CREATE VIEW ys_owned_items AS SELECT ` + strings.Join(cols, ",") + ` FROM workspace_items w
 LEFT JOIN ys_locations loc ON loc.rule=w.generated_by_rule_id AND w.repeat_instance=1 AND w.parent_id=loc.rule
 LEFT JOIN ys_location_base base ON base.id=w.id;
 DROP VIEW cards;` + view + ";" + ins + ";" + upd + ";" + del + ";")
	if e != nil {
		return e
	}
	// A physical row may still point at a former board. Rehome before the
	// old FK cascade, and delete only rows actually owned by a removed board.
	_, e = tx.Exec(`CREATE TRIGGER ys_rehome BEFORE DELETE ON boards BEGIN
 UPDATE workspace_items SET board_id=(SELECT board FROM ys_locations WHERE rule=generated_by_rule_id)
 WHERE board_id=OLD.id AND repeat_instance=1 AND parent_id=generated_by_rule_id AND EXISTS(SELECT 1 FROM ys_locations WHERE rule=generated_by_rule_id AND board<>OLD.id);
 DELETE FROM workspace_items WHERE repeat_instance=1 AND parent_id=generated_by_rule_id AND generated_by_rule_id IN (SELECT rule FROM ys_locations WHERE board=OLD.id);
 END;`)
	if e != nil {
		return e
	}
	for _, kind := range []string{"insert", "visibility_update", "delete"} {
		name := "trg_board_metrics_card_" + kind
		var ddl string
		if e = tx.QueryRow("SELECT sql FROM sqlite_schema WHERE name=? AND tbl_name='workspace_items'", name).Scan(&ddl); e != nil {
			return e
		}
		for _, row := range []string{"OLD", "NEW"} {
			ddl = strings.ReplaceAll(ddl, row+".board_id", "coalesce((SELECT board FROM ys_locations WHERE rule="+row+".generated_by_rule_id AND "+row+".parent_id=rule AND "+row+".repeat_instance=1),"+row+".board_id)")
		}
		if _, e = tx.Exec("DROP TRIGGER " + name + ";" + ddl); e != nil {
			return e
		}
	}
	return installEpochTriggers(tx)
}

// The index only contains ordinary hierarchy nodes. Referenced parents
// are added separately during validation, even if generated themselves.
const branchItem = "(repeat_instance=0 OR parent_id IS NULL OR generated_by_rule_id IS NOT parent_id)"

func prepareLocations(tx *sql.Tx) error {
	var ready bool
	if e := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ys_locations')").Scan(&ready); e != nil || ready {
		return e
	}
	_, e := tx.Exec(`CREATE INDEX ys_branch ON workspace_items(board_id,parent_id,id) WHERE ` + branchItem + `;
 CREATE TABLE ys_locations(rule TEXT PRIMARY KEY REFERENCES workspace_items(id) ON DELETE CASCADE,board TEXT NOT NULL,epoch INTEGER NOT NULL,live INTEGER NOT NULL CHECK(live>=0)) WITHOUT ROWID;
 CREATE INDEX local_stats_locations ON ys_locations(board);
 CREATE TRIGGER ys_seed_location AFTER INSERT ON workspace_items WHEN NEW.card_type='recurrence_rule' BEGIN
 INSERT INTO ys_locations VALUES(NEW.id,NEW.board_id,0,0); END;
 INSERT INTO ys_locations SELECT id,board_id,0,0 FROM workspace_items w WHERE card_type='recurrence_rule'
 AND NOT EXISTS(SELECT 1 FROM workspace_items c WHERE c.parent_id=w.id AND c.repeat_instance=1);
 `)
	if e != nil {
		return e
	}
	// FTS indexes the stored payload, not the override projected by cards.
	var fts string
	e = tx.QueryRow("SELECT sql FROM sqlite_schema WHERE name='trg_items_fts_delete'").Scan(&fts)
	if e != nil && e != sql.ErrNoRows {
		return e
	}
	if fts != "" && !strings.Contains(fts, "OLD.repeat_instance=1") {
		const original = "FROM cards WHERE id=OLD.id"
		if !strings.Contains(fts, original) {
			return ErrInvalidWorkspace
		}
		fts = strings.Replace(fts, original, "FROM cards WHERE id=OLD.id AND OLD.repeat_instance=0 UNION ALL SELECT 'delete',OLD.rowid,title,content FROM task_cards WHERE id=OLD.id AND OLD.repeat_instance=1", 1)
		if _, e = tx.Exec("DROP TRIGGER trg_items_fts_delete;" + fts); e != nil {
			return e
		}
	}
	for _, op := range []string{"INSERT", "UPDATE", "DELETE"} {
		body := ""
		for _, row := range []string{"OLD", "NEW"} {
			if op == "INSERT" && row == "OLD" || op == "DELETE" && row == "NEW" {
				continue
			}
			sign := "+"
			if row == "OLD" {
				sign = "-"
			}
			live := row + "." + strings.ReplaceAll(liveItem, " AND ", " AND "+row+".")
			where := "rule=" + row + ".generated_by_rule_id AND " + row + ".parent_id=rule AND " + row + ".repeat_instance=1"
			body += "UPDATE ys_locations SET live=live" + sign + "(" + live + ") WHERE " + where + ";"
		}
		event := op
		if op == "UPDATE" {
			event += " OF deleted_at,lifecycle_status,status,note_archived_at,parent_id,generated_by_rule_id,repeat_instance"
		}
		if _, e = tx.Exec("CREATE TRIGGER ys_live_" + op + " AFTER " + event + " ON workspace_items BEGIN " + body + " END;"); e != nil {
			return e
		}
	}
	return nil
}
func installEpochTriggers(tx *sql.Tx) error {
	var e error
	// An edited or newly materialized card already stores its effective
	// version. Only subsequent rule moves should advance it.
	for _, event := range []string{"INSERT", "UPDATE OF record_version"} {
		if _, e = tx.Exec("CREATE TRIGGER ys_epoch_" + strings.Fields(event)[0] + " AFTER " + event + ` ON workspace_items WHEN NEW.repeat_instance=1 BEGIN
 INSERT INTO ys_location_base SELECT NEW.id,epoch FROM ys_locations WHERE rule=NEW.generated_by_rule_id AND rule=NEW.parent_id ON CONFLICT(id) DO UPDATE SET epoch=excluded.epoch;
 UPDATE workspace_items SET board_id=(SELECT board FROM ys_locations WHERE rule=NEW.generated_by_rule_id)
 WHERE id=NEW.id AND EXISTS(SELECT 1 FROM ys_locations WHERE rule=NEW.generated_by_rule_id AND rule=NEW.parent_id AND board<>NEW.board_id);
 END;`); e != nil {
			return e
		}
	}
	return nil
}
