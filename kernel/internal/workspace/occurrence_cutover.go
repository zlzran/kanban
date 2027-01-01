package workspace

import (
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"strings"

	"github.com/google/uuid"
)

// The coordinator provisions both replicas only after comparing their
// watermarks. A stale or copied permit cannot change an unrelated workspace.
type slotCutover struct {
	Workspace  string `json:"workspace"`
	Replica    string `json:"replica"`
	Previous   string `json:"previous"`
	Generation string `json:"generation"`
	CursorHash string `json:"cursorHash"`
}

func activateSlotCutover(db *sql.DB, path string) error {
	file := path + ".slots-v2"
	info, e := os.Lstat(file)
	if os.IsNotExist(e) {
		return nil
	}
	if e != nil {
		return e
	}
	if !info.Mode().IsRegular() || info.Size() > 2048 {
		return ErrInvalidWorkspace
	}
	data, e := os.ReadFile(file)
	if e != nil {
		return e
	}
	var p slotCutover
	if json.Unmarshal(data, &p) != nil || !strings.HasPrefix(p.Generation, "slots2-") || uuid.Validate(strings.TrimPrefix(strings.TrimPrefix(p.Generation, "slots2-"), "log1-")) != nil || p.Previous == "" || p.Previous == p.Generation || p.Replica == "" || p.Workspace == "" {
		return ErrInvalidWorkspace
	}
	tx, e := db.Begin()
	if e != nil {
		return e
	}
	defer tx.Rollback()
	var generation, protocol, cursor string
	var drained bool
	e = tx.QueryRow(`SELECT (SELECT value FROM metadata WHERE key='sync_v2_generation'),
 (SELECT value FROM metadata WHERE key='sync_protocol'),(SELECT cursor FROM v2_progress WHERE singleton=1),
 NOT EXISTS(SELECT 1 FROM v2_outbox) AND NOT EXISTS(SELECT 1 FROM v2_inbox)
 FROM v2_identity WHERE singleton=1 AND workspace=? AND replica=?
 AND workspace=(SELECT value FROM metadata WHERE key='workspace_sync_id')
 AND replica=(SELECT value FROM metadata WHERE key='replica_id')`, p.Workspace, p.Replica).Scan(&generation, &protocol, &cursor, &drained)
	if e != nil {
		return e
	}
	if generation == p.Generation && protocol == "2.1" {
		return nil
	}
	upgradeLog := protocol == "2.1" && strings.HasPrefix(generation, "slots2-") && strings.HasPrefix(p.Generation, "slots2-log1-")
	if generation != p.Previous || (protocol != "2" && !upgradeLog) || !drained || fmt.Sprintf("%x", sha256.Sum256([]byte(cursor))) != p.CursorHash {
		return ErrConflict
	}
	if _, e = tx.Exec("UPDATE metadata SET value='2-stage' WHERE key='sync_protocol'"); e != nil {
		return e
	}
	if _, e = tx.Exec("UPDATE metadata SET value=? WHERE key='sync_v2_generation'", p.Generation); e != nil {
		return e
	}
	if e = PrepareInheritedSlots(tx); e != nil {
		return e
	}
	var bad bool
	if e = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM pragma_foreign_key_check)").Scan(&bad); e != nil {
		return e
	}
	if bad {
		return ErrInvalidWorkspace
	}
	// Only the object stream starts anew. Preserve receipts, field clocks,
	// sequence allocation and deletion history. Old kernels require exactly '2'.
	prefix := "slots_previous_"
	if upgradeLog {
		prefix = "log_previous_"
	}
	if _, e = tx.Exec("INSERT OR REPLACE INTO metadata(key,value) VALUES(?,?),(?,?)", prefix+"cursor", cursor, prefix+"generation", p.Previous); e != nil {
		return e
	}
	if _, e = tx.Exec(`UPDATE v2_progress SET cursor='' WHERE singleton=1;
 UPDATE metadata SET value='2.1' WHERE key='sync_protocol'`); e != nil {
		return e
	}
	return tx.Commit()
}
