package workspace

import (
	"encoding/json"
	"strings"
	"time"
)

const pageKey = "page_filter_settings"

var pageLocal = strings.Split(localPageFields, ",")

func stripLocalPageFields(fields map[string]any) {
	for _, k := range pageLocal {
		delete(fields, k)
	}
}
func pageRemovalPaths() string { return "'$." + strings.Join(pageLocal, "','$.") + "'" }

// A baseline is a snapshot of shared fields only. Merge it so it cannot
// replace a receiving device's selection, navigation or layout.
func filterPagePayload(payload map[string]any) bool {
	fields, _ := payload["value"].(map[string]any)
	if fields == nil {
		fields = map[string]any{}
	}
	patch, _ := payload["patch"].(map[string]any)
	for k, v := range patch {
		fields[k] = v
	}
	delete(payload, "value")
	stripLocalPageFields(fields)
	payload["patch"] = fields
	return len(fields) > 0
}

func onlyTimestamp(payload map[string]any) bool {
	_, timestamp := payload["updatedAt"]
	return len(payload) == 0 || (len(payload) == 1 && timestamp)
}

func localPagePath(path string) bool {
	root, tail, ok := strings.Cut(path, ".")
	if !ok || (root != "patch" && root != "value") {
		return false
	}
	key, _, _ := strings.Cut(tail, ".")
	for _, k := range pageLocal {
		if k == key {
			return true
		}
	}
	return false
}

// Run on writable open, including workspaces last edited by older clients.
// Keep the local settings and original conflict evidence intact.
func reconcilePageSync(db database) error {
	var tables int
	if err := db.QueryRow("SELECT count(*) FROM sqlite_schema WHERE type='table' AND name IN ('sync_conflicts','sync_outbox')").Scan(&tables); err != nil || tables != 2 {
		return err
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	rows, err := tx.Query("SELECT id,entity_type,conflicting_fields_json FROM sync_conflicts WHERE resolved_at IS NULL AND ((entity_type='app_state' AND entity_id=?) OR entity_type='board')", pageKey)
	if err != nil {
		return err
	}
	defer rows.Close()
	edits := map[string][]string{}
	for rows.Next() {
		var id, kind, raw string
		if err = rows.Scan(&id, &kind, &raw); err != nil {
			return err
		}
		var paths []string
		if json.Unmarshal([]byte(raw), &paths) != nil {
			continue
		}
		keep := []string{}
		for _, path := range paths {
			if !(kind == "app_state" && localPagePath(path) || kind == "board" && path == "height") {
				keep = append(keep, path)
			}
		}
		if len(keep) < len(paths) {
			edits[id] = keep
		}
	}
	if err = rows.Err(); err != nil {
		return err
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	for id, keep := range edits {
		if len(keep) == 0 {
			_, err = tx.Exec("UPDATE sync_conflicts SET resolved_at=? WHERE id=?", now, id)
		} else {
			b, _ := json.Marshal(keep)
			_, err = tx.Exec("UPDATE sync_conflicts SET conflicting_fields_json=? WHERE id=?", string(b), id)
		}
		if err != nil {
			return err
		}
	}
	// Claimed operations (NULL coalesce key) may already exist in an immutable
	// cloud pack. Preserve their exact retry payload. Receivers filter those fields.
	pending, err := tx.Query(`SELECT operation_id,entity_type,operation,payload_json FROM sync_outbox WHERE synced_at IS NULL AND coalesce_key IS NOT NULL
 AND ((entity_type='app_state' AND entity_id=?) OR entity_type='board')`, pageKey)
	if err != nil {
		return err
	}
	defer pending.Close()
	replacements := map[string]string{}
	for pending.Next() {
		var id, kind, op, raw string
		if err = pending.Scan(&id, &kind, &op, &raw); err != nil {
			return err
		}
		var payload map[string]json.RawMessage
		if json.Unmarshal([]byte(raw), &payload) != nil {
			continue
		}
		changed := false
		if kind == "board" {
			_, changed = payload["height"]
			delete(payload, "height")
		} else {
			for _, root := range []string{"patch", "value"} {
				var fields map[string]json.RawMessage
				if json.Unmarshal(payload[root], &fields) != nil {
					continue
				}
				before := len(fields)
				for _, key := range pageLocal {
					delete(fields, key)
				}
				if before == len(fields) {
					continue
				}
				changed = true
				if len(fields) == 0 {
					delete(payload, root)
				} else {
					payload[root], err = json.Marshal(fields)
					if err != nil {
						return err
					}
				}
			}
		}
		if !changed {
			continue
		}
		_, timestamp := payload["updatedAt"]
		if op == "patch" && (len(payload) == 0 || len(payload) == 1 && timestamp) {
			replacements[id] = ""
			continue
		}
		b, e := json.Marshal(payload)
		if e != nil {
			return e
		}
		replacements[id] = string(b)
	}
	if err = pending.Err(); err != nil {
		return err
	}
	for id, raw := range replacements {
		if raw == "" {
			_, err = tx.Exec("DELETE FROM sync_outbox WHERE operation_id=?", id)
		} else {
			_, err = tx.Exec("UPDATE sync_outbox SET payload_json=? WHERE operation_id=?", raw, id)
		}
		if err != nil {
			return err
		}
	}
	return tx.Commit()
}
