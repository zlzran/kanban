package workspace

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

// ExpandRecurrenceRule atomically applies the bounded plan for one rule.
func (repository *Repository) ExpandRecurrenceRule(commandID, ruleID string, expectedVersion int64, atValue string) (CardBatchMutationResult, error) {
	if !repository.writable {
		return CardBatchMutationResult{}, ErrReadOnly
	}
	if !validCommandID(commandID) || ruleID == "" || expectedVersion < 1 {
		return CardBatchMutationResult{}, ErrInvalidTaskCard
	}
	at, ok := parseScheduleTimestamp(&atValue)
	if !ok {
		return CardBatchMutationResult{}, ErrInvalidTaskCard
	}
	tx, err := repository.db.BeginTx(context.Background(), nil)
	if err != nil {
		return CardBatchMutationResult{}, err
	}
	defer tx.Rollback()
	var stored string
	if err = tx.QueryRow(`SELECT response_json FROM kernel_commands WHERE command_id=?`, commandID).Scan(&stored); err == nil {
		var result CardBatchMutationResult
		if json.Unmarshal([]byte(stored), &result) != nil {
			return CardBatchMutationResult{}, ErrConflict
		}
		return result, nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		return CardBatchMutationResult{}, err
	}
	rule, err := readTaskCardTx(tx, ruleID)
	if err != nil || rule.RecordVersion != expectedVersion || !rule.RepeatEnabled || rule.RepeatInstance || rule.GeneratedByRuleID != nil || rule.RepeatStart == nil {
		return CardBatchMutationResult{}, ErrInvalidTaskCard
	}
	var blockedByAncestor int
	if err = tx.QueryRow(`WITH RECURSIVE ancestors(id,parent_id,path) AS (
		SELECT id,parent_id,','||id||',' FROM cards WHERE id=?
		UNION ALL
		SELECT parent.id,parent.parent_id,ancestors.path||parent.id||','
		FROM cards parent JOIN ancestors ON parent.id=ancestors.parent_id
		WHERE instr(ancestors.path,','||parent.id||',')=0
	) SELECT COUNT(*) FROM ancestors JOIN cards ancestor ON ancestor.id=ancestors.id
	WHERE ancestor.id<>? AND (ancestor.status='done' OR ancestor.deleted_at IS NOT NULL
		OR ancestor.lifecycle_status<>'normal' OR ancestor.note_archived_at IS NOT NULL)`, ruleID, ruleID).Scan(&blockedByAncestor); err != nil {
		return CardBatchMutationResult{}, err
	}
	if blockedByAncestor > 0 {
		return CardBatchMutationResult{Cards: []Card{}, Events: []ChangeEvent{}}, nil
	}
	start, ok := parseScheduleTimestamp(rule.RepeatStart)
	if !ok {
		return CardBatchMutationResult{}, ErrInvalidTaskCard
	}
	rows, err := tx.Query(`SELECT id FROM cards WHERE generated_by_rule_id=? ORDER BY id`, ruleID)
	if err != nil {
		return CardBatchMutationResult{}, err
	}
	children := []Card{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return CardBatchMutationResult{}, err
		}
		child, readErr := readTaskCardTx(tx, id)
		if readErr != nil {
			rows.Close()
			return CardBatchMutationResult{}, readErr
		}
		children = append(children, child)
	}
	rows.Close()
	plan, err := planRecurrenceExpansion(rule, children, start, at)
	if err != nil {
		return CardBatchMutationResult{}, ErrInvalidTaskCard
	}
	now := at.UTC().Format(time.RFC3339Nano)
	result := CardBatchMutationResult{Cards: []Card{}, Events: []ChangeEvent{}}
	for _, id := range plan.ExpiredInstanceIDs {
		child, readErr := readTaskCardTx(tx, id)
		if readErr != nil || child.Status != "in_progress" {
			continue
		}
		if _, err := tx.Exec(`UPDATE cards SET status='abandoned',execution_status='paused',status_changed_at=?,updated_at=?,record_version=record_version+1 WHERE id=? AND record_version=?`, now, now, id, child.RecordVersion); err != nil {
			return CardBatchMutationResult{}, err
		}
		child.Status, child.ExecutionStatus, child.UpdatedAt = "abandoned", "paused", now
		child.StatusChangedAt = &now
		child.RecordVersion++
		if err := enqueueCardSync(tx, "patch", map[string]any{"status": "abandoned", "executionStatus": "paused", "statusChangedAt": now, "updatedAt": now}, child); err != nil {
			return CardBatchMutationResult{}, err
		}
		event, err := insertCardEvent(tx, commandID, child, "updated", []string{"status", "executionStatus", "statusChangedAt"}, now)
		if err != nil {
			return CardBatchMutationResult{}, err
		}
		result.Cards, result.Events = append(result.Cards, child), append(result.Events, *event)
	}
	var maxSort float64
	_ = tx.QueryRow(`SELECT COALESCE(MAX(sort),0) FROM cards WHERE board_id=?`, rule.BoardID).Scan(&maxSort)
	for _, occurrence := range plan.MissingOccurrences {
		maxSort++
		trigger := occurrenceTimestamp(rule, occurrence)
		card := generatedCardFromRule(rule, trigger, maxSort, now)
		if rule.RepeatDueEnabled {
			due, dueErr := recurrenceOccurrence(occurrence, rule.RepeatDueInterval, 1, rule.RepeatDueUnit)
			if dueErr != nil {
				return CardBatchMutationResult{}, ErrInvalidTaskCard
			}
			value := occurrenceTimestamp(rule, due)
			card.DueAt = &value
		}
		if err := insertGeneratedCardTx(tx, card); err != nil {
			return CardBatchMutationResult{}, err
		}
		if err := rebuildReminderRows(tx, card.ID, now); err != nil {
			return CardBatchMutationResult{}, err
		}
		if err := enqueueCardSync(tx, "upsert", card, card); err != nil {
			return CardBatchMutationResult{}, err
		}
		event, err := insertCardEvent(tx, commandID, card, "created", []string{"*"}, now)
		if err != nil {
			return CardBatchMutationResult{}, err
		}
		result.Cards, result.Events = append(result.Cards, card), append(result.Events, *event)
	}
	encoded, _ := json.Marshal(result)
	if _, err = tx.Exec(`INSERT INTO kernel_commands(command_id,response_json,created_at) VALUES(?,?,?)`, commandID, string(encoded), now); err != nil {
		return CardBatchMutationResult{}, err
	}
	if err = tx.Commit(); err != nil {
		return CardBatchMutationResult{}, err
	}
	return result, nil
}

func occurrenceTimestamp(rule Card, at time.Time) string {
	if rule.RepeatStart != nil {
		if _, err := time.Parse(time.RFC3339Nano, *rule.RepeatStart); err == nil {
			return strings.Replace(at.UTC().Format("2006-01-02T15:04:05.000Z"), ".000Z", "Z", 1)
		}
	}
	if at.Second() == 0 {
		return at.Format("2006-01-02T15:04")
	}
	return at.Format("2006-01-02T15:04:05")
}

func occurrenceID(ruleID, trigger string) string {
	if len(trigger) == 16 {
		trigger += ":00"
	}
	return "occ_" + ruleID + "_" + strings.NewReplacer("-", "", "T", "", ":", "").Replace(trigger)
}

func generatedCardFromRule(rule Card, trigger string, sort float64, now string) Card {
	interval, unit := rule.RepeatInterval, rule.RepeatUnit
	return Card{ID: occurrenceID(rule.ID, trigger), BoardID: rule.BoardID, ParentID: &rule.ID, Title: rule.Title,
		TitleAutoGenerated: rule.TitleAutoGenerated, Content: "", Kind: "task", CardType: "task", ContentMode: "standard",
		ExecutionStatus: "in_progress", LifecycleStatus: "normal", GeneratedByRuleID: &rule.ID, Status: "in_progress",
		TriggerAt: &trigger, RepeatInstance: true, RepeatInterval: 1, RepeatUnit: "day", RepeatAutoAbandonAfter: 1,
		RepeatDueInterval: 1, RepeatDueUnit: "hour", RepeatCycleInterval: &interval, RepeatCycleUnit: &unit,
		TagIDs: append([]string{}, rule.TagIDs...), ChildMode: "parallel", Sort: sort, CreatedAt: now, UpdatedAt: now, RecordVersion: 1}
}

func insertGeneratedCardTx(tx *sql.Tx, card Card) error {
	_, err := tx.Exec(`INSERT INTO cards (id,board_id,parent_id,title,title_auto_generated,content,kind,card_type,content_mode,execution_status,lifecycle_status,generated_by_rule_id,note_archived_at,status,status_before_delete,status_changed_at,flagged,due_at,trigger_at,available_at,started_at,repeat_enabled,repeat_paused,repeat_paused_at,repeat_instance,is_directory,repeat_interval,repeat_unit,repeat_start,repeat_weekdays,repeat_month_days,repeat_auto_abandon_enabled,repeat_auto_abandon_after,repeat_due_enabled,repeat_due_interval,repeat_due_unit,repeat_cycle_interval,repeat_cycle_unit,child_mode,sort,focus_minutes,pomodoro_count,record_version,sync_revision,created_at,updated_at,deleted_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,0,?,?,NULL)`,
		card.ID, card.BoardID, card.ParentID, card.Title, boolInt(card.TitleAutoGenerated), card.Content, "task", "task", "standard", "in_progress", "normal", card.GeneratedByRuleID, nil, "in_progress", nil, nil, 0, card.DueAt, card.TriggerAt, nil, nil, 0, 0, nil, 1, 0, 1, "day", nil, "[]", "[]", 0, 1, 0, 1, "hour", card.RepeatCycleInterval, card.RepeatCycleUnit, "parallel", card.Sort, 0, 0, card.CreatedAt, card.UpdatedAt)
	if err != nil {
		return fmt.Errorf("create recurrence instance: %w", err)
	}
	for _, tagID := range card.TagIDs {
		_, _ = tx.Exec(`INSERT OR IGNORE INTO card_tags(card_id,tag_id) SELECT ?,id FROM tags WHERE id=?`, card.ID, tagID)
	}
	return nil
}
