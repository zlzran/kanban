package syncv2

import (
	"database/sql"
	"encoding/json"
	"errors"
	"sync"
	"time"
)

// Note saves materialize tasks and blocks through separate capture calls.
// Keep their ordering against a concurrent replica independent of how long
// SQLite spends writing the intervening rows. Only the wire clock is shared.
// The durable high-water mark and per-operation sequence still advance.
type noteCapture struct {
	mu    sync.Mutex
	first Clock
	seen  map[Entity]bool
}

var noteCaptures sync.Map // *sql.Tx -> *noteCapture, scoped to one save

func BeginNoteCapture(tx *sql.Tx) func() {
	group := &noteCapture{seen: make(map[Entity]bool)}
	if _, nested := noteCaptures.LoadOrStore(tx, group); nested {
		return func() {}
	}
	return func() { noteCaptures.Delete(tx) }
}

func noteCaptureClock(tx *sql.Tx, target Entity, next Clock) Clock {
	if target.Kind != "note_block" && target.Kind != "card" {
		return next
	}
	value, ok := noteCaptures.Load(tx)
	if !ok {
		return next
	}
	group := value.(*noteCapture)
	group.mu.Lock()
	defer group.mu.Unlock()
	// A second write to the same entity must sort after the first.
	if group.seen[target] {
		return next
	}
	group.seen[target] = true
	if group.first.Wall == 0 {
		group.first = next
	}
	return group.first
}

// Capture records already materialized fields in the caller's business
// transaction. Re-projecting here would run the write twice.
func Capture(tx *sql.Tx, command string, target Entity, fields Fields) error {
	var id Identity
	var packed bool
	if err := tx.QueryRow(`SELECT workspace,device,replica,EXISTS(SELECT 1 FROM sqlite_schema WHERE name='v2_card_values') FROM v2_identity WHERE singleton=1
 AND workspace=(SELECT value FROM metadata WHERE key='workspace_sync_id')
 AND replica=(SELECT value FROM metadata WHERE key='replica_id')`).Scan(&id.Workspace, &id.Device, &id.Replica, &packed); err != nil {
		return err
	}
	var version int64
	if err := tx.QueryRow("SELECT version FROM v2_versions WHERE kind=? AND entity=?", target.Kind, target.Key).Scan(&version); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	op, err := normalize(Operation{Version: 2, Origin: id, ID: command, Target: target, Fields: fields})
	if err != nil {
		return err
	}
	s := Store{packed: packed, id: id, now: time.Now, project: func(tx *sql.Tx, e Entity, f Fields, _ Stamp) error {
		if e.Kind == "card" && f["position"] != nil {
			return IndexPosition(tx, e.Key, f["position"])
		}
		return nil
	}}
	_, err = s.mergeOperation(tx, op, &version, true)
	return err
}

// CaptureLocalPolicy consumes only the authenticated, device-local journal.
// Neither network inputs nor ordinary field patches can enter this path.
func (s Store) CaptureLocalPolicy(tx *sql.Tx, id, previous, key string, policy json.RawMessage, at time.Time) error {
	var version int64
	var head string
	if err := tx.QueryRow(`SELECT COALESCE((SELECT version FROM v2_versions WHERE kind='privacy' AND entity=?),0),
 COALESCE((SELECT op FROM v2_fields WHERE kind='privacy' AND entity=? AND field='policy'),'')`, key, key).Scan(&version, &head); err != nil {
		return err
	}
	if head != previous || at.UnixMilli() <= 0 || at.After(s.now().Add(MaxSkew)) {
		return ErrStale
	}
	data, err := json.Marshal(map[string]any{"previous": previous, "value": policy})
	if err != nil {
		return err
	}
	target := Entity{"privacy", key}
	op, err := normalize(Operation{Version: 2, Origin: s.id, Target: target, ID: id, Fields: Fields{"policy": data}})
	if err != nil {
		return err
	}
	s.authorize = func(t *sql.Tx, op Operation) error {
		var ok bool
		if err := t.QueryRow("SELECT EXISTS(SELECT 1 FROM v2_local_policy WHERE id=? AND previous=? AND policy=? AND changed=?)", id, previous, string(policy), at.UnixMilli()).Scan(&ok); err != nil {
			return err
		}
		if !ok {
			return ErrInvalid
		}
		return nil
	}
	s.project = func(*sql.Tx, Entity, Fields, Stamp) error { return nil }
	_, err = s.mergeOperation(tx, op, &version, true)
	return err
}

// IndexPosition stores only actual edges. The authoritative position,
// including root moves and their clocks, always remains in v2_fields.
func IndexPosition(tx *sql.Tx, id string, raw []byte) error {
	var p struct {
		Parent *string `json:"parent"`
	}
	if err := json.Unmarshal(raw, &p); err != nil || p.Parent == nil {
		return ErrInvalid
	}
	if *p.Parent == "" {
		_, err := tx.Exec("DELETE FROM v2_moves WHERE id=?", id)
		return err
	}
	_, err := tx.Exec("INSERT OR REPLACE INTO v2_moves(id,parent) VALUES(?,?)", id, *p.Parent)
	return err
}
