package workspace

import "time"

// ArchiveSupersededConflicts retires obsolete prompts only. It does not
// choose either old payload, enqueue a write, or modify field revisions.
func (r *Repository) ArchiveSupersededConflicts(workspaceID string) (int64, error) {
	if !r.writable {
		return 0, ErrReadOnly
	}
	tx, err := r.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	var current string
	if err = tx.QueryRow("SELECT value FROM metadata WHERE key='workspace_sync_id'").Scan(&current); err != nil {
		return 0, err
	}
	if current == "" || current != workspaceID {
		return 0, ErrInvalidWorkspace
	}
	res, err := tx.Exec(`UPDATE sync_conflicts AS c SET resolved_at=?
 WHERE c.resolved_at IS NULL
 AND json_type(c.conflicting_fields_json)='array'
 AND json_array_length(c.conflicting_fields_json)>0
 AND EXISTS (
 SELECT 1 FROM sync_inbox i WHERE i.change_id=c.change_id AND i.entity_type=c.entity_type
 AND i.entity_id=c.entity_id AND i.revision>0 AND i.applied_at IS NOT NULL AND i.apply_error IS NULL
 AND i.operation<>'delete'
 AND NOT EXISTS (
 SELECT 1 FROM json_each(c.conflicting_fields_json) f WHERE f.type<>'text' OR f.value IN ('','__delete__')
 OR NOT EXISTS (SELECT 1 FROM sync_field_revisions r
 WHERE r.entity_type=c.entity_type AND r.entity_id=c.entity_id
 AND r.field_path=f.value AND r.revision>i.revision)))`, time.Now().UTC().Format(time.RFC3339Nano))
	if err != nil {
		return 0, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return 0, err
	}
	return n, tx.Commit()
}
