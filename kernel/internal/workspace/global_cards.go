package workspace

import (
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"
)

var ErrInvalidGlobalCardQuery = errors.New("invalid global card query")

type GlobalCardCursor struct {
	Time string `json:"time"`
	ID   string `json:"id"`
}

type GlobalCardPage struct {
	Cards             []Card            `json:"cards"`
	Kanbans           []KanbanShell     `json:"boards"`
	Total             int64             `json:"total"`
	NextCursor        *GlobalCardCursor `json:"nextCursor"`
	StatusCounts      map[string]int64  `json:"statusCounts,omitempty"`
	CalendarDayCounts map[string]int64  `json:"calendarDayCounts,omitempty"`
}

type CalendarCardQuery struct {
	ProjectIDs  []string          `json:"projectIds"`
	Statuses    []string          `json:"statuses"`
	FlaggedOnly bool              `json:"flaggedOnly"`
	Now         string            `json:"now"`
	RangeStart  string            `json:"rangeStart"`
	RangeEnd    string            `json:"rangeEnd"`
	Cursor      *GlobalCardCursor `json:"cursor"`
	Limit       int               `json:"limit"`
}

type OverdueCardQuery struct {
	ProjectIDs   []string          `json:"projectIds"`
	Statuses     []string          `json:"statuses"`
	FlaggedOnly  bool              `json:"flaggedOnly"`
	MergeRepeats bool              `json:"mergeRepeats"`
	Now          string            `json:"now"`
	Cursor       *GlobalCardCursor `json:"cursor"`
	Limit        int               `json:"limit"`
}

type ScheduleCardQuery struct {
	ProjectIDs   []string          `json:"projectIds"`
	Statuses     []string          `json:"statuses"`
	FlaggedOnly  bool              `json:"flaggedOnly"`
	MergeRepeats bool              `json:"mergeRepeats"`
	Now          string            `json:"now"`
	AnchorDate   string            `json:"anchorDate,omitempty"`
	Cursor       *GlobalCardCursor `json:"cursor"`
	Limit        int               `json:"limit"`
}

type ImportantCardQuery struct {
	ProjectIDs   []string          `json:"projectIds"`
	Statuses     []string          `json:"statuses"`
	MergeRepeats bool              `json:"mergeRepeats"`
	Now          string            `json:"now"`
	Cursor       *GlobalCardCursor `json:"cursor"`
	Limit        int               `json:"limit"`
}

type NowCardQuery struct {
	ProjectIDs     []string `json:"projectIds"`
	Now            string   `json:"now"`
	FocusCardID    *string  `json:"focusCardId"`
	TodayCardIDs   []string `json:"todayCardIds"`
	SkippedCardIDs []string `json:"skippedCardIds"`
	Limit          int      `json:"limit"`
}

type NowCandidate struct {
	CardID            string   `json:"cardId"`
	Queue             string   `json:"queue"`
	Signals           []string `json:"signals"`
	UnblocksTaskCount int64    `json:"unblocksTaskCount"`
	RecentlyFocusedAt *string  `json:"recentlyFocusedAt"`
}

type NowCardPage struct {
	Cards         []Card            `json:"cards"`
	Kanbans       []KanbanShell     `json:"boards"`
	Candidates    []NowCandidate    `json:"candidates"`
	RecentNoteIDs []string          `json:"recentNoteIds"`
	Total         int64             `json:"total"`
	NextCursor    *GlobalCardCursor `json:"nextCursor"`
}

type TagCardQuery struct {
	TagIDs            []string          `json:"tagIds"`
	TagGroups         [][]string        `json:"tagGroups,omitempty"`
	ExcludedTagGroups [][]string        `json:"excludedTagGroups,omitempty"`
	ProjectIDs        []string          `json:"projectIds"`
	Statuses          []string          `json:"statuses"`
	MatchAll          bool              `json:"matchAll,omitempty"`
	Now               string            `json:"now"`
	Cursor            *GlobalCardCursor `json:"cursor"`
	Limit             int               `json:"limit"`
}

type ProjectStatusCardQuery struct {
	ProjectID           string            `json:"projectId"`
	Now                 string            `json:"now"`
	MergeWaitingRepeats bool              `json:"mergeWaitingRepeats"`
	Statuses            []string          `json:"statuses,omitempty"`
	CardTypes           []string          `json:"cardTypes,omitempty"`
	Cursor              *GlobalCardCursor `json:"cursor"`
	Limit               int               `json:"limit"`
}

func (repository *Repository) LoadCalendarCards(request CalendarCardQuery) (GlobalCardPage, error) {
	if !validTimestamp(request.Now) || !validTimestamp(request.RangeStart) || !validTimestamp(request.RangeEnd) || request.RangeStart > request.RangeEnd {
		return GlobalCardPage{}, ErrInvalidGlobalCardQuery
	}
	if request.Cursor != nil && (request.Cursor.ID == "" || request.Cursor.Time == "") {
		return GlobalCardPage{}, ErrInvalidCursor
	}
	projectIDs := uniqueNonEmpty(request.ProjectIDs, 1000)
	statuses := uniqueAllowed(request.Statuses, []string{"waiting", "staged", "in_progress", "done", "abandoned"})
	if len(statuses) == 0 {
		return GlobalCardPage{Cards: []Card{}, Kanbans: []KanbanShell{}}, nil
	}
	limit := request.Limit
	if limit < 1 {
		limit = 120
	}
	if limit > 240 {
		limit = 240
	}

	statusValues := []string{}
	for _, status := range statuses {
		value := status
		if status == "waiting" {
			value = "in_progress"
		}
		if !globalContainsString(statusValues, value) {
			statusValues = append(statusValues, value)
		}
	}
	projectValues, projectArgs := valuesCTE(projectIDs)
	statusValuesSQL, statusArgs := valuesCTE(statusValues)
	projectPredicate := ""
	if len(projectIDs) > 0 {
		projectPredicate = " AND b.project_id IN (SELECT id FROM selected_projects)"
	}
	flagPredicate := ""
	if request.FlaggedOnly {
		flagPredicate = " AND c.flagged=1"
	}
	visibleAncestry := globalVisibleAncestry("c")
	common := `c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL
		AND c.status<>'deleted'` + visibleAncestry + ` AND b.status='active'
		AND (b.project_id='' OR (p.archived_at IS NULL AND p.deleted_at IS NULL))` + projectPredicate + `
		AND c.status IN (SELECT id FROM selected_statuses)` + flagPredicate

	qualification, qualificationArgs, err := derivedStatusPredicate(statuses, request.Now, "c", "b")
	if err != nil {
		return GlobalCardPage{}, err
	}
	cursorPredicate := ""
	if request.Cursor != nil {
		cursorPredicate = " AND (qualified.updated_at<? OR (qualified.updated_at=? AND qualified.id>?))"
	}
	calendarBase := `WITH selected_projects(id) AS (` + projectValues + `), selected_statuses(id) AS (` + statusValuesSQL + `),
	matching AS (
		SELECT c.id,c.updated_at FROM cards c JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
		WHERE ` + common + ` AND c.card_type='task' AND c.is_directory=0 AND c.available_at>=? AND c.available_at<=?
		UNION
		SELECT c.id,c.updated_at FROM cards c JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
		WHERE ` + common + ` AND c.card_type='task' AND c.is_directory=0 AND c.due_at>=? AND c.due_at<=?
		UNION
		SELECT c.id,c.updated_at FROM cards c JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
		WHERE ` + common + ` AND c.card_type='task' AND c.is_directory=0 AND c.repeat_instance=1 AND c.trigger_at>=? AND c.trigger_at<=?
		UNION
		SELECT c.id,c.updated_at FROM cards c JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
		WHERE ` + common + ` AND c.card_type='recurrence_rule' AND c.repeat_enabled=1 AND c.repeat_paused=0
			AND c.repeat_start IS NOT NULL AND c.repeat_start<=?
	), qualified AS (
		SELECT matching.id,matching.updated_at,substr(CASE
			WHEN c.available_at IS NOT NULL AND c.due_at IS NOT NULL
				AND substr(c.available_at,1,10)<>substr(c.due_at,1,10) THEN c.due_at
			ELSE COALESCE(c.available_at,c.due_at,c.trigger_at) END,1,10) AS display_day
		FROM matching JOIN cards c ON c.id=matching.id JOIN boards b ON b.id=c.board_id
		WHERE ` + qualification + `
	)`
	query := calendarBase + ` SELECT qualified.id,qualified.updated_at,COUNT(*) OVER() FROM qualified WHERE 1=1` + cursorPredicate + `
	ORDER BY qualified.updated_at DESC,qualified.id LIMIT ?`
	baseArguments := append(projectArgs, statusArgs...)
	baseArguments = append(baseArguments, request.RangeStart, request.RangeEnd, request.RangeStart, request.RangeEnd,
		request.RangeStart, request.RangeEnd, request.RangeEnd)
	baseArguments = append(baseArguments, qualificationArgs...)
	arguments := append([]any{}, baseArguments...)
	if request.Cursor != nil {
		arguments = append(arguments, request.Cursor.Time, request.Cursor.Time, request.Cursor.ID)
	}
	arguments = append(arguments, limit+1)
	rows, err := repository.db.Query(query, arguments...)
	if err != nil {
		return GlobalCardPage{}, fmt.Errorf("load calendar cards: %w", err)
	}
	type candidate struct {
		id, updatedAt string
		total         int64
	}
	candidates := []candidate{}
	for rows.Next() {
		var item candidate
		if err := rows.Scan(&item.id, &item.updatedAt, &item.total); err != nil {
			rows.Close()
			return GlobalCardPage{}, fmt.Errorf("load calendar cards: %w", err)
		}
		candidates = append(candidates, item)
	}
	if err := rows.Close(); err != nil {
		return GlobalCardPage{}, fmt.Errorf("load calendar cards: %w", err)
	}
	page := GlobalCardPage{Cards: []Card{}, Kanbans: []KanbanShell{}}
	if request.Cursor == nil {
		page.CalendarDayCounts = map[string]int64{}
		countRows, countErr := repository.db.Query(calendarBase+`
			SELECT display_day,COUNT(*) FROM qualified WHERE display_day IS NOT NULL GROUP BY display_day`, baseArguments...)
		if countErr != nil {
			return GlobalCardPage{}, fmt.Errorf("count calendar cards by day: %w", countErr)
		}
		for countRows.Next() {
			var day string
			var count int64
			if scanErr := countRows.Scan(&day, &count); scanErr != nil {
				countRows.Close()
				return GlobalCardPage{}, fmt.Errorf("count calendar cards by day: %w", scanErr)
			}
			page.CalendarDayCounts[day] = count
		}
		if countErr = countRows.Close(); countErr != nil {
			return GlobalCardPage{}, fmt.Errorf("count calendar cards by day: %w", countErr)
		}
	}
	if len(candidates) == 0 {
		return page, nil
	}
	page.Total = candidates[0].total
	hasMore := len(candidates) > limit
	if hasMore {
		candidates = candidates[:limit]
	}
	ids := make([]string, len(candidates))
	for index, item := range candidates {
		ids[index] = item.id
	}
	cards, err := repository.loadCards(ids, nil)
	if err != nil {
		return GlobalCardPage{}, err
	}
	byID := map[string]Card{}
	for _, card := range cards {
		card.DirectChildCount = 0
		byID[card.ID] = card
	}
	boardIDs := []string{}
	for _, id := range ids {
		if card, ok := byID[id]; ok {
			page.Cards = append(page.Cards, card)
			if !globalContainsString(boardIDs, card.BoardID) {
				boardIDs = append(boardIDs, card.BoardID)
			}
		}
	}
	page.Kanbans, err = repository.loadKanbanShellsByIDs(boardIDs)
	if err != nil {
		return GlobalCardPage{}, err
	}
	if hasMore {
		last := candidates[len(candidates)-1]
		page.NextCursor = &GlobalCardCursor{Time: last.updatedAt, ID: last.id}
	}
	return page, nil
}

func (repository *Repository) LoadOverdueCards(request OverdueCardQuery) (GlobalCardPage, error) {
	if !validTimestamp(request.Now) || request.Cursor != nil && (request.Cursor.ID == "" || request.Cursor.Time == "") {
		return GlobalCardPage{}, ErrInvalidGlobalCardQuery
	}
	projects := uniqueNonEmpty(request.ProjectIDs, 1000)
	statuses := uniqueAllowed(request.Statuses, []string{"waiting", "staged", "in_progress", "done", "abandoned"})
	if len(statuses) == 0 {
		return emptyGlobalCardPage(), nil
	}
	limit := boundedGlobalLimit(request.Limit, 60, 120)
	projectPredicate := ""
	if len(projects) > 0 {
		projectPredicate = " AND b.project_id IN (" + sqlPlaceholders(len(projects)) + ")"
	}
	statusPredicate, statusArgs, err := derivedStatusPredicate(statuses, request.Now, "c", "b")
	if err != nil {
		return GlobalCardPage{}, err
	}
	repeatRank := "1"
	if request.MergeRepeats {
		repeatRank = `ROW_NUMBER() OVER (PARTITION BY CASE WHEN c.repeat_instance=1
			THEN COALESCE(c.generated_by_rule_id,c.parent_id,c.id) ELSE c.id END ORDER BY c.updated_at DESC,c.id)`
	}
	flag := ""
	if request.FlaggedOnly {
		flag = " AND c.flagged=1"
	}
	visible := globalVisibleAncestry("c")
	base := `WITH ranked AS (SELECT c.id,c.due_at,` + repeatRank + ` AS repeat_rank
		FROM cards c JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
		WHERE c.due_at IS NOT NULL AND c.due_at<? AND c.deleted_at IS NULL AND c.lifecycle_status='normal'
		AND c.note_archived_at IS NULL AND c.status<>'deleted' AND c.card_type='task' AND c.is_directory=0` + visible + `
		AND b.status='active' AND (b.project_id='' OR (p.archived_at IS NULL AND p.deleted_at IS NULL))` + projectPredicate + `
		AND (` + statusPredicate + `)` + flag + `), eligible AS (
		SELECT id,due_at FROM ranked WHERE repeat_rank=1)`
	args := []any{request.Now}
	args = append(args, stringsToAny(projects)...)
	args = append(args, statusArgs...)
	var total int64
	if request.Cursor == nil {
		if err := repository.db.QueryRow(base+` SELECT COUNT(*) FROM eligible`, args...).Scan(&total); err != nil {
			return GlobalCardPage{}, fmt.Errorf("count overdue cards: %w", err)
		}
	}
	cursor := ""
	if request.Cursor != nil {
		cursor = " AND (due_at>? OR (due_at=? AND id>?))"
		args = append(args, request.Cursor.Time, request.Cursor.Time, request.Cursor.ID)
	}
	args = append(args, limit+1)
	rows, err := repository.db.Query(base+` SELECT id,due_at FROM eligible WHERE 1=1`+cursor+` ORDER BY due_at,id LIMIT ?`, args...)
	if err != nil {
		return GlobalCardPage{}, fmt.Errorf("load overdue cards: %w", err)
	}
	candidates, err := scanGlobalCandidates(rows)
	if err != nil {
		return GlobalCardPage{}, err
	}
	return repository.buildGlobalCardPage(candidates, total, limit)
}

func (repository *Repository) LoadScheduleCards(request ScheduleCardQuery) (GlobalCardPage, error) {
	if !validTimestamp(request.Now) || request.Cursor != nil && (request.Cursor.ID == "" || request.Cursor.Time == "") {
		return GlobalCardPage{}, ErrInvalidGlobalCardQuery
	}
	anchor := request.AnchorDate
	if len(anchor) != 10 {
		anchor = request.Now[:10]
	}
	if _, err := time.Parse("2006-01-02", anchor); err != nil {
		return GlobalCardPage{}, ErrInvalidGlobalCardQuery
	}
	projects := uniqueNonEmpty(request.ProjectIDs, 1000)
	statuses := uniqueAllowed(request.Statuses, []string{"waiting", "staged", "in_progress", "done", "abandoned"})
	if len(statuses) == 0 {
		return emptyGlobalCardPage(), nil
	}
	limit := boundedGlobalLimit(request.Limit, 60, 120)
	projectPredicate := ""
	if len(projects) > 0 {
		projectPredicate = " AND b.project_id IN (" + sqlPlaceholders(len(projects)) + ")"
	}
	statusPredicate, statusArgs, err := derivedStatusPredicate(statuses, request.Now, "c", "b")
	if err != nil {
		return GlobalCardPage{}, err
	}
	effective := `CASE WHEN c.repeat_instance=1 THEN COALESCE(c.trigger_at,c.available_at,c.due_at) ELSE COALESCE(c.available_at,c.due_at) END`
	repeatRank := "1"
	if request.MergeRepeats {
		repeatRank = `ROW_NUMBER() OVER (PARTITION BY CASE WHEN c.repeat_instance=1
			THEN COALESCE(c.generated_by_rule_id,c.parent_id,c.id) ELSE c.id END ORDER BY c.updated_at DESC,c.id)`
	}
	flag := ""
	if request.FlaggedOnly {
		flag = " AND c.flagged=1"
	}
	todayStart := anchor + "T00:00"
	base := `WITH ranked AS (SELECT c.id,` + effective + ` AS effective_time,` + repeatRank + ` AS repeat_rank
		FROM cards c JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
		WHERE ` + effective + ` IS NOT NULL AND c.deleted_at IS NULL AND c.lifecycle_status='normal'
		AND c.note_archived_at IS NULL AND c.status<>'deleted' AND c.card_type='task' AND c.is_directory=0
		AND b.status='active' AND (b.project_id='' OR (p.archived_at IS NULL AND p.deleted_at IS NULL))` + globalVisibleAncestry("c") + projectPredicate + `
		AND (` + statusPredicate + `)` + flag + `), eligible AS (
		SELECT id,effective_time,CASE WHEN effective_time>=? THEN 0 ELSE 1 END AS schedule_bucket FROM ranked WHERE repeat_rank=1)`
	args := stringsToAny(projects)
	args = append(args, statusArgs...)
	args = append(args, todayStart)
	var total int64
	if request.Cursor == nil {
		if err := repository.db.QueryRow(base+` SELECT COUNT(*) FROM eligible`, args...).Scan(&total); err != nil {
			return GlobalCardPage{}, fmt.Errorf("count schedule cards: %w", err)
		}
	}
	cursor := ""
	if request.Cursor != nil {
		if request.Cursor.Time >= todayStart {
			cursor = ` AND (schedule_bucket=1 OR (schedule_bucket=0 AND (effective_time>? OR (effective_time=? AND id>?))))`
		} else {
			cursor = ` AND schedule_bucket=1 AND (effective_time<? OR (effective_time=? AND id>?))`
		}
		args = append(args, request.Cursor.Time, request.Cursor.Time, request.Cursor.ID)
	}
	args = append(args, limit+1)
	rows, err := repository.db.Query(base+` SELECT id,effective_time FROM eligible WHERE 1=1`+cursor+`
		ORDER BY schedule_bucket,CASE WHEN schedule_bucket=0 THEN effective_time END ASC,
		CASE WHEN schedule_bucket=1 THEN effective_time END DESC,id LIMIT ?`, args...)
	if err != nil {
		return GlobalCardPage{}, fmt.Errorf("load schedule cards: %w", err)
	}
	candidates, err := scanGlobalCandidates(rows)
	if err != nil {
		return GlobalCardPage{}, err
	}
	return repository.buildGlobalCardPage(candidates, total, limit)
}

func (repository *Repository) LoadImportantCards(request ImportantCardQuery) (GlobalCardPage, error) {
	if !validTimestamp(request.Now) || request.Cursor != nil && (request.Cursor.ID == "" || request.Cursor.Time == "") {
		return GlobalCardPage{}, ErrInvalidGlobalCardQuery
	}
	projects := uniqueNonEmpty(request.ProjectIDs, 1000)
	statuses := uniqueAllowed(request.Statuses, []string{"waiting", "staged", "in_progress", "done", "abandoned"})
	if len(statuses) == 0 {
		return emptyGlobalCardPage(), nil
	}
	limit := boundedGlobalLimit(request.Limit, 60, 120)
	projectPredicate := ""
	if len(projects) > 0 {
		projectPredicate = " AND b.project_id IN (" + sqlPlaceholders(len(projects)) + ")"
	}
	statusPredicate, statusArgs, err := derivedStatusPredicate(statuses, request.Now, "c", "b")
	if err != nil {
		return GlobalCardPage{}, err
	}
	rank := "1"
	if request.MergeRepeats {
		rank = `ROW_NUMBER() OVER (PARTITION BY CASE WHEN c.repeat_instance=1 THEN COALESCE(c.generated_by_rule_id,c.parent_id,c.id) ELSE c.id END ORDER BY c.updated_at DESC,c.id)`
	}
	base := `WITH ranked AS (SELECT c.id,c.updated_at,` + rank + ` AS repeat_rank FROM cards c JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
		WHERE c.flagged=1 AND c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL AND c.status<>'deleted'
		AND c.card_type IN ('task','note') AND b.status='active'` + globalVisibleAncestry("c") + `
		AND (b.project_id='' OR (p.archived_at IS NULL AND p.deleted_at IS NULL))` + projectPredicate + ` AND (` + statusPredicate + `)),
		eligible AS (SELECT id,updated_at FROM ranked WHERE repeat_rank=1)`
	args := stringsToAny(projects)
	args = append(args, statusArgs...)
	var total int64
	if request.Cursor == nil {
		if err := repository.db.QueryRow(base+` SELECT COUNT(*) FROM eligible`, args...).Scan(&total); err != nil {
			return GlobalCardPage{}, fmt.Errorf("count important cards: %w", err)
		}
	}
	cursor := ""
	if request.Cursor != nil {
		cursor = ` AND (updated_at<? OR (updated_at=? AND id>?))`
		args = append(args, request.Cursor.Time, request.Cursor.Time, request.Cursor.ID)
	}
	args = append(args, limit+1)
	rows, err := repository.db.Query(base+` SELECT id,updated_at FROM eligible WHERE 1=1`+cursor+` ORDER BY updated_at DESC,id LIMIT ?`, args...)
	if err != nil {
		return GlobalCardPage{}, fmt.Errorf("load important cards: %w", err)
	}
	candidates, err := scanGlobalCandidates(rows)
	if err != nil {
		return GlobalCardPage{}, err
	}
	return repository.buildGlobalCardPage(candidates, total, limit)
}

func (repository *Repository) LoadNowCards(request NowCardQuery) (NowCardPage, error) {
	page := NowCardPage{Cards: []Card{}, Kanbans: []KanbanShell{}, Candidates: []NowCandidate{}, RecentNoteIDs: []string{}}
	if !validTimestamp(request.Now) {
		return page, ErrInvalidGlobalCardQuery
	}
	projects := uniqueNonEmpty(request.ProjectIDs, 1000)
	todayIDs := uniqueNonEmpty(request.TodayCardIDs, 50)
	skippedIDs := uniqueNonEmpty(request.SkippedCardIDs, 1000)
	skipped := map[string]bool{}
	for _, id := range skippedIDs {
		skipped[id] = true
	}
	limit := boundedGlobalLimit(request.Limit, 24, 30)
	projectPredicate := ""
	if len(projects) > 0 {
		projectPredicate = " AND (b.project_id='' OR b.project_id IN (" + sqlPlaceholders(len(projects)) + "))"
	}
	type nowRow struct {
		id, status, updatedAt    string
		dueAt, recentlyFocusedAt *string
		flagged                  bool
	}
	args := stringsToAny(projects)
	args = append(args, request.Now, request.Now)
	rows, err := repository.db.Query(`SELECT c.id,c.status,c.updated_at,c.due_at,c.flagged,recent.recently_focused_at
		FROM cards c JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
		LEFT JOIN (SELECT target_id,MAX(completed_at) AS recently_focused_at FROM focus_records
			WHERE target_type='card' GROUP BY target_id) recent ON recent.target_id=c.id
		WHERE c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL
		AND c.status IN ('staged','in_progress') AND c.card_type='task' AND b.status='active'
		AND (b.project_id='' OR (p.archived_at IS NULL AND p.deleted_at IS NULL))`+projectPredicate+
		globalVisibleAncestry("c")+` AND NOT `+globalWaitingPredicate("c", "b"), args...)
	if err != nil {
		return page, fmt.Errorf("load now candidates: %w", err)
	}
	eligible := map[string]nowRow{}
	for rows.Next() {
		var row nowRow
		if err := rows.Scan(&row.id, &row.status, &row.updatedAt, &row.dueAt, &row.flagged, &row.recentlyFocusedAt); err != nil {
			rows.Close()
			return page, fmt.Errorf("load now candidates: %w", err)
		}
		eligible[row.id] = row
	}
	if err := rows.Close(); err != nil {
		return page, fmt.Errorf("load now candidates: %w", err)
	}

	now, _ := parseGlobalTime(request.Now)
	focusID := ""
	if request.FocusCardID != nil {
		focusID = *request.FocusCardID
	}
	type rankedNow struct {
		row   nowRow
		queue string
	}
	ranked := []rankedNow{}
	for _, row := range eligible {
		if skipped[row.id] {
			continue
		}
		urgent := false
		if row.dueAt != nil {
			if due, ok := parseGlobalTime(*row.dueAt); ok {
				urgent = due.Sub(now) <= 72*time.Hour
			}
		}
		idle := time.Duration(0)
		if updated, ok := parseGlobalTime(row.updatedAt); ok {
			idle = now.Sub(updated)
		}
		queue := ""
		switch {
		case row.id == focusID || row.recentlyFocusedAt != nil:
			queue = "focused_unfinished"
		case row.flagged && urgent:
			queue = "quadrant_1"
		case row.flagged:
			queue = "quadrant_2"
		case urgent:
			queue = "quadrant_3"
		case idle >= 7*24*time.Hour:
			queue = "backlog"
		}
		if queue != "" {
			ranked = append(ranked, rankedNow{row: row, queue: queue})
		}
	}
	page.Total = int64(len(ranked))
	queueOrder := map[string]int{"focused_unfinished": 0, "quadrant_1": 1, "quadrant_2": 2, "quadrant_3": 3, "backlog": 4}
	sort.SliceStable(ranked, func(i, j int) bool {
		if queueOrder[ranked[i].queue] != queueOrder[ranked[j].queue] {
			return queueOrder[ranked[i].queue] < queueOrder[ranked[j].queue]
		}
		if ranked[i].queue == "focused_unfinished" {
			return stringValue(ranked[i].row.recentlyFocusedAt) > stringValue(ranked[j].row.recentlyFocusedAt)
		}
		if ranked[i].queue == "quadrant_1" || ranked[i].queue == "quadrant_3" {
			return stringValue(ranked[i].row.dueAt) < stringValue(ranked[j].row.dueAt)
		}
		if ranked[i].queue == "backlog" {
			return ranked[i].row.updatedAt < ranked[j].row.updatedAt
		}
		return ranked[i].row.updatedAt > ranked[j].row.updatedAt
	})
	queueCounts := map[string]int{}
	selected := []rankedNow{}
	for _, item := range ranked {
		bucket := item.queue
		bucketLimit := 6
		if item.queue == "quadrant_1" {
			bucketLimit = 3
			bucket = "quadrant_1_due_soon"
			if item.row.dueAt != nil {
				if due, ok := parseGlobalTime(*item.row.dueAt); ok && due.Before(now) {
					bucket = "quadrant_1_long_overdue"
				}
			}
		}
		if queueCounts[bucket] >= bucketLimit || len(selected) >= limit {
			continue
		}
		queueCounts[bucket]++
		selected = append(selected, item)
	}

	recentArgs := stringsToAny(projects)
	recentRows, err := repository.db.Query(`SELECT c.id FROM cards c JOIN note_documents d ON d.note_id=c.id
		JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
		WHERE c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL
		AND c.status<>'deleted' AND c.card_type='note' AND b.status='active'
		AND (b.project_id='' OR (p.archived_at IS NULL AND p.deleted_at IS NULL))`+projectPredicate+
		globalVisibleAncestry("c")+` ORDER BY d.updated_at DESC,c.id LIMIT 5`, recentArgs...)
	if err != nil {
		return page, fmt.Errorf("load recent notes: %w", err)
	}
	for recentRows.Next() {
		var id string
		if err := recentRows.Scan(&id); err != nil {
			recentRows.Close()
			return page, err
		}
		page.RecentNoteIDs = append(page.RecentNoteIDs, id)
	}
	if err := recentRows.Close(); err != nil {
		return page, err
	}

	ids := []string{}
	for _, item := range selected {
		ids = append(ids, item.row.id)
	}
	for _, id := range todayIDs {
		if _, ok := eligible[id]; ok && !globalContainsString(ids, id) {
			ids = append(ids, id)
		}
	}
	for _, id := range page.RecentNoteIDs {
		if !globalContainsString(ids, id) {
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 {
		return page, nil
	}
	unblocks := map[string]int64{}
	unblockRows, err := repository.db.Query(`SELECT dependency.prerequisite_card_id,COUNT(*) FROM card_dependencies dependency
		JOIN cards dependent ON dependent.id=dependency.card_id WHERE dependency.prerequisite_card_id IN (`+sqlPlaceholders(len(ids))+`)
		AND dependent.status NOT IN ('done','deleted') AND dependent.lifecycle_status='normal' AND dependent.deleted_at IS NULL
		GROUP BY dependency.prerequisite_card_id`, stringsToAny(ids)...)
	if err != nil {
		return page, fmt.Errorf("load now dependency counts: %w", err)
	}
	for unblockRows.Next() {
		var id string
		var count int64
		if err := unblockRows.Scan(&id, &count); err != nil {
			unblockRows.Close()
			return page, err
		}
		unblocks[id] = count
	}
	if err := unblockRows.Close(); err != nil {
		return page, err
	}

	page.Cards, err = repository.loadCards(ids, nil)
	if err != nil {
		return page, err
	}
	boardIDs := []string{}
	for _, card := range page.Cards {
		if !globalContainsString(boardIDs, card.BoardID) {
			boardIDs = append(boardIDs, card.BoardID)
		}
	}
	page.Kanbans, err = repository.loadKanbanShellsByIDs(boardIDs)
	if err != nil {
		return page, err
	}
	cardByID := map[string]Card{}
	for _, card := range page.Cards {
		cardByID[card.ID] = card
	}
	for _, item := range selected {
		card, ok := cardByID[item.row.id]
		if !ok {
			continue
		}
		signals := []string{}
		if card.ID == focusID {
			signals = append(signals, "focused")
		}
		if card.DueAt != nil {
			if due, ok := parseGlobalTime(*card.DueAt); ok {
				remaining := due.Sub(now)
				if remaining < 0 {
					signals = append(signals, "overdue")
				} else if remaining <= 24*time.Hour {
					signals = append(signals, "due_24h")
				} else if remaining <= 72*time.Hour {
					signals = append(signals, "due_3d")
				}
			}
		}
		if card.Flagged {
			signals = append(signals, "flagged")
		}
		if item.row.recentlyFocusedAt != nil && card.ID != focusID {
			signals = append(signals, "recent_focus")
		}
		if card.Status == "in_progress" {
			signals = append(signals, "in_progress")
		}
		if unblocks[card.ID] > 0 {
			signals = append(signals, "unblocks_tasks")
		}
		if item.queue == "backlog" {
			signals = append(signals, "backlog")
		}
		if len(signals) == 0 {
			signals = append(signals, "ready")
		}
		page.Candidates = append(page.Candidates, NowCandidate{CardID: card.ID, Queue: item.queue, Signals: signals,
			UnblocksTaskCount: unblocks[card.ID], RecentlyFocusedAt: item.row.recentlyFocusedAt})
	}
	return page, nil
}

func parseGlobalTime(value string) (time.Time, bool) {
	formats := []string{time.RFC3339Nano, time.RFC3339, "2006-01-02T15:04", "2006-01-02T15:04:05"}
	for _, format := range formats {
		if parsed, err := time.Parse(format, value); err == nil {
			return parsed, true
		}
	}
	return time.Time{}, false
}

func stringValue(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func (repository *Repository) LoadTagCards(request TagCardQuery) (GlobalCardPage, error) {
	return repository.loadTagCards(request, false)
}
func (repository *Repository) CountTagCards(request TagCardQuery) (int64, error) {
	page, err := repository.loadTagCards(request, true)
	return page.Total, err
}
func (repository *Repository) loadTagCards(request TagCardQuery, countOnly bool) (GlobalCardPage, error) {
	if !validTimestamp(request.Now) || request.Cursor != nil && (request.Cursor.ID == "" || request.Cursor.Time == "") {
		return GlobalCardPage{}, ErrInvalidGlobalCardQuery
	}
	tags := uniqueNonEmpty(request.TagIDs, 1000)
	tagGroups := normalizeTagGroups(request.TagGroups, 32, 1000)
	excludedTagGroups := normalizeTagGroups(request.ExcludedTagGroups, 32, 1000)
	if request.MatchAll {
		for _, tag := range tags {
			tagGroups = append(tagGroups, []string{tag})
		}
		tags = nil
	}
	if len(tags) == 0 && len(tagGroups) == 0 && len(excludedTagGroups) == 0 {
		return emptyGlobalCardPage(), nil
	}
	projects := uniqueNonEmpty(request.ProjectIDs, 1000)
	statuses := uniqueAllowed(request.Statuses, []string{"waiting", "staged", "in_progress", "done", "abandoned"})
	if len(statuses) == 0 {
		return emptyGlobalCardPage(), nil
	}
	limit := boundedGlobalLimit(request.Limit, 60, 120)
	projectPredicate := ""
	if len(projects) > 0 {
		projectPredicate = " AND b.project_id IN (" + sqlPlaceholders(len(projects)) + ")"
	}
	statusPredicate, statusArgs, err := derivedStatusPredicate(statuses, request.Now, "c", "b")
	if err != nil {
		return GlobalCardPage{}, err
	}
	tagPredicate := ""
	tagArgs := []any{}
	if len(tags) > 0 {
		tagPredicate += ` AND EXISTS (SELECT 1 FROM card_tags selected_tag WHERE selected_tag.card_id=c.id AND selected_tag.tag_id IN (` + sqlPlaceholders(len(tags)) + `))`
		tagArgs = append(tagArgs, stringsToAny(tags)...)
	}
	for _, group := range tagGroups {
		tagPredicate += ` AND EXISTS (SELECT 1 FROM card_tags selected_group WHERE selected_group.card_id=c.id AND selected_group.tag_id IN (` + sqlPlaceholders(len(group)) + `))`
		tagArgs = append(tagArgs, stringsToAny(group)...)
	}
	for _, group := range excludedTagGroups {
		tagPredicate += ` AND NOT EXISTS (SELECT 1 FROM card_tags excluded_group WHERE excluded_group.card_id=c.id AND excluded_group.tag_id IN (` + sqlPlaceholders(len(group)) + `))`
		tagArgs = append(tagArgs, stringsToAny(group)...)
	}
	base := `WITH tagged AS (SELECT c.id,c.updated_at FROM cards c
		JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id WHERE 1=1
		AND c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL AND c.status<>'deleted'
		AND b.status='active' AND (b.project_id='' OR (p.archived_at IS NULL AND p.deleted_at IS NULL))` + tagPredicate + projectPredicate + `
		AND (` + statusPredicate + `)` + globalVisibleAncestry("c") + `)`
	args := tagArgs
	args = append(args, stringsToAny(projects)...)
	args = append(args, statusArgs...)
	if countOnly {
		var total int64
		if err := repository.db.QueryRow(base+` SELECT COUNT(*) FROM tagged`, args...).Scan(&total); err != nil {
			return GlobalCardPage{}, fmt.Errorf("count tag cards: %w", err)
		}
		page := emptyGlobalCardPage()
		page.Total = total
		return page, nil
	}
	cursor := ""
	if request.Cursor != nil {
		cursor = ` AND (updated_at<? OR (updated_at=? AND id>?))`
		args = append(args, request.Cursor.Time, request.Cursor.Time, request.Cursor.ID)
	}
	args = append(args, limit+1)
	rows, err := repository.db.Query(base+` SELECT id,updated_at FROM tagged WHERE 1=1`+cursor+` ORDER BY updated_at DESC,id LIMIT ?`, args...)
	if err != nil {
		return GlobalCardPage{}, fmt.Errorf("load tag cards: %w", err)
	}
	candidates, err := scanGlobalCandidates(rows)
	if err != nil {
		return GlobalCardPage{}, err
	}
	return repository.buildGlobalCardPage(candidates, 0, limit)
}

func (repository *Repository) LoadProjectStatusCards(request ProjectStatusCardQuery) (GlobalCardPage, error) {
	if request.ProjectID == "" || !validTimestamp(request.Now) || request.Cursor != nil && (request.Cursor.ID == "" || request.Cursor.Time == "") {
		return GlobalCardPage{}, ErrInvalidGlobalCardQuery
	}
	statuses := uniqueAllowed(request.Statuses, []string{"waiting", "staged", "in_progress", "done", "abandoned"})
	filterStatuses := len(request.Statuses) > 0
	if filterStatuses && len(statuses) == 0 {
		return emptyStatusPage(), nil
	}
	cardTypes := uniqueAllowed(request.CardTypes, []string{"task", "note", "directory", "recurrence_rule"})
	if len(request.CardTypes) == 0 {
		cardTypes = []string{"task"}
	}
	if len(cardTypes) == 0 {
		return emptyStatusPage(), nil
	}
	limit := boundedGlobalLimit(request.Limit, 120, 240)
	statusFilter := ""
	args := []any{request.ProjectID}
	args = append(args, stringsToAny(cardTypes)...)
	args = append(args, request.Now, request.Now)
	if filterStatuses {
		statusFilter = " WHERE display_status IN (" + sqlPlaceholders(len(statuses)) + ")"
		args = append(args, stringsToAny(statuses)...)
	}
	base := `WITH project_cards AS (SELECT c.* FROM cards c JOIN boards b ON b.id=c.board_id JOIN projects p ON p.id=b.project_id
		WHERE b.project_id=? AND b.status='active' AND p.archived_at IS NULL AND p.deleted_at IS NULL
		AND c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL AND c.status<>'deleted'
		AND c.card_type IN (` + sqlPlaceholders(len(cardTypes)) + `)` + globalVisibleAncestry("c") + `),
	eligible AS (SELECT card.*,CASE WHEN card.status='in_progress' AND ` + globalWaitingPredicate("card", "owner") + ` THEN 'waiting' ELSE card.status END AS display_status
		FROM project_cards card JOIN boards owner ON owner.id=card.board_id),
	status_qualified AS (SELECT * FROM eligible` + statusFilter + `),
	ranked AS (SELECT status_qualified.*,ROW_NUMBER() OVER (PARTITION BY CASE WHEN ?=1 AND display_status='waiting' AND repeat_instance=1
		THEN 'repeat:'||COALESCE(generated_by_rule_id,parent_id,id) ELSE 'card:'||id END ORDER BY updated_at DESC,id) AS repeat_rank
		FROM status_qualified),qualified AS (SELECT id,updated_at,display_status FROM ranked WHERE repeat_rank=1),
	counts AS (SELECT COUNT(*) FILTER (WHERE display_status='waiting') AS waiting_count,
		COUNT(*) FILTER (WHERE display_status='staged') AS staged_count,
		COUNT(*) FILTER (WHERE display_status='in_progress') AS in_progress_count,
		COUNT(*) FILTER (WHERE display_status='done') AS done_count,
		COUNT(*) FILTER (WHERE display_status='abandoned') AS abandoned_count FROM qualified)`
	args = append(args, request.MergeWaitingRepeats)
	cursor := ""
	if request.Cursor != nil {
		cursor = ` WHERE updated_at<? OR (updated_at=? AND id>?)`
		args = append(args, request.Cursor.Time, request.Cursor.Time, request.Cursor.ID)
	}
	args = append(args, limit+1)
	rows, err := repository.db.Query(base+` SELECT id,updated_at,
		(SELECT waiting_count FROM counts),(SELECT staged_count FROM counts),(SELECT in_progress_count FROM counts),
		(SELECT done_count FROM counts),(SELECT abandoned_count FROM counts) FROM qualified`+cursor+` ORDER BY updated_at DESC,id LIMIT ?`, args...)
	if err != nil {
		return GlobalCardPage{}, fmt.Errorf("load project status cards: %w", err)
	}
	type statusItem struct {
		id, time string
		counts   [5]int64
	}
	items := []statusItem{}
	for rows.Next() {
		var item statusItem
		if err := rows.Scan(&item.id, &item.time, &item.counts[0], &item.counts[1], &item.counts[2], &item.counts[3], &item.counts[4]); err != nil {
			rows.Close()
			return GlobalCardPage{}, err
		}
		items = append(items, item)
	}
	if err := rows.Close(); err != nil {
		return GlobalCardPage{}, err
	}
	page := emptyStatusPage()
	if len(items) == 0 {
		return page, nil
	}
	page.StatusCounts = map[string]int64{"waiting": items[0].counts[0], "staged": items[0].counts[1], "in_progress": items[0].counts[2], "done": items[0].counts[3], "abandoned": items[0].counts[4]}
	for _, count := range page.StatusCounts {
		page.Total += count
	}
	candidates := make([]globalCandidate, len(items))
	for index, item := range items {
		candidates[index] = globalCandidate{id: item.id, time: item.time}
	}
	built, err := repository.buildGlobalCardPage(candidates, page.Total, limit)
	if err != nil {
		return GlobalCardPage{}, err
	}
	built.StatusCounts = page.StatusCounts
	return built, nil
}

func emptyStatusPage() GlobalCardPage {
	page := emptyGlobalCardPage()
	page.StatusCounts = map[string]int64{"waiting": 0, "staged": 0, "in_progress": 0, "done": 0, "abandoned": 0}
	return page
}

func globalWaitingPredicate(cardAlias, boardAlias string) string {
	return `(` + cardAlias + `.card_type='task' AND (` + cardAlias + `.available_at IS NOT NULL AND ` + cardAlias + `.available_at>? OR EXISTS (WITH RECURSIVE parents(id,parent_id,status,available_at,path) AS (
		SELECT parent.id,parent.parent_id,parent.status,parent.available_at,','||` + cardAlias + `.id||','||parent.id||',' FROM cards parent WHERE parent.id=` + cardAlias + `.parent_id AND parent.card_type IN ('task','recurrence_rule')
		UNION ALL SELECT parent.id,parent.parent_id,parent.status,parent.available_at,parents.path||parent.id||',' FROM parents JOIN cards parent ON parent.id=parents.parent_id
		WHERE parent.card_type IN ('task','recurrence_rule') AND instr(parents.path,','||parent.id||',')=0) SELECT 1 FROM parents WHERE status IN ('staged','done','abandoned','deleted') OR (available_at IS NOT NULL AND available_at>?) LIMIT 1)
		OR (` + cardAlias + `.parent_id IS NULL AND ` + boardAlias + `.execution_mode='serial' AND EXISTS (SELECT 1 FROM cards preceding WHERE preceding.board_id=` + cardAlias + `.board_id
		AND preceding.parent_id IS NULL AND preceding.card_type='task' AND preceding.deleted_at IS NULL AND preceding.lifecycle_status='normal' AND preceding.note_archived_at IS NULL
		AND preceding.status NOT IN ('staged','done','abandoned','deleted') AND (preceding.sort<` + cardAlias + `.sort OR (preceding.sort=` + cardAlias + `.sort
		AND (preceding.created_at<` + cardAlias + `.created_at OR (preceding.created_at=` + cardAlias + `.created_at AND preceding.id<` + cardAlias + `.id))))))
		OR (` + cardAlias + `.parent_id IS NOT NULL AND EXISTS (SELECT 1 FROM cards parent WHERE parent.id=` + cardAlias + `.parent_id AND parent.card_type IN ('task','recurrence_rule') AND parent.child_mode='serial'
		AND EXISTS (SELECT 1 FROM cards preceding WHERE preceding.parent_id=` + cardAlias + `.parent_id AND preceding.card_type='task' AND preceding.deleted_at IS NULL AND preceding.lifecycle_status='normal'
		AND preceding.note_archived_at IS NULL AND preceding.status NOT IN ('staged','done','abandoned','deleted') AND (CASE WHEN parent.repeat_enabled=1 OR ` + cardAlias + `.repeat_instance=1 THEN
		COALESCE(preceding.due_at,'9999-12-31T23:59:59.999Z')<COALESCE(` + cardAlias + `.due_at,'9999-12-31T23:59:59.999Z') OR
		(COALESCE(preceding.due_at,'9999-12-31T23:59:59.999Z')=COALESCE(` + cardAlias + `.due_at,'9999-12-31T23:59:59.999Z') AND
		(preceding.sort<` + cardAlias + `.sort OR (preceding.sort=` + cardAlias + `.sort AND (preceding.created_at<` + cardAlias + `.created_at OR
		(preceding.created_at=` + cardAlias + `.created_at AND preceding.id<` + cardAlias + `.id))))) ELSE preceding.sort<` + cardAlias + `.sort OR
		(preceding.sort=` + cardAlias + `.sort AND (preceding.created_at<` + cardAlias + `.created_at OR (preceding.created_at=` + cardAlias + `.created_at AND preceding.id<` + cardAlias + `.id))) END))))
		OR EXISTS (SELECT 1 FROM card_dependencies dependency JOIN cards prerequisite ON prerequisite.id=dependency.prerequisite_card_id
		WHERE dependency.card_id=` + cardAlias + `.id AND prerequisite.card_type='task' AND prerequisite.lifecycle_status='normal'
		AND prerequisite.deleted_at IS NULL AND prerequisite.note_archived_at IS NULL AND prerequisite.status NOT IN ('done','deleted'))))`
}

type globalCandidate struct{ id, time string }

func scanGlobalCandidates(rows interface {
	Next() bool
	Scan(...any) error
	Close() error
	Err() error
}) ([]globalCandidate, error) {
	items := []globalCandidate{}
	for rows.Next() {
		var item globalCandidate
		if err := rows.Scan(&item.id, &item.time); err != nil {
			rows.Close()
			return nil, fmt.Errorf("load global cards: %w", err)
		}
		items = append(items, item)
	}
	if err := rows.Close(); err != nil {
		return nil, fmt.Errorf("load global cards: %w", err)
	}
	return items, nil
}

func (repository *Repository) buildGlobalCardPage(candidates []globalCandidate, total int64, limit int) (GlobalCardPage, error) {
	page := emptyGlobalCardPage()
	page.Total = total
	if len(candidates) == 0 {
		return page, nil
	}
	hasMore := len(candidates) > limit
	if hasMore {
		candidates = candidates[:limit]
	}
	ids := make([]string, len(candidates))
	for index := range candidates {
		ids[index] = candidates[index].id
	}
	cards, err := repository.loadCards(ids, nil)
	if err != nil {
		return GlobalCardPage{}, err
	}
	byID := map[string]Card{}
	for _, card := range cards {
		byID[card.ID] = card
	}
	boardIDs := []string{}
	for _, id := range ids {
		if card, ok := byID[id]; ok {
			page.Cards = append(page.Cards, card)
			if !globalContainsString(boardIDs, card.BoardID) {
				boardIDs = append(boardIDs, card.BoardID)
			}
		}
	}
	page.Kanbans, err = repository.loadKanbanShellsByIDs(boardIDs)
	if err != nil {
		return GlobalCardPage{}, err
	}
	if hasMore {
		last := candidates[len(candidates)-1]
		page.NextCursor = &GlobalCardCursor{Time: last.time, ID: last.id}
	}
	return page, nil
}

func emptyGlobalCardPage() GlobalCardPage {
	return GlobalCardPage{Cards: []Card{}, Kanbans: []KanbanShell{}}
}
func boundedGlobalLimit(value, fallback, maximum int) int {
	if value < 1 {
		return fallback
	}
	if value > maximum {
		return maximum
	}
	return value
}
func sqlPlaceholders(count int) string { return strings.TrimSuffix(strings.Repeat("?,", count), ",") }

func globalVisibleAncestry(alias string) string {
	return ` AND NOT EXISTS (WITH RECURSIVE parents(id,parent_id,status,lifecycle_status,note_archived_at,card_type,path) AS (
		SELECT parent.id,parent.parent_id,parent.status,parent.lifecycle_status,parent.note_archived_at,parent.card_type,','||` + alias + `.id||','||parent.id||','
		FROM cards parent WHERE parent.id=` + alias + `.parent_id UNION ALL
		SELECT parent.id,parent.parent_id,parent.status,parent.lifecycle_status,parent.note_archived_at,parent.card_type,parents.path||parent.id||','
		FROM parents JOIN cards parent ON parent.id=parents.parent_id WHERE instr(parents.path,','||parent.id||',')=0)
		SELECT 1 FROM parents WHERE status='deleted' OR (status='done' AND card_type IN ('task','recurrence_rule')) OR lifecycle_status<>'normal' OR note_archived_at IS NOT NULL LIMIT 1)`
}

func derivedStatusPredicate(statuses []string, now, cardAlias, boardAlias string) (string, []any, error) {
	qualification, parameters, err := cardQualification(&CardPageQuery{Statuses: statuses,
		CardTypes: []string{"task", "recurrence_rule"}, Now: now}, cardAlias, boardAlias)
	if err != nil {
		return "", nil, ErrInvalidGlobalCardQuery
	}
	prefix := " AND " + cardAlias + ".card_type IN (?,?) AND "
	if !strings.HasPrefix(qualification, prefix) {
		return "", nil, ErrInvalidGlobalCardQuery
	}
	return strings.TrimPrefix(qualification, prefix), parameters[2:], nil
}

func (repository *Repository) loadKanbanShellsByIDs(ids []string) ([]KanbanShell, error) {
	result := []KanbanShell{}
	for _, id := range ids {
		kanban, err := readKanbanDB(repository.db, id)
		if err != nil {
			return nil, err
		}
		result = append(result, kanban)
	}
	return result, nil
}

func valuesCTE(values []string) (string, []any) {
	if len(values) == 0 {
		return "SELECT NULL WHERE 0", nil
	}
	return "VALUES " + strings.TrimSuffix(strings.Repeat("(?),", len(values)), ","), stringsToAny(values)
}

func uniqueNonEmpty(values []string, limit int) []string {
	result := []string{}
	for _, value := range values {
		if value != "" && !globalContainsString(result, value) {
			result = append(result, value)
			if len(result) == limit {
				break
			}
		}
	}
	return result
}

func normalizeTagGroups(groups [][]string, groupLimit, tagLimit int) [][]string {
	result := [][]string{}
	for _, group := range groups {
		normalized := uniqueNonEmpty(group, tagLimit)
		if len(normalized) == 0 {
			continue
		}
		result = append(result, normalized)
		if len(result) == groupLimit {
			break
		}
	}
	return result
}

func globalContainsString(values []string, target string) bool {
	for _, value := range values {
		if value == target {
			return true
		}
	}
	return false
}

func validTimestamp(value string) bool {
	if value == "" {
		return false
	}
	_, err := time.Parse(time.RFC3339, value)
	if err == nil {
		return true
	}
	_, err = time.Parse("2006-01-02T15:04", value)
	return err == nil
}
