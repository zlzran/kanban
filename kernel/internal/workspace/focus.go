package workspace

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"time"

	"github.com/google/uuid"
)

type FocusRecord struct {
	ID          string  `json:"id"`
	TargetType  string  `json:"targetType"`
	TargetID    string  `json:"targetId"`
	ProjectID   *string `json:"projectId"`
	CompletedAt string  `json:"completedAt"`
	Minutes     float64 `json:"minutes"`
	Pomodoros   float64 `json:"pomodoros"`
}

type FocusCreditResult struct {
	Applied bool          `json:"applied"`
	Events  []ChangeEvent `json:"events"`
}

type FocusCompletion struct {
	RecordID    string  `json:"recordId"`
	CardID      string  `json:"cardId"`
	TargetType  string  `json:"targetType"`
	EndsAt      float64 `json:"endsAt"`
	DurationMS  float64 `json:"durationMs"`
	CompletedAt string  `json:"completedAt"`
}

type FocusState struct {
	CardID      string  `json:"cardId"`
	TargetType  string  `json:"targetType"`
	StartedAt   float64 `json:"startedAt"`
	EndsAt      float64 `json:"endsAt"`
	RemainingMS float64 `json:"remainingMs"`
	DurationMS  float64 `json:"durationMs"`
	Running     bool    `json:"running"`
}

type FocusStateResult struct {
	Applied bool `json:"applied"`
	Changed bool `json:"changed"`
}

func (repository *Repository) LoadFocusState() (*FocusState, error) {
	var raw string
	err := repository.db.QueryRow(`SELECT value_json FROM app_state WHERE key='focus'`).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) || raw == "" || raw == "null" {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var state FocusState
	if err = json.Unmarshal([]byte(raw), &state); err != nil || !validFocusState(state) {
		return nil, ErrInvalidTaskCard
	}
	return &state, nil
}

func (repository *Repository) SaveFocusState(commandID string, focus *FocusState) (FocusStateResult, error) {
	if !repository.writable {
		return FocusStateResult{}, ErrReadOnly
	}
	if !validCommandID(commandID) || focus != nil && !validFocusState(*focus) {
		return FocusStateResult{}, ErrInvalidTaskCard
	}
	if focus != nil && focus.TargetType == "" {
		focus.TargetType = "card"
	}
	tx, err := repository.db.BeginTx(contextBackground(), nil)
	if err != nil {
		return FocusStateResult{}, err
	}
	defer tx.Rollback()
	var stored string
	if err = tx.QueryRow(`SELECT response_json FROM kernel_commands WHERE command_id=?`, commandID).Scan(&stored); err == nil {
		var result FocusStateResult
		if decodeErr := json.Unmarshal([]byte(stored), &result); decodeErr != nil {
			return FocusStateResult{}, decodeErr
		}
		return result, nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		return FocusStateResult{}, err
	}
	encodedFocus, err := json.Marshal(focus)
	if err != nil {
		return FocusStateResult{}, err
	}
	result := FocusStateResult{Applied: true}
	var current string
	if err = tx.QueryRow(`SELECT value_json FROM app_state WHERE key='focus'`).Scan(&current); errors.Is(err, sql.ErrNoRows) {
		current = ""
	} else if err != nil {
		return FocusStateResult{}, err
	}
	if current != string(encodedFocus) {
		result.Changed = true
		now := time.Now().UTC().Format(time.RFC3339Nano)
		if _, err = tx.Exec(`INSERT INTO app_state(key,value_json,updated_at) VALUES('focus',?,?)
			ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at,
			record_version=app_state.record_version+1`, string(encodedFocus), now); err != nil {
			return FocusStateResult{}, err
		}
	}
	encodedResult, _ := json.Marshal(result)
	if _, err = tx.Exec(`INSERT INTO kernel_commands(command_id,response_json,created_at) VALUES(?,?,?)`,
		commandID, string(encodedResult), time.Now().UTC().Format(time.RFC3339Nano)); err != nil {
		return FocusStateResult{}, err
	}
	if err = tx.Commit(); err != nil {
		return FocusStateResult{}, err
	}
	return result, nil
}

func validFocusState(focus FocusState) bool {
	return focus.CardID != "" && (focus.TargetType == "" || focus.TargetType == "card" || focus.TargetType == "board" || focus.TargetType == "project" || focus.TargetType == "global") &&
		finiteNumber(focus.StartedAt) && finiteNumber(focus.EndsAt) && finiteNumber(focus.RemainingMS) && finiteNumber(focus.DurationMS)
}

func finiteNumber(value float64) bool { return !math.IsNaN(value) && !math.IsInf(value, 0) }

func (repository *Repository) RecordFocusCredit(commandID string, record FocusRecord) (FocusCreditResult, error) {
	if !repository.writable {
		return FocusCreditResult{}, ErrReadOnly
	}
	if !validCommandID(commandID) || record.ID == "" || record.TargetID == "" ||
		(record.TargetType != "card" && record.TargetType != "board" && record.TargetType != "project" && record.TargetType != "global") ||
		!validStatisticsTime(record.CompletedAt) || math.IsNaN(record.Minutes) || math.IsInf(record.Minutes, 0) || record.Minutes < 0 ||
		math.IsNaN(record.Pomodoros) || math.IsInf(record.Pomodoros, 0) || record.Pomodoros < 0 {
		return FocusCreditResult{}, ErrInvalidTaskCard
	}
	tx, err := repository.db.BeginTx(contextBackground(), nil)
	if err != nil {
		return FocusCreditResult{}, err
	}
	defer tx.Rollback()
	var stored string
	if err = tx.QueryRow(`SELECT response_json FROM kernel_commands WHERE command_id=?`, commandID).Scan(&stored); err == nil {
		var result FocusCreditResult
		if decodeErr := json.Unmarshal([]byte(stored), &result); decodeErr != nil {
			return FocusCreditResult{}, decodeErr
		}
		return result, nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		return FocusCreditResult{}, err
	}
	result, err := applyFocusCredit(tx, commandID, record)
	if err != nil {
		return FocusCreditResult{}, err
	}
	encoded, _ := json.Marshal(result)
	if _, err = tx.Exec(`INSERT INTO kernel_commands(command_id,response_json,created_at) VALUES(?,?,?)`,
		commandID, string(encoded), time.Now().UTC().Format(time.RFC3339Nano)); err != nil {
		return FocusCreditResult{}, err
	}
	if err = tx.Commit(); err != nil {
		return FocusCreditResult{}, err
	}
	return result, nil
}

func applyFocusCredit(tx *sql.Tx, commandID string, record FocusRecord) (FocusCreditResult, error) {
	var exists int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM focus_records WHERE id=?`, record.ID).Scan(&exists); err != nil {
		return FocusCreditResult{}, err
	}
	result := FocusCreditResult{Applied: true, Events: []ChangeEvent{}}
	if exists == 0 {
		if record.TargetType == "global" {
			record.ProjectID = nil
			if _, err := tx.Exec(`INSERT INTO focus_records
				(id,target_type,target_id,project_id,completed_at,minutes,pomodoros,record_version,sync_revision)
				VALUES(?,?,?,NULL,?,?,?,1,0)`, record.ID, record.TargetType, record.TargetID,
				record.CompletedAt, record.Minutes, record.Pomodoros); err != nil {
				return FocusCreditResult{}, err
			}
			if err := enqueueGenericSync(tx, "focus_record", record.ID, "upsert", record, 0, 1); err != nil {
				return FocusCreditResult{}, err
			}
			focusEvent, eventErr := insertScopedEvent(tx, commandID, "focus_record", record.ID, "created", []string{"*"}, sql.NullString{}, sql.NullString{}, record.CompletedAt)
			if eventErr != nil {
				return FocusCreditResult{}, eventErr
			}
			result.Events = append(result.Events, *focusEvent)
			return result, nil
		}
		table, entityType := focusTargetTable(record.TargetType)
		var boardID, projectID sql.NullString
		lookup := `SELECT id,NULL,NULL FROM projects WHERE id=?`
		if record.TargetType == "board" {
			lookup = `SELECT id,id,project_id FROM boards WHERE id=?`
		} else if record.TargetType == "card" {
			lookup = `SELECT c.id,c.board_id,b.project_id FROM cards c JOIN boards b ON b.id=c.board_id WHERE c.id=?`
		}
		var targetID string
		if err := tx.QueryRow(lookup, record.TargetID).Scan(&targetID, &boardID, &projectID); errors.Is(err, sql.ErrNoRows) {
			return FocusCreditResult{}, ErrNotFound
		} else if err != nil {
			return FocusCreditResult{}, err
		}
		if record.TargetType == "project" {
			projectID = sql.NullString{String: record.TargetID, Valid: true}
		}
		record.ProjectID = nullableString(projectID)
		_, err := tx.Exec(`INSERT INTO focus_records
			(id,target_type,target_id,project_id,completed_at,minutes,pomodoros,record_version,sync_revision)
			VALUES(?,?,?,?,?,?,?,1,0)`, record.ID, record.TargetType, record.TargetID, nullableArgument(projectID),
			record.CompletedAt, record.Minutes, record.Pomodoros)
		if err != nil {
			return FocusCreditResult{}, err
		}
		update, updateErr := tx.Exec(`UPDATE `+table+` SET focus_minutes=focus_minutes+?,pomodoro_count=pomodoro_count+?,
			record_version=record_version+1,updated_at=? WHERE id=?`, record.Minutes, record.Pomodoros, record.CompletedAt, record.TargetID)
		if updateErr != nil {
			return FocusCreditResult{}, updateErr
		}
		if changed, _ := update.RowsAffected(); changed != 1 {
			return FocusCreditResult{}, ErrConflict
		}
		if err = enqueueGenericSync(tx, "focus_record", record.ID, "upsert", record, 0, 1); err != nil {
			return FocusCreditResult{}, err
		}
		patch := map[string]any{"focusMinutesDelta": record.Minutes, "pomodoroCountDelta": record.Pomodoros, "updatedAt": record.CompletedAt}
		var version, revision int64
		if err = tx.QueryRow(`SELECT record_version,sync_revision FROM `+table+` WHERE id=?`, record.TargetID).Scan(&version, &revision); err != nil {
			return FocusCreditResult{}, err
		}
		syncType := entityType
		if syncType == "kanban" {
			syncType = "board"
		}
		if err = enqueueGenericSync(tx, syncType, record.TargetID, "patch", patch, revision, version); err != nil {
			return FocusCreditResult{}, err
		}
		focusEvent, eventErr := insertScopedEvent(tx, commandID, "focus_record", record.ID, "created", []string{"*"}, projectID, boardID, record.CompletedAt)
		if eventErr != nil {
			return FocusCreditResult{}, eventErr
		}
		targetEvent, eventErr := insertScopedEvent(tx, commandID, entityType, record.TargetID, "updated",
			[]string{"focusMinutes", "pomodoroCount"}, projectID, boardID, record.CompletedAt)
		if eventErr != nil {
			return FocusCreditResult{}, eventErr
		}
		result.Events = append(result.Events, *focusEvent, *targetEvent)
	}
	return result, nil
}

func (repository *Repository) CompleteFocusSession(commandID string, completion FocusCompletion) (FocusCreditResult, error) {
	if !repository.writable {
		return FocusCreditResult{}, ErrReadOnly
	}
	if completion.TargetType == "" {
		completion.TargetType = "card"
	}
	if !validCommandID(commandID) || completion.RecordID == "" || completion.CardID == "" ||
		(completion.TargetType != "card" && completion.TargetType != "board" && completion.TargetType != "project" && completion.TargetType != "global") ||
		math.IsNaN(completion.EndsAt) || math.IsInf(completion.EndsAt, 0) ||
		math.IsNaN(completion.DurationMS) || math.IsInf(completion.DurationMS, 0) || completion.DurationMS < 0 ||
		!validStatisticsTime(completion.CompletedAt) {
		return FocusCreditResult{}, ErrInvalidTaskCard
	}
	tx, err := repository.db.BeginTx(contextBackground(), nil)
	if err != nil {
		return FocusCreditResult{}, err
	}
	defer tx.Rollback()
	var stored string
	if err = tx.QueryRow(`SELECT response_json FROM kernel_commands WHERE command_id=?`, commandID).Scan(&stored); err == nil {
		var result FocusCreditResult
		if decodeErr := json.Unmarshal([]byte(stored), &result); decodeErr != nil {
			return FocusCreditResult{}, decodeErr
		}
		return result, nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		return FocusCreditResult{}, err
	}
	var focusJSON string
	matched := false
	if err = tx.QueryRow(`SELECT value_json FROM app_state WHERE key='focus'`).Scan(&focusJSON); err == nil {
		var current struct {
			CardID string  `json:"cardId"`
			EndsAt float64 `json:"endsAt"`
		}
		if json.Unmarshal([]byte(focusJSON), &current) == nil {
			matched = current.CardID == completion.CardID && current.EndsAt == completion.EndsAt
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return FocusCreditResult{}, err
	}
	result := FocusCreditResult{Applied: false, Events: []ChangeEvent{}}
	if matched {
		result, err = applyFocusCredit(tx, commandID, FocusRecord{
			ID: completion.RecordID, TargetType: completion.TargetType, TargetID: completion.CardID,
			CompletedAt: completion.CompletedAt, Minutes: completion.DurationMS / 60000, Pomodoros: 1,
		})
		if err != nil {
			return FocusCreditResult{}, err
		}
		if _, err = tx.Exec(`INSERT INTO app_state(key,value_json,updated_at) VALUES('focus','null',?)
			ON CONFLICT(key) DO UPDATE SET value_json='null',updated_at=excluded.updated_at,
			record_version=app_state.record_version+1`, completion.CompletedAt); err != nil {
			return FocusCreditResult{}, err
		}
	}
	encoded, _ := json.Marshal(result)
	if _, err = tx.Exec(`INSERT INTO kernel_commands(command_id,response_json,created_at) VALUES(?,?,?)`,
		commandID, string(encoded), time.Now().UTC().Format(time.RFC3339Nano)); err != nil {
		return FocusCreditResult{}, err
	}
	if err = tx.Commit(); err != nil {
		return FocusCreditResult{}, err
	}
	return result, nil
}

func focusTargetTable(targetType string) (string, string) {
	if targetType == "project" {
		return "projects", "project"
	}
	if targetType == "board" {
		return "boards", "kanban"
	}
	return "cards", "card"
}

func enqueueGenericSync(tx *sql.Tx, entityType, entityID, operation string, payload any, revision, version int64) error {
	encoded, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	var device sql.NullString
	_ = tx.QueryRow(`SELECT value FROM metadata WHERE key='replica_id'`).Scan(&device)
	now := time.Now().UTC().Format(time.RFC3339Nano)
	var key any = entityType + ":" + entityID
	if fields, ok := payload.(map[string]any); ok {
		if _, credit := fields["focusMinutesDelta"]; credit {
			key = nil
		}
	}
	_, err = tx.Exec(`INSERT INTO sync_outbox
		(operation_id,entity_type,entity_id,operation,payload_json,created_at,synced_at,coalesce_key,base_revision,entity_version,device_id,retry_count,next_attempt_at,last_error)
		VALUES (?,?,?,?,?,?,NULL,?,?,?,?,0,NULL,NULL)
		ON CONFLICT(coalesce_key) WHERE synced_at IS NULL AND coalesce_key IS NOT NULL DO UPDATE SET
		operation=CASE WHEN excluded.operation='delete' THEN 'delete' WHEN excluded.operation='upsert' THEN 'upsert'
			WHEN sync_outbox.operation='upsert' THEN 'upsert' ELSE excluded.operation END,
		payload_json=CASE WHEN excluded.operation IN ('delete','upsert') THEN excluded.payload_json ELSE json_patch(sync_outbox.payload_json,excluded.payload_json) END,
		created_at=CASE WHEN sync_outbox.operation='upsert' AND excluded.operation!='delete' THEN sync_outbox.created_at ELSE excluded.created_at END,entity_version=excluded.entity_version,device_id=excluded.device_id,
		retry_count=0,next_attempt_at=NULL,last_error=NULL`, uuid.NewString(), entityType, entityID, operation,
		string(encoded), now, key, revision, version, nullableArgument(device))
	return err
}

func insertScopedEvent(tx *sql.Tx, commandID, entityType, entityID, operation string, fields []string,
	projectID, boardID sql.NullString, now string) (*ChangeEvent, error) {
	event := &ChangeEvent{EventID: uuid.NewString(), CommandID: &commandID, EntityType: entityType, EntityID: entityID,
		Operation: operation, ProjectID: nullableString(projectID), KanbanID: nullableString(boardID), ChangedFields: fields, OccurredAt: now}
	encoded, _ := json.Marshal(fields)
	row, err := tx.Exec(`INSERT INTO kernel_events
		(event_id,command_id,entity_type,entity_id,operation,project_id,kanban_id,changed_fields_json,occurred_at)
		VALUES(?,?,?,?,?,?,?,?,?)`, event.EventID, commandID, entityType, entityID, operation, nullableArgument(projectID),
		nullableArgument(boardID), string(encoded), now)
	if err != nil {
		return nil, fmt.Errorf("insert focus event: %w", err)
	}
	event.Sequence, _ = row.LastInsertId()
	return event, nil
}

// Kept local so focus commands do not depend on a platform cancellation source.
func contextBackground() context.Context { return context.Background() }
