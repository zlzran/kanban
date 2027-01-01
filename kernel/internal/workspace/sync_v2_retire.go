package workspace

import "database/sql"

// RetireV1Revisions removes only the obsolete latest-field index after a
// verified conversion. The V2 clocks, receipts, queues and note versions stay.
func (r *Repository) RetireV1Revisions() error {
	if r.v2 == nil || !r.writable || r.v2Generation == "" {
		return ErrInvalidWorkspace
	}
	db, ok := r.db.(*sql.DB)
	if !ok {
		return ErrInvalidWorkspace
	}
	var phase string
	if err := db.QueryRow("SELECT COALESCE((SELECT value FROM metadata WHERE key='v2_revision_cleanup'),'')").Scan(&phase); err != nil {
		return err
	}
	if phase == "done" {
		return nil
	}
	if phase == "" {
		tx, err := db.Begin()
		if err != nil {
			return err
		}
		defer tx.Rollback()
		var ready bool
		err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM metadata WHERE key='v2_baseline_sha256' AND length(value)=64)
 AND (SELECT value FROM metadata WHERE key='sync_v2_generation')=?
 AND (SELECT value FROM metadata WHERE key='sync_protocol') IN ('2','2.1')
 AND (SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name IN ('v2_fence_v1_insert','v2_fence_v1_update'))=2
 AND NOT EXISTS(SELECT 1 FROM sync_outbox WHERE synced_at IS NULL AND `+publishableSQL+`)
 AND NOT EXISTS(SELECT 1 FROM sync_inbox WHERE applied_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM sync_conflicts WHERE resolved_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM workspace_items i WHERE NOT EXISTS(SELECT 1 FROM v2_fields f WHERE f.kind='card' AND f.entity=i.id AND f.field='position'))`, r.v2Generation).Scan(&ready)
		if err != nil {
			return err
		}
		if !ready {
			return ErrInvalidWorkspace
		}
		if _, err = tx.Exec(`DELETE FROM sync_field_revisions;
 INSERT INTO metadata(key,value) VALUES ('v2_revision_cleanup','compact')`); err != nil {
			return err
		}
		if err = tx.Commit(); err != nil {
			return err
		}
	} else if phase != "compact" {
		return ErrInvalidWorkspace
	}
	// VACUUM runs outside the transaction. Interrupted compaction can retry.
	if _, err := db.Exec("VACUUM"); err != nil {
		return err
	}
	if _, err := db.Exec("PRAGMA wal_checkpoint(TRUNCATE)"); err != nil {
		return err
	}
	_, err := db.Exec("UPDATE metadata SET value='done' WHERE key='v2_revision_cleanup'")
	return err
}

func (r *Repository) CompactV2Cards() error {
	if r.v2 == nil || !r.writable {
		return ErrInvalidWorkspace
	}
	// A legacy baseline never changes after cutover. Convert it only at
	// an existing maintenance boundary, never during an interactive query.
	db, ok := r.db.(*sql.DB)
	if !ok {
		return ErrInvalidWorkspace
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = packLegacySlots(tx); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	return r.v2.CompactCards()
}

// InitializeV2Cards retains the initial cutover behavior on mobile. A
// completed workspace must never rebuild its baseline on foreground open.
func (r *Repository) InitializeV2Cards() error {
	if r.v2 == nil || !r.writable {
		return ErrInvalidWorkspace
	}
	var ready bool
	if err := r.db.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='v2_cards_compacted')").Scan(&ready); err != nil || ready {
		return err
	}
	return r.CompactV2Cards()
}
