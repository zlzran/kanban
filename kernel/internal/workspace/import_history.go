package workspace

import (
	"database/sql"
	"encoding/json"
)

// A manual reference is never permission to delete its target.
func importedTodoVersions(tx *sql.Tx, notes []string) (map[string]int64, error) {
	raw, err := json.Marshal(notes)
	if err != nil {
		return nil, err
	}
	rows, err := tx.Query(`SELECT t.id,t.record_version FROM entity_references r
 JOIN workspace_items t ON t.id=r.target_id AND t.source_note_id=r.source_note_id
 AND t.source_note_block_id=r.source_id AND t.deleted_at IS NULL AND t.source_note_missing=0 AND t.card_type='task'
 WHERE r.reference_kind='task_binding' AND r.target_type='card'
 AND r.source_note_id IN (SELECT value FROM json_each(?)) ORDER BY t.id`, string(raw))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	versions := map[string]int64{}
	for rows.Next() {
		var id string
		var version int64
		if err = rows.Scan(&id, &version); err != nil {
			return nil, err
		}
		versions[id] = version
	}
	return versions, rows.Err()
}

// Keep the binding and document untouched. Both sides change visibility in
// the existing workspace transaction, with ordinary card sync events.
func replayImportedTodos(tx *sql.Tx, command string, notes []string, expected map[string]int64, restore bool, out *WorkspaceResult, now string) error {
	versions, err := importedTodoVersions(tx, notes)
	if err != nil {
		return err
	}
	if len(versions) != len(expected) {
		return ErrConflict
	}
	// Nested todos are part of the same import. Only unrelated children block replay.
	raw, err := json.Marshal(versions)
	if err != nil {
		return err
	}
	var children bool
	if err = tx.QueryRow(`WITH imported AS MATERIALIZED (SELECT key AS id FROM json_each(?))
 SELECT EXISTS(SELECT 1 FROM workspace_items WHERE parent_id IN (SELECT id FROM imported)
 AND lifecycle_status!='deleted' AND id NOT IN (SELECT id FROM imported))`, string(raw)).Scan(&children); err != nil {
		return err
	}
	if children {
		return ErrConflict
	}
	for id, version := range versions {
		if expected[id] != version || version < 1 {
			return ErrConflict
		}
		task, err := readTaskCardTx(tx, id)
		if err != nil {
			return err
		}
		patch := map[string]any{"executionStatus": task.ExecutionStatus, "statusChangedAt": now}
		if restore {
			if task.LifecycleStatus != "deleted" || task.StatusBeforeDelete == nil {
				return ErrConflict
			}
			patch["status"] = *task.StatusBeforeDelete
			patch["lifecycleStatus"] = "normal"
			patch["statusBeforeDelete"] = nil
		} else {
			if task.LifecycleStatus != "normal" {
				return ErrConflict
			}
			patch["status"] = "deleted"
			patch["statusBeforeDelete"] = task.Status
			patch["lifecycleStatus"] = "deleted"
		}
		result, err := patchTaskTx(tx, command, id, version, patch)
		if err != nil {
			return err
		}
		versions[id] = result.Card.RecordVersion
	}
	out.BoundVersions = versions
	return nil
}
