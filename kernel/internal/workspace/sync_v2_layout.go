package workspace

import (
	"database/sql"
	"errors"
	"strings"
)

// Legacy slots are an immutable baseline, populated once from the unique
// workspace_items IDs. Only (rule,trigger_at) lookups are performed after
// seeding. Keep id in the key so simultaneous old slots remain distinct.
const oldSlotsDDL = "CREATE TABLE v2_legacy_slots(rule TEXT NOT NULL,trigger_at TEXT,id TEXT PRIMARY KEY)"

func legacyLayout(tx *sql.Tx) (bool, error) {
	var ddl string
	err := tx.QueryRow("SELECT sql FROM sqlite_schema WHERE type='table' AND name='v2_legacy_slots'").Scan(&ddl)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return strings.EqualFold(ddl, oldSlotsDDL), err
}

func packLegacySlots(tx *sql.Tx) error {
	old, err := legacyLayout(tx)
	if err != nil || !old {
		return err
	}
	// Older stores may have null dates or additional local extensions.
	// Leave their original schema intact rather than infer missing values.
	var unsupported bool
	err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE tbl_name='v2_legacy_slots'
 AND (type='trigger' OR (type='index' AND sql IS NOT NULL AND name<>'v2_slot_lookup')))
 OR EXISTS(SELECT 1 FROM v2_legacy_slots WHERE id IS NULL)`).Scan(&unsupported)
	if err != nil || unsupported {
		return err
	}
	if _, err = tx.Exec(`CREATE TABLE v2_slot_baseline(rule TEXT NOT NULL,trigger_at TEXT NOT NULL,id TEXT NOT NULL,
 PRIMARY KEY(rule,trigger_at,id)) WITHOUT ROWID;
 CREATE TABLE v2_slot_undated(rule TEXT NOT NULL,trigger_at TEXT CHECK(trigger_at IS NULL),id TEXT NOT NULL,PRIMARY KEY(rule,id)) WITHOUT ROWID;
 INSERT INTO v2_slot_baseline SELECT rule,trigger_at,id FROM v2_legacy_slots WHERE trigger_at IS NOT NULL ORDER BY rule,trigger_at,id;
 INSERT INTO v2_slot_undated SELECT rule,trigger_at,id FROM v2_legacy_slots WHERE trigger_at IS NULL`); err != nil {
		return err
	}
	var same bool
	if err = tx.QueryRow(`SELECT (SELECT count(*) FROM v2_slot_baseline)+(SELECT count(*) FROM v2_slot_undated)=(SELECT count(*) FROM v2_legacy_slots)
 AND NOT EXISTS(SELECT 1 FROM v2_legacy_slots o WHERE NOT EXISTS(
 SELECT 1 FROM v2_slot_baseline n WHERE n.rule=o.rule AND n.trigger_at=o.trigger_at AND n.id=o.id)
 AND NOT (o.trigger_at IS NULL AND EXISTS(SELECT 1 FROM v2_slot_undated u WHERE u.rule=o.rule AND u.id=o.id)))`).Scan(&same); err != nil {
		return err
	}
	if !same {
		return ErrInvalidWorkspace
	}
	_, err = tx.Exec(`DROP TABLE v2_legacy_slots; CREATE VIEW v2_legacy_slots AS
 SELECT rule,trigger_at,id FROM v2_slot_baseline UNION ALL SELECT rule,trigger_at,id FROM v2_slot_undated`)
	return err
}
