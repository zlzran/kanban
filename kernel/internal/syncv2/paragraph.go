package syncv2

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

// Only counters observed for this block belong here. Receiving an unrelated
// operation from a replica does not mean we have seen its paragraph edits.
type noteClock map[string]int64

func (c noteClock) valid(origin string) bool {
	if c[origin] <= 0 {
		return false
	}
	for k, n := range c {
		if !identifier.MatchString(k) || n <= 0 || n >= 1<<62 {
			return false
		}
	}
	return true
}
func (c noteClock) covers(other noteClock) bool {
	for k, n := range other {
		if c[k] < n {
			return false
		}
	}
	return true
}
func (c noteClock) join(other noteClock) {
	for k, n := range other {
		c[k] = max(c[k], n)
	}
}
func paragraph(op Operation) bool {
	var b struct{ Type string }
	return op.Target.Kind == "note_block" && json.Unmarshal(op.Fields["block"], &b) == nil && b.Type == "paragraph"
}
func readNoteClock(tx *sql.Tx, key string) (noteClock, error) {
	if _, err := tx.Exec("CREATE TABLE IF NOT EXISTS v2_note_clocks(entity TEXT PRIMARY KEY,clock TEXT NOT NULL) WITHOUT ROWID"); err != nil {
		return nil, err
	}
	c := noteClock{}
	var raw string
	err := tx.QueryRow("SELECT clock FROM v2_note_clocks WHERE entity=?", key).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return c, nil
	}
	if err != nil {
		return nil, err
	}
	err = json.Unmarshal([]byte(raw), &c)
	return c, err
}

type branch struct {
	Block json.RawMessage `json:"block"`
	Clock noteClock       `json:"clock"`
}

func (b branch) encode() string { raw, _ := json.Marshal(b); return string(raw) }

func mergeParagraph(tx *sql.Tx, op Operation, old Value, same bool, now int64) (bool, bool, error) {
	key := op.Target.Key
	local, err := readNoteClock(tx, key)
	if err != nil {
		return false, false, err
	}
	incoming := op.NoteClock
	if local.covers(incoming) {
		return false, false, nil
	}
	wins := incoming.covers(local) || same
	data := op.Fields["block"]
	at := time.UnixMilli(now).UTC().Format(time.RFC3339Nano)
	rows, err := tx.Query("SELECT id,remote_payload_json FROM sync_conflicts WHERE entity_type='note_block' AND entity_id=? AND resolved_at IS NULL AND id LIKE 'v2note-%'", key)
	if err != nil {
		return false, false, err
	}
	defer rows.Close()
	var closeIDs []string
	var refreshIDs []string
	for rows.Next() {
		var id, raw string
		var remote branch
		if err = rows.Scan(&id, &raw); err != nil {
			return false, false, err
		}
		if err = json.Unmarshal([]byte(raw), &remote); err != nil {
			return false, false, err
		}
		if remote.Clock.covers(incoming) {
			return false, false, nil
		}
		if incoming.covers(remote.Clock) || wins && bytes.Equal(data, remote.Block) {
			closeIDs = append(closeIDs, id)
			if wins {
				local.join(remote.Clock)
			}
		} else if wins && !same {
			refreshIDs = append(refreshIDs, id)
		}
	}
	if err = rows.Err(); err != nil {
		return false, false, err
	}
	for _, id := range closeIDs {
		if _, err = tx.Exec("UPDATE sync_conflicts SET resolved_at=? WHERE id=?", at, id); err != nil {
			return false, false, err
		}
	}
	if !wins {
		_, err = tx.Exec(`INSERT INTO sync_conflicts(id,change_id,entity_type,entity_id,conflicting_fields_json,local_payload_json,remote_payload_json,created_at) VALUES(?,?,'note_block',?,'["block"]',?,?,?)`, "v2note-"+op.ID, op.ID, key, branch{old.Data, local}.encode(), branch{data, incoming}.encode(), at)
		return false, true, err
	}
	local.join(incoming)
	// Invalidate confirmation dialogs which still show the previous local draft.
	for _, id := range refreshIDs {
		next := fmt.Sprintf("v2note-%x", sha256.Sum256([]byte(id+"|"+op.ID)))
		if _, err = tx.Exec("UPDATE sync_conflicts SET id=?,local_payload_json=? WHERE id=?", next, branch{data, local}.encode(), id); err != nil {
			return false, false, err
		}
	}
	raw, _ := json.Marshal(local)
	_, err = tx.Exec("INSERT OR REPLACE INTO v2_note_clocks VALUES(?,?)", key, string(raw))
	return true, false, err
}

// A decision supersedes both branches, even when retaining identical local bytes.
func ResolveParagraph(tx *sql.Tx, id string, useRemote bool, project Project) (string, error) {
	var key, raw string
	err := tx.QueryRow("SELECT entity_id,remote_payload_json FROM sync_conflicts WHERE id=? AND resolved_at IS NULL AND entity_type='note_block'", id).Scan(&key, &raw)
	if err != nil {
		return "", err
	}
	var remote branch
	if err = json.Unmarshal([]byte(raw), &remote); err != nil {
		return "", err
	}
	target := Entity{Kind: "note_block", Key: key}
	current, err := read(tx, target, "block")
	if err != nil {
		return "", err
	}
	data := current.Data
	if useRemote {
		data = remote.Block
	}
	var origin Identity
	var version int64
	if err = tx.QueryRow("SELECT workspace,device,replica FROM v2_identity WHERE singleton=1").Scan(&origin.Workspace, &origin.Device, &origin.Replica); err != nil {
		return "", err
	}
	if err = tx.QueryRow("SELECT version FROM v2_versions WHERE kind='note_block' AND entity=?", key).Scan(&version); err != nil {
		return "", err
	}
	op, err := normalize(Operation{Version: 2, Origin: origin, Target: target, ID: id, Fields: Fields{"block": data}})
	if err != nil || !paragraph(op) || remote.Clock == nil {
		return "", ErrInvalid
	}
	op.NoteClock = remote.Clock
	s := Store{id: origin, now: time.Now, project: project}
	_, err = s.mergeOperation(tx, op, &version, true)
	return key, err
}
