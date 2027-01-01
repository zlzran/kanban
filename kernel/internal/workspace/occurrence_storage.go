package workspace

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"github.com/google/uuid"
	"os"
	"strings"
	"time"
	"yishankanban/kernel/internal/syncv2"
)

// Runs preserve the immutable creation image. Existing full cards stay intact.
type slotRun syncv2.RunDescriptor

func (b slotRun) key() string { return syncv2.RunDescriptor(b).Key() }

// Existing V2 peers keep their remote generation, receipts and cursors.
// Local opt-in is specific to this replica. Never inherit it from a copied
// workspace, a different generation or an offline workspace.
type slotPermit struct {
	Workspace  string `json:"workspace"`
	Replica    string `json:"replica"`
	Generation string `json:"generation"`
}

func slotsEnabled(tx *sql.Tx) (bool, error) {
	var gen, path string
	if e := tx.QueryRow("SELECT COALESCE((SELECT value FROM metadata WHERE key='sync_v2_generation' AND (SELECT value FROM metadata WHERE key='sync_protocol') IN ('2','2.1')),''),file FROM pragma_database_list WHERE name='main'").Scan(&gen, &path); e != nil {
		return false, e
	}
	if gen == "" {
		return false, nil
	}
	if (strings.HasPrefix(gen, "slots1-") || strings.HasPrefix(gen, "slots2-")) && len(gen) > 7 {
		return true, nil
	}
	if path == "" {
		return false, nil
	}
	marker := path + ".slots-v1"
	info, e := os.Lstat(marker)
	if os.IsNotExist(e) {
		return false, nil
	}
	if e != nil {
		return false, e
	}
	if !info.Mode().IsRegular() || info.Size() > 1024 {
		return false, nil
	}
	raw, e := os.ReadFile(marker)
	if e != nil {
		return false, e
	}
	var permit slotPermit
	if json.Unmarshal(raw, &permit) != nil || permit.Generation != gen || permit.Workspace == "" || permit.Replica == "" {
		return false, nil
	}
	var matched bool
	e = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM v2_identity WHERE singleton=1 AND workspace=? AND replica=?)", permit.Workspace, permit.Replica).Scan(&matched)
	return matched, e
}
func hasSlots(tx *sql.Tx) (bool, error) {
	var ok bool
	err := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='ys_slots')").Scan(&ok)
	return ok, err
}

// Use the actual cards column order. Refuse an unknown schema instead of
// dropping any columns or replacing an unrecognised view trigger.
func installSlots(tx *sql.Tx) error {
	if ok, e := hasSlots(tx); ok || e != nil {
		if e != nil {
			return e
		}
		var consistent bool
		if e = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ys_instance')=EXISTS(SELECT 1 FROM metadata WHERE key='sync_v2_generation' AND value GLOB 'slots2-?*')").Scan(&consistent); e != nil {
			return e
		}
		if !consistent {
			return ErrInvalidWorkspace
		}
		return nil
	}
	return buildSlotViews(tx, false)
}

// PrepareInheritedSlots is restricted to a staged copy. The owner must commit
// the new protocol generation together with the verified schema, never by
// changing the generation of a live replica.
func PrepareInheritedSlots(tx *sql.Tx) error {
	var staged bool
	if err := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM metadata WHERE key='sync_protocol' AND value='2-stage')").Scan(&staged); err != nil {
		return err
	}
	linked, err := inheritedGeneration(tx)
	if err != nil {
		return err
	}
	if !linked || !staged {
		return ErrInvalidWorkspace
	}
	var legacy bool
	if err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ys_slots') AND NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ys_instance')").Scan(&legacy); err != nil {
		return err
	}
	if !legacy {
		return installSlots(tx)
	}
	return buildSlotViews(tx, true)
}

const slotDueSQL = `CASE WHEN b.due_seconds>0 THEN strftime(CASE WHEN length(s.stamp)=16 THEN '%Y-%m-%dT%H:%M' ELSE '%Y-%m-%dT%H:%M:%SZ' END,s.stamp,b.due_seconds||' seconds') END`

func buildSlotViews(tx *sql.Tx, upgrade bool) error {
	if err := createSlotViews(tx, upgrade); err != nil {
		return err
	}
	if linked, e := inheritedGeneration(tx); e != nil {
		return e
	} else if linked {
		if e = prepareLocations(tx); e != nil {
			return e
		}
	}
	// The first compact generation can create the tables after the repository
	// has opened. Attach their invalidations in this same transaction.
	var indexed bool
	if err := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='local_stats_revision')").Scan(&indexed); err != nil {
		return err
	}
	if indexed {
		if _, err := tx.Exec("UPDATE local_stats_revision SET rev=random() WHERE board=''"); err != nil {
			return err
		}
		return installStatsTriggers(tx)
	}
	return nil
}
func createSlotViews(tx *sql.Tx, upgrade bool) error {
	var triggers int
	if err := tx.QueryRow("SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND tbl_name='cards'").Scan(&triggers); err != nil {
		return err
	}
	if triggers != 3 {
		return ErrInvalidWorkspace
	}
	var view, ins, upd, del string
	for name, out := range map[string]*string{"cards": &view, "cards_insert": &ins, "cards_update": &upd, "cards_delete": &del} {
		if e := tx.QueryRow("SELECT sql FROM sqlite_schema WHERE name=?", name).Scan(out); e != nil {
			return e
		}
	}
	if !strings.Contains(view, "FROM workspace_items") || !strings.Contains(upd, " BEGIN") || !strings.Contains(del, " BEGIN") {
		return ErrInvalidWorkspace
	}
	// Upgraded databases can have a different column order from fresh ones.
	expressions := map[string]string{
		"rowid":                       "-(b.seq*512+s.pos+1)",
		"id":                          "s.id",
		"board_id":                    "b.board",
		"parent_id":                   "b.rule",
		"reference_count":             "0",
		"kind":                        "'task'",
		"card_type":                   "'task'",
		"content_mode":                "'standard'",
		"execution_status":            "'in_progress'",
		"lifecycle_status":            "'normal'",
		"generated_by_rule_id":        "b.rule",
		"source_note_id":              "NULL",
		"source_note_block_id":        "NULL",
		"source_note_missing":         "0",
		"note_archived_at":            "NULL",
		"status":                      "'in_progress'",
		"status_before_delete":        "NULL",
		"status_changed_at":           "NULL",
		"flagged":                     "0",
		"due_at":                      slotDueSQL,
		"trigger_at":                  "s.stamp",
		"available_at":                "NULL",
		"started_at":                  "NULL",
		"repeat_enabled":              "0",
		"repeat_paused":               "0",
		"repeat_paused_at":            "NULL",
		"repeat_instance":             "1",
		"is_directory":                "0",
		"repeat_interval":             "1",
		"repeat_unit":                 "'day'",
		"repeat_start":                "NULL",
		"repeat_policy":               "NULL",
		"repeat_weekdays":             "'[]'",
		"repeat_month_days":           "'[]'",
		"repeat_auto_abandon_enabled": "0",
		"repeat_auto_abandon_after":   "1",
		"repeat_due_enabled":          "0",
		"repeat_due_interval":         "1",
		"repeat_due_unit":             "'hour'",
		"repeat_cycle_interval":       "b.interval",
		"repeat_cycle_unit":           "b.unit",
		"sort":                        "b.first_sort+s.pos",
		"focus_minutes":               "0",
		"pomodoro_count":              "0",
		"record_version":              "1",
		"sync_revision":               "0",
		"last_modified_device_id":     "NULL",
		"created_at":                  "b.created",
		"updated_at":                  "b.created",
		"deleted_at":                  "NULL",
		"title":                       "b.title",
		"title_auto_generated":        "b.auto",
		"content":                     "''",
		"child_mode":                  "'parallel'",
	}
	rows, e := tx.Query("SELECT name FROM pragma_table_info('cards') ORDER BY cid")
	if e != nil {
		return e
	}
	defer rows.Close()
	inherit, err := inheritedGeneration(tx)
	if err != nil {
		return err
	}
	var columns, values []string
	for rows.Next() {
		var col string
		if e = rows.Scan(&col); e != nil {
			return e
		}
		expr, known := expressions[col]
		if !known {
			return ErrInvalidWorkspace
		}
		values = append(values, expr)
		if col != "rowid" {
			columns = append(columns, col)
		}
		delete(expressions, col)
	}
	if e = rows.Err(); e != nil {
		return e
	}
	if e = rows.Close(); e != nil {
		return e
	}
	if len(expressions) != 0 {
		return ErrInvalidWorkspace
	}
	legacyProjection := " UNION ALL SELECT " + strings.Join(values, ",") + ` FROM ys_slots s JOIN ys_runs b ON b.seq=s.batch AND s.id BETWEEN b.lo AND b.hi`
	if upgrade {
		if !inherit || !strings.HasSuffix(view, legacyProjection) {
			return ErrInvalidWorkspace
		}
		view = strings.TrimSuffix(view, legacyProjection)
	}
	joins := ""
	if inherit {
		view, joins, e = inheritedView(view, columns, expressions)
		if e != nil {
			return e
		}
		for i, col := range columns {
			if v := expressions[col]; v != "" {
				values[i+1] = "CASE WHEN b.inherits THEN " + v + " ELSE " + values[i+1] + " END"
			}
		}
	}
	projection := " UNION ALL SELECT " + strings.Join(values, ",") + ` FROM ys_slots s JOIN ys_runs b ON b.seq=s.batch AND s.id BETWEEN b.lo AND b.hi` + joins
	// Materialize the prior image before running the normal update trigger.
	promote := " DELETE FROM ys_slots WHERE OLD.rowid<0 AND id=OLD.id; INSERT INTO cards(" + strings.Join(columns, ",") + ") SELECT OLD." + strings.Join(columns, ",OLD.") + " WHERE OLD.rowid<0; "
	if upgrade {
		if !strings.Contains(upd, " BEGIN"+promote) || !strings.Contains(del, " BEGIN DELETE FROM ys_slots WHERE id=OLD.id; ") {
			return ErrInvalidWorkspace
		}
		upd = strings.Replace(upd, " BEGIN"+promote, " BEGIN", 1)
		del = strings.Replace(del, " BEGIN DELETE FROM ys_slots WHERE id=OLD.id; ", " BEGIN", 1)
	}
	if inherit {
		// An unrelated edit must not copy the inherited body into task_cards.
		prior := make([]string, len(columns))
		for i, k := range columns {
			prior[i] = "OLD." + k
			switch k {
			case "title", "content":
				prior[i] = "''"
			case "title_auto_generated", "flagged":
				prior[i] = "0"
			default:
				continue
			}
			if upgrade {
				prior[i] = "CASE WHEN (SELECT inherits FROM ys_runs WHERE seq=(-OLD.rowid-1)/512) THEN " + prior[i] + " ELSE OLD." + k + " END"
			}
		}
		promote = strings.Replace(promote, "SELECT OLD."+strings.Join(columns, ",OLD."), "SELECT "+strings.Join(prior, ","), 1)
		promote += " INSERT INTO ys_instance(id,rule) SELECT OLD.id,OLD.generated_by_rule_id WHERE OLD.rowid<0 AND (SELECT inherits FROM ys_runs WHERE seq=(-OLD.rowid-1)/512); "
	}
	upd = strings.Replace(upd, " BEGIN", " BEGIN"+promote, 1)
	del = strings.Replace(del, " BEGIN", " BEGIN DELETE FROM ys_slots WHERE id=OLD.id; ", 1)
	replaceView := "DROP VIEW cards;" + view + projection + ";" + ins + ";" + upd + ";" + del + ";"
	if upgrade {
		_, e = tx.Exec("ALTER TABLE ys_runs ADD COLUMN inherits INTEGER NOT NULL DEFAULT 1; UPDATE ys_runs SET inherits=0; " + replaceView + instanceDDL)
		return e
	}
	_, e = tx.Exec(`CREATE TABLE ys_runs(seq INTEGER PRIMARY KEY, token TEXT UNIQUE NOT NULL,rule TEXT NOT NULL REFERENCES workspace_items(id) ON DELETE CASCADE,board TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,title TEXT NOT NULL,auto INTEGER NOT NULL,created TEXT NOT NULL,interval INTEGER NOT NULL,unit TEXT NOT NULL,first_sort REAL NOT NULL,last_sort REAL NOT NULL,due_seconds INTEGER NOT NULL,lo TEXT NOT NULL,hi TEXT NOT NULL);
 CREATE INDEX ys_run_rule ON ys_runs(rule,hi);
 CREATE INDEX ys_run_board ON ys_runs(board,last_sort);
 CREATE TABLE ys_slots(id TEXT PRIMARY KEY,batch INTEGER NOT NULL REFERENCES ys_runs(seq) ON DELETE CASCADE,pos INTEGER NOT NULL,stamp TEXT NOT NULL) WITHOUT ROWID;
 CREATE TRIGGER ys_no_shadow BEFORE INSERT ON workspace_items WHEN EXISTS(SELECT 1 FROM ys_slots WHERE id=NEW.id) BEGIN SELECT RAISE(ABORT,'duplicate occurrence'); END;
 CREATE TRIGGER ys_remove_run BEFORE DELETE ON ys_runs BEGIN DELETE FROM ys_slots WHERE id BETWEEN OLD.lo AND OLD.hi AND batch=OLD.seq; END;
 CREATE TRIGGER ys_remove_slot AFTER DELETE ON ys_slots BEGIN UPDATE board_card_metrics SET active_card_count=max(0,active_card_count-1),version=version+1 WHERE board_id=(SELECT board FROM ys_runs WHERE seq=OLD.batch); END;
 ` + replaceView)
	if e != nil {
		return e
	}
	// Foreign keys still point at the physical table. Materialize the slot
	// before inserting a reference, in the same transaction as the caller.
	for _, ref := range []struct{ table, column string }{
		{"card_dependencies", "card_id"}, {"card_dependencies", "prerequisite_card_id"},
		{"card_tags", "card_id"}, {"card_reminder_settings", "card_id"}, {"reminders", "card_id"},
	} {
		q := fmt.Sprintf(`CREATE TRIGGER ys_promote_%[1]s_%[2]s BEFORE INSERT ON %[1]s
 WHEN EXISTS(SELECT 1 FROM ys_slots WHERE id=NEW.%[2]s)
 BEGIN UPDATE cards SET status=status WHERE id=NEW.%[2]s; END;`, ref.table, ref.column)
		if _, e = tx.Exec(q); e != nil {
			return e
		}
	}
	if inherit {
		_, e = tx.Exec("ALTER TABLE ys_runs ADD COLUMN inherits INTEGER NOT NULL DEFAULT 1; " + instanceDDL)
		return e
	}
	return nil
}

func (b slotRun) rows() ([][2]string, error) {
	if b.DueSeconds < 0 || b.DueSeconds > 315360000 || (len(b.First) == 16 && b.DueSeconds%60 != 0) || b.Count < 1 || b.Count > 500 || b.Interval < 1 || b.Interval > 10000 || b.Rule == "" || b.Board == "" || len(b.Title) > 65536 {
		return nil, syncv2.ErrInvalid
	}
	if _, e := time.Parse(time.RFC3339Nano, b.Created); e != nil {
		return nil, syncv2.ErrInvalid
	}
	unit := time.Minute
	switch b.Unit {
	case "hour":
		unit = time.Hour
	case "day":
		unit = 24 * time.Hour
	case "week":
		unit = 7 * 24 * time.Hour
	case "minute":
	default:
		return nil, syncv2.ErrInvalid
	}
	layout := time.RFC3339
	if len(b.First) == 16 {
		layout = "2006-01-02T15:04"
	}
	at, e := time.Parse(layout, b.First)
	if e != nil || at.UTC().Format(layout) != b.First {
		return nil, syncv2.ErrInvalid
	}
	rows := make([][2]string, b.Count)
	for i := range rows {
		stamp := at.Format(layout)
		if at.Year() > 9999 || at.Add(time.Duration(b.DueSeconds)*time.Second).Year() > 9999 {
			return nil, syncv2.ErrInvalid
		}
		rows[i] = [2]string{occurrenceID(b.Rule, stamp), stamp}
		at = at.Add(time.Duration(b.Interval) * unit)
	}
	return rows, nil
}

func applyRun(tx *sql.Tx, b slotRun, remote bool) error {
	inherit, err := inheritedGeneration(tx)
	if err != nil {
		return err
	}
	if b.Inherit != inherit {
		return syncv2.ErrInvalid
	}
	rows, e := b.rows()
	if e != nil {
		return e
	}
	// A delayed run keeps its original identity but follows the current rule.
	var board string
	e = tx.QueryRow("SELECT board_id FROM workspace_items WHERE id=? AND card_type='recurrence_rule'", b.Rule).Scan(&board)
	if e == sql.ErrNoRows || (e == nil && !remote && board != b.Board) {
		return syncv2.ErrMissing
	}
	if e != nil {
		return e
	}
	if remote {
		var occupied bool
		data, _ := json.Marshal(rows)
		// Drive the lookup from the small incoming batch so SQLite probes
		// (rule,trigger_at) instead of scanning every legacy occurrence.
		if e = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM json_each(?) j WHERE EXISTS(SELECT 1 FROM v2_legacy_slots l
 WHERE l.rule=? AND l.trigger_at=CASE WHEN length(j.value->>1)=16 THEN (j.value->>1)||':00' ELSE j.value->>1 END
 AND l.id<>(j.value->>0)))`, string(data), b.Rule).Scan(&occupied); e != nil {
			return e
		}
		if occupied {
			return syncv2.ErrInvalid
		}
	}
	if e = installSlots(tx); e != nil {
		return e
	}
	last := len(rows) - 1
	data, _ := json.Marshal(rows)
	token := b.key()
	// A purged instance has no workspace_items row but keeps its V2
	// tombstone. A second publisher's immutable run must not revive it.
	const available = `NOT EXISTS(SELECT 1 FROM workspace_items w WHERE w.id=(j.value->>0))
   AND NOT EXISTS(SELECT 1 FROM v2_versions v WHERE v.kind='card' AND v.entity=(j.value->>0)
     AND EXISTS(SELECT 1 FROM v2_fields f WHERE f.kind='card' AND f.entity=v.entity AND f.field='lifecycle' AND CAST(f.value AS TEXT)='"deleted"'))`
	if remote {
		// Ignore a fully shadowed late packet without allocating an empty run.
		// Probe incoming IDs, never the history of the entire rule.
		var needed bool
		if e = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM json_each(?) j
   WHERE `+available+`
   AND NOT EXISTS(SELECT 1 FROM ys_slots s JOIN ys_runs r ON r.seq=s.batch
     WHERE s.id=(j.value->>0) AND (julianday(r.created),r.token)>=(julianday(?),?)))`, string(data), b.Created, token).Scan(&needed); e != nil || !needed {
			return e
		}
	}
	if e = ensureRunCounts(tx); e != nil {
		return e
	}
	// Promotion and a winning overlap can leave an empty template. Reuse
	// only an unreferenced row of this same rule and board. Never DELETE a
	// parent (its FK would cascade through every occurrence).
	var seq int64
	e = tx.QueryRow(`SELECT b.seq FROM local_free_runs f CROSS JOIN ys_runs b ON b.seq=f.seq
 WHERE f.rule=? AND b.rule=? AND b.board=? AND NOT EXISTS
 (SELECT 1 FROM ys_slots s WHERE s.id BETWEEN b.lo AND b.hi AND s.batch=b.seq) LIMIT 1`, b.Rule, b.Rule, board).Scan(&seq)
	if e != nil && e != sql.ErrNoRows {
		return e
	}
	args := []any{token, b.Rule, board, b.Title, b.Auto, b.Created, b.Interval, b.Unit, b.Sort, b.Sort + float64(last), b.DueSeconds, rows[0][0], rows[last][0]}
	if seq == 0 {
		e = tx.QueryRow(`INSERT INTO ys_runs(token,rule,board,title,auto,created,interval,unit,first_sort,last_sort,due_seconds,lo,hi) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(token) DO NOTHING RETURNING seq`, args...).Scan(&seq)
		if e == sql.ErrNoRows {
			return nil
		}
		if e != nil {
			return e
		}
	} else {
		query := `UPDATE ys_runs SET (token,rule,board,title,auto,created,interval,unit,first_sort,last_sort,due_seconds,lo,hi)=(?,?,?,?,?,?,?,?,?,?,?,?,?)`
		if inherit {
			query += ",inherits=1"
		}
		if _, e = tx.Exec(query+" WHERE seq=?", append(args, seq)...); e != nil {
			return e
		}
		if _, e = tx.Exec("DELETE FROM local_free_runs WHERE seq=?", seq); e != nil {
			return e
		}
	}
	res, e := tx.Exec(`INSERT INTO ys_slots SELECT value->>0,?,key,value->>1 FROM json_each(?) j
 WHERE `+available+`
 ON CONFLICT(id) DO NOTHING`, seq, string(data))
	if e != nil {
		return e
	}
	n, e := res.RowsAffected()
	if e != nil {
		return e
	}
	if !remote && n != int64(len(rows)) {
		return ErrConflict
	}
	// Seed from the actual insert count. Overlapping remote runs can
	// subsequently reassign slots, invalidating both counts via triggers.
	if _, e = tx.Exec("INSERT OR REPLACE INTO local_run_counts VALUES(?,?)", seq, n); e != nil {
		return e
	}
	if _, e = tx.Exec("UPDATE board_card_metrics SET active_card_count=active_card_count+?,version=version+1 WHERE board_id=?", n, board); e != nil {
		return e
	}
	if remote {
		if n < int64(len(rows)) {
			_, e = tx.Exec(`UPDATE ys_slots SET batch=?,pos=(SELECT key FROM json_each(?) WHERE value->>0=ys_slots.id)
 WHERE id BETWEEN ? AND ? AND EXISTS (SELECT 1 FROM ys_runs WHERE seq=ys_slots.batch AND rule=? AND (julianday(created),token)<(julianday(?),?)) AND id IN (SELECT value->>0 FROM json_each(?))`, seq, string(data), rows[0][0], rows[last][0], b.Rule, b.Created, b.key(), string(data))
			if e != nil {
				return e
			}
		}
		var progress bool
		if e = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='local_rule_progress')").Scan(&progress); e != nil {
			return e
		}
		if progress {
			_, e = tx.Exec("UPDATE local_rule_progress SET wake=NULL WHERE rule=?", b.Rule)
			return e
		}
	}
	return nil
}

func captureRun(tx *sql.Tx, rule Card, cards []Card) (bool, error) {
	if len(cards) == 0 || rule.RepeatAutoAbandonEnabled {
		return false, nil
	}
	enabled, e := slotsEnabled(tx)
	if e != nil || !enabled {
		return false, e
	}
	// A schedule change can produce irregular intervals. Always compare
	// every regenerated timestamp with the authoritative scheduler below.
	inherit, e := inheritedGeneration(tx)
	if e != nil || (!inherit && len(rule.TagIDs) > 0) {
		return false, e
	}
	var reminder bool
	if e = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM card_reminder_settings WHERE card_id=?)", rule.ID).Scan(&reminder); e != nil || reminder {
		return false, e
	}
	first := cards[0]
	b := slotRun{Rule: rule.ID, Board: rule.BoardID, Title: rule.Title, Created: first.CreatedAt,
		First: *first.TriggerAt, Unit: rule.RepeatUnit, Auto: rule.TitleAutoGenerated,
		Interval: int(rule.RepeatInterval), Count: len(cards), Sort: first.Sort}
	if inherit {
		b.Inherit = true
		b.Title = ""
		b.Auto = false
	}
	// Compare wall-clock strings in a neutral zone. A DST discontinuity or
	// non-uniform calendar offset falls back to ordinary independent rows.
	if rule.RepeatDueEnabled {
		layout := time.RFC3339
		if len(b.First) == 16 {
			layout = "2006-01-02T15:04"
		}
		for i, c := range cards {
			if c.DueAt == nil {
				return false, nil
			}
			at, err := time.Parse(layout, *c.TriggerAt)
			if err != nil {
				return false, nil
			}
			due, err := time.Parse(layout, *c.DueAt)
			if err != nil {
				return false, nil
			}
			if i == 0 {
				b.DueSeconds = due.Unix() - at.Unix()
			}
			if b.DueSeconds <= 0 || at.Add(time.Duration(b.DueSeconds)*time.Second).Format(layout) != *c.DueAt {
				return false, nil
			}
		}
	}
	rows, e := b.rows()
	if e != nil {
		return false, nil
	}
	for i, r := range rows {
		if r[0] != cards[i].ID || r[1] != *cards[i].TriggerAt || cards[i].Sort != b.Sort+float64(i) {
			return false, nil
		}
	}
	if inherit {
		for i := range cards {
			cards[i].InstanceOverrides = &[]string{}
			cards[i].Content = rule.Content
			cards[i].Flagged = rule.Flagged
		}
	}
	if e = applyRun(tx, b, false); e != nil {
		return false, e
	}
	raw, e := json.Marshal(b)
	if e != nil {
		return false, e
	}
	return true, syncv2.Capture(tx, uuid.NewString(), syncv2.Entity{Kind: "occurrence_run", Key: b.key()}, syncv2.Fields{"run": raw})
}
