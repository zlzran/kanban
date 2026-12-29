package workspace

import (
	"context"
	"encoding/json"
	"time"
	"yishankanban/kernel/internal/syncv2"
)

// Only locally authenticated writers enqueue this single pending policy. Never
// derive a shared policy from the Mac recovery record or from a remote apply.
const policyQueueDDL = `CREATE TABLE IF NOT EXISTS v2_local_policy(
 singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL, previous TEXT NOT NULL,
 policy TEXT NOT NULL, changed INTEGER NOT NULL)`
const queuePolicy = `INSERT INTO v2_local_policy
 SELECT 1,lower(hex(randomblob(16))),COALESCE((SELECT op FROM v2_fields WHERE kind='privacy' AND entity='project_privacy_access' AND field='policy'),''),
 value_json,? FROM app_state WHERE key='project_privacy_access'
 ON CONFLICT(singleton) DO UPDATE SET id=excluded.id,policy=excluded.policy,changed=excluded.changed`

func (r *Repository) flushLocalPolicy(ctx context.Context) error {
	var exists bool
	if err := r.db.QueryRow("SELECT EXISTS(SELECT 1 FROM v2_local_policy)").Scan(&exists); err != nil || !exists {
		return err
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var id, head, raw string
	var changed int64
	err = tx.QueryRow(`SELECT id,previous,policy,changed FROM v2_local_policy WHERE singleton=1 AND policy=(SELECT value_json FROM app_state WHERE key=?)`, privacyKey).Scan(&id, &head, &raw, &changed)
	if err != nil {
		return err
	}
	if _, err = decodePolicy([]byte(raw)); err != nil {
		return err
	}
	if err = r.v2.CaptureLocalPolicy(tx, id, head, privacyKey, []byte(raw), time.UnixMilli(changed)); err != nil {
		return err
	}
	if _, err = tx.Exec("DELETE FROM v2_local_policy WHERE id=?", id); err != nil {
		return err
	}
	return tx.Commit()
}

// Approval requires an explicit local password entry. A password rotation
// also requires the previous policy to be unlocked on this device.
func (r *Repository) approveNextPolicy(password string) error {
	if r.v2 == nil || password == "" {
		return ErrInvalidAppState
	}
	var id string
	var raw []byte
	if err := r.db.QueryRow("SELECT id,body FROM v2_inbox WHERE reason='privacy' AND due<0 ORDER BY seq LIMIT 1").Scan(&id, &raw); err != nil {
		return err
	}
	var op syncv2.Operation
	if json.Unmarshal(raw, &op) != nil || op.Target.Kind != "privacy" || op.Target.Key != privacyKey {
		return ErrInvalidAppState
	}
	stage := SyncStage{Store: r.v2}
	return stage.privacyStore(password, password, r.allows).ApprovePrivacy(context.Background(), id)
}
