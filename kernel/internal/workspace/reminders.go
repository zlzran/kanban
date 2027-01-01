package workspace

import (
	"database/sql"
	"encoding/json"
	"errors"
	"sort"
	"strconv"
	"time"

	"github.com/google/uuid"
	"yishankanban/kernel/internal/syncv2"
)

type ReminderSpec struct {
	Anchor        string `json:"anchor"`
	OffsetMinutes int64  `json:"offsetMinutes"`
	At            string `json:"at,omitempty"`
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

const fixedReminderLayout = "2006-01-02T15:04:05.000Z"

func containsFixedReminder(specs []ReminderSpec) bool {
	for _, spec := range specs {
		if spec.Anchor == "at" {
			return true
		}
	}
	return false
}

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

func affectsReminderSchedule(fields map[string]any) bool {
	for _, field := range []string{"availableAt", "dueAt", "triggerAt", "status", "executionStatus", "lifecycleStatus", "cardType", "parentId", "boardId", "generatedByRuleId", "deletedAt", "restoredAt"} {
		if _, present := fields[field]; present {
			return true
		}
	}
	return false
}

func reminderBranchQuery(tx *sql.Tx) (string, error) {
	// The mixed cards view can materialize every task and note inside
	// recursion. Walk only indexed metadata edges. UNION also breaks cycles
	// and deduplicates instances linked by both ownership and parentage.
	items, err := itemMetadataTable(tx)
	if err != nil {
		return "", err
	}
	// Board overrides never change these edges.
	if items == "ys_owned_items" {
		items = "workspace_items"
	}
	compact, err := hasSlots(tx)
	if err != nil {
		return "", err
	}
	query := `WITH RECURSIVE descendants(id) AS (
		SELECT ?1
		UNION SELECT c.id FROM descendants d CROSS JOIN ` + items + ` c ON c.parent_id=d.id
		UNION SELECT c.id FROM descendants d CROSS JOIN ` + items + ` c ON c.generated_by_rule_id=d.id
	) SELECT d.id FROM descendants d LEFT JOIN ` + items + ` c ON c.id=d.id
	WHERE d.id=?1 OR EXISTS(SELECT 1 FROM reminders WHERE card_id=d.id)
	 OR EXISTS(SELECT 1 FROM card_reminder_settings WHERE card_id=d.id OR card_id=c.generated_by_rule_id)`
	if compact {
		// Compact occurrences are leaves. Include old rows even when rule
		// settings have just been removed, so stale notifications are cleared.
		query += ` UNION SELECT s.id FROM descendants d CROSS JOIN ys_runs b ON b.rule=d.id
		 CROSS JOIN ys_slots s ON s.id BETWEEN b.lo AND b.hi AND +s.batch=b.seq
		 WHERE EXISTS(SELECT 1 FROM card_reminder_settings WHERE card_id=b.rule OR card_id=s.id)
		    OR EXISTS(SELECT 1 FROM reminders WHERE card_id=s.id)`
	}
	return query, nil
}

func rebuildReminderRows(tx *sql.Tx, cardID, changedAt string) error {
	query, err := reminderBranchQuery(tx)
	if err != nil {
		return err
	}
	rows, err := tx.Query(query, cardID)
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
		id, effective, original, status, deliveredAt, createdAt string
	}
	previous := map[string]previousReminder{}
	rows, err := tx.Query(`SELECT id,anchor,offset_minutes,trigger_at,COALESCE(original_trigger_at,''),status,COALESCE(delivered_at,''),created_at
		FROM reminders WHERE card_id=?`, cardID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var id, anchor, at, original, status, deliveredAt, createdAt string
		var offset int64
		if err = rows.Scan(&id, &anchor, &offset, &at, &original, &status, &deliveredAt, &createdAt); err != nil {
			rows.Close()
			return err
		}
		base := at
		if original != "" {
			base = original
		}
		previous[reminderIdentity(anchor, offset, base)] = previousReminder{id, at, original, status, deliveredAt, createdAt}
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
	items, err := itemMetadataTable(tx)
	if err != nil {
		return err
	}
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
			FROM `+items+` parent WHERE parent.id=c.parent_id
			UNION
			SELECT parent.id,parent.parent_id,parent.execution_status,parent.lifecycle_status,parent.status,parent.deleted_at
			FROM ancestors child CROSS JOIN `+items+` parent ON child.parent_id=parent.id
		) SELECT 1 FROM ancestors WHERE lifecycle_status<>'normal' OR deleted_at IS NOT NULL OR status='deleted'
			OR execution_status='done' OR status='done'))`, cardID).Scan(&active)
	if err != nil {
		return err
	}
	for _, spec := range specs {
		value := due
		if spec.Anchor == "at" {
			value = sql.NullString{String: spec.At, Valid: true}
		}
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
		id := old.id
		if !existed {
			id = uuid.NewString()
		}
		var original any
		if old.original != "" {
			original = old.original
			trigger, err = time.Parse(time.RFC3339Nano, old.effective)
			if err != nil {
				return err
			}
		}
		if existed && old.status == "delivered" {
			status, deliveredAt = "delivered", old.deliveredAt
		} else if active == 0 || (!trigger.After(now) && old.status != "pending") {
			status = "cancelled"
		}
		createdAt := created
		if existed && old.createdAt != "" {
			createdAt = old.createdAt
		}
		if _, err = tx.Exec(`INSERT INTO reminders(id,card_id,anchor,offset_minutes,trigger_at,status,delivered_at,created_at,updated_at,original_trigger_at)
			VALUES(?,?,?,?,?,?,?,?,?,?)`, id, cardID, spec.Anchor, spec.OffsetMinutes,
			trigger.UTC().Format("2006-01-02T15:04:05.000Z"), status, deliveredAt, createdAt, created, original); err != nil {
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
		if seen[key] {
			return false
		}
		if spec.Anchor == "at" {
			if _, err := time.Parse(fixedReminderLayout, spec.At); err != nil || spec.OffsetMinutes != 0 {
				return false
			}
		} else if (spec.Anchor != "start" && spec.Anchor != "due") || spec.At != "" || spec.OffsetMinutes < 0 || spec.OffsetMinutes > 365*1440 {
			return false
		}
		seen[key] = true
	}
	return true
}

func writeReminderSpecs(tx *sql.Tx, cardID string, specs []ReminderSpec, now string) error {
	var err error
	encoded, _ := json.Marshal(specs)
	if _, err = tx.Exec(`INSERT INTO card_reminder_settings(card_id,specs_json,updated_at,record_version)
		VALUES(?,?,?,1) ON CONFLICT(card_id) DO UPDATE SET specs_json=excluded.specs_json,
		updated_at=excluded.updated_at,record_version=card_reminder_settings.record_version+1`, cardID, string(encoded), now); err != nil {
		return err
	}
	var revision, version int64
	if err = tx.QueryRow(`SELECT sync_revision,record_version FROM card_reminder_settings WHERE card_id=?`, cardID).Scan(&revision, &version); err != nil {
		return err
	}
	var syncAvailable int
	if err = tx.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='sync_outbox'`).Scan(&syncAvailable); err != nil {
		return err
	}
	if syncAvailable > 0 {
		if err = enqueueGenericSync(tx, "reminder_settings", cardID, "upsert", map[string]any{
			"specs": specs, "updatedAt": now,
		}, revision, version); err != nil {
			return err
		}
	}
	return nil
}

// Preferences are shared, but only the device authoring a new endpoint creates settings.
func applyReminderDefaults(tx *sql.Tx, card Card, startAdded, dueAdded bool, now string) error {
	if !isOrdinaryTask(card) || (!startAdded && !dueAdded) {
		return nil
	}
	var table int
	if err := tx.QueryRow("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='app_state'").Scan(&table); err != nil || table == 0 {
		return err
	}
	var raw string
	err := tx.QueryRow("SELECT value_json FROM app_state WHERE key='schedule_settings'").Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	var prefs map[string]any
	if json.Unmarshal([]byte(raw), &prefs) != nil {
		return nil
	}
	var specs []ReminderSpec
	err = tx.QueryRow("SELECT specs_json FROM card_reminder_settings WHERE card_id=?", card.ID).Scan(&raw)
	if err == nil {
		if json.Unmarshal([]byte(raw), &specs) != nil || !validReminderSpecs(specs) {
			return ErrInvalidTaskCard
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	before := len(specs)
	at, err := time.Parse(time.RFC3339Nano, now)
	if err != nil {
		return err
	}
	add := func(anchor, key string, added bool, stamp *string) {
		if !added || stamp == nil || len(specs) >= 12 {
			return
		}
		n, ok := prefs[key].(float64)
		if !ok {
			return
		}
		switch n {
		case 0, 5, 10, 15, 30, 60, 120, 1440:
		default:
			return
		}
		for _, existing := range specs {
			if existing.Anchor == anchor {
				return
			}
		}
		when, valid := parseScheduleTimestamp(stamp)
		if valid && when.Add(-time.Duration(n)*time.Minute).After(at) {
			specs = append(specs, ReminderSpec{Anchor: anchor, OffsetMinutes: int64(n)})
		}
	}
	add("start", "defaultStartReminderMinutes", startAdded, card.AvailableAt)
	add("due", "defaultDueReminderMinutes", dueAdded, card.DueAt)
	if before == len(specs) {
		return nil
	}
	sort.Slice(specs, func(i, j int) bool {
		if specs[i].Anchor == specs[j].Anchor {
			return specs[i].OffsetMinutes < specs[j].OffsetMinutes
		}
		return specs[i].Anchor < specs[j].Anchor
	})
	return writeReminderSpecs(tx, card.ID, specs, now)
}

func (repository *Repository) SaveCardReminderSettings(cardID string, specs []ReminderSpec) ([]Reminder, error) {
	return repository.SaveReminderCommand("", cardID, specs)
}

func (repository *Repository) SaveReminderCommand(commandID, cardID string, specs []ReminderSpec) ([]Reminder, error) {
	if !repository.writable {
		return nil, ErrReadOnly
	}
	if cardID == "" || len(specs) > 12 {
		return nil, ErrInvalidTaskCard
	}
	if !validReminderSpecs(specs) {
		return nil, ErrInvalidTaskCard
	}
	tx, err := repository.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if commandID != "" {
		if !validCommandID(commandID) {
			return nil, ErrInvalidTaskCard
		}
		var raw string
		err = tx.QueryRow("SELECT response_json FROM kernel_commands WHERE command_id=?", commandID).Scan(&raw)
		if err == nil {
			var stored []Reminder
			if json.Unmarshal([]byte(raw), &stored) != nil {
				return nil, ErrConflict
			}
			return stored, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
	}
	var cardType string
	if err := tx.QueryRow(`SELECT card_type FROM cards WHERE id=?`, cardID).Scan(&cardType); errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	} else if err != nil {
		return nil, err
	}
	if cardType != "task" && (cardType != "recurrence_rule" || containsFixedReminder(specs)) {
		return nil, ErrInvalidTaskCard
	}
	now := time.Now().UTC()
	if specs == nil {
		linked, e := inheritedGeneration(tx)
		if e != nil {
			return nil, e
		}
		if linked {
			if e = resetInstanceReminder(tx, cardID); e != nil {
				return nil, e
			}
			if e = captureReminderReset(tx, cardID); e != nil {
				return nil, e
			}
		} else {
			err = writeReminderSpecs(tx, cardID, specs, now.Format(time.RFC3339Nano))
		}
	} else {
		err = writeReminderSpecs(tx, cardID, specs, now.Format(time.RFC3339Nano))
	}
	if err != nil {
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
	if commandID != "" {
		raw, err := json.Marshal(result)
		if err != nil {
			return nil, err
		}
		if _, err = tx.Exec("INSERT INTO kernel_commands(command_id,response_json,created_at) VALUES(?,?,?)", commandID, string(raw), now.Format(time.RFC3339Nano)); err != nil {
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
	return scheduledRows(repository.db, "r.status='pending' AND r.trigger_at>?", now, limit)
}

// Plan only the changed cards. Preserve the effective trigger (including snoozes)
// and use the same visibility checks as notification replenishment.
func (repository *Repository) PlanCardReminders(ids []string, q ReminderPlanQuery) ([]PendingReminder, error) {
	if len(ids) == 0 || len(ids) > 100 || len(q.Triggers) > 0 {
		return nil, ErrInvalidScopedRead
	}
	data, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	items, err := scheduledRows(repository.db, "r.card_id IN (SELECT value FROM json_each(?)) AND r.status='pending'", string(data), 1001)
	if err != nil {
		return nil, err
	}
	for _, item := range items {
		q.Triggers = append(q.Triggers, item.TriggerAt)
	}
	plan, err := PlanReminders(q)
	if err != nil {
		return nil, err
	}
	now, _ := time.Parse(time.RFC3339Nano, q.Now)
	for _, bucket := range plan.Buckets {
		fire, _ := time.Parse(time.RFC3339Nano, bucket.Fire)
		for _, i := range bucket.Indices {
			items[i].TriggerAt = bucket.Fire
			if !fire.After(now) {
				items[i].Status = "missed"
			}
		}
	}
	return items, nil
}

func scheduledRows(db interface {
	kanbanReader
	Query(string, ...any) (*sql.Rows, error)
}, filter string, arg string, limit int) ([]PendingReminder, error) {
	// A reminder references a materialized task. Keep the title projection
	// scoped to its id rather than joining every compact occurrence.
	table, err := itemMetadataTable(db)
	if err != nil {
		return nil, err
	}
	rows, err := db.Query(`SELECT r.id,r.card_id,r.anchor,r.offset_minutes,r.trigger_at,r.status,(SELECT title FROM cards WHERE id=r.card_id)
		FROM reminders r JOIN `+table+` c ON c.id=r.card_id
		JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
		WHERE `+filter+`
		AND c.card_type='task' AND c.lifecycle_status='normal' AND c.deleted_at IS NULL
		AND c.status<>'deleted' AND c.execution_status<>'done' AND c.status<>'done'
		AND b.deleted_at IS NULL AND b.status='active'
		AND (b.project_id IS NULL OR b.project_id='' OR (p.id IS NOT NULL AND p.deleted_at IS NULL AND p.archived_at IS NULL))
		AND NOT EXISTS (SELECT 1 FROM `+table+` owner WHERE owner.id=c.generated_by_rule_id
			AND (owner.lifecycle_status<>'normal' OR owner.deleted_at IS NOT NULL OR owner.status='deleted'
				OR owner.execution_status='done' OR owner.status='done'))
		AND NOT EXISTS (WITH RECURSIVE ancestors(id,parent_id,execution_status,lifecycle_status,status,deleted_at) AS (
			SELECT parent.id,parent.parent_id,parent.execution_status,parent.lifecycle_status,parent.status,parent.deleted_at
			FROM `+table+` parent WHERE parent.id=c.parent_id
			UNION
			SELECT parent.id,parent.parent_id,parent.execution_status,parent.lifecycle_status,parent.status,parent.deleted_at
			FROM `+table+` parent JOIN ancestors child ON child.parent_id=parent.id
		) SELECT 1 FROM ancestors WHERE lifecycle_status<>'normal' OR deleted_at IS NOT NULL OR status='deleted'
			OR execution_status='done' OR status='done')
		ORDER BY r.trigger_at,r.id LIMIT ?`, arg, limit)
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
		(input.Anchor != "start" && input.Anchor != "due" && input.Anchor != "at") ||
		(input.Kind != "delivered" && input.Kind != "missed" && input.Kind != "snoozed") {
		return ReminderActivity{}, ErrInvalidTaskCard
	}
	scheduled, err := time.Parse(time.RFC3339Nano, input.ScheduledAt)
	if err != nil {
		return ReminderActivity{}, ErrInvalidTaskCard
	}
	// Native snooze callbacks may omit zero milliseconds.
	input.ScheduledAt = scheduled.UTC().Format("2006-01-02T15:04:05.000Z")
	if input.OccurredAt == "" {
		input.OccurredAt = time.Now().UTC().Format(time.RFC3339Nano)
	} else if _, err := time.Parse(time.RFC3339Nano, input.OccurredAt); err != nil {
		if _, err = time.Parse(time.RFC3339, input.OccurredAt); err != nil {
			return ReminderActivity{}, ErrInvalidTaskCard
		}
	}
	// Serialize callback deduplication with snoozes and schedule edits.
	tx, err := repository.db.Begin()
	if err != nil {
		return ReminderActivity{}, err
	}
	defer tx.Rollback()
	var projectID sql.NullString
	if err := tx.QueryRow(`SELECT b.project_id FROM cards c JOIN boards b ON b.id=c.board_id WHERE c.id=?`, input.CardID).Scan(&projectID); err != nil {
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
		err := tx.QueryRow(`SELECT id,reminder_id,card_id,project_id,title,anchor,scheduled_at,occurred_at,kind,read_at
			FROM reminder_activity WHERE reminder_id=? AND card_id=? AND kind=? AND scheduled_at=? ORDER BY occurred_at DESC LIMIT 1`, input.ReminderID, input.CardID, input.Kind, input.ScheduledAt).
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
	if _, err := tx.Exec(`INSERT INTO reminder_activity
		(id,reminder_id,card_id,project_id,title,anchor,scheduled_at,occurred_at,kind,read_at)
		VALUES(?,?,?,?,?,?,?,?,?,NULL)`, item.ID, item.ReminderID, item.CardID, projectID, item.Title,
		item.Anchor, item.ScheduledAt, item.OccurredAt, item.Kind); err != nil {
		return ReminderActivity{}, err
	}
	if _, err := tx.Exec(`DELETE FROM reminder_activity WHERE id IN (
		SELECT id FROM reminder_activity ORDER BY occurred_at DESC,id DESC LIMIT -1 OFFSET 500)`); err != nil {
		return ReminderActivity{}, err
	}
	if input.Kind == "delivered" || input.Kind == "missed" {
		// Late receipts remain historical facts but must never consume a snooze.
		if _, err := tx.Exec(`UPDATE reminders SET status='delivered',delivered_at=?,updated_at=?
 WHERE id=? AND card_id=? AND anchor=? AND trigger_at=? AND status='pending'`, input.OccurredAt, input.OccurredAt, input.ReminderID, input.CardID, input.Anchor, input.ScheduledAt); err != nil {
			return ReminderActivity{}, err
		}
	}
	if err := tx.Commit(); err != nil {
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

// A trigger is the compare-and-set token for a device-local snooze. Delayed
// notification callbacks must not move an edited or already snoozed reminder.
type ReminderDelay struct {
	ID         string `json:"id"`
	TriggerAt  string `json:"triggerAt"`
	Minutes    int    `json:"minutes"`
	OccurredAt string `json:"occurredAt,omitempty"`
}

func (r *Repository) DelayReminder(q ReminderDelay) (bool, error) {
	if !r.writable {
		return false, ErrReadOnly
	}
	if q.ID == "" || (q.Minutes != 5 && q.Minutes != 10 && q.Minutes != 30 && q.Minutes != 60) {
		return false, ErrInvalidTaskCard
	}
	trigger, err := time.Parse(time.RFC3339Nano, q.TriggerAt)
	if err != nil {
		return false, ErrInvalidTaskCard
	}
	now := time.Now().UTC()
	if q.OccurredAt != "" {
		now, err = time.Parse(time.RFC3339Nano, q.OccurredAt)
		if err != nil {
			return false, ErrInvalidTaskCard
		}
	}
	base := now
	if trigger.After(base) {
		base = trigger
	}
	stamp := now.UTC().Format(time.RFC3339Nano)
	next := base.Add(time.Duration(q.Minutes) * time.Minute).UTC().Format("2006-01-02T15:04:05.000Z")
	tx, err := r.db.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	items, err := scheduledRows(tx, "r.id=? AND r.status IN ('pending','delivered')", q.ID, 1)
	if err != nil || len(items) == 0 {
		return false, err
	}
	current := items[0]
	original, err := time.Parse(time.RFC3339Nano, current.TriggerAt)
	if err != nil || !original.Equal(trigger) {
		return false, err
	}
	result, err := tx.Exec(`UPDATE reminders SET original_trigger_at=COALESCE(original_trigger_at,trigger_at),trigger_at=?,status='pending',delivered_at=NULL,updated_at=?
 WHERE id=? AND trigger_at=? AND status IN ('pending','delivered')`, next, stamp, q.ID, current.TriggerAt)
	if err != nil {
		return false, err
	}
	if n, e := result.RowsAffected(); e != nil || n != 1 {
		return false, e
	}
	if _, err = tx.Exec(`INSERT INTO reminder_activity(id,reminder_id,card_id,project_id,title,anchor,scheduled_at,occurred_at,kind,read_at)
 SELECT ?,?,?,b.project_id,?,?,?,?,'snoozed',NULL FROM cards c JOIN boards b ON b.id=c.board_id WHERE c.id=?`, uuid.NewString(), q.ID, current.CardID, current.Title, current.Anchor, current.TriggerAt, stamp, current.CardID); err != nil {
		return false, err
	}
	if _, err = tx.Exec("DELETE FROM reminder_activity WHERE id IN (SELECT id FROM reminder_activity ORDER BY occurred_at DESC,id DESC LIMIT -1 OFFSET 500)"); err != nil {
		return false, err
	}
	if err = tx.Commit(); err != nil {
		return false, err
	}
	return true, nil
}

func captureReminderReset(tx *sql.Tx, cardID string) error {
	return syncv2.Capture(tx, uuid.NewString(), syncv2.Entity{Kind: "reminder_settings", Key: cardID}, syncv2.Fields{"specs": json.RawMessage("null")})
}
