package workspace

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"yishankanban/kernel/internal/syncv2"
)

type V2Turn struct {
	More     bool               `json:"more"`
	Blocked  int                `json:"blocked"`
	Deferred int                `json:"deferred"`
	Changes  []SyncEntityChange `json:"changes"`
}

// A production database must already be provisioned. Never infer activation
// from a remote marker alone or from the presence of staging tables.
func (r *Repository) SyncV2Step(ctx context.Context, generation, workspaceID string, results []syncv2.ObjectResult) (syncv2.ExchangeStep, error) {
	var out syncv2.ExchangeStep
	if r.v2 == nil || generation == "" || generation != r.v2Generation || workspaceID != r.v2Workspace {
		return out, ErrInvalidWorkspace
	}
	if len(results) == 0 {
		if err := r.flushLocalPolicy(ctx); err != nil {
			return out, err
		}
	}
	action, more, err := r.v2.ObjectStep(ctx, generation, results)
	if err != nil || action != nil {
		return syncv2.ExchangeStep{Action: action}, err
	}
	slice, err := r.v2.ApplySlice(ctx)
	if err != nil {
		return out, err
	}
	turn := V2Turn{More: more || slice.More, Blocked: slice.Blocked, Deferred: slice.Deferred, Changes: []SyncEntityChange{}}
	for _, e := range slice.Changed {
		c := SyncEntityChange{EntityType: e.Kind, EntityID: e.Key, Operation: "upsert"}
		switch e.Kind {
		case "note_block":
			err = r.db.QueryRow("SELECT note_id FROM note_block_sync WHERE block_id=?", e.Key).Scan(&c.NoteID)
		case "occurrence_run":
			c.EntityType = "card"
			err = r.db.QueryRow("SELECT rule,board FROM ys_runs WHERE token=?", e.Key).Scan(&c.EntityID, &c.BoardID)
		case "card":
			err = r.db.QueryRow("SELECT board_id FROM cards WHERE id=?", e.Key).Scan(&c.BoardID)
		case "privacy":
			if turn.Blocked > 0 {
				turn.Blocked--
			}
			c.EntityType = "app_state"
		}
		if err != nil {
			return out, err
		}
		turn.Changes = append(turn.Changes, c)
	}
	// A pre-upgrade timer has no shared field until the user edits it. Only seed
	// after pulling all known remote winners, including an explicit clear.
	if !turn.More && turn.Blocked == 0 && turn.Deferred == 0 {
		queued, err := r.PublishUnsharedFocus(ctx, workspaceID, 0)
		if err != nil {
			return out, err
		}
		turn.More = queued
	}
	raw, err := json.Marshal(turn)
	return syncv2.ExchangeStep{Completion: string(raw)}, err
}

func (r *Repository) UsesV2() bool { return r.v2Generation != "" }

// PublishUnsharedFocus captures an existing queue without restarting its clocks
// or rewriting app_state. A previously shared null is an authoritative winner.
func (r *Repository) PublishUnsharedFocus(ctx context.Context, workspaceID string, expectedVersion int64) (bool, error) {
	if !r.writable || r.v2 == nil || workspaceID == "" || r.v2Workspace != workspaceID {
		return false, ErrInvalidWorkspace
	}
	const missing = `SELECT record_version FROM app_state WHERE key='focus' AND value_json<>'null'
 AND NOT EXISTS (SELECT 1 FROM v2_fields WHERE kind='app_state' AND entity='focus' AND field='pref:session')`
	var version int64
	err := r.db.QueryRow(missing).Scan(&version)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if expectedVersion != 0 && version != expectedVersion {
		return false, ErrInvalidAppState
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	var raw []byte
	err = tx.QueryRowContext(ctx, `SELECT value_json FROM app_state WHERE key='focus' AND record_version=? AND record_version=(`+missing+`) AND (SELECT value FROM metadata WHERE key='workspace_sync_id')=?`, version, workspaceID).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	var state FocusState
	if json.Unmarshal(raw, &state) != nil || !validFocusState(state) || len(state.PausedSessions) >= 60 {
		return false, nil
	}
	handled, err := captureLocalV2(tx, "app_state", "focus", "upsert", nil)
	if err != nil {
		return false, err
	}
	if !handled {
		return false, ErrInvalidWorkspace
	}
	return true, tx.Commit()
}
