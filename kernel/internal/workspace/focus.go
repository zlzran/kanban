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
	Journal     *string `json:"journal,omitempty"`
	ID          string  `json:"id"`
	TargetType  string  `json:"targetType"`
	TargetID    string  `json:"targetId"`
	ProjectID   *string `json:"projectId"`
	CompletedAt string  `json:"completedAt"`
	Minutes     float64 `json:"minutes"`
	Pomodoros   float64 `json:"pomodoros"`
}

type FocusCreditResult struct {
	BelowMinimum bool          `json:"belowMinimum,omitempty"`
	Applied      bool          `json:"applied"`
	Events       []ChangeEvent `json:"events"`
}

type FocusCompletion struct {
	Paused      bool             `json:"paused,omitempty"`
	Allocation  *FocusAllocation `json:"allocation,omitempty"`
	Journal     *string          `json:"journal,omitempty"`
	RecordID    string           `json:"recordId"`
	CardID      string           `json:"cardId"`
	TargetType  string           `json:"targetType"`
	EndsAt      float64          `json:"endsAt"`
	DurationMS  float64          `json:"durationMs"`
	CompletedAt string           `json:"completedAt"`
}

type FocusState struct {
	SessionID      string       `json:"sessionId,omitempty"`
	Untimed        bool         `json:"untimed,omitempty"`
	PausedSessions []FocusState `json:"pausedSessions,omitempty"`
	ElapsedMS      *float64     `json:"elapsedMs,omitempty"`
	CardID         string       `json:"cardId"`
	TargetType     string       `json:"targetType"`
	StartedAt      float64      `json:"startedAt"`
	EndsAt         float64      `json:"endsAt"`
	RemainingMS    float64      `json:"remainingMs"`
	DurationMS     float64      `json:"durationMs"`
	Running        bool         `json:"running"`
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

// Persist the queue and enqueue one atomic replacement. An explicit null ends the last session.
func storeFocusQueue(tx *sql.Tx, raw []byte, at string) error {
	var revision, version int64
	err := tx.QueryRow(`INSERT INTO app_state(key,value_json,updated_at) VALUES('focus',?,?)
 ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at,
 record_version=app_state.record_version+1 RETURNING sync_revision,record_version`, string(raw), at).Scan(&revision, &version)
	if err != nil {
		return err
	}
	return enqueueGenericSync(tx, "app_state", "focus", "upsert", map[string]any{"value": json.RawMessage(raw), "updatedAt": at}, revision, version)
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
	if focus != nil && !withinFocusLimit(current, *focus) {
		return FocusStateResult{}, ErrInvalidTaskCard
	}
	if current != string(encodedFocus) {
		result.Changed = true
		now := time.Now().UTC().Format(time.RFC3339Nano)
		if err = storeFocusQueue(tx, encodedFocus, now); err != nil {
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

// Accept an oversized legacy queue only while resuming or removing its items.
func withinFocusLimit(raw string, next FocusState) bool {
	const maxSessions = 60
	if len(next.PausedSessions) < maxSessions {
		return true
	}
	var old FocusState
	if json.Unmarshal([]byte(raw), &old) != nil || !validFocusState(old) {
		return false
	}
	key := func(f FocusState) [2]string {
		if f.TargetType == "" {
			f.TargetType = "card"
		}
		return [2]string{f.TargetType, f.CardID}
	}
	allowed := map[[2]string]bool{key(old): true}
	for _, f := range old.PausedSessions {
		allowed[key(f)] = true
	}
	for _, f := range append([]FocusState{next}, next.PausedSessions...) {
		if !allowed[key(f)] {
			return false
		}
	}
	return true
}

func validFocusState(focus FocusState) bool {
	seen := make(map[[2]string]bool)
	for _, item := range append([]FocusState{focus}, focus.PausedSessions...) {
		kind := item.TargetType
		if kind == "" {
			kind = "card"
		}
		key := [2]string{kind, item.CardID}
		if seen[key] || !validFocusClock(item) {
			return false
		}
		seen[key] = true
	}
	for _, item := range focus.PausedSessions {
		if item.Running || len(item.PausedSessions) != 0 {
			return false
		}
	}
	return true
}

func nextPausedFocus(current FocusState) *FocusState {
	if len(current.PausedSessions) == 0 {
		return nil
	}
	next := current.PausedSessions[0]
	next.PausedSessions = current.PausedSessions[1:]
	return &next
}

func validFocusClock(focus FocusState) bool {
	if focus.Untimed && (focus.TargetType != "card" || focus.Running || focus.ElapsedMS != nil || focus.RemainingMS != 0 || focus.DurationMS != 0 || focus.StartedAt != focus.EndsAt) {
		return false
	}
	return (focus.ElapsedMS == nil || (finiteNumber(*focus.ElapsedMS) && *focus.ElapsedMS >= 0)) && focus.CardID != "" && (focus.TargetType == "" || focus.TargetType == "card" || focus.TargetType == "board" || focus.TargetType == "project" || focus.TargetType == "global") &&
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
				(id,target_type,target_id,project_id,completed_at,minutes,pomodoros,journal,record_version,sync_revision)
				VALUES(?,?,?,NULL,?,?,?,?,1,0)`, record.ID, record.TargetType, record.TargetID,
				record.CompletedAt, record.Minutes, record.Pomodoros, record.Journal); err != nil {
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
			(id,target_type,target_id,project_id,completed_at,minutes,pomodoros,journal,record_version,sync_revision)
			VALUES(?,?,?,?,?,?,?,?,1,0)`, record.ID, record.TargetType, record.TargetID, nullableArgument(projectID),
			record.CompletedAt, record.Minutes, record.Pomodoros, record.Journal)
		if err != nil {
			return FocusCreditResult{}, err
		}
		return creditTarget(tx, commandID, record, projectID, boardID, record.CompletedAt, 0, 1, "created")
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
	var current FocusState
	var nextState *FocusState
	if err = tx.QueryRow(`SELECT value_json FROM app_state WHERE key='focus'`).Scan(&focusJSON); err == nil {
		if json.Unmarshal([]byte(focusJSON), &current) == nil && validFocusState(current) {
			if current.TargetType == "" {
				current.TargetType = "card"
			}
			matches := func(item FocusState) bool {
				return item.CardID == completion.CardID && item.EndsAt == completion.EndsAt &&
					item.TargetType == completion.TargetType && item.DurationMS == completion.DurationMS && (item.Untimed || item.DurationMS > 0)
			}
			if completion.Paused {
				for i, item := range current.PausedSessions {
					if !item.Running && matches(item) {
						head := current
						head.PausedSessions = append(head.PausedSessions[:i:i], head.PausedSessions[i+1:]...)
						nextState = &head
						current = item
						matched = true
						break
					}
				}
			} else if matches(current) {
				matched = true
				nextState = nextPausedFocus(current)
			}
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return FocusCreditResult{}, err
	}
	result := FocusCreditResult{Applied: false, Events: []ChangeEvent{}}
	if matched {
		elapsed, eligible := focusElapsed(current, completion.CompletedAt)
		if !eligible {
			result.Applied = true
			result.BelowMinimum = true
		} else {
			targetType, targetID := current.TargetType, current.CardID
			if a := completion.Allocation; a != nil {
				if current.Untimed || current.Running && current.TargetType != "global" {
					return FocusCreditResult{}, ErrInvalidTaskCard
				}
				if err := repository.validateAllocation(tx, *a); err != nil {
					return FocusCreditResult{}, err
				}
				targetType, targetID = a.Type, a.ID
			}
			result, err = applyFocusCredit(tx, commandID, FocusRecord{
				ID: completion.RecordID, Journal: completion.Journal, TargetType: targetType, TargetID: targetID,
				CompletedAt: completion.CompletedAt, Minutes: elapsed / 60000, Pomodoros: 1,
			})
			if err != nil {
				return FocusCreditResult{}, err
			}
		}
		next, encodeErr := json.Marshal(nextState)
		if encodeErr != nil {
			return FocusCreditResult{}, encodeErr
		}
		if err = storeFocusQueue(tx, next, completion.CompletedAt); err != nil {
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
	if handled, err := captureLocalV2(tx, entityType, entityID, operation, payload); handled {
		return err
	}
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

func creditTarget(tx *sql.Tx, commandID string, record FocusRecord, projectID, boardID sql.NullString, stamp string, base, recordVersion int64, operation string) (FocusCreditResult, error) {
	table, entityType := focusTargetTable(record.TargetType)
	result := FocusCreditResult{Applied: true, Events: []ChangeEvent{}}
	changed, updateErr := updateOneItem(tx, `UPDATE `+table+` SET focus_minutes=focus_minutes+?,pomodoro_count=pomodoro_count+?,
			record_version=record_version+1,updated_at=? WHERE id=?`, record.Minutes, record.Pomodoros, stamp, record.TargetID)
	if updateErr != nil {
		return FocusCreditResult{}, updateErr
	}
	if !changed {
		return FocusCreditResult{}, ErrConflict
	}
	if err := enqueueGenericSync(tx, "focus_record", record.ID, "upsert", record, base, recordVersion); err != nil {
		return FocusCreditResult{}, err
	}
	patch := map[string]any{"focusMinutesDelta": record.Minutes, "pomodoroCountDelta": record.Pomodoros, "updatedAt": stamp}
	var version, revision int64
	if err := tx.QueryRow(`SELECT record_version,sync_revision FROM `+table+` WHERE id=?`, record.TargetID).Scan(&version, &revision); err != nil {
		return FocusCreditResult{}, err
	}
	syncType := entityType
	if syncType == "kanban" {
		syncType = "board"
	}
	if err := enqueueGenericSync(tx, syncType, record.TargetID, "patch", patch, revision, version); err != nil {
		return FocusCreditResult{}, err
	}
	focusEvent, eventErr := insertScopedEvent(tx, commandID, "focus_record", record.ID, operation, []string{"*"}, projectID, boardID, stamp)
	if eventErr != nil {
		return FocusCreditResult{}, eventErr
	}
	targetEvent, eventErr := insertScopedEvent(tx, commandID, entityType, record.TargetID, "updated",
		[]string{"focusMinutes", "pomodoroCount"}, projectID, boardID, stamp)
	if eventErr != nil {
		return FocusCreditResult{}, eventErr
	}
	result.Events = append(result.Events, *focusEvent, *targetEvent)
	return result, nil
}

type FocusAssignment struct {
	CommandID  string `json:"commandId"`
	RecordID   string `json:"recordId"`
	TargetType string `json:"targetType"`
	TargetID   string `json:"targetId"`
}

// A global record can transition to a concrete target only once. The record
// itself remains the idempotency key across clients and process restarts.
func (r *Repository) AssignFocus(q FocusAssignment) (FocusRecord, error) {
	var v FocusRecord
	if !r.writable {
		return v, ErrReadOnly
	}
	if !validCommandID(q.CommandID) || q.RecordID == "" || q.TargetID == "" {
		return v, ErrInvalidTaskCard
	}
	tx, err := r.db.Begin()
	if err != nil {
		return v, err
	}
	defer tx.Rollback()
	var base, version int64
	v.ID = q.RecordID
	err = tx.QueryRow("SELECT target_type,COALESCE(target_id,''),project_id,completed_at,minutes,pomodoros,journal,sync_revision,record_version FROM focus_records WHERE id=?", v.ID).Scan(&v.TargetType, &v.TargetID, &v.ProjectID, &v.CompletedAt, &v.Minutes, &v.Pomodoros, &v.Journal, &base, &version)
	if errors.Is(err, sql.ErrNoRows) {
		return v, ErrNotFound
	}
	if err != nil {
		return v, err
	}
	var lookup string
	switch q.TargetType {
	case "project":
		lookup = "SELECT id,NULL FROM projects WHERE id=? AND archived_at IS NULL AND deleted_at IS NULL"
	case "board":
		lookup = `SELECT b.project_id,b.id FROM boards b JOIN projects p ON p.id=b.project_id WHERE b.id=? AND b.deleted_at IS NULL AND b.status='active' AND p.archived_at IS NULL AND p.deleted_at IS NULL`
	case "card":
		lookup = `SELECT NULLIF(b.project_id,''),b.id FROM cards c JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id WHERE c.id=? AND c.card_type='task' AND c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.status!='deleted' AND b.deleted_at IS NULL AND b.status='active' AND (b.project_id='' OR (p.id IS NOT NULL AND p.archived_at IS NULL AND p.deleted_at IS NULL))`
	default:
		return v, ErrInvalidTaskCard
	}
	if v.TargetType != "global" {
		if v.TargetType == q.TargetType && v.TargetID == q.TargetID {
			return v, nil
		}
		return v, ErrConflict
	}
	var project, board sql.NullString
	err = tx.QueryRow(lookup, q.TargetID).Scan(&project, &board)
	if errors.Is(err, sql.ErrNoRows) {
		return v, ErrNotFound
	}
	if err != nil {
		return v, err
	}
	v.TargetType, v.TargetID, v.ProjectID = q.TargetType, q.TargetID, nullableString(project)
	res, err := tx.Exec("UPDATE focus_records SET target_type=?,target_id=?,project_id=?,record_version=record_version+1 WHERE id=? AND target_type='global' AND record_version=?", v.TargetType, v.TargetID, v.ProjectID, v.ID, version)
	if err != nil {
		return v, err
	}
	if n, e := res.RowsAffected(); e != nil || n != 1 {
		return v, ErrConflict
	}
	if _, err = creditTarget(tx, q.CommandID, v, project, board, time.Now().UTC().Format(time.RFC3339Nano), base, version+1, "updated"); err != nil {
		return v, err
	}
	return v, tx.Commit()
}

// Both clock modes count one session after one active minute.
const minimumFocusMS = 60_000

func focusElapsed(current FocusState, completedAt string) (float64, bool) {
	if current.Untimed {
		return 0, true
	}
	var now float64
	if current.Running {
		finished, ok := parseScheduleTimestamp(&completedAt)
		if !ok {
			return 0, false
		}
		now = float64(finished.UnixMilli())
	}
	if current.ElapsedMS != nil {
		elapsed := *current.ElapsedMS
		if current.Running {
			elapsed += math.Max(0, now-current.StartedAt)
		}
		return elapsed, elapsed >= minimumFocusMS
	}
	remaining := current.RemainingMS
	if current.Running {
		remaining = current.EndsAt - now
	}
	elapsed := math.Max(0, current.DurationMS-math.Max(0, remaining))
	return elapsed, elapsed >= minimumFocusMS
}
