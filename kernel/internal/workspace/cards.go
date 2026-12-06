package workspace

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
)

var ErrInvalidCardPage = errors.New("invalid card page query")

const activeCardPredicate = `%s.deleted_at IS NULL AND %s.lifecycle_status = 'normal'
	AND %s.status <> 'deleted' AND %s.note_archived_at IS NULL`

const cardColumns = `id, board_id, parent_id, title, title_auto_generated, content, reference_count,
	kind, card_type, content_mode, execution_status, lifecycle_status, generated_by_rule_id, source_note_id, source_note_block_id, source_note_missing,
	note_archived_at, status, status_before_delete, status_changed_at, flagged, due_at, trigger_at,
	available_at, started_at, repeat_enabled, repeat_paused, repeat_paused_at, repeat_instance,
	is_directory, repeat_interval, repeat_unit, repeat_start, repeat_weekdays, repeat_month_days,
	repeat_auto_abandon_enabled, repeat_auto_abandon_after, repeat_due_enabled, repeat_due_interval,
	repeat_due_unit, repeat_cycle_interval, repeat_cycle_unit, child_mode, sort, focus_minutes,
	pomodoro_count, record_version, sync_revision, created_at, updated_at`

func (repository *Repository) ListRootCards(request CardPageRequest) (CardPage, error) {
	if strings.TrimSpace(request.KanbanID) == "" {
		return CardPage{}, ErrInvalidCardPage
	}
	limit := request.Limit
	if limit < 1 {
		limit = 30
	}
	if limit > 100 {
		limit = 100
	}
	qualification, parameters, err := cardQualification(request.Query, "c", "b")
	if err != nil {
		return CardPage{}, err
	}
	predicate := fmt.Sprintf(activeCardPredicate, "c", "c", "c", "c")
	query := `SELECT c.id, c.sort FROM cards c JOIN boards b ON b.id = c.board_id
		WHERE c.board_id = ? AND c.parent_id IS NULL AND ` + predicate + qualification
	arguments := []any{request.KanbanID}
	arguments = append(arguments, parameters...)
	if request.Cursor != nil {
		if request.Cursor.ID == "" {
			return CardPage{}, ErrInvalidCursor
		}
		query += ` AND (c.sort > ? OR (c.sort = ? AND c.id > ?))`
		arguments = append(arguments, request.Cursor.Sort, request.Cursor.Sort, request.Cursor.ID)
	}
	query += ` ORDER BY c.sort, c.id LIMIT ?`
	arguments = append(arguments, limit+1)
	rows, err := repository.db.Query(query, arguments...)
	if err != nil {
		return CardPage{}, fmt.Errorf("list root cards: %w", err)
	}
	type root struct {
		ID   string
		Sort float64
	}
	roots := []root{}
	for rows.Next() {
		var value root
		if err := rows.Scan(&value.ID, &value.Sort); err != nil {
			rows.Close()
			return CardPage{}, fmt.Errorf("list root cards: %w", err)
		}
		roots = append(roots, value)
	}
	if err := rows.Close(); err != nil {
		return CardPage{}, fmt.Errorf("list root cards: %w", err)
	}

	countQuery := `SELECT COUNT(*) FROM cards c JOIN boards b ON b.id = c.board_id
		WHERE c.board_id = ? AND c.parent_id IS NULL AND ` + predicate + qualification
	var rootCount int64
	if err := repository.db.QueryRow(countQuery, append([]any{request.KanbanID}, parameters...)...).Scan(&rootCount); err != nil {
		return CardPage{}, fmt.Errorf("count root cards: %w", err)
	}
	page := CardPage{KanbanID: request.KanbanID, Cards: []Card{}, RootCount: rootCount}
	hasMore := len(roots) > limit
	if hasMore {
		roots = roots[:limit]
	}
	if len(roots) == 0 {
		return page, nil
	}
	ids := make([]string, len(roots))
	for index, value := range roots {
		ids[index] = value.ID
	}
	cards, err := repository.loadCards(ids, request.Query)
	if err != nil {
		return CardPage{}, err
	}
	page.Cards = cards
	if hasMore {
		last := roots[len(roots)-1]
		page.NextCursor = &CardCursor{Sort: last.Sort, ID: last.ID}
	}
	return page, nil
}

func (repository *Repository) loadCards(ids []string, query *CardPageQuery) ([]Card, error) {
	placeholders := strings.TrimSuffix(strings.Repeat("?,", len(ids)), ",")
	rows, err := repository.db.Query(`SELECT `+cardColumns+` FROM cards WHERE id IN (`+placeholders+`) ORDER BY sort, id`, stringsToAny(ids)...)
	if err != nil {
		return nil, fmt.Errorf("load cards: %w", err)
	}
	cards := []Card{}
	for rows.Next() {
		card, err := scanCard(rows)
		if err != nil {
			rows.Close()
			return nil, err
		}
		cards = append(cards, card)
	}
	if err := rows.Close(); err != nil {
		return nil, fmt.Errorf("load cards: %w", err)
	}
	// Callers establish the stable cursor order before loading full rows. SQL's
	// IN query order is not authoritative (and was historically ascending), so
	// restore the requested order. This also lets parallel recurrence pages use
	// newest-first ordering without changing ordinary root-card pages.
	orderByID := make(map[string]int, len(ids))
	for index, id := range ids {
		orderByID[id] = index
	}
	slices.SortStableFunc(cards, func(left, right Card) int {
		return orderByID[left.ID] - orderByID[right.ID]
	})

	tags, err := repository.loadCardTags(ids)
	if err != nil {
		return nil, err
	}
	childCounts, err := repository.loadDirectChildCounts(ids, query)
	if err != nil {
		return nil, err
	}
	reminderCounts, err := repository.loadReminderCounts(ids)
	if err != nil {
		return nil, err
	}
	for index := range cards {
		cards[index].TagIDs = tags[cards[index].ID]
		if cards[index].TagIDs == nil {
			cards[index].TagIDs = []string{}
		}
		cards[index].DirectChildCount = childCounts[cards[index].ID]
		cards[index].ReminderCount = reminderCounts[cards[index].ID]
	}
	return cards, nil
}

func (repository *Repository) loadReminderCounts(ids []string) (map[string]int64, error) {
	result := map[string]int64{}
	var tableCount int
	if err := repository.db.QueryRow(`SELECT COUNT(*) FROM sqlite_master
		WHERE type='table' AND name='reminders'`).Scan(&tableCount); err != nil {
		return nil, fmt.Errorf("check card reminders: %w", err)
	}
	if tableCount == 0 {
		return result, nil
	}
	placeholders := strings.TrimSuffix(strings.Repeat("?,", len(ids)), ",")
	rows, err := repository.db.Query(`SELECT card_id,COUNT(*) FROM reminders
		WHERE card_id IN (`+placeholders+`) GROUP BY card_id`, stringsToAny(ids)...)
	if err != nil {
		return nil, fmt.Errorf("count card reminders: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var count int64
		if err := rows.Scan(&id, &count); err != nil {
			return nil, fmt.Errorf("count card reminders: %w", err)
		}
		result[id] = count
	}
	return result, rows.Err()
}

func (repository *Repository) loadCardTags(ids []string) (map[string][]string, error) {
	placeholders := strings.TrimSuffix(strings.Repeat("?,", len(ids)), ",")
	rows, err := repository.db.Query(`SELECT card_id, tag_id FROM card_tags WHERE card_id IN (`+placeholders+`) ORDER BY card_id, tag_id`, stringsToAny(ids)...)
	if err != nil {
		return nil, fmt.Errorf("load card tags: %w", err)
	}
	defer rows.Close()
	result := map[string][]string{}
	for rows.Next() {
		var cardID, tagID string
		if err := rows.Scan(&cardID, &tagID); err != nil {
			return nil, fmt.Errorf("load card tags: %w", err)
		}
		result[cardID] = append(result[cardID], tagID)
	}
	return result, rows.Err()
}

func (repository *Repository) loadDirectChildCounts(ids []string, query *CardPageQuery) (map[string]int64, error) {
	qualification, parameters, err := cardQualification(query, "child", "b")
	if err != nil {
		return nil, err
	}
	placeholders := strings.TrimSuffix(strings.Repeat("?,", len(ids)), ",")
	predicate := fmt.Sprintf(activeCardPredicate, "child", "child", "child", "child")
	arguments := stringsToAny(ids)
	arguments = append(arguments, parameters...)
	rows, err := repository.db.Query(`SELECT child.parent_id, COUNT(*) FROM cards child
		JOIN boards b ON b.id = child.board_id WHERE child.parent_id IN (`+placeholders+`)
		AND `+predicate+qualification+` GROUP BY child.parent_id`, arguments...)
	if err != nil {
		return nil, fmt.Errorf("count card children: %w", err)
	}
	defer rows.Close()
	result := map[string]int64{}
	for rows.Next() {
		var id string
		var count int64
		if err := rows.Scan(&id, &count); err != nil {
			return nil, fmt.Errorf("count card children: %w", err)
		}
		result[id] = count
	}
	return result, rows.Err()
}

func cardQualification(query *CardPageQuery, cardAlias, boardAlias string) (string, []any, error) {
	if query == nil {
		return "", nil, nil
	}
	if _, err := time.Parse(time.RFC3339, query.Now); err != nil {
		return "", nil, ErrInvalidCardPage
	}
	allowedStatuses := []string{"waiting", "staged", "in_progress", "done", "abandoned"}
	allowedTypes := []string{"task", "note", "directory", "recurrence_rule"}
	statuses := uniqueAllowed(query.Statuses, allowedStatuses)
	types := uniqueAllowed(query.CardTypes, allowedTypes)
	if len(statuses) == 0 || len(types) == 0 {
		return " AND 0", nil, nil
	}
	waiting := `(` + cardAlias + `.card_type='task' AND (` + cardAlias + `.available_at IS NOT NULL AND ` + cardAlias + `.available_at > ?
		OR EXISTS (WITH RECURSIVE parents(id,parent_id,status,available_at,path) AS (
			SELECT parent.id,parent.parent_id,parent.status,parent.available_at,','||` + cardAlias + `.id||','||parent.id||','
			FROM cards parent WHERE parent.id=` + cardAlias + `.parent_id AND parent.card_type IN ('task','recurrence_rule') UNION ALL
			SELECT parent.id,parent.parent_id,parent.status,parent.available_at,parents.path||parent.id||','
			FROM parents JOIN cards parent ON parent.id=parents.parent_id
			WHERE parent.card_type IN ('task','recurrence_rule') AND instr(parents.path,','||parent.id||',')=0)
			SELECT 1 FROM parents WHERE status IN ('staged','done','abandoned','deleted')
			OR (available_at IS NOT NULL AND available_at > ?) LIMIT 1)
		OR (` + cardAlias + `.parent_id IS NULL AND ` + boardAlias + `.execution_mode='serial' AND EXISTS (
			SELECT 1 FROM cards preceding WHERE preceding.board_id=` + cardAlias + `.board_id AND preceding.parent_id IS NULL
			AND preceding.card_type='task'
			AND preceding.deleted_at IS NULL AND preceding.lifecycle_status='normal' AND preceding.note_archived_at IS NULL
			AND preceding.status NOT IN ('staged','done','abandoned','deleted')
			AND (preceding.sort<` + cardAlias + `.sort OR (preceding.sort=` + cardAlias + `.sort AND preceding.created_at<` + cardAlias + `.created_at))))
		OR (` + cardAlias + `.parent_id IS NOT NULL AND EXISTS (SELECT 1 FROM cards parent WHERE parent.id=` + cardAlias + `.parent_id
			AND parent.card_type IN ('task','recurrence_rule') AND parent.child_mode='serial' AND EXISTS (SELECT 1 FROM cards preceding WHERE preceding.parent_id=` + cardAlias + `.parent_id
			AND preceding.card_type='task'
			AND preceding.deleted_at IS NULL AND preceding.lifecycle_status='normal' AND preceding.note_archived_at IS NULL
			AND preceding.status NOT IN ('staged','done','abandoned','deleted')
			AND (preceding.sort<` + cardAlias + `.sort OR (preceding.sort=` + cardAlias + `.sort AND preceding.created_at<` + cardAlias + `.created_at)))))
		OR EXISTS (SELECT 1 FROM card_dependencies dependency JOIN cards prerequisite ON prerequisite.id=dependency.prerequisite_card_id
			WHERE dependency.card_id=` + cardAlias + `.id AND prerequisite.card_type='task'
			AND prerequisite.lifecycle_status='normal' AND prerequisite.deleted_at IS NULL
			AND prerequisite.note_archived_at IS NULL AND prerequisite.status NOT IN ('done','deleted'))))`
	clauses := []string{}
	parameters := []any{}
	for _, status := range statuses {
		if status != "waiting" && status != "in_progress" {
			clauses = append(clauses, cardAlias+`.status='`+status+`'`)
		}
	}
	hasWaiting, hasProgress := slices.Contains(statuses, "waiting"), slices.Contains(statuses, "in_progress")
	if hasWaiting && hasProgress {
		clauses = append(clauses, cardAlias+`.status='in_progress'`)
	} else if hasWaiting {
		clauses = append(clauses, `(`+cardAlias+`.status='in_progress' AND `+waiting+`)`)
		parameters = append(parameters, query.Now, query.Now)
	} else if hasProgress {
		clauses = append(clauses, `(`+cardAlias+`.status='in_progress' AND NOT `+waiting+`)`)
		parameters = append(parameters, query.Now, query.Now)
	}
	typePlaceholders := strings.TrimSuffix(strings.Repeat("?,", len(types)), ",")
	return ` AND ` + cardAlias + `.card_type IN (` + typePlaceholders + `) AND (` + strings.Join(clauses, " OR ") + `)`, append(stringsToAny(types), parameters...), nil
}

func uniqueAllowed(values, allowed []string) []string {
	result := []string{}
	for _, value := range values {
		if slices.Contains(allowed, value) && !slices.Contains(result, value) {
			result = append(result, value)
		}
	}
	return result
}

func stringsToAny(values []string) []any {
	result := make([]any, len(values))
	for i, value := range values {
		result[i] = value
	}
	return result
}

type rowScanner interface{ Scan(dest ...any) error }

func scanCard(row rowScanner) (Card, error) {
	var card Card
	var parentID, generatedID, sourceNoteID, sourceNoteBlockID, noteArchivedAt, statusBefore, statusChanged, dueAt, triggerAt, availableAt, startedAt, pausedAt, repeatStart, cycleUnit sql.NullString
	var titleAuto, flagged, repeatEnabled, repeatPaused, repeatInstance, directory, autoAbandon, dueEnabled, sourceNoteMissing int64
	var weekdaysJSON, monthDaysJSON string
	var cycleInterval sql.NullInt64
	err := row.Scan(&card.ID, &card.BoardID, &parentID, &card.Title, &titleAuto, &card.Content, &card.ReferenceCount,
		&card.Kind, &card.CardType, &card.ContentMode, &card.ExecutionStatus, &card.LifecycleStatus, &generatedID, &sourceNoteID, &sourceNoteBlockID, &sourceNoteMissing, &noteArchivedAt,
		&card.Status, &statusBefore, &statusChanged, &flagged, &dueAt, &triggerAt, &availableAt, &startedAt, &repeatEnabled,
		&repeatPaused, &pausedAt, &repeatInstance, &directory, &card.RepeatInterval, &card.RepeatUnit, &repeatStart, &weekdaysJSON,
		&monthDaysJSON, &autoAbandon, &card.RepeatAutoAbandonAfter, &dueEnabled, &card.RepeatDueInterval, &card.RepeatDueUnit,
		&cycleInterval, &cycleUnit, &card.ChildMode, &card.Sort, &card.FocusMinutes, &card.PomodoroCount, &card.RecordVersion,
		&card.SyncRevision, &card.CreatedAt, &card.UpdatedAt)
	if err != nil {
		return Card{}, fmt.Errorf("load cards: %w", err)
	}
	card.ParentID = nullableString(parentID)
	card.GeneratedByRuleID = nullableString(generatedID)
	card.SourceNoteID = nullableString(sourceNoteID)
	card.SourceNoteBlockID = nullableString(sourceNoteBlockID)
	card.SourceNoteMissing = sourceNoteMissing != 0
	card.NoteArchivedAt = nullableString(noteArchivedAt)
	card.StatusBeforeDelete = nullableString(statusBefore)
	card.StatusChangedAt = nullableString(statusChanged)
	card.DueAt = nullableString(dueAt)
	card.TriggerAt = nullableString(triggerAt)
	card.AvailableAt = nullableString(availableAt)
	card.StartedAt = nullableString(startedAt)
	card.RepeatPausedAt = nullableString(pausedAt)
	card.RepeatStart = nullableString(repeatStart)
	card.RepeatCycleUnit = nullableString(cycleUnit)
	card.TitleAutoGenerated = titleAuto != 0
	card.Flagged = flagged != 0
	card.RepeatEnabled = repeatEnabled != 0
	card.RepeatPaused = card.RepeatEnabled && repeatPaused != 0
	if !card.RepeatPaused {
		card.RepeatPausedAt = nil
	}
	card.RepeatInstance = repeatInstance != 0
	card.IsDirectory = directory != 0 || card.RepeatEnabled
	card.RepeatAutoAbandonEnabled = autoAbandon != 0
	card.RepeatDueEnabled = dueEnabled != 0
	if cycleInterval.Valid && card.RepeatInstance {
		value := cycleInterval.Int64
		if value < 1 {
			value = 1
		}
		card.RepeatCycleInterval = &value
	} else {
		card.RepeatCycleUnit = nil
	}
	if card.RepeatCycleUnit != nil && !slices.Contains([]string{"minute", "hour", "day", "week", "month"}, *card.RepeatCycleUnit) {
		card.RepeatCycleUnit = nil
	}
	card.RepeatWeekdays = parseNumberArray(weekdaysJSON, 0, 6)
	card.RepeatMonthDays = parseNumberArray(monthDaysJSON, 1, 31)
	if card.Kind != "note" {
		card.Kind = "task"
		card.NoteArchivedAt = nil
	}
	if card.CardType != "note" && card.CardType != "directory" && card.CardType != "recurrence_rule" {
		card.CardType = "task"
	}
	if card.ContentMode != "note" {
		card.ContentMode = "standard"
	}
	if card.ExecutionStatus != "paused" && card.ExecutionStatus != "staged" && card.ExecutionStatus != "done" {
		card.ExecutionStatus = "in_progress"
	}
	if card.LifecycleStatus != "archived" && card.LifecycleStatus != "deleted" {
		card.LifecycleStatus = "normal"
	}
	if card.Status == "pending" {
		card.Status = "in_progress"
	}
	if card.StatusBeforeDelete != nil && !slices.Contains([]string{"staged", "done", "abandoned"}, *card.StatusBeforeDelete) {
		card.StatusBeforeDelete = nil
	}
	if card.Status == "deleted" && card.StatusBeforeDelete == nil {
		value := "in_progress"
		card.StatusBeforeDelete = &value
	}
	if card.Status == "deleted" && card.StatusChangedAt == nil {
		value := card.UpdatedAt
		card.StatusChangedAt = &value
	}
	if card.RepeatEnabled {
		card.DueAt = nil
		card.AvailableAt = nil
	}
	if card.TriggerAt == nil && card.RepeatInstance {
		card.TriggerAt = card.DueAt
	}
	if card.StartedAt == nil && card.Status == "in_progress" {
		value := card.CreatedAt
		card.StartedAt = &value
	}
	if card.ChildMode != "serial" {
		card.ChildMode = "parallel"
	}
	if card.RepeatAutoAbandonAfter < 1 {
		card.RepeatAutoAbandonAfter = 1
	}
	if card.RepeatDueInterval < 1 {
		card.RepeatDueInterval = 1
	}
	if !slices.Contains([]string{"second", "minute", "hour", "day", "week", "month"}, card.RepeatDueUnit) {
		card.RepeatDueUnit = "hour"
	}
	if card.RecordVersion < 1 {
		card.RecordVersion = 1
	}
	if card.SyncRevision < 0 {
		card.SyncRevision = 0
	}
	if card.ReferenceCount < 0 {
		card.ReferenceCount = 0
	}
	return card, nil
}

func parseNumberArray(value string, minimum, maximum int) []int {
	var raw []int
	if json.Unmarshal([]byte(value), &raw) != nil {
		return []int{}
	}
	result := []int{}
	for _, item := range raw {
		if item >= minimum && item <= maximum && !slices.Contains(result, item) {
			result = append(result, item)
		}
	}
	slices.Sort(result)
	return result
}
