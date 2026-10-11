package workspace

import (
	"database/sql"
	"encoding/json"
	"errors"
	"sort"
	"strconv"
	"time"

	"github.com/google/uuid"
)

type ReminderSpec struct {
	Anchor        string `json:"anchor"`
	OffsetMinutes int64  `json:"offsetMinutes"`
}

type Reminder struct {
	ReminderSpec
	ID        string `json:"id"`
	CardID    string `json:"cardId"`
	TriggerAt string `json:"triggerAt"`
	Status    string `json:"status"`
}

var allowedReminderOffsets = map[int64]bool{0: true, 5: true, 10: true, 30: true, 60: true, 1440: true}

func rebuildReminderRows(tx *sql.Tx, cardID, changedAt string) error {
	var encoded string
	var start, due sql.NullString
	var execution, lifecycle, legacy string
	if err := tx.QueryRow(`SELECT s.specs_json,c.available_at,c.due_at,c.execution_status,c.lifecycle_status,c.status
		FROM card_reminder_settings s JOIN cards c ON c.id=s.card_id WHERE s.card_id=?`, cardID).
		Scan(&encoded, &start, &due, &execution, &lifecycle, &legacy); err != nil {
		return err
	}
	specs := []ReminderSpec{}
	if json.Unmarshal([]byte(encoded), &specs) != nil || !validReminderSpecs(specs) {
		return ErrInvalidTaskCard
	}
	if _, err := tx.Exec(`DELETE FROM reminders WHERE card_id=?`, cardID); err != nil {
		return err
	}
	now := time.Now().UTC()
	created := changedAt
	if created == "" {
		created = now.Format(time.RFC3339Nano)
	}
	inactive := lifecycle != "normal" || legacy == "deleted" || execution == "done" || legacy == "done"
	for _, spec := range specs {
		value := due
		if spec.Anchor == "start" {
			value = start
		}
		if !value.Valid || value.String == "" {
			continue
		}
		anchorTime, err := time.Parse(time.RFC3339Nano, value.String)
		if err != nil {
			anchorTime, err = time.Parse(time.RFC3339, value.String)
		}
		if err != nil {
			continue
		}
		trigger := anchorTime.Add(-time.Duration(spec.OffsetMinutes) * time.Minute)
		status := "pending"
		if inactive || !trigger.After(now) {
			status = "cancelled"
		}
		if _, err = tx.Exec(`INSERT INTO reminders(id,card_id,anchor,offset_minutes,trigger_at,status,created_at,updated_at)
			VALUES(?,?,?,?,?,?,?,?)`, uuid.NewString(), cardID, spec.Anchor, spec.OffsetMinutes,
			trigger.UTC().Format(time.RFC3339Nano), status, created, created); err != nil {
			return err
		}
	}
	return nil
}

func (repository *Repository) LoadCardReminderSettings(cardID string) ([]ReminderSpec, error) {
	if cardID == "" {
		return nil, ErrInvalidTaskCard
	}
	var encoded string
	if err := repository.db.QueryRow(`SELECT specs_json FROM card_reminder_settings WHERE card_id=?`, cardID).Scan(&encoded); err == nil {
		result := []ReminderSpec{}
		if json.Unmarshal([]byte(encoded), &result) != nil || !validReminderSpecs(result) {
			return nil, ErrInvalidTaskCard
		}
		return result, nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	rows, err := repository.db.Query(`SELECT anchor,offset_minutes FROM reminders WHERE card_id=? ORDER BY anchor,offset_minutes`, cardID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []ReminderSpec{}
	for rows.Next() {
		var item ReminderSpec
		if err = rows.Scan(&item.Anchor, &item.OffsetMinutes); err != nil {
			return nil, err
		}
		result = append(result, item)
	}
	return result, rows.Err()
}

func validReminderSpecs(specs []ReminderSpec) bool {
	if len(specs) > 12 {
		return false
	}
	seen := map[string]bool{}
	for _, spec := range specs {
		key := spec.Anchor + ":" + strconv.FormatInt(spec.OffsetMinutes, 10)
		if (spec.Anchor != "start" && spec.Anchor != "due") || !allowedReminderOffsets[spec.OffsetMinutes] || seen[key] {
			return false
		}
		seen[key] = true
	}
	return true
}

func (repository *Repository) SaveCardReminderSettings(cardID string, specs []ReminderSpec) ([]Reminder, error) {
	if !repository.writable {
		return nil, ErrReadOnly
	}
	if cardID == "" || len(specs) > 12 {
		return nil, ErrInvalidTaskCard
	}
	if !validReminderSpecs(specs) {
		return nil, ErrInvalidTaskCard
	}
	var start, due sql.NullString
	if err := repository.db.QueryRow(`SELECT available_at,due_at FROM cards WHERE id=?`, cardID).Scan(&start, &due); errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	} else if err != nil {
		return nil, err
	}
	tx, err := repository.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	now := time.Now().UTC()
	encoded, _ := json.Marshal(specs)
	if _, err = tx.Exec(`INSERT INTO card_reminder_settings(card_id,specs_json,updated_at,record_version)
		VALUES(?,?,?,1) ON CONFLICT(card_id) DO UPDATE SET specs_json=excluded.specs_json,
		updated_at=excluded.updated_at,record_version=card_reminder_settings.record_version+1`, cardID, string(encoded), now.Format(time.RFC3339Nano)); err != nil {
		return nil, err
	}
	if _, err = tx.Exec(`DELETE FROM reminders WHERE card_id=?`, cardID); err != nil {
		return nil, err
	}
	result := []Reminder{}
	for _, spec := range specs {
		value := due
		if spec.Anchor == "start" {
			value = start
		}
		if !value.Valid || value.String == "" {
			continue
		}
		anchorTime, parseErr := time.Parse(time.RFC3339Nano, value.String)
		if parseErr != nil {
			anchorTime, parseErr = time.Parse(time.RFC3339, value.String)
		}
		if parseErr != nil {
			continue
		}
		trigger := anchorTime.Add(-time.Duration(spec.OffsetMinutes) * time.Minute)
		status := "pending"
		if !trigger.After(now) {
			status = "cancelled"
		}
		item := Reminder{ReminderSpec: spec, ID: uuid.NewString(), CardID: cardID,
			TriggerAt: trigger.UTC().Format(time.RFC3339Nano), Status: status}
		if _, err = tx.Exec(`INSERT INTO reminders(id,card_id,anchor,offset_minutes,trigger_at,status,created_at,updated_at)
			VALUES(?,?,?,?,?,?,?,?)`, item.ID, cardID, spec.Anchor, spec.OffsetMinutes, item.TriggerAt,
			status, now.Format(time.RFC3339Nano), now.Format(time.RFC3339Nano)); err != nil {
			return nil, err
		}
		result = append(result, item)
	}
	sort.Slice(result, func(i, j int) bool { return result[i].TriggerAt < result[j].TriggerAt })
	var revision, version int64
	if err = tx.QueryRow(`SELECT sync_revision,record_version FROM card_reminder_settings WHERE card_id=?`, cardID).Scan(&revision, &version); err != nil {
		return nil, err
	}
	var syncAvailable int
	if err = tx.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='sync_outbox'`).Scan(&syncAvailable); err != nil {
		return nil, err
	}
	if syncAvailable > 0 {
		if err = enqueueGenericSync(tx, "reminder_settings", cardID, "upsert", map[string]any{
			"specs": specs, "updatedAt": now.Format(time.RFC3339Nano),
		}, revision, version); err != nil {
			return nil, err
		}
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return result, nil
}
