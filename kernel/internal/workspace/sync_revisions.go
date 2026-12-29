package workspace

import (
	"database/sql"
	"sort"
)

// Match syncPayloadFieldPaths on Mac. Block contents are one atomic field.
func syncFieldPaths(kind string, payload map[string]any) []string {
	var fields []string
	var visit func(string, any)
	visit = func(path string, value any) {
		if obj, ok := value.(map[string]any); ok && len(obj) > 0 {
			for key, v := range obj {
				visit(path+"."+key, v)
			}
		} else {
			fields = append(fields, path)
		}
	}
	for key, v := range payload {
		if key == "updatedAt" || kind == "note_block" && key == "resolvedNoteFields" {
			continue
		}
		if kind == "board" && key == "filter" || kind == "card" && key == "tagChanges" || kind == "app_state" && key == "patch" {
			visit(key, v)
		} else {
			fields = append(fields, key)
		}
	}
	sort.Strings(fields)
	return fields
}

func saveFieldRevisions(tx *sql.Tx, kind, id string, revision int64, device string, payload map[string]any, conflicts []string) error {
	for _, field := range syncFieldPaths(kind, payload) {
		if syncContainsString(conflicts, field) {
			continue
		}
		if _, err := tx.Exec(`INSERT INTO sync_field_revisions(entity_type,entity_id,field_path,revision,device_id)
   VALUES(?,?,?,?,?) ON CONFLICT(entity_type,entity_id,field_path) DO UPDATE SET
   revision=excluded.revision,device_id=excluded.device_id WHERE excluded.revision>=sync_field_revisions.revision`,
			kind, id, field, revision, nullableText(device)); err != nil {
			return err
		}
	}
	return nil
}

func syncFieldConflicts(tx *sql.Tx, kind, id, operation string, base int64, pending, payload map[string]any) ([]string, error) {
	return syncFieldConflictsWithChoices(tx, kind, id, operation, base, pending, payload, nil, "", 0)
}
func syncFieldConflictsWithChoices(tx *sql.Tx, kind, id, operation string, base int64, pending, payload map[string]any, choices map[string]int64, device string, incoming int64) ([]string, error) {
	changed := map[string]bool{}
	for _, field := range syncFieldPaths(kind, pending) {
		changed[field] = true
	}
	// Negative base is reserved for explicit conflict resolution.
	if base >= 0 {
		rows, err := tx.Query(`SELECT field_path,revision,COALESCE(device_id,'') FROM sync_field_revisions WHERE entity_type=? AND entity_id=? AND revision>?`, kind, id, base)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		for rows.Next() {
			var field, source string
			var revision int64
			if err = rows.Scan(&field, &revision, &source); err != nil {
				return nil, err
			}
			// A retry can publish two successive edits based on the same
			// revision. Pending local fields remain protected above.
			continuation := kind == "note_block" && operation != "delete" ||
				operation == "patch" && (kind == "project" || kind == "board" || kind == "card")
			if continuation && device != "" && source == device && incoming > revision {
				continue
			}
			if revision > choices[field] {
				changed[field] = true
			}
		}
		if err = rows.Err(); err != nil {
			return nil, err
		}
	}
	if operation == "delete" && len(changed) > 0 {
		return []string{"__delete__"}, nil
	}
	var conflicts []string
	for _, field := range syncFieldPaths(kind, payload) {
		if changed[field] && field != "focusMinutesDelta" && field != "pomodoroCountDelta" {
			conflicts = append(conflicts, field)
		}
	}
	return conflicts, nil
}
