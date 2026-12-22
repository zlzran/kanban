package workspace

import (
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

var ErrInvalidAppState = errors.New("invalid app state patch")

var supportedAppStateKeys = map[string]bool{
	"display_settings": true, "inbox_settings": true, "important_settings": true,
	"board_display_settings": true, "theme_settings": true, "shortcuts": true,
	"focus_settings": true, "schedule_settings": true, "note_task_destination": true,
	"assignment_destinations": true, "page_filter_settings": true, "tag_view_settings": true,
}

var sharedKeys = strings.Split(sharedPreferenceKeys, ",")
var publishableSQL = "(entity_type <> 'app_state' OR entity_id IN ('" + strings.Join(sharedKeys, "','") + "'))"

func sharesPreference(key string) bool {
	for _, allowed := range sharedKeys {
		if key == allowed {
			return true
		}
	}
	return false
}

func (repository *Repository) LoadAppState(key string) (map[string]any, error) {
	if !supportedAppStateKeys[key] {
		return nil, ErrInvalidAppState
	}
	var raw string
	err := repository.db.QueryRow(`SELECT value_json FROM app_state WHERE key=?`, key).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return map[string]any{}, nil
	}
	if err != nil {
		return nil, err
	}
	value := map[string]any{}
	if err := json.Unmarshal([]byte(raw), &value); err != nil {
		return nil, ErrInvalidAppState
	}
	return value, nil
}

func (repository *Repository) PatchAppState(key string, patch map[string]any) (bool, error) {
	if !repository.writable || !supportedAppStateKeys[key] || patch == nil {
		return false, ErrInvalidAppState
	}
	for name := range patch {
		if name == "" {
			return false, ErrInvalidAppState
		}
	}
	tx, err := repository.db.Begin()
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback() }()
	current := map[string]any{}
	var raw string
	var version int64 = 1
	var revision int64
	err = tx.QueryRow(`SELECT value_json,record_version,sync_revision FROM app_state WHERE key=?`, key).Scan(&raw, &version, &revision)
	found := err == nil
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return false, err
	}
	if raw != "" {
		_ = json.Unmarshal([]byte(raw), &current)
	}
	effective := map[string]any{}
	for name, value := range patch {
		encodedNew, _ := json.Marshal(value)
		encodedOld, _ := json.Marshal(current[name])
		if string(encodedNew) != string(encodedOld) {
			effective[name] = value
			current[name] = value
		}
	}
	if len(effective) == 0 {
		return true, tx.Commit()
	}
	encoded, err := json.Marshal(current)
	if err != nil {
		return false, ErrInvalidAppState
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	if _, err = tx.Exec(`INSERT INTO app_state(key,value_json,updated_at,record_version,sync_revision) VALUES(?,?,?,1,0) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at,record_version=app_state.record_version+1`, key, string(encoded), now); err != nil {
		return false, err
	}
	if found {
		version++
	} else {
		version = 1
	}
	payload := map[string]any{"patch": effective, "updatedAt": now}
	if sharesPreference(key) {
		if err = enqueueGenericSync(tx, "app_state", key, "patch", payload, revision, version); err != nil {
			return false, err
		}
	}
	if err = tx.Commit(); err != nil {
		return false, err
	}
	return true, nil
}
