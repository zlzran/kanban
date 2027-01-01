package workspace

import (
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
)

// Phase order and cursor encoding also serve existing offline workspaces.
type baselinePhase struct{ entity, table, key string }

var baselinePhases = []baselinePhase{
	{"project", "projects", "id"}, {"tag", "tags", "id"}, {"board", "boards", "id"}, {"card", "cards", "id"},
	{"reminder_settings", "card_reminder_settings", "card_id"}, {"card_relation", "card_relations", "id"},
	{"habit", "habits", "id"}, {"habit_checkin", "habit_checkins", "habit_id || ':' || date"},
	{"note_document", "note_documents", "note_id"}, {"note_block", "note_block_sync", "block_id"},
	{"app_state", "app_state", "key"}, {"focus_record", "focus_records", "id"},
}

type baselineCursor struct {
	Phase  string `json:"phase"`
	LastID string `json:"lastId"`
}

func (r *Repository) SeedSyncBaseline(limit int) (bool, error) {
	if !r.writable {
		return false, ErrReadOnly
	}
	if limit < 1 || limit > 500 {
		return false, ErrInvalidScopedRead
	}
	tx, err := r.db.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	var done bool
	if err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM metadata WHERE key='sync_baseline_complete')").Scan(&done); err != nil || done {
		return false, err
	}
	var n int
	if err = tx.QueryRow("SELECT COUNT(*) FROM sync_outbox WHERE synced_at IS NULL AND " + publishableSQL).Scan(&n); err != nil || n >= limit {
		return false, err
	}
	limit = min(200, limit-n)
	var raw string
	var cursor baselineCursor
	index := 0
	err = tx.QueryRow("SELECT value FROM metadata WHERE key='sync_baseline_cursor'").Scan(&raw)
	if err == nil {
		var stored baselineCursor
		if json.Unmarshal([]byte(raw), &stored) == nil {
			for i, p := range baselinePhases {
				if p.entity == stored.Phase {
					index = i
					cursor = stored
					break
				}
			}
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return false, err
	}
	p := baselinePhases[index]
	records, err := baselineRows(tx, p, cursor, limit)
	if err != nil {
		return false, err
	}
	for _, row := range records {
		id, ok := row["baseline_id"].(string)
		if !ok || id == "" {
			return false, ErrInvalidScopedRead
		}
		if p.entity == "card" || p.entity == "project" || p.entity == "board" {
			// Credits included in this snapshot must not be added a second time.
			if _, err = tx.Exec(`DELETE FROM sync_outbox WHERE synced_at IS NULL AND entity_type=? AND entity_id=? AND operation='patch' AND coalesce_key IS NULL AND json_extract(payload_json,'$.focusMinutesDelta') IS NOT NULL`, p.entity, id); err != nil {
				return false, err
			}
		}
		payload, e := baselinePayload(tx, p.entity, id, row)
		if e != nil {
			return false, e
		}
		if p.entity == "app_state" && id == pageKey {
			if fields, ok := payload["patch"].(map[string]any); ok && len(fields) == 0 {
				cursor.LastID = id
				continue
			}
		}
		revision, _ := row["sync_revision"].(int64)
		version, _ := row["record_version"].(int64)
		if err = enqueueGenericSync(tx, p.entity, id, "upsert", payload, revision, max(1, version)); err != nil {
			return false, err
		}
		cursor.LastID = id
	}
	if len(records) < limit {
		index++
		cursor.LastID = ""
	}
	if index == len(baselinePhases) {
		if _, err = tx.Exec("DELETE FROM metadata WHERE key='sync_baseline_cursor'"); err != nil {
			return false, err
		}
		_, err = tx.Exec("INSERT INTO metadata(key,value) VALUES('sync_baseline_complete',?)", time.Now().UTC().Format(time.RFC3339Nano))
	} else {
		cursor.Phase = baselinePhases[index].entity
		encoded, _ := json.Marshal(cursor)
		_, err = tx.Exec("INSERT INTO metadata(key,value) VALUES('sync_baseline_cursor',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", string(encoded))
	}
	if err != nil {
		return false, err
	}
	return index < len(baselinePhases), tx.Commit()
}

func baselinePayload(tx *sql.Tx, entity, id string, row map[string]any) (map[string]any, error) {
	out := map[string]any{}
	for k, v := range row {
		switch k {
		case "baseline_id", "rowid", "id", "sync_revision", "record_version", "last_modified_device_id":
			continue
		case "title_auto_generated", "source_note_missing", "flagged", "repeat_enabled", "repeat_paused", "repeat_instance", "is_directory", "repeat_auto_abandon_enabled", "repeat_due_enabled", "filter_pending", "filter_staged", "filter_in_progress", "filter_done", "filter_abandoned", "filter_deleted", "completed":
			n, _ := v.(int64)
			v = n != 0
		case "repeat_weekdays", "repeat_month_days", "specs_json", "value_json", "block_json", "weekdays_json", "month_days_json":
			raw, _ := v.(string)
			if raw == "" && (strings.HasSuffix(k, "days_json") || strings.HasPrefix(k, "repeat_") || k == "specs_json") {
				raw = "[]"
			}
			if json.Unmarshal([]byte(raw), &v) != nil {
				return nil, ErrInvalidScopedRead
			}
			k = strings.TrimSuffix(k, "_json")
		}
		parts := strings.Split(k, "_")
		for i := 1; i < len(parts); i++ {
			if parts[i] != "" {
				parts[i] = strings.ToUpper(parts[i][:1]) + parts[i][1:]
			}
		}
		out[strings.Join(parts, "")] = v
	}
	pick := func(keys string) map[string]any {
		m := map[string]any{}
		for _, k := range strings.Fields(keys) {
			m[k] = out[k]
		}
		return m
	}
	switch entity {
	case "reminder_settings":
		return pick("specs updatedAt"), nil
	case "app_state":
		if id == pageKey {
			if value, ok := out["value"].(map[string]any); ok {
				stripLocalPageFields(value)
				return map[string]any{"patch": value, "updatedAt": out["updatedAt"]}, nil
			}
		}
		return pick("value updatedAt"), nil
	case "card_relation":
		return pick("sourceCardId targetType targetId relationKind deletedAt createdAt updatedAt"), nil
	case "habit":
		return pick("title kind targetValue unit color weekdays monthDays startDate endDate projectId archivedAt deletedAt createdAt updatedAt"), nil
	case "habit_checkin":
		return pick("value completed note completedAt updatedAt targetAtCheckin"), nil
	case "note_block":
		return pick("noteId parentBlockId blockType sort block deletedAt updatedAt"), nil
	case "note_document":
		if row["format"] == "blocks_v1" {
			var doc map[string]any
			raw, _ := row["document_json"].(string)
			if json.Unmarshal([]byte(raw), &doc) != nil {
				return nil, ErrInvalidTaskCard
			}
			blocks, err := flattenSyncedNoteDocument(id, doc)
			if err != nil {
				return nil, err
			}
			for _, block := range blocks {
				data, _ := json.Marshal(block.Block)
				if _, err = tx.Exec(`INSERT INTO note_block_sync(block_id,note_id,parent_block_id,block_type,sort,block_json,deleted_at,updated_at) VALUES(?,?,?,?,?,?,NULL,?) ON CONFLICT(block_id) DO NOTHING`, block.ID, id, block.ParentID, block.Block["type"], block.Sort, string(data), row["updated_at"]); err != nil {
					return nil, err
				}
			}
		}
		return pick("format schemaVersion updatedAt"), nil
	case "board":
		delete(out, "height")
		filter := map[string]any{}
		for key, field := range map[string]string{"waiting": "filterPending", "staged": "filterStaged", "in_progress": "filterInProgress", "done": "filterDone", "abandoned": "filterAbandoned", "deleted": "filterDeleted"} {
			filter[key] = out[field]
			delete(out, field)
		}
		out["filter"] = filter
	case "card":
		tags := []string{}
		rows, err := tx.Query("SELECT tag_id FROM card_tags WHERE card_id=? ORDER BY tag_id", id)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		for rows.Next() {
			var tag string
			if err = rows.Scan(&tag); err != nil {
				return nil, err
			}
			tags = append(tags, tag)
		}
		if err = rows.Err(); err != nil {
			return nil, err
		}
		out["tagIds"] = tags
	}
	return out, nil
}

const MaxImageSize = 20 << 20

var imageNamePattern = regexp.MustCompile(`^[a-f0-9]{64}\.(png|jpg|gif|webp|avif)$`)

func ValidSyncImage(name string, data []byte) bool {
	return len(data) > 0 && len(data) <= MaxImageSize && imageNamePattern.MatchString(name) && fmt.Sprintf("%x", sha256.Sum256(data)) == name[:64]
}

func baselineRows(tx *sql.Tx, p baselinePhase, cursor baselineCursor, limit int) ([]map[string]any, error) {
	query := "SELECT " + p.key + " AS baseline_id,* FROM " + p.table + " WHERE (" + p.key + ") > ?"
	if p.entity == "app_state" {
		query += " AND key IN ('" + strings.Join(sharedKeys, "','") + "')"
	}
	rows, err := tx.Query(query+" ORDER BY "+p.key+" LIMIT ?", cursor.LastID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	records := []map[string]any{}
	for rows.Next() {
		values := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range values {
			ptrs[i] = &values[i]
		}
		if err = rows.Scan(ptrs...); err != nil {
			return nil, err
		}
		row := map[string]any{}
		for i, k := range cols {
			row[k] = values[i]
		}
		records = append(records, row)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	return records, nil
}

type CheckpointRequest struct {
	Publication *PublicationState `json:"publication,omitempty"`
	WorkspaceID string            `json:"workspaceId"`
	Phase       string            `json:"phase"`
	LastID      string            `json:"lastId"`
	Limit       int               `json:"limit"`
}
type CheckpointRow struct {
	Type     string         `json:"entityType"`
	ID       string         `json:"entityId"`
	Revision int64          `json:"revision"`
	Payload  map[string]any `json:"payload"`
}
type CheckpointPage struct {
	Objects  *PublicationObjects `json:"objects,omitempty"`
	Deferred bool                `json:"deferred,omitempty"`
	Rows     []CheckpointRow     `json:"rows"`
	Next     *baselineCursor     `json:"nextCursor"`
}

// Read the same logical representation as the initial outbox, without
// advancing the publication cursor or collapsing unacknowledged credits.
func (r *Repository) CheckpointPage(q CheckpointRequest) (CheckpointPage, error) {
	result := CheckpointPage{Rows: []CheckpointRow{}}
	if !r.writable {
		return result, ErrReadOnly
	}
	index := -1
	for i, p := range baselinePhases {
		if p.entity == q.Phase {
			index = i
			break
		}
	}
	if index < 0 || q.Limit < 1 || q.Limit > 200 || q.WorkspaceID == "" {
		return result, ErrInvalidScopedRead
	}
	tx, err := r.db.Begin()
	if err != nil {
		return result, err
	}
	defer tx.Rollback()
	var current string
	if err = tx.QueryRow("SELECT value FROM metadata WHERE key='workspace_sync_id'").Scan(&current); err != nil {
		return result, err
	}
	if current != q.WorkspaceID {
		return result, ErrConflict
	}
	if q.Publication != nil {
		ready, err := q.Publication.ready(tx, current)
		if err != nil {
			return result, err
		}
		if !ready {
			result.Deferred = true
			return result, nil
		}
	}
	p := baselinePhases[index]
	rows, err := baselineRows(tx, p, baselineCursor{q.Phase, q.LastID}, q.Limit)
	if err != nil {
		return result, err
	}
	for _, row := range rows {
		id, ok := row["baseline_id"].(string)
		if !ok || id == "" {
			return result, ErrInvalidScopedRead
		}
		payload, err := baselinePayload(tx, p.entity, id, row)
		if err != nil {
			return result, err
		}
		revision, _ := row["sync_revision"].(int64)
		result.Rows = append(result.Rows, CheckpointRow{p.entity, id, revision, payload})
	}
	if len(rows) == q.Limit {
		result.Next = &baselineCursor{p.entity, result.Rows[len(rows)-1].ID}
	} else if index+1 < len(baselinePhases) {
		result.Next = &baselineCursor{Phase: baselinePhases[index+1].entity}
	}
	if q.Publication != nil {
		result.Objects, err = q.Publication.objects(current, result)
		if err != nil {
			return result, err
		}
	}
	return result, tx.Commit()
}
