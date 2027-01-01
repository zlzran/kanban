package workspace

import (
	"database/sql"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"
	"yishankanban/kernel/internal/syncv2"
)

type SyncConflictItem struct {
	ID                string   `json:"id"`
	EntityType        string   `json:"entityType"`
	EntityID          string   `json:"entityId"`
	EntityTitle       string   `json:"entityTitle"`
	ConflictingFields []string `json:"conflictingFields"`
	LocalPreview      *string  `json:"localPreview"`
	RemotePreview     *string  `json:"remotePreview"`
	CreatedAt         string   `json:"createdAt"`
}
type SyncConflictPage struct {
	Items []SyncConflictItem `json:"items"`
	Total int64              `json:"total"`
}
type SyncStatusSummary struct {
	Configured              bool    `json:"configured"`
	PendingUploadCount      int64   `json:"pendingUploadCount"`
	DownloadedPendingCount  int64   `json:"downloadedPendingCount"`
	UnresolvedConflictCount int64   `json:"unresolvedConflictCount"`
	RetryingCount           int64   `json:"retryingCount"`
	LastError               *string `json:"lastError"`
	LastCheckedAt           *string `json:"lastCheckedAt"`
}

func (repository *Repository) LoadSyncStatus() (SyncStatusSummary, error) {
	var value SyncStatusSummary
	var provider, runtimeError, lastChecked, outboxError sql.NullString
	queries := []struct {
		sql    string
		target *int64
	}{{`SELECT COUNT(*) FROM sync_outbox WHERE synced_at IS NULL AND ` + publishableSQL + ``, &value.PendingUploadCount}, {`SELECT COUNT(*) FROM sync_inbox WHERE applied_at IS NULL`, &value.DownloadedPendingCount}, {`SELECT COUNT(*) FROM sync_conflicts WHERE resolved_at IS NULL`, &value.UnresolvedConflictCount}, {`SELECT COUNT(*) FROM sync_outbox WHERE synced_at IS NULL AND ` + publishableSQL + ` AND retry_count>0`, &value.RetryingCount}}
	if repository.v2Generation != "" {
		queries[0].sql = "SELECT (SELECT COUNT(*) FROM v2_outbox)+(SELECT COUNT(*) FROM v2_local_policy)"
		queries[1].sql = "SELECT COUNT(*) FROM v2_inbox"
		queries[3].sql = "SELECT COUNT(*) FROM v2_inbox WHERE attempt>0 AND due>=0"
	}
	for _, query := range queries {
		if err := repository.db.QueryRow(query.sql).Scan(query.target); err != nil {
			return value, err
		}
	}
	_ = repository.db.QueryRow(`SELECT value FROM metadata WHERE key='sync_provider'`).Scan(&provider)
	_ = repository.db.QueryRow(`SELECT value FROM metadata WHERE key='sync_runtime_error'`).Scan(&runtimeError)
	_ = repository.db.QueryRow(`SELECT value FROM metadata WHERE key='sync_last_checked_at'`).Scan(&lastChecked)
	_ = repository.db.QueryRow(`SELECT last_error FROM sync_outbox WHERE synced_at IS NULL AND ` + publishableSQL + ` AND last_error IS NOT NULL ORDER BY created_at DESC LIMIT 1`).Scan(&outboxError)
	value.Configured = provider.Valid && provider.String != ""
	if outboxError.Valid {
		value.LastError = &outboxError.String
	} else if runtimeError.Valid && runtimeError.String != "" {
		value.LastError = &runtimeError.String
	}
	if lastChecked.Valid && lastChecked.String != "" {
		value.LastCheckedAt = &lastChecked.String
	}
	return value, nil
}

func (repository *Repository) LoadSyncConflicts(limit int) (SyncConflictPage, error) {
	if limit < 1 {
		limit = 50
	}
	if limit > 200 {
		limit = 200
	}
	page := SyncConflictPage{Items: []SyncConflictItem{}}
	if err := repository.db.QueryRow(`SELECT COUNT(*) FROM sync_conflicts WHERE resolved_at IS NULL`).Scan(&page.Total); err != nil {
		return page, err
	}
	rows, err := repository.db.Query(`SELECT c.id,c.entity_type,c.entity_id,c.conflicting_fields_json,c.remote_payload_json,c.created_at,CASE c.entity_type WHEN 'project' THEN COALESCE((SELECT title FROM projects WHERE id=c.entity_id),'') WHEN 'board' THEN COALESCE((SELECT title FROM boards WHERE id=c.entity_id),'') WHEN 'card' THEN COALESCE((SELECT title FROM cards WHERE id=c.entity_id),'') WHEN 'reminder_settings' THEN COALESCE((SELECT title FROM cards WHERE id=c.entity_id),'') WHEN 'card_relation' THEN COALESCE((SELECT source.title||' → '||target.title FROM card_relations relation JOIN cards source ON source.id=relation.source_card_id LEFT JOIN cards target ON relation.target_type IN ('note','card') AND target.id=relation.target_id WHERE relation.id=c.entity_id),c.entity_id) WHEN 'note_document' THEN COALESCE((SELECT title FROM cards WHERE id=c.entity_id),'') WHEN 'note_block' THEN COALESCE((SELECT title FROM cards WHERE id=(SELECT note_id FROM note_block_sync WHERE block_id=c.entity_id)),'') WHEN 'tag' THEN COALESCE((SELECT title FROM tags WHERE id=c.entity_id),'') ELSE c.entity_id END,CASE WHEN c.entity_type='note_block' THEN (SELECT block_json FROM note_block_sync WHERE block_id=c.entity_id) WHEN c.entity_type='reminder_settings' THEN (SELECT specs_json FROM card_reminder_settings WHERE card_id=c.entity_id) END FROM sync_conflicts c WHERE c.resolved_at IS NULL ORDER BY c.created_at DESC,c.id LIMIT ?`, limit)
	if err != nil {
		return page, err
	}
	for rows.Next() {
		var item SyncConflictItem
		var fieldsJSON, remoteJSON string
		var current sql.NullString
		if err = rows.Scan(&item.ID, &item.EntityType, &item.EntityID, &fieldsJSON, &remoteJSON, &item.CreatedAt, &item.EntityTitle, &current); err != nil {
			rows.Close()
			return page, err
		}
		_ = json.Unmarshal([]byte(fieldsJSON), &item.ConflictingFields)
		if item.ConflictingFields == nil {
			item.ConflictingFields = []string{}
		}
		if item.EntityType == "note_block" {
			item.LocalPreview = noteBlockPreview(current.String)
			var remote map[string]any
			if json.Unmarshal([]byte(remoteJSON), &remote) == nil && !syncContainsString(item.ConflictingFields, "__delete__") {
				if block, ok := remote["block"]; ok {
					encoded, _ := json.Marshal(block)
					item.RemotePreview = noteBlockPreview(string(encoded))
				} else {
					item.RemotePreview = item.LocalPreview
				}
			}
		} else if item.EntityType == "reminder_settings" {
			item.LocalPreview = reminderSettingsPreview(current.String)
			var remote map[string]any
			if json.Unmarshal([]byte(remoteJSON), &remote) == nil {
				if specs, exists := remote["specs"]; exists {
					encoded, _ := json.Marshal(specs)
					item.RemotePreview = reminderSettingsPreview(string(encoded))
				} else {
					item.RemotePreview = item.LocalPreview
				}
			}
		}
		page.Items = append(page.Items, item)
	}
	if err = rows.Close(); err != nil {
		return page, err
	}
	return page, nil
}

func reminderSettingsPreview(value string) *string {
	if value == "" {
		return nil
	}
	var specs []ReminderSpec
	if json.Unmarshal([]byte(value), &specs) != nil || !validReminderSpecs(specs) {
		return nil
	}
	parts := make([]string, 0, len(specs))
	for _, spec := range specs {
		if spec.Anchor == "at" {
			parts = append(parts, "at:"+spec.At)
			continue
		}
		parts = append(parts, spec.Anchor+":"+strconv.FormatInt(spec.OffsetMinutes, 10))
	}
	preview := strings.Join(parts, ", ")
	if preview == "" {
		preview = "none"
	}
	return &preview
}

func publishNoteChoice(tx *sql.Tx, id string, fields []string, now string) error {
	var data string
	var revision, version int64
	err := tx.QueryRow(`SELECT json_object('noteId',note_id,'parentBlockId',parent_block_id,'blockType',block_type,
 'sort',sort,'block',json(block_json),'deletedAt',deleted_at),sync_revision,record_version FROM note_block_sync WHERE block_id=?`, id).Scan(&data, &revision, &version)
	if err != nil {
		return err
	}
	var values map[string]json.RawMessage
	if err = json.Unmarshal([]byte(data), &values); err != nil {
		return err
	}
	bases := map[string]int64{}
	patch := map[string]any{"updatedAt": now, "resolvedNoteFields": bases}
	for _, field := range fields {
		v, ok := values[field]
		if !ok {
			return ErrInvalidScopedRead
		}
		patch[field] = v
		bases[field] = revision
	}
	return enqueueGenericSync(tx, "note_block", id, "patch", patch, revision, version)
}

func (repository *Repository) ResolveSyncConflict(id, resolution string) (*SyncEntityChange, error) {
	if !repository.writable {
		return nil, ErrReadOnly
	}
	if id == "" || (resolution != "keep_local" && resolution != "use_remote") {
		return nil, ErrInvalidScopedRead
	}
	tx, err := repository.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if strings.HasPrefix(id, "v2note-") {
		key, e := syncv2.ResolveParagraph(tx, id, resolution == "use_remote", projectV2)
		if errors.Is(e, sql.ErrNoRows) {
			return nil, nil
		}
		if e != nil {
			return nil, e
		}
		var note string
		if e = tx.QueryRow("SELECT note_id FROM note_block_sync WHERE block_id=? AND deleted_at IS NULL", key).Scan(&note); e != nil {
			return nil, e
		}
		return &SyncEntityChange{EntityType: "note_block", EntityID: key, NoteID: &note, Operation: "patch"}, tx.Commit()
	}
	var changeID, entityType, entityID, fieldsJSON, remoteJSON, operation, deviceID, changedAt string
	var revision int64
	err = tx.QueryRow(`SELECT c.change_id,c.entity_type,c.entity_id,c.conflicting_fields_json,c.remote_payload_json,i.revision,i.operation,i.device_id,i.changed_at FROM sync_conflicts c JOIN sync_inbox i ON i.change_id=c.change_id WHERE c.id=? AND c.resolved_at IS NULL`, id).Scan(&changeID, &entityType, &entityID, &fieldsJSON, &remoteJSON, &revision, &operation, &deviceID, &changedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	fields := []string{}
	remote := map[string]any{}
	if json.Unmarshal([]byte(fieldsJSON), &fields) != nil || json.Unmarshal([]byte(remoteJSON), &remote) != nil {
		return nil, ErrInvalidScopedRead
	}
	publish := entityType == "note_block" && !syncContainsString(fields, "__delete__")
	if resolution == "keep_local" {
		if publish {
			if err = publishNoteChoice(tx, entityID, fields, now); err != nil {
				return nil, err
			}
		}
		if _, err = tx.Exec(`UPDATE sync_conflicts SET resolved_at=? WHERE id=?`, now, id); err != nil {
			return nil, err
		}
		if err = tx.Commit(); err != nil {
			return nil, err
		}
		return nil, nil
	}
	var operationID, pendingJSON string
	if tx.QueryRow(`SELECT operation_id,payload_json FROM sync_outbox WHERE entity_type=? AND entity_id=? AND synced_at IS NULL ORDER BY coalesce_key IS NULL LIMIT 1`, entityType, entityID).Scan(&operationID, &pendingJSON) == nil {
		pending := map[string]any{}
		_ = json.Unmarshal([]byte(pendingJSON), &pending)
		if syncContainsString(fields, "__delete__") {
			_, err = tx.Exec(`DELETE FROM sync_outbox WHERE operation_id=?`, operationID)
		} else {
			for _, field := range fields {
				deleteJSONPath(pending, strings.Split(field, "."))
			}
			delete(pending, "updatedAt")
			if len(pending) == 0 {
				_, err = tx.Exec(`DELETE FROM sync_outbox WHERE operation_id=?`, operationID)
			} else {
				encoded, _ := json.Marshal(pending)
				_, err = tx.Exec(`UPDATE sync_outbox SET payload_json=? WHERE operation_id=?`, string(encoded), operationID)
			}
		}
		if err != nil {
			return nil, err
		}
	}
	selected := map[string]any{}
	for _, field := range fields {
		if field == "__delete__" {
			continue
		}
		path := strings.Split(field, ".")
		if value, ok := getJSONPath(remote, path); ok {
			setJSONPath(selected, path, value)
		}
	}
	if value, ok := remote["updatedAt"]; ok {
		selected["updatedAt"] = value
	}
	encoded, _ := json.Marshal(selected)
	chosenOperation := operation
	if syncContainsString(fields, "__delete__") {
		chosenOperation = "delete"
	}
	change, conflict, err := applyCoreRemoteChange(tx, changeID, revision, -1, entityType, entityID, chosenOperation, string(encoded), deviceID, changedAt)
	if err != nil {
		return nil, err
	}
	if conflict {
		return nil, ErrInvalidScopedRead
	}
	if publish {
		if err = publishNoteChoice(tx, entityID, fields, now); err != nil {
			return nil, err
		}
	}
	if _, err = tx.Exec(`UPDATE sync_conflicts SET resolved_at=? WHERE id=?`, now, id); err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return &change, nil
}

func noteBlockPreview(value string) *string {
	if value == "" {
		return nil
	}
	var block map[string]any
	if json.Unmarshal([]byte(value), &block) != nil {
		return nil
	}
	parts := []string{}
	if content, ok := block["content"].([]any); ok {
		for _, raw := range content {
			item, _ := raw.(map[string]any)
			if text, ok := item["text"].(string); ok {
				parts = append(parts, text)
			} else if label, ok := item["label"].(string); ok {
				parts = append(parts, label)
			}
		}
	}
	text := strings.TrimSpace(strings.Join(parts, ""))
	if text == "" {
		text = "（空内容）"
	}
	if len([]rune(text)) > 500 {
		text = string([]rune(text)[:500])
	}
	return &text
}
func getJSONPath(value map[string]any, path []string) (any, bool) {
	var current any = value
	for _, key := range path {
		object, ok := current.(map[string]any)
		if !ok {
			return nil, false
		}
		current, ok = object[key]
		if !ok {
			return nil, false
		}
	}
	return current, true
}
func setJSONPath(value map[string]any, path []string, item any) {
	current := value
	for _, key := range path[:len(path)-1] {
		next, ok := current[key].(map[string]any)
		if !ok {
			next = map[string]any{}
			current[key] = next
		}
		current = next
	}
	current[path[len(path)-1]] = item
}
func deleteJSONPath(value map[string]any, path []string) {
	if len(path) == 0 {
		return
	}
	current := value
	for _, key := range path[:len(path)-1] {
		next, ok := current[key].(map[string]any)
		if !ok {
			return
		}
		current = next
	}
	delete(current, path[len(path)-1])
}
