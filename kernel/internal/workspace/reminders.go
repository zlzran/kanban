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

type PendingReminder struct {
	Reminder
	Title string `json:"title"`
}

type ReminderActivityInput struct {
	ReminderID  string `json:"reminderId"`
	CardID      string `json:"cardId"`
	Title       string `json:"title"`
	Anchor      string `json:"anchor"`
	ScheduledAt string `json:"scheduledAt"`
	OccurredAt  string `json:"occurredAt"`
	Kind        string `json:"kind"`
}

type ReminderActivity struct {
	ID          string  `json:"id"`
	ReminderID  string  `json:"reminderId"`
	CardID      string  `json:"cardId"`
	ProjectID   *string `json:"projectId,omitempty"`
	Title       string  `json:"title"`
	Anchor      string  `json:"anchor"`
	ScheduledAt string  `json:"scheduledAt"`
	OccurredAt  string  `json:"occurredAt"`
	Kind        string  `json:"kind"`
	ReadAt      *string `json:"readAt,omitempty"`
}

type ReminderActivityPage struct {
	Items       []ReminderActivity `json:"items"`
	UnreadCount int64              `json:"unreadCount"`
}

var allowedReminderOffsets = map[int64]bool{0: true, 5: true, 10: true, 30: true, 60: true, 1440: true}

func reminderIdentity(anchor string, offset int64, triggerAt string) string {
	parsed, err := time.Parse(time.RFC3339Nano, triggerAt)
	if err != nil {
		parsed, err = time.Parse(time.RFC3339, triggerAt)
	}
	if err == nil {
		triggerAt = strconv.FormatInt(parsed.UTC().UnixNano(), 10)
	}
	return anchor + ":" + strconv.FormatInt(offset, 10) + ":" + triggerAt
}

func rebuildReminderRows(tx *sql.Tx, cardID, changedAt string) error {
	rows, err := tx.Query(`WITH RECURSIVE descendants(id) AS (
		SELECT id FROM cards WHERE id=? UNION SELECT child.id FROM cards child JOIN descendants parent
		ON child.parent_id=parent.id OR child.generated_by_rule_id=parent.id
	) SELECT id FROM descendants`, cardID)
	if err != nil {
		return err
	}
	ids := []string{}
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		ids = append(ids, id)
	}
	if err = rows.Close(); err != nil {
		return err
	}
	for _, id := range ids {
		if err = rebuildOneReminderRows(tx, id, changedAt); err != nil {
			return err
		}
	}
	return nil
}

func rebuildOneReminderRows(tx *sql.Tx, cardID, changedAt string) error {
	var encoded sql.NullString
	var start, due, trigger, generatedBy sql.NullString
	var cardType string
	if err := tx.QueryRow(`SELECT COALESCE(own.specs_json,inherited.specs_json),c.available_at,c.due_at,c.trigger_at,
		c.generated_by_rule_id,c.card_type FROM cards c
		LEFT JOIN card_reminder_settings own ON own.card_id=c.id
		LEFT JOIN card_reminder_settings inherited ON inherited.card_id=c.generated_by_rule_id
		WHERE c.id=?`, cardID).Scan(&encoded, &start, &due, &trigger, &generatedBy, &cardType); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return err
	}
	type previousReminder struct {
		status, deliveredAt, createdAt string
	}
	previous := map[string]previousReminder{}
	rows, err := tx.Query(`SELECT anchor,offset_minutes,trigger_at,status,COALESCE(delivered_at,''),created_at
		FROM reminders WHERE card_id=?`, cardID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var anchor, at, status, deliveredAt, createdAt string
		var offset int64
		if err = rows.Scan(&anchor, &offset, &at, &status, &deliveredAt, &createdAt); err != nil {
			rows.Close()
			return err
		}
		previous[reminderIdentity(anchor, offset, at)] = previousReminder{status, deliveredAt, createdAt}
	}
	if err = rows.Close(); err != nil {
		return err
	}
	if _, err = tx.Exec(`DELETE FROM reminders WHERE card_id=?`, cardID); err != nil {
		return err
	}
	if !encoded.Valid || cardType != "task" {
		return nil
	}
	specs := []ReminderSpec{}
	if json.Unmarshal([]byte(encoded.String), &specs) != nil || !validReminderSpecs(specs) {
		return ErrInvalidTaskCard
	}
	now := time.Now().UTC()
	created := changedAt
	if created == "" {
		created = now.Format(time.RFC3339Nano)
	}
	var active int
	err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM cards c
		JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
		WHERE c.id=? AND c.card_type='task' AND c.lifecycle_status='normal' AND c.deleted_at IS NULL
		AND c.status<>'deleted' AND c.execution_status<>'done' AND c.status<>'done'
		AND b.deleted_at IS NULL AND b.status='active'
		AND (b.project_id IS NULL OR b.project_id='' OR (p.id IS NOT NULL AND p.deleted_at IS NULL AND p.archived_at IS NULL))
		AND NOT EXISTS (SELECT 1 FROM cards owner WHERE owner.id=c.generated_by_rule_id
			AND (owner.lifecycle_status<>'normal' OR owner.deleted_at IS NOT NULL OR owner.status='deleted'
				OR owner.execution_status='done' OR owner.status='done'))
		AND NOT EXISTS (WITH RECURSIVE ancestors(id,parent_id,execution_status,lifecycle_status,status,deleted_at) AS (
			SELECT parent.id,parent.parent_id,parent.execution_status,parent.lifecycle_status,parent.status,parent.deleted_at
			FROM cards parent WHERE parent.id=c.parent_id
			UNION
			SELECT parent.id,parent.parent_id,parent.execution_status,parent.lifecycle_status,parent.status,parent.deleted_at
			FROM cards parent JOIN ancestors child ON child.parent_id=parent.id
		) SELECT 1 FROM ancestors WHERE lifecycle_status<>'normal' OR deleted_at IS NOT NULL OR status='deleted'
			OR execution_status='done' OR status='done'))`, cardID).Scan(&active)
	if err != nil {
		return err
	}
	for _, spec := range specs {
		value := due
		if spec.Anchor == "start" {
			value = start
			if !value.Valid && generatedBy.Valid {
				value = trigger
			}
		}
		if !value.Valid || value.String == "" {
			continue
		}
		anchorTime, valid := parseScheduleTimestamp(&value.String)
		if !valid {
			continue
		}
		trigger := anchorTime.Add(-time.Duration(spec.OffsetMinutes) * time.Minute)
		status, deliveredAt := "pending", any(nil)
		key := reminderIdentity(spec.Anchor, spec.OffsetMinutes, trigger.UTC().Format(time.RFC3339Nano))
		old, existed := previous[key]
		if existed && old.status == "delivered" {
			status, deliveredAt = "delivered", old.deliveredAt
		} else if active == 0 || !trigger.After(now) {
			status = "cancelled"
		}
		createdAt := created
		if existed && old.createdAt != "" {
			createdAt = old.createdAt
		}
		if _, err = tx.Exec(`INSERT INTO reminders(id,card_id,anchor,offset_minutes,trigger_at,status,delivered_at,created_at,updated_at)
			VALUES(?,?,?,?,?,?,?,?,?)`, uuid.NewString(), cardID, spec.Anchor, spec.OffsetMinutes,
			trigger.UTC().Format(time.RFC3339Nano), status, deliveredAt, createdAt, created); err != nil {
			return err
		}
	}
	return nil
}

func (repository *Repository) LoadCardReminderSettings(cardID string) ([]ReminderSpec, error) {
	if cardID == "" {
		return nil, ErrInvalidTaskCard
	}
	var encoded sql.NullString
	queryErr := repository.db.QueryRow(`SELECT COALESCE(own.specs_json,inherited.specs_json) FROM cards c
		LEFT JOIN card_reminder_settings own ON own.card_id=c.id
		LEFT JOIN card_reminder_settings inherited ON inherited.card_id=c.generated_by_rule_id
		WHERE c.id=?`, cardID).Scan(&encoded)
	if queryErr == nil && encoded.Valid {
		result := []ReminderSpec{}
		if json.Unmarshal([]byte(encoded.String), &result) != nil || !validReminderSpecs(result) {
			return nil, ErrInvalidTaskCard
		}
		return result, nil
	} else if queryErr != nil && !errors.Is(queryErr, sql.ErrNoRows) {
		return nil, queryErr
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
	var cardType string
	if err := repository.db.QueryRow(`SELECT card_type FROM cards WHERE id=?`, cardID).Scan(&cardType); errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	} else if err != nil {
		return nil, err
	}
	if cardType != "task" && cardType != "recurrence_rule" {
		return nil, ErrInvalidTaskCard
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
	if err = rebuildReminderRows(tx, cardID, now.Format(time.RFC3339Nano)); err != nil {
		return nil, err
	}
	result := []Reminder{}
	rows, err := tx.Query(`SELECT id,anchor,offset_minutes,trigger_at,status FROM reminders WHERE card_id=? ORDER BY trigger_at,id`, cardID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var item Reminder
		if err = rows.Scan(&item.ID, &item.Anchor, &item.OffsetMinutes, &item.TriggerAt, &item.Status); err != nil {
			rows.Close()
			return nil, err
		}
		item.CardID = cardID
		result = append(result, item)
	}
	if err = rows.Close(); err != nil {
		return nil, err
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

func (repository *Repository) LoadPendingReminders(limit int) ([]PendingReminder, error) {
	if limit <= 0 || limit > 64 {
		limit = 64
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	rows, err := repository.db.Query(`SELECT r.id,r.card_id,r.anchor,r.offset_minutes,r.trigger_at,r.status,c.title
		FROM reminders r JOIN cards c ON c.id=r.card_id
		JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
		WHERE r.status='pending' AND r.trigger_at>?
		AND c.card_type='task' AND c.lifecycle_status='normal' AND c.deleted_at IS NULL
		AND c.status<>'deleted' AND c.execution_status<>'done' AND c.status<>'done'
		AND b.deleted_at IS NULL AND b.status='active'
		AND (b.project_id IS NULL OR b.project_id='' OR (p.id IS NOT NULL AND p.deleted_at IS NULL AND p.archived_at IS NULL))
		AND NOT EXISTS (SELECT 1 FROM cards owner WHERE owner.id=c.generated_by_rule_id
			AND (owner.lifecycle_status<>'normal' OR owner.deleted_at IS NOT NULL OR owner.status='deleted'
				OR owner.execution_status='done' OR owner.status='done'))
		AND NOT EXISTS (WITH RECURSIVE ancestors(id,parent_id,execution_status,lifecycle_status,status,deleted_at) AS (
			SELECT parent.id,parent.parent_id,parent.execution_status,parent.lifecycle_status,parent.status,parent.deleted_at
			FROM cards parent WHERE parent.id=c.parent_id
			UNION
			SELECT parent.id,parent.parent_id,parent.execution_status,parent.lifecycle_status,parent.status,parent.deleted_at
			FROM cards parent JOIN ancestors child ON child.parent_id=parent.id
		) SELECT 1 FROM ancestors WHERE lifecycle_status<>'normal' OR deleted_at IS NOT NULL OR status='deleted'
			OR execution_status='done' OR status='done')
		ORDER BY r.trigger_at,r.id LIMIT ?`, now, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []PendingReminder{}
	for rows.Next() {
		var item PendingReminder
		if err = rows.Scan(&item.ID, &item.CardID, &item.Anchor, &item.OffsetMinutes,
			&item.TriggerAt, &item.Status, &item.Title); err != nil {
			return nil, err
		}
		result = append(result, item)
	}
	return result, rows.Err()
}

func (repository *Repository) RecordReminderActivity(input ReminderActivityInput) (ReminderActivity, error) {
	if !repository.writable {
		return ReminderActivity{}, ErrReadOnly
	}
	if input.ReminderID == "" || input.CardID == "" || input.Title == "" ||
		(input.Anchor != "start" && input.Anchor != "due") ||
		(input.Kind != "delivered" && input.Kind != "missed" && input.Kind != "snoozed") {
		return ReminderActivity{}, ErrInvalidTaskCard
	}
	if _, err := time.Parse(time.RFC3339Nano, input.ScheduledAt); err != nil {
		if _, err = time.Parse(time.RFC3339, input.ScheduledAt); err != nil {
			return ReminderActivity{}, ErrInvalidTaskCard
		}
	}
	if input.OccurredAt == "" {
		input.OccurredAt = time.Now().UTC().Format(time.RFC3339Nano)
	} else if _, err := time.Parse(time.RFC3339Nano, input.OccurredAt); err != nil {
		if _, err = time.Parse(time.RFC3339, input.OccurredAt); err != nil {
			return ReminderActivity{}, ErrInvalidTaskCard
		}
	}
	var projectID sql.NullString
	if err := repository.db.QueryRow(`SELECT b.project_id FROM cards c JOIN boards b ON b.id=c.board_id WHERE c.id=?`, input.CardID).Scan(&projectID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ReminderActivity{}, ErrNotFound
		}
		return ReminderActivity{}, err
	}
	// System callbacks can be delivered more than once. A delivery is a fact, so
	// keep one copy per scheduled reminder. Snoozes remain separate user actions.
	if input.Kind != "snoozed" {
		var existing ReminderActivity
		var existingProject, readAt sql.NullString
		err := repository.db.QueryRow(`SELECT id,reminder_id,card_id,project_id,title,anchor,scheduled_at,occurred_at,kind,read_at
			FROM reminder_activity WHERE reminder_id=? AND kind=? ORDER BY occurred_at DESC LIMIT 1`, input.ReminderID, input.Kind).
			Scan(&existing.ID, &existing.ReminderID, &existing.CardID, &existingProject, &existing.Title, &existing.Anchor,
				&existing.ScheduledAt, &existing.OccurredAt, &existing.Kind, &readAt)
		if err == nil {
			if existingProject.Valid {
				value := existingProject.String
				existing.ProjectID = &value
			}
			if readAt.Valid {
				value := readAt.String
				existing.ReadAt = &value
			}
			return existing, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return ReminderActivity{}, err
		}
	}
	item := ReminderActivity{ID: uuid.NewString(), ReminderID: input.ReminderID, CardID: input.CardID,
		Title: input.Title, Anchor: input.Anchor, ScheduledAt: input.ScheduledAt, OccurredAt: input.OccurredAt, Kind: input.Kind}
	if projectID.Valid {
		value := projectID.String
		item.ProjectID = &value
	}
	if _, err := repository.db.Exec(`INSERT INTO reminder_activity
		(id,reminder_id,card_id,project_id,title,anchor,scheduled_at,occurred_at,kind,read_at)
		VALUES(?,?,?,?,?,?,?,?,?,NULL)`, item.ID, item.ReminderID, item.CardID, projectID, item.Title,
		item.Anchor, item.ScheduledAt, item.OccurredAt, item.Kind); err != nil {
		return ReminderActivity{}, err
	}
	if _, err := repository.db.Exec(`DELETE FROM reminder_activity WHERE id IN (
		SELECT id FROM reminder_activity ORDER BY occurred_at DESC,id DESC LIMIT -1 OFFSET 500)`); err != nil {
		return ReminderActivity{}, err
	}
	return item, nil
}

func (repository *Repository) LoadReminderActivity(limit int) (ReminderActivityPage, error) {
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	page := ReminderActivityPage{Items: []ReminderActivity{}}
	if err := repository.db.QueryRow(`SELECT COUNT(*) FROM reminder_activity WHERE read_at IS NULL`).Scan(&page.UnreadCount); err != nil {
		return page, err
	}
	rows, err := repository.db.Query(`SELECT id,reminder_id,card_id,project_id,title,anchor,scheduled_at,occurred_at,kind,read_at
		FROM reminder_activity ORDER BY occurred_at DESC,id DESC LIMIT ?`, limit)
	if err != nil {
		return page, err
	}
	defer rows.Close()
	for rows.Next() {
		var item ReminderActivity
		var projectID, readAt sql.NullString
		if err = rows.Scan(&item.ID, &item.ReminderID, &item.CardID, &projectID, &item.Title, &item.Anchor,
			&item.ScheduledAt, &item.OccurredAt, &item.Kind, &readAt); err != nil {
			return page, err
		}
		if projectID.Valid {
			value := projectID.String
			item.ProjectID = &value
		}
		if readAt.Valid {
			value := readAt.String
			item.ReadAt = &value
		}
		page.Items = append(page.Items, item)
	}
	return page, rows.Err()
}

func (repository *Repository) MarkReminderActivityRead() error {
	if !repository.writable {
		return ErrReadOnly
	}
	_, err := repository.db.Exec(`UPDATE reminder_activity SET read_at=? WHERE read_at IS NULL`, time.Now().UTC().Format(time.RFC3339Nano))
	return err
}

func (repository *Repository) ClearReminderActivity() error {
	if !repository.writable {
		return ErrReadOnly
	}
	_, err := repository.db.Exec(`DELETE FROM reminder_activity`)
	return err
}
