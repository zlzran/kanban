package workspace

import (
	"bytes"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

// The integer key is explicit so VACUUM cannot renumber rules. Use BLOB
// only for generated suffixes. Legacy IDs stay TEXT, including those that
// look like a suffix, so the two encodings can never collide.
const ruleSlotKey = "(SELECT slot_key FROM local_rule_progress WHERE rule=?)"
const slotIDProjection = "CASE WHEN typeof(s.id)='blob' THEN 'occ_'||p.rule||'_'||CAST(s.id AS TEXT) ELSE s.id END"

func slotKeyID(rule, id string) any {
	prefix := "occ_" + rule + "_"
	if strings.HasPrefix(id, prefix) && !strings.ContainsRune(rule, 0) && !strings.ContainsRune(id, 0) {
		return []byte(id[len(prefix):])
	}
	return id
}

// Signed seconds in lexicographic order, then the full nanosecond part.
// UnixNano alone wraps outside 1678–2262.
func activeSlotKey(at time.Time) []byte {
	var key [12]byte
	binary.BigEndian.PutUint64(key[:8], uint64(at.Unix())^(1<<63))
	if at.Nanosecond() == 0 {
		return key[:8]
	}
	binary.BigEndian.PutUint32(key[8:], uint32(at.Nanosecond()))
	return key[:]
}

// Rebuildable, device-local state. Triggers capture edits from every writer,
// including sync, without relying on an in-process notification.
func ensureRecurrenceIndex(tx *sql.Tx) error {
	var table string
	if err := tx.QueryRow(`SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('workspace_items','cards') ORDER BY name DESC LIMIT 1`).Scan(&table); err != nil {
		return err
	}
	var legacy bool
	if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM pragma_table_info('local_rule_progress') WHERE name='rule')
 AND NOT EXISTS(SELECT 1 FROM pragma_table_info('local_rule_progress') WHERE name='slot_key')`).Scan(&legacy); err != nil {
		return err
	}
	if legacy {
		// Only the derived cache is rebuilt. Reset its progress in the same
		// transaction so no old cursor can skip the bounded verification scan.
		if _, err := tx.Exec(`DROP TRIGGER IF EXISTS local_slot_insert;
 DROP TRIGGER IF EXISTS local_slot_update;
 DROP TRIGGER IF EXISTS local_slot_delete;
 DROP TRIGGER IF EXISTS local_rule_changed;
 DROP TABLE IF EXISTS local_rule_slots;
 DROP TABLE local_rule_progress;`); err != nil {
			return err
		}
	}
	_, err := tx.Exec(strings.ReplaceAll(`
 CREATE TABLE IF NOT EXISTS local_rule_progress(
 slot_key INTEGER PRIMARY KEY, rule TEXT NOT NULL UNIQUE, signature TEXT NOT NULL, scan_after TEXT, through TEXT, wake TEXT, zone TEXT, version INTEGER);
 CREATE TABLE IF NOT EXISTS local_rule_slots(
 rule INTEGER NOT NULL,id NOT NULL,slot TEXT,active_at BLOB,expires TEXT,dirty INTEGER NOT NULL DEFAULT 1,
 PRIMARY KEY(rule,id)) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS local_slots_dirty ON local_rule_slots(rule,id) WHERE dirty=1;
 CREATE INDEX IF NOT EXISTS local_slots_trigger ON local_rule_slots(rule,slot);
 CREATE INDEX IF NOT EXISTS local_slots_active ON local_rule_slots(rule,active_at) WHERE active_at IS NOT NULL;
 CREATE INDEX IF NOT EXISTS local_slots_expiry ON local_rule_slots(rule,expires) WHERE expires IS NOT NULL;
 CREATE INDEX IF NOT EXISTS idx_cards_rule_children ON @items(generated_by_rule_id,id) WHERE generated_by_rule_id IS NOT NULL;
 CREATE TRIGGER IF NOT EXISTS local_progress_deleted AFTER DELETE ON local_rule_progress BEGIN
 DELETE FROM local_rule_slots WHERE rule=OLD.slot_key;
 END;
 CREATE TRIGGER IF NOT EXISTS local_rule_changed AFTER UPDATE ON @items
 WHEN OLD.repeat_enabled=1 AND (NEW.repeat_start IS NOT OLD.repeat_start OR NEW.repeat_interval IS NOT OLD.repeat_interval
 OR NEW.repeat_unit IS NOT OLD.repeat_unit OR NEW.repeat_weekdays IS NOT OLD.repeat_weekdays
 OR NEW.repeat_month_days IS NOT OLD.repeat_month_days OR NEW.repeat_policy IS NOT OLD.repeat_policy
 OR NEW.repeat_auto_abandon_enabled IS NOT OLD.repeat_auto_abandon_enabled OR NEW.repeat_auto_abandon_after IS NOT OLD.repeat_auto_abandon_after)
 BEGIN UPDATE local_rule_progress SET wake=NULL WHERE rule=OLD.id; END;
 CREATE TRIGGER IF NOT EXISTS local_slot_insert AFTER INSERT ON @items
 WHEN NEW.repeat_instance=1 AND NEW.generated_by_rule_id IS NOT NULL BEGIN
 INSERT INTO local_rule_slots(rule,id) SELECT slot_key,CASE WHEN instr(NEW.id,char(0))=0 AND instr(NEW.generated_by_rule_id,char(0))=0 AND instr(NEW.id,'occ_'||NEW.generated_by_rule_id||'_')=1 THEN CAST(substr(NEW.id,6+length(NEW.generated_by_rule_id)) AS BLOB) ELSE NEW.id END FROM local_rule_progress WHERE rule=NEW.generated_by_rule_id
 ON CONFLICT(rule,id) DO UPDATE SET dirty=1;
 UPDATE local_rule_progress SET wake=NULL WHERE rule=NEW.generated_by_rule_id;
 END;
 CREATE TRIGGER IF NOT EXISTS local_slot_update AFTER UPDATE ON @items
 WHEN (OLD.repeat_instance=1 OR NEW.repeat_instance=1) AND
 (OLD.status IS NOT NEW.status OR OLD.trigger_at IS NOT NEW.trigger_at OR OLD.repeat_instance IS NOT NEW.repeat_instance
 OR OLD.generated_by_rule_id IS NOT NEW.generated_by_rule_id OR OLD.repeat_cycle_interval IS NOT NEW.repeat_cycle_interval
 OR OLD.repeat_cycle_unit IS NOT NEW.repeat_cycle_unit OR OLD.id IS NOT NEW.id) BEGIN
 DELETE FROM local_rule_slots WHERE rule=(SELECT slot_key FROM local_rule_progress WHERE rule=OLD.generated_by_rule_id) AND id=CASE WHEN instr(OLD.id,char(0))=0 AND instr(OLD.generated_by_rule_id,char(0))=0 AND instr(OLD.id,'occ_'||OLD.generated_by_rule_id||'_')=1 THEN CAST(substr(OLD.id,6+length(OLD.generated_by_rule_id)) AS BLOB) ELSE OLD.id END;
 UPDATE local_rule_progress SET wake=NULL,through=CASE WHEN OLD.trigger_at IS NEW.trigger_at AND OLD.generated_by_rule_id IS NEW.generated_by_rule_id AND NEW.repeat_instance=1 THEN through END WHERE rule=OLD.generated_by_rule_id;
 INSERT INTO local_rule_slots(rule,id) SELECT slot_key,CASE WHEN instr(NEW.id,char(0))=0 AND instr(NEW.generated_by_rule_id,char(0))=0 AND instr(NEW.id,'occ_'||NEW.generated_by_rule_id||'_')=1 THEN CAST(substr(NEW.id,6+length(NEW.generated_by_rule_id)) AS BLOB) ELSE NEW.id END FROM local_rule_progress WHERE NEW.repeat_instance=1 AND rule=NEW.generated_by_rule_id
 ON CONFLICT(rule,id) DO UPDATE SET dirty=1;
 UPDATE local_rule_progress SET wake=NULL WHERE rule=NEW.generated_by_rule_id;
 END;
 CREATE TRIGGER IF NOT EXISTS local_slot_delete AFTER DELETE ON @items WHEN OLD.repeat_instance=1 OR OLD.repeat_enabled=1 BEGIN
 DELETE FROM local_rule_slots WHERE rule=(SELECT slot_key FROM local_rule_progress WHERE rule=OLD.generated_by_rule_id) AND id=CASE WHEN instr(OLD.id,char(0))=0 AND instr(OLD.generated_by_rule_id,char(0))=0 AND instr(OLD.id,'occ_'||OLD.generated_by_rule_id||'_')=1 THEN CAST(substr(OLD.id,6+length(OLD.generated_by_rule_id)) AS BLOB) ELSE OLD.id END;
 UPDATE local_rule_progress SET wake=NULL,through=NULL WHERE rule=OLD.generated_by_rule_id;

 DELETE FROM local_rule_progress WHERE rule=OLD.id;
 END;
 `, "@items", table))
	return err
}

const indexSlice = 256
const instantLayout = "2006-01-02T15:04:05.000000000Z"

func instant(t time.Time) string { return t.UTC().Format(instantLayout) }
func recurrenceZone(at time.Time) string {
	// time.Local.String() can be "Local" across OS time-zone changes.
	z := time.Local.String()
	for _, month := range []time.Month{1, 7} {
		z += time.Date(at.Year(), month, 1, 12, 0, 0, 0, time.Local).Format(" MST -0700")
	}
	return z
}

func indexInstance(tx *sql.Tx, rule *Card, c recurrenceInstance, start time.Time) error {
	var slot, active, expiry any
	if c.TriggerAt != nil {
		if t, ok := parseRecurrenceSlot(*c.TriggerAt, start.Location()); ok {
			slot = occurrenceTimestamp(*rule, t.In(start.Location()))
			if c.Status != "done" && c.Status != "staged" && c.Status != "abandoned" && c.Status != "deleted" {
				active = activeSlotKey(t)
			}
			if c.Status == "in_progress" && rule.RepeatAutoAbandonEnabled {
				interval, unit := rule.RepeatInterval, rule.RepeatUnit
				if c.RepeatCycleInterval != nil {
					interval = *c.RepeatCycleInterval
				}
				if c.RepeatCycleUnit != nil {
					unit = *c.RepeatCycleUnit
				}
				if end, err := recurrenceOccurrence(t, max(1, rule.RepeatAutoAbandonAfter), interval, unit); err == nil {
					expiry = instant(end)
				}
			}
		}
	}
	_, err := tx.Exec(`INSERT INTO local_rule_slots(rule,id,slot,active_at,expires,dirty) VALUES(`+ruleSlotKey+`,?,?,?,?,0)
 ON CONFLICT(rule,id) DO UPDATE SET slot=excluded.slot,active_at=excluded.active_at,expires=excluded.expires,dirty=0`, rule.ID, slotKeyID(rule.ID, c.ID), slot, active, expiry)
	return err
}

// A NULL scan_after means the initial pass is complete. An empty string starts
// a rebuild. Concurrent inserts behind the cursor enter the dirty queue.
func refreshSlots(tx *sql.Tx, rule *Card, start time.Time, after sql.NullString) (bool, error) {
	q := `SELECT id,status,trigger_at,repeat_cycle_interval,repeat_cycle_unit FROM cards WHERE generated_by_rule_id=? AND repeat_instance=1 AND id>? ORDER BY id LIMIT ?`
	args := []any{rule.ID, after.String, indexSlice}
	if !after.Valid {
		q = `SELECT c.id,c.status,c.trigger_at,c.repeat_cycle_interval,c.repeat_cycle_unit FROM local_rule_progress p CROSS JOIN local_rule_slots s ON s.rule=p.slot_key CROSS JOIN cards c ON c.id=` + slotIDProjection + ` WHERE p.rule=? AND s.dirty=1 ORDER BY s.id LIMIT ?`
		args = []any{rule.ID, indexSlice}
	}
	// Compact rows never enter this cache. Avoid materializing the entire
	// mixed view when only a handful of edited slots are dirty.
	if compact, e := hasSlots(tx); e != nil {
		return false, e
	} else if compact {
		q = strings.Replace(q, " cards ", " workspace_items ", 1)
	}
	rows, err := tx.Query(q, args...)
	if err != nil {
		return false, err
	}
	defer rows.Close()
	var batch []recurrenceInstance
	for rows.Next() {
		var c recurrenceInstance
		if err = rows.Scan(&c.ID, &c.Status, &c.TriggerAt, &c.RepeatCycleInterval, &c.RepeatCycleUnit); err != nil {
			return false, err
		}
		batch = append(batch, c)
	}
	if err = rows.Err(); err != nil {
		return false, err
	}
	for _, c := range batch {
		if err = indexInstance(tx, rule, c, start); err != nil {
			return false, err
		}
	}
	if after.Valid {
		var next any
		if len(batch) == indexSlice {
			next = batch[len(batch)-1].ID
		}
		if _, err = tx.Exec("UPDATE local_rule_progress SET scan_after=? WHERE rule=?", next, rule.ID); err != nil {
			return false, err
		}
	}
	var dirty bool
	err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM local_rule_slots WHERE rule="+ruleSlotKey+" AND dirty=1)", rule.ID).Scan(&dirty)
	return dirty || (after.Valid && len(batch) == indexSlice), err
}

func indexedExpansion(tx *sql.Tx, rule Card, start, at time.Time, budget int) (recurrenceExpansionPlan, bool, error) {
	var plan recurrenceExpansionPlan
	if rule.RepeatPaused || rule.Status != "in_progress" {
		return plan, false, nil
	}
	policy, err := decodeRecurrencePolicy(rule.RepeatPolicy, time.Local)
	if err != nil {
		return plan, false, ErrInvalidTaskCard
	}
	schedule := recurrenceSchedule{rule.RepeatInterval, rule.RepeatUnit, rule.RepeatWeekdays, rule.RepeatMonthDays}
	zone := recurrenceZone(at)
	encoded, _ := json.Marshal([]any{zone, rule.RepeatStart, schedule, rule.RepeatPolicy, rule.RepeatAutoAbandonEnabled, rule.RepeatAutoAbandonAfter})
	if err = ensureRecurrenceIndex(tx); err != nil {
		return plan, false, err
	}
	if rule.RepeatAutoAbandonEnabled {
		if packed, e := hasSlots(tx); e != nil {
			return plan, false, e
		} else if packed {
			// A rule may acquire expiration after earlier slots were generated.
			// Promote bounded slices before evaluating the new expiry policy.
			var n int
			if e = tx.QueryRow("SELECT count(*) FROM (SELECT s.id FROM ys_runs b JOIN ys_slots s ON s.id BETWEEN b.lo AND b.hi AND s.batch=b.seq WHERE b.rule=? LIMIT ?)", rule.ID, indexSlice).Scan(&n); e != nil {
				return plan, false, e
			}
			if n > 0 {
				_, e = tx.Exec("UPDATE cards SET status=status WHERE id IN (SELECT s.id FROM ys_runs b JOIN ys_slots s ON s.id BETWEEN b.lo AND b.hi AND s.batch=b.seq WHERE b.rule=? LIMIT ?)", rule.ID, indexSlice)
				return plan, true, e
			}
		}
	}
	var after, through sql.NullString
	_, err = tx.Exec(`INSERT INTO local_rule_progress(rule,signature,scan_after,zone,version) VALUES(?,?,'',?,?)
 ON CONFLICT(rule) DO UPDATE SET signature=excluded.signature,scan_after='',through=NULL,wake=NULL,zone=excluded.zone,version=excluded.version
 WHERE signature<>excluded.signature`, rule.ID, string(encoded), zone, rule.RecordVersion)
	if err != nil {
		return plan, false, err
	}
	if err = tx.QueryRow("SELECT scan_after,through FROM local_rule_progress WHERE rule=?", rule.ID).Scan(&after, &through); err != nil {
		return plan, false, err
	}
	more, err := refreshSlots(tx, &rule, start, after)
	if err != nil || more {
		return plan, more, err
	}
	if budget == 0 {
		budget = 498
	}
	rows, err := tx.Query("SELECT "+slotIDProjection+" FROM local_rule_progress p CROSS JOIN local_rule_slots s ON s.rule=p.slot_key WHERE p.rule=? AND s.expires<=? ORDER BY s.expires LIMIT ?", rule.ID, instant(at), budget)
	if err != nil {
		return plan, false, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return plan, false, err
		}
		plan.ExpiredInstanceIDs = append(plan.ExpiredInstanceIDs, id)
	}
	if err = rows.Err(); err != nil {
		return plan, false, err
	}
	if len(plan.ExpiredInstanceIDs) >= budget {
		return plan, true, nil
	}
	var active int
	var latest []byte
	err = tx.QueryRow(`SELECT count(*),max(active_at) FROM (SELECT active_at FROM local_rule_slots
 WHERE rule=`+ruleSlotKey+` AND active_at IS NOT NULL AND (expires IS NULL OR expires>?) ORDER BY active_at DESC LIMIT 2)`, rule.ID, instant(at)).Scan(&active, &latest)
	if err != nil {
		return plan, false, err
	}
	cursor := start.Add(-time.Nanosecond)

	packed, e := hasSlots(tx)
	if e != nil {
		return plan, false, e
	}
	if packed {
		lo := "occ_" + rule.ID + "_"
		rows, e := tx.Query("SELECT s.stamp FROM ys_slots s JOIN ys_runs b ON b.seq=s.batch WHERE s.id>=? AND s.id<? AND b.rule=? ORDER BY s.id DESC LIMIT 2", lo, lo+"~", rule.ID)
		if e != nil {
			return plan, false, e
		}
		for rows.Next() {
			var stamp string
			if e = rows.Scan(&stamp); e != nil {
				rows.Close()
				return plan, false, e
			}
			t, ok := parseRecurrenceSlot(stamp, start.Location())
			if !ok {
				rows.Close()
				return plan, false, ErrInvalidWorkspace
			}
			active++
			if key := activeSlotKey(t); bytes.Compare(key, latest) > 0 {
				latest = key
			}
		}
		if e = rows.Err(); e != nil {
			rows.Close()
			return plan, false, e
		}
		rows.Close()
	}
	stmt, err := tx.Prepare("SELECT 1 FROM local_rule_slots WHERE rule=" + ruleSlotKey + " AND slot=? LIMIT 1")
	if err != nil {
		return plan, false, err
	}
	defer stmt.Close()
	exists := func(slot string) (bool, error) {
		var one int
		e := stmt.QueryRow(rule.ID, slot).Scan(&one)
		if errors.Is(e, sql.ErrNoRows) && packed {
			var found bool
			err := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM ys_slots WHERE id=?)", occurrenceID(rule.ID, slot)).Scan(&found)
			return found, err
		}
		if errors.Is(e, sql.ErrNoRows) {
			return false, nil
		}
		return e == nil, e
	}
	if t, e := time.Parse(instantLayout, through.String); e == nil && !t.Before(start) && !t.After(at) {
		candidate := t.In(start.Location())
		present, e := exists(occurrenceTimestamp(rule, candidate))
		if e != nil {
			return plan, false, e
		}
		if present {
			cursor = candidate
		}
	}
	cursor, more, err = fillSlots(&plan, rule, schedule, policy, start, at, cursor, active, bytes.Compare(latest, activeSlotKey(at)) > 0, budget-len(plan.ExpiredInstanceIDs), indexSlice*2, exists)
	if err != nil {
		return plan, false, err
	}
	var verified any
	if !cursor.Before(start) {
		verified = instant(cursor)
	}
	_, err = tx.Exec("UPDATE local_rule_progress SET through=?,wake=NULL,version=? WHERE rule=?", verified, rule.RecordVersion, rule.ID)
	return plan, more, err
}
