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
	"tag_preferences": true, "focus_settings": true, "schedule_settings": true, "note_task_destination": true,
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

// The object-based mobile bridge wraps Mac's local array in {ids: [...]}.
// Only the array is persisted. Fold keys never enter the shared preference allowlist.
func isNoteFoldKey(key string) bool {
	const prefix = "note_block_folds:"
	return strings.HasPrefix(key, prefix) && len(key) > len(prefix)
}

func decodePreference(key, raw string) (map[string]any, error) {
	value := map[string]any{}
	if isNoteFoldKey(key) {
		var ids []string
		if json.Unmarshal([]byte(raw), &ids) != nil || ids == nil {
			return nil, ErrInvalidAppState
		}
		value["ids"] = ids
	} else if json.Unmarshal([]byte(raw), &value) != nil || value == nil {
		return nil, ErrInvalidAppState
	}
	return value, nil
}

func (repository *Repository) LoadAppState(key string) (map[string]any, error) {
	if !supportedAppStateKeys[key] && !isNoteFoldKey(key) {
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
	return decodePreference(key, raw)
}

func (repository *Repository) PatchAppState(key string, patch map[string]any) (bool, error) {
	return repository.PatchAppStateCommand("", key, patch)
}

func (repository *Repository) PatchAppStateCommand(commandID string, key string, patch map[string]any) (bool, error) {
	return repository.PatchAppStateChecked(commandID, key, patch, nil)
}

func (repository *Repository) PatchAppStateChecked(commandID, key string, patch, expected map[string]any) (bool, error) {
	if !repository.writable || (!supportedAppStateKeys[key] && !isNoteFoldKey(key)) || patch == nil {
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
	defer tx.Rollback()
	args := []any{"PatchAppState", key, patch}
	if expected != nil {
		args = append(args, expected)
	}
	receipt, err := beginReceipt(tx, commandID, args...)
	if err != nil || receipt.replay {
		return receipt.replay, err
	}
	if err := patchCheckedTx(tx, key, patch, expected); err != nil {
		if err == errPreferenceChanged {
			return false, nil
		}
		return false, err
	}
	return receipt.commit(tx)
}
func patchAppStateTx(tx *sql.Tx, key string, patch map[string]any) error {
	return patchCheckedTx(tx, key, patch, nil)
}

var errPreferenceChanged = errors.New("preference changed")

func patchCheckedTx(tx *sql.Tx, key string, patch, expected map[string]any) error {
	if (!supportedAppStateKeys[key] && key != "navigation" && !isNoteFoldKey(key)) || patch == nil {
		return ErrInvalidAppState
	}
	if key == pageKey && !validPagePatch(patch) {
		return ErrInvalidAppState
	}
	if isNoteFoldKey(key) {
		raw, err := json.Marshal(patch["ids"])
		var ids []string
		if len(patch) != 1 || err != nil || json.Unmarshal(raw, &ids) != nil || ids == nil || len(ids) > 500 {
			return ErrInvalidAppState
		}
		seen := map[string]bool{}
		for _, id := range ids {
			if id == "" || len([]rune(id)) > 128 || seen[id] {
				return ErrInvalidAppState
			}
			seen[id] = true
		}
	}
	for name := range patch {
		if name == "" {
			return ErrInvalidAppState
		}
	}
	current := map[string]any{}
	var raw string
	var version int64 = 1
	var revision int64
	err := tx.QueryRow(`SELECT value_json,record_version,sync_revision FROM app_state WHERE key=?`, key).Scan(&raw, &version, &revision)
	found := err == nil
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if found {
		current, err = decodePreference(key, raw)
		if err != nil {
			return err
		}
	}
	for name, want := range expected {
		before, err := json.Marshal(want)
		if err != nil {
			return ErrInvalidAppState
		}
		actual, err := json.Marshal(current[name])
		if err != nil {
			return ErrInvalidAppState
		}
		if string(before) != string(actual) {
			return errPreferenceChanged
		}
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
		return nil
	}
	var stored any = current
	if isNoteFoldKey(key) {
		stored = current["ids"]
	}
	encoded, err := json.Marshal(stored)

	if err != nil {
		return ErrInvalidAppState
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	if _, err = tx.Exec(`INSERT INTO app_state(key,value_json,updated_at,record_version,sync_revision) VALUES(?,?,?,1,0) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at,record_version=app_state.record_version+1`, key, string(encoded), now); err != nil {
		return err
	}
	if found {
		version++
	} else {
		version = 1
	}
	payload := map[string]any{"patch": effective, "updatedAt": now}
	if key == pageKey && !filterPagePayload(payload) {
		return nil
	}
	if sharesPreference(key) {
		if err = enqueueGenericSync(tx, "app_state", key, "patch", payload, revision, version); err != nil {
			return err
		}
	}
	return nil
}
