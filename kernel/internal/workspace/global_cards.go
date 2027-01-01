package workspace

import (
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sort"
	"strings"
	"time"
)

var ErrInvalidGlobalCardQuery = errors.New("invalid global card query")

type GlobalCardCursor struct {
	Time string `json:"time"`
	ID   string `json:"id"`
}

type TagSetCount struct {
	TagIDs []string `json:"tagIds"`
	Count  int64    `json:"count"`
}

type GlobalCardPage struct {
	TagSetCounts        []TagSetCount     `json:"tagSetCounts,omitempty"`
	Cards               []Card            `json:"cards"`
	Kanbans             []KanbanShell     `json:"boards"`
	Total               int64             `json:"total"`
	NextCursor          *GlobalCardCursor `json:"nextCursor"`
	StatusCounts        map[string]int64  `json:"statusCounts,omitempty"`
	CalendarTriggerRuns map[string]string `json:"calendarTriggerRuns,omitempty"`
	CalendarSlotCounts  map[string]int64  `json:"calendarSlotCounts,omitempty"`
	CalendarDayCounts   map[string]int64  `json:"calendarDayCounts,omitempty"`
}

//go:embed calendar_slots.sql
var calendarSlotsSQL string

type CalendarCardQuery struct {
	BacklogSearch  string            `json:"backlogSearch,omitempty"`
	SlotMode       string            `json:"slotMode,omitempty"`
	SlotLimit      int               `json:"slotLimit,omitempty"`
	DetailSlot     string            `json:"detailSlot,omitempty"`
	ExcludeRepeats bool              `json:"excludeRepeats,omitempty"`
	Unscheduled    bool              `json:"unscheduled,omitempty"`
	ProjectIDs     []string          `json:"projectIds"`
	Statuses       []string          `json:"statuses"`
	FlaggedOnly    bool              `json:"flaggedOnly"`
	Now            string            `json:"now"`
	RangeStart     string            `json:"rangeStart"`
	RangeEnd       string            `json:"rangeEnd"`
	Cursor         *GlobalCardCursor `json:"cursor"`
	Limit          int               `json:"limit"`
}

type OverdueCardQuery struct {
	DueFrom      string            `json:"dueFrom,omitempty"`
	DueThrough   string            `json:"dueThrough,omitempty"`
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
	SmartVisible       *bool      `json:"smartVisible,omitempty"`
	Rotate             bool       `json:"rotate,omitempty"`
	BatchAction        *NowAction `json:"batchAction,omitempty"`
	ProjectIDs         []string   `json:"projectIds"`
	Now                string     `json:"now"`
	ActiveFocusCardIDs []string   `json:"activeFocusCardIds"`
	FocusCardID        *string    `json:"focusCardId"`
	TodayCardIDs       []string   `json:"todayCardIds"`
	SkippedCardIDs     []string   `json:"skippedCardIds"`
	Limit              int        `json:"limit"`
}

func (q NowCardQuery) activeFocus() map[string]bool {
	ids := q.ActiveFocusCardIDs
	if ids == nil && q.FocusCardID != nil {
		ids = []string{*q.FocusCardID}
	}
	active := make(map[string]bool, len(ids))
	for _, id := range ids {
		if id != "" {
			active[id] = true
		}
	}
	return active
}

type NowCandidate struct {
	CardID            string   `json:"cardId"`
	Queue             string   `json:"queue"`
	Signals           []string `json:"signals"`
	UnblocksTaskCount int64    `json:"unblocksTaskCount"`
	RecentlyFocusedAt *string  `json:"recentlyFocusedAt"`
}

type NowCardPage struct {
	SmartIDs      []string          `json:"smartIds"`
	HasBatchSkips bool              `json:"hasBatchSkips"`
	Cards         []Card            `json:"cards"`
	Kanbans       []KanbanShell     `json:"boards"`
	Candidates    []NowCandidate    `json:"candidates"`
	RecentNoteIDs []string          `json:"recentNoteIds"`
	Total         int64             `json:"total"`
	NextCursor    *GlobalCardCursor `json:"nextCursor"`
}

type TagCardQuery struct {
	IncludeTagSetCounts bool              `json:"includeTagSetCounts,omitempty"`
	TagIDs              []string          `json:"tagIds"`
	TagGroups           [][]string        `json:"tagGroups,omitempty"`
	TaggedOnly          bool              `json:"taggedOnly,omitempty"`
	Untagged            bool              `json:"untagged,omitempty"`
	ExcludedTagGroups   [][]string        `json:"excludedTagGroups,omitempty"`
	ProjectIDs          []string          `json:"projectIds"`
	Statuses            []string          `json:"statuses"`
	MatchAll            bool              `json:"matchAll,omitempty"`
	Now                 string            `json:"now"`
	Cursor              *GlobalCardCursor `json:"cursor"`
	Limit               int               `json:"limit"`
}

type ProjectStatusCardQuery struct {
	IncludeTagSetCounts bool              `json:"includeTagSetCounts,omitempty"`
	ProjectID           string            `json:"projectId"`
	Now                 string            `json:"now"`
	MergeWaitingRepeats bool              `json:"mergeWaitingRepeats"`
	Statuses            []string          `json:"statuses,omitempty"`
	CardTypes           []string          `json:"cardTypes,omitempty"`
	Cursor              *GlobalCardCursor `json:"cursor"`
	Limit               int               `json:"limit"`
}

// Floating timestamps are wall times on this device. An explicit offset already
// identifies an instant. Keep the raw index bounds before the exact comparison.
func scheduleInstant(column string) string {
	return "julianday(" + column + ", CASE WHEN substr(" + column + ",12) GLOB '*[Zz+-]*' THEN '+0 seconds' ELSE 'utc' END)"
}

// Avoid fetching every recurrence instance in a dense month just to reject
// it. SQLite can use these partial indexes only for the hide-repeats query.
const calendarOrdinaryIndexes = `
CREATE INDEX IF NOT EXISTS local_calendar_start ON workspace_items(available_at,id)
 WHERE repeat_instance=0 AND repeat_enabled=0 AND card_type='task' AND lifecycle_status='normal' AND available_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS local_calendar_due ON workspace_items(due_at,id)
 WHERE repeat_instance=0 AND repeat_enabled=0 AND card_type='task' AND lifecycle_status='normal' AND due_at IS NOT NULL;`

// SQLite's localtime hook can reopen the zone file for every occurrence.
// Use a constant modifier only inside a single verified zone interval.
// A start, deadline or trigger can lie far outside the visible window.
func calendarModifier(start, end time.Time) func(string, string) string {
	fallback := func(_ string, mode string) string { return "'" + mode + "'" }
	loc := time.Local
	if tz := os.Getenv("TZ"); tz != "" {
		explicit, err := time.LoadLocation(tz)
		if err != nil || tz == "Local" {
			return fallback
		}
		loc = explicit
	}
	low, high := start.UTC().AddDate(0, 0, -1), end.UTC().AddDate(0, 0, 2)
	guard := low.AddDate(0, 0, -3).In(loc)
	_, until := guard.ZoneBounds()
	if !until.IsZero() && !until.After(high.AddDate(0, 0, 3)) || low.Year() < 1971 || high.Year() > 2036 {
		return fallback
	}
	_, offset := guard.Zone()
	return func(col, mode string) string {
		seconds := offset
		if mode == "utc" {
			seconds = -seconds
		}
		return fmt.Sprintf("CASE WHEN %s>='%s' AND %s<'%s' THEN '%+d seconds' ELSE '%s' END", col, low.Format(time.DateOnly), col, high.Format(time.DateOnly), seconds, mode)
	}
}

func calendarWindow(column string) string {
	return column + ">=? AND " + column + "<? AND " + scheduleInstant(column) + " BETWEEN julianday(?) AND julianday(?)"
}

func (repository *Repository) LoadCalendarCards(request CalendarCardQuery) (GlobalCardPage, error) {
	start, startOK := parseGlobalTime(request.RangeStart)
	end, endOK := parseGlobalTime(request.RangeEnd)
	if !validTimestamp(request.Now) || !startOK || !endOK || start.After(end) {
		return GlobalCardPage{}, ErrInvalidGlobalCardQuery
	}
	if request.Cursor != nil && (request.Cursor.ID == "" || request.Cursor.Time == "") {
		return GlobalCardPage{}, ErrInvalidCursor
	}
	projectIDs := uniqueNonEmpty(request.ProjectIDs, 1000)
	for i, id := range projectIDs {
		if id == "__yishankanban_inbox__" {
			projectIDs[i] = ""
		}
	}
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
	visibleAncestry := " AND (c.parent_id IS NULL OR (" + strings.TrimPrefix(globalVisibleAncestry("c"), " AND ") + "))"
	common := `c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL
		AND c.status<>'deleted'` + visibleAncestry + ` AND b.status='active'
		AND (b.project_id='' OR (p.archived_at IS NULL AND p.deleted_at IS NULL))` + projectPredicate + `
		AND c.status IN (SELECT id FROM selected_statuses)` + flagPredicate

	// Apply the calendar display filter before ancestry, ranking and pagination.
	if request.ExcludeRepeats && !request.Unscheduled {
		common = "c.repeat_instance=0 AND c.repeat_enabled=0 AND " + common
	}
	qualification, qualificationArgs, err := repository.derivedStatusPredicate(statuses, request.Now, "c", "b")
	if err != nil {
		return GlobalCardPage{}, err
	}
	// Seek before the expensive ancestry checks and the UNION. A cursor is
	// part of the query, not a reason to scan and sort previously returned rows.
	baseArguments := append(projectArgs, statusArgs...)
	calendarBase := `WITH selected_projects(id) AS (` + projectValues + `), selected_statuses(id) AS (` + statusValuesSQL + `),`
	slots := !request.Unscheduled && (request.SlotMode == "month" || request.SlotMode == "time")
	if request.Cursor != nil && !slots {
		calendarBase += `boundary(stamp,id) AS (VALUES (?,?)),`
		baseArguments = append(baseArguments, request.Cursor.Time, request.Cursor.ID)
		common = `(c.updated_at < (SELECT stamp FROM boundary) OR
     (c.updated_at = (SELECT stamp FROM boundary) AND c.id > (SELECT id FROM boundary))) AND ` + common
	}
	// The range scan only needs indexed metadata. Keep the table unqualified
	// so privacy-scoped snapshots still resolve their temporary visibility views.
	var metadataTable string
	var compact bool
	if err := repository.db.QueryRow(`SELECT name, EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ys_slots') FROM sqlite_schema WHERE type='table' AND name IN ('workspace_items','cards') ORDER BY name DESC LIMIT 1`).Scan(&metadataTable, &compact); err != nil {
		return GlobalCardPage{}, err
	}
	// Compact instances are generated tasks only. They cannot qualify for
	// hidden-repeat or unscheduled queries. Keep those reads on indexed metadata.
	metadataTable, lookupErr := itemMetadataTable(repository.db)
	if lookupErr != nil {
		return GlobalCardPage{}, lookupErr
	}
	indexTable, detailTable := metadataTable, metadataTable
	if compact && !request.ExcludeRepeats && !request.Unscheduled {
		var inherited bool
		if err := repository.db.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ys_instance')").Scan(&inherited); err != nil {
			return GlobalCardPage{}, err
		}
		calendarBase += "scan_days(low,high) AS (VALUES (?,?)),"
		baseArguments = append(baseArguments, start.UTC().AddDate(0, 0, -1).Format(time.DateOnly), end.UTC().AddDate(0, 0, 2).Format("20060102"))
		indexTable = planningProjectionFromRuns(inherited, calendarRuns, metadataTable)
		detailTable = planningProjectionFromRuns(inherited, "", metadataTable)
	}
	// Unmaterialized slots are active leaves. Ancestors live in the metadata
	// table, including any edited, completed or deleted occurrence.
	if compact {
		indexedAncestry := strings.ReplaceAll(visibleAncestry, "cards parent", metadataTable+" parent")
		common = strings.Replace(common, visibleAncestry, indexedAncestry, 1)
		visibleAncestry = indexedAncestry
	}
	// A slot is owned by its due day when present. Seek exactly one
	// endpoint per task and reuse ancestry checks for dense recurrence trees.
	startFilter := " AND c.due_at IS NULL AND (c.repeat_instance=0 OR c.trigger_at IS NULL)"
	triggerFilter := " AND c.due_at IS NULL"
	// Whole-day previews check local dates in calendar_slots.sql. Only offset
	// timestamps need conversion there; avoid converting every floating value twice.
	wholeDays := slots && start.Local().Format("15:04:05.000") == "00:00:00.000" && end.Local().Format("15:04:05.000") == "23:59:59.999"
	modifier := calendarModifier(start, end)
	window := func(col string) string { return strings.Replace(calendarWindow(col), "'utc'", modifier(col, "utc"), 1) }
	union := "UNION"
	if wholeDays {
		window = func(column string) string { return column + ">=? AND " + column + "<?" }
		union = "UNION ALL"
	}
	if !request.Unscheduled && !request.ExcludeRepeats && end.Sub(start) > 48*time.Hour {
		calendarBase += "hidden_parents AS MATERIALIZED (" + hiddenFamilies(indexTable, metadataTable) + "),"
		families := " AND (c.parent_id IS NULL OR c.parent_id NOT IN (SELECT parent_id FROM hidden_parents))"
		common = strings.Replace(common, visibleAncestry, families, 1)
	}
	withDays := !slots && request.Cursor == nil && !request.Unscheduled
	projection, extraColumns := "c.id,c.updated_at", ""
	if withDays {
		projection += ",COALESCE(c.due_at,CASE WHEN c.repeat_instance=1 THEN c.trigger_at END,c.available_at) AS display_at"
		extraColumns = ",matching.display_at"
	} else if slots && len(qualificationArgs) == 0 {
		// Carry the slot inputs through the range scan. Avoid a second
		// lookup of every matching item for dense month previews.
		extraColumns = ",card_type,repeat_instance,due_at,generated_by_rule_id,parent_id,trigger_at,available_at,status,flagged"
		projection += strings.ReplaceAll(extraColumns, ",", ",c.")
	}
	// Keep selective range scans ahead of board lookups on compound item views.
	calendarBase += `matching AS (`
	if request.Unscheduled {
		calendarBase += `SELECT ` + projection + ` FROM ` + indexTable + ` c CROSS JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
 WHERE ` + common + ` AND c.card_type='task' AND c.status<>'done' AND c.repeat_instance=0 AND c.is_directory=0
 AND c.available_at IS NULL AND c.due_at IS NULL AND c.trigger_at IS NULL`
		if term := strings.TrimSpace(request.BacklogSearch); term != "" {
			calendarBase += ` AND EXISTS (SELECT 1 FROM cards text_card WHERE text_card.id=c.id
                AND (instr(lower(text_card.title),lower(?))>0 OR instr(lower(text_card.content),lower(?))>0))`
			baseArguments = append(baseArguments, term, term)
		}
	} else {
		calendarBase += `
		SELECT ` + projection + ` FROM ` + indexTable + ` c CROSS JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
		WHERE ` + common + ` AND c.card_type='task' AND c.is_directory=0 AND ` + window("c.available_at") + startFilter + `
		` + union + `
		SELECT ` + projection + ` FROM ` + indexTable + ` c CROSS JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
		WHERE ` + common + ` AND c.card_type='task' AND c.is_directory=0 AND ` + window("c.due_at")
		if !request.ExcludeRepeats {
			calendarBase += `
		` + union + `
		SELECT ` + projection + ` FROM ` + indexTable + ` c CROSS JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
		WHERE ` + common + ` AND c.card_type='task' AND c.is_directory=0 AND c.repeat_instance=1 AND ` + window("c.trigger_at") + triggerFilter + `
		UNION ALL
		SELECT ` + projection + ` FROM ` + metadataTable + ` c CROSS JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
		WHERE ` + common + ` AND c.card_type='recurrence_rule' AND c.repeat_enabled=1 AND c.repeat_paused=0
			AND c.repeat_start IS NOT NULL AND c.repeat_start<? AND ` + scheduleInstant("c.repeat_start") + `<=julianday(?)
	`
		}
	}
	// The status IN predicate already covers both waiting and in-progress
	// when selected together. Only a split selection needs execution facts.
	calendarBase += `), qualified AS (`
	if len(qualificationArgs) == 0 {
		calendarBase += `SELECT id,updated_at` + extraColumns + ` FROM matching)`
	} else {
		calendarBase += `SELECT matching.id,matching.updated_at` + extraColumns + ` FROM matching
      JOIN ` + detailTable + ` c ON c.id=matching.id JOIN boards b ON b.id=c.board_id
      WHERE ` + qualification + `)`
	}
	query := calendarBase + ` SELECT qualified.id,qualified.updated_at,COUNT(*) OVER() FROM qualified
 ORDER BY qualified.updated_at DESC,qualified.id LIMIT ?`
	if withDays {
		// Count and page the same snapshot without repeating the range scans.
		query = calendarBase + `, counted AS MATERIALIZED (
        SELECT id,updated_at,date(` + strings.Replace(scheduleInstant("display_at"), "'utc'", modifier("display_at", "utc"), 1) + `,` + modifier("display_at", "localtime") + `) day FROM qualified),
        first_page AS (SELECT id,updated_at FROM counted ORDER BY updated_at DESC,id LIMIT ?)
        SELECT id,updated_at,(SELECT COUNT(*) FROM counted),
          CASE WHEN row_number() OVER (ORDER BY updated_at DESC,id)=1 THEN
          (SELECT json_group_object(day,n) FROM (SELECT day,count(*) n FROM counted WHERE day IS NOT NULL GROUP BY day)) END
        FROM first_page ORDER BY updated_at DESC,id`
	}
	// A stored offset may put the textual date one day either side of UTC.
	if !request.Unscheduled {
		low := start.UTC().AddDate(0, 0, -1).Format(time.DateOnly)
		high := end.UTC().AddDate(0, 0, 2).Format(time.DateOnly)
		bounds := []any{low, high}
		if !wholeDays {
			bounds = append(bounds, start.UTC().Format(time.RFC3339Nano), end.UTC().Format(time.RFC3339Nano))
		}
		baseArguments = append(baseArguments, bounds...)
		baseArguments = append(baseArguments, bounds...)
		if !request.ExcludeRepeats {
			baseArguments = append(baseArguments, bounds...)
			baseArguments = append(baseArguments, high, end.UTC().Format(time.RFC3339Nano))
		}
	}
	baseArguments = append(baseArguments, qualificationArgs...)
	arguments := append([]any{}, baseArguments...)
	if slots {
		slotsSQL := strings.NewReplacer("/*start*/'localtime'", modifier("starts", "localtime"), "/*due*/'localtime'", modifier("due_at", "localtime"), "/*trigger*/'utc'", modifier("trigger_at", "utc")).Replace(calendarSlotsSQL)
		if len(qualificationArgs) == 0 {
			slotsSQL = strings.Replace(slotsSQL, "__ITEMS__ c WHERE c.id IN (SELECT id FROM qualified)", "qualified c", 1)
		} else {
			slotsSQL = strings.ReplaceAll(slotsSQL, "__ITEMS__", detailTable)
		}
		query = calendarBase + slotsSQL
		arguments = append(arguments, request.SlotMode, max(1, request.SlotLimit), request.DetailSlot,
			start.UTC().Format(time.RFC3339Nano), end.UTC().Format(time.RFC3339Nano))
		if request.Cursor != nil {
			query += " AND (updated_at<? OR (updated_at=? AND id>?))"
			arguments = append(arguments, request.Cursor.Time, request.Cursor.Time, request.Cursor.ID)
		}
		query += " ORDER BY updated_at DESC,id LIMIT ?"
	}
	// A time grid ranks the entire week before applying its page cursor.
	// Keep one bounded prefix of ranked IDs across page sizes. The key still
	// includes the snapshot revisions, privacy scope, range and lane capacity.
	grid := slots && request.SlotMode == "time" && request.DetailSlot == ""
	cacheQuery := request
	if grid {
		cacheQuery.Cursor = nil
		cacheQuery.Limit = 0
	}
	key, cacheable := repository.calendarKey(cacheQuery, len(qualificationArgs) > 0)
	persist := cacheable && request.Cursor == nil && request.SlotMode == "month" && !request.ExcludeRepeats && request.DetailSlot == "" && repository.stats.disk != nil
	var windowResult calendarWindowResult
	var hit bool
	if cacheable {
		windowResult, hit = repository.stats.calendar.load(key)
		if !hit && persist {
			windowResult, hit = repository.stats.disk.readCalendar(key)
			if hit {
				repository.stats.calendar.put(key, windowResult)
			}
		}
	}
	const gridPrefix = 2048
	days, candidates := windowResult.days, windowResult.rows
	if grid && request.Cursor != nil {
		// A deep cursor or a cache miss uses the original SQL seek. Never
		// publish a continuation as the first page of a range.
		cacheable = false
		if hit {
			n := sort.Search(len(candidates), func(i int) bool {
				row := candidates[i]
				return row.updatedAt < request.Cursor.Time ||
					(row.updatedAt == request.Cursor.Time && row.id > request.Cursor.ID)
			})
			hit = len(candidates) <= gridPrefix || len(candidates)-n > limit
			candidates = candidates[n:]
		}
	}
	if !hit {
		candidates = nil
		readLimit := limit
		if grid && cacheable {
			readLimit = gridPrefix
		}
		arguments = append(arguments, readLimit+1)
		days = map[string]int64{}
		rows, err := repository.db.Query(query, arguments...)
		if err != nil {
			return GlobalCardPage{}, fmt.Errorf("load calendar cards: %w", err)
		}
		for rows.Next() {
			var item calendarCandidate
			fields := []any{&item.id, &item.updatedAt, &item.total}
			if slots {
				fields = append(fields, &item.slot, &item.count, &item.spans)
			}
			var counts []byte
			if withDays {
				fields = append(fields, &counts)
			}
			if err := rows.Scan(fields...); err != nil {
				rows.Close()
				return GlobalCardPage{}, fmt.Errorf("load calendar cards: %w", err)
			}
			if len(counts) > 0 {
				if err := json.Unmarshal(counts, &days); err != nil {
					rows.Close()
					return GlobalCardPage{}, err
				}
			}
			candidates = append(candidates, item)
		}
		if err := rows.Close(); err != nil {
			return GlobalCardPage{}, fmt.Errorf("load calendar cards: %w", err)
		}

		if err := rows.Err(); err != nil {
			return GlobalCardPage{}, err
		}
		if cacheable && repository.stats.calendar.put(key, calendarWindowResult{rows: candidates, days: days}) && persist && len(candidates) > 0 {
			repository.stats.disk.queue(statsWrite{file: calendarFile(key), calendar: candidates})
		}
	}
	page := GlobalCardPage{Cards: []Card{}, Kanbans: []KanbanShell{}}
	if withDays {
		page.CalendarDayCounts = days
	}
	if len(candidates) == 0 {
		return page, nil
	}
	page.Total = candidates[0].total
	hasMore := len(candidates) > limit
	if hasMore {
		candidates = candidates[:limit]
	}
	if slots {
		page.CalendarSlotCounts = map[string]int64{}
		page.CalendarTriggerRuns = map[string]string{}
		for _, item := range candidates {
			if item.spans != "" {
				page.CalendarTriggerRuns[item.id] = item.spans
			}
			if item.slot != "" {
				page.CalendarSlotCounts[item.slot] = item.count
			}
		}
	}
	ids := make([]string, len(candidates))
	for index, item := range candidates {
		ids[index] = item.id
	}
	// Calendar rows are flat. Loading child counts for a rule would scan
	// its entire history only to discard the count below.
	cards, err := repository.loadCardRows(ids, nil, false)
	if err != nil {
		return GlobalCardPage{}, err
	}
	reminders, err := repository.loadReminderCounts(ids)
	if err != nil {
		return GlobalCardPage{}, err
	}
	byID := map[string]Card{}
	for _, card := range cards {
		card.ReminderCount = reminders[card.ID]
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
	page.Kanbans, err = repository.loadKanbanShellsWithHomes(boardIDs, metadataTable)
	if err != nil {
		return GlobalCardPage{}, err
	}
	if hasMore {
		last := candidates[len(candidates)-1]
		page.NextCursor = &GlobalCardCursor{Time: last.updatedAt, ID: last.id}
	}
	return page, nil
}

// Keep the table unqualified so privacy-scoped temporary views still apply.
// Evaluate each parent once. All compact leaves in a run share its rule.
func familyVisibility(table, items string) string {
	return ` AND (c.parent_id IS NULL OR c.parent_id NOT IN (` + hiddenFamilies(table, items) + `))`
}
func hiddenFamilies(table, items string) string {
	parents := "SELECT DISTINCT parent_id,'' AS id FROM " + items + " WHERE parent_id IS NOT NULL"
	if table != items {
		parents += " UNION ALL SELECT DISTINCT rule,'' FROM ys_runs WHERE rule IS NOT NULL"
	}
	return `SELECT family.parent_id FROM (` + parents + `) family
 WHERE NOT (1=1` + visibleAncestryFrom("family", items) + `)`
}

func validOverdueRange(from, through string) bool {
	for _, day := range []string{from, through} {
		if day != "" {
			if _, err := time.Parse("2006-01-02", day); err != nil {
				return false
			}
		}
	}
	return from == "" || through == "" || from <= through
}

func (repository *Repository) LoadOverdueCards(request OverdueCardQuery) (GlobalCardPage, error) {
	if !validOverdueRange(request.DueFrom, request.DueThrough) || !validTimestamp(request.Now) || request.Cursor != nil && (request.Cursor.ID == "" || request.Cursor.Time == "") {
		return GlobalCardPage{}, ErrInvalidGlobalCardQuery
	}
	projects := uniqueNonEmpty(request.ProjectIDs, 1000)
	statuses := uniqueAllowed(request.Statuses, []string{"waiting", "staged", "in_progress", "done", "abandoned"})
	if len(statuses) == 0 {
		return emptyGlobalCardPage(), nil
	}
	limit := boundedGlobalLimit(request.Limit, 60, 120)
	firstLimit := 0
	if request.Cursor == nil {
		firstLimit = limit + 1
	}
	base, args, err := repository.timelineCandidates(projects, statuses, request.Now, request.MergeRepeats, request.FlaggedOnly, &request, firstLimit, "")
	if err != nil {
		return GlobalCardPage{}, err
	}
	base += ", eligible AS (SELECT id,t AS due_at FROM ranked WHERE repeat_rank=1)"
	var total int64
	projection := ""
	var pageTotal *int64
	if request.Cursor == nil {
		projection = ",COUNT(*) OVER () + (SELECT n FROM omitted)"
		pageTotal = &total
	}
	cursor := ""
	if request.Cursor != nil {
		cursor = " AND (due_at>? OR (due_at=? AND id>?))"
		args = append(args, request.Cursor.Time, request.Cursor.Time, request.Cursor.ID)
	}
	args = append(args, limit+1)
	rows, err := repository.db.Query(base+` SELECT id,due_at`+projection+` FROM eligible WHERE 1=1`+cursor+` ORDER BY due_at,id LIMIT ?`, args...)
	if err != nil {
		return GlobalCardPage{}, fmt.Errorf("load overdue cards: %w", err)
	}
	candidates, err := scanPlanningCandidates(rows, pageTotal)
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
	firstLimit := 0
	if request.Cursor == nil {
		firstLimit = limit + 1
	}
	base, args, err := repository.timelineCandidates(projects, statuses, request.Now, request.MergeRepeats, request.FlaggedOnly, nil, firstLimit, anchor+"T00:00")
	if err != nil {
		return GlobalCardPage{}, err
	}
	todayStart := anchor + "T00:00"
	base += ", eligible AS (SELECT id,t AS effective_time,CASE WHEN t>=? THEN 0 ELSE 1 END AS schedule_bucket FROM ranked WHERE repeat_rank=1)"
	args = append(args, todayStart)
	var total int64
	projection := ""
	var pageTotal *int64
	// The first page needs both a total and an anchor-relative order.
	// Compute them over one snapshot pass. Later pages can seek directly.
	if request.Cursor == nil {
		projection = ",COUNT(*) OVER () + (SELECT n FROM omitted)"
		pageTotal = &total
	}
	if !request.MergeRepeats && request.Cursor != nil {
		// Seek each side of midnight independently so the time index supplies
		// the order. Only visit the past if the upcoming page did not fill.
		candidates := []globalCandidate{}
		for _, past := range []bool{false, true} {
			if !past && request.Cursor != nil && request.Cursor.Time < todayStart {
				continue
			}
			predicate, order := "effective_time>=?", "ASC"
			if past {
				predicate, order = "effective_time<?", "DESC"
			}
			pageArgs := append([]any(nil), args...)
			pageArgs = append(pageArgs, todayStart)
			if c := request.Cursor; c != nil && (c.Time < todayStart) == past {
				op := ">"
				if past {
					op = "<"
				}
				predicate += " AND effective_time" + op + "=? AND (effective_time" + op + "? OR id>?)"
				pageArgs = append(pageArgs, c.Time, c.Time, c.ID)
			}
			pageArgs = append(pageArgs, limit+1-len(candidates))
			rows, err := repository.db.Query(base+" SELECT id,effective_time FROM eligible WHERE "+predicate+" ORDER BY effective_time "+order+",id LIMIT ?", pageArgs...)
			if err != nil {
				return GlobalCardPage{}, fmt.Errorf("seek schedule cards: %w", err)
			}
			batch, err := scanGlobalCandidates(rows)
			if err != nil {
				return GlobalCardPage{}, err
			}
			candidates = append(candidates, batch...)
			if len(candidates) > limit {
				break
			}
		}
		return repository.buildGlobalCardPage(candidates, total, limit)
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
	rows, err := repository.db.Query(base+` SELECT id,effective_time`+projection+` FROM eligible WHERE 1=1`+cursor+`
		ORDER BY schedule_bucket,CASE WHEN schedule_bucket=0 THEN effective_time END ASC,
		CASE WHEN schedule_bucket=1 THEN effective_time END DESC,id LIMIT ?`, args...)
	if err != nil {
		return GlobalCardPage{}, fmt.Errorf("load schedule cards: %w", err)
	}
	candidates, err := scanPlanningCandidates(rows, pageTotal)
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
	statusPredicate, statusArgs, err := repository.derivedStatusPredicate(statuses, request.Now, "c", "b")
	if err != nil {
		return GlobalCardPage{}, err
	}
	rank := "1"
	if request.MergeRepeats {
		rank = `ROW_NUMBER() OVER (PARTITION BY CASE WHEN c.repeat_instance=1 THEN COALESCE(c.generated_by_rule_id,c.parent_id,c.id) ELSE c.id END ORDER BY c.updated_at DESC,c.id)`
	}
	table, items, err := repository.planningSources()
	if err != nil {
		return GlobalCardPage{}, err
	}
	if table != items {
		var inherited bool
		if err = repository.db.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ys_instance')").Scan(&inherited); err != nil {
			return GlobalCardPage{}, err
		}
		// Overrides may inherit a flag even when their stored bit is clear.
		filter := " WHERE i.flagged=1"
		if inherited {
			filter = " WHERE i.id IN (SELECT id FROM " + items + " WHERE flagged=1 AND deleted_at IS NULL AND lifecycle_status='normal' AND note_archived_at IS NULL AND status<>'deleted' UNION ALL SELECT id FROM ys_instance)"
		}
		table = planningProjectionParts(inherited, items, "ys_runs", "", "", filter)
	}
	base := `WITH ranked AS (SELECT c.id,c.updated_at,` + rank + ` AS repeat_rank FROM ` + table + ` c JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
		WHERE c.flagged=1 AND c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL AND c.status<>'deleted'
		AND c.card_type IN ('task','note') AND b.status='active'` + familyVisibility(table, items) + `
		AND (b.project_id='' OR (p.archived_at IS NULL AND p.deleted_at IS NULL))` + projectPredicate + ` AND (` + statusPredicate + `)),
		eligible AS (SELECT id,updated_at FROM ranked WHERE repeat_rank=1)`
	args := stringsToAny(projects)
	args = append(args, statusArgs...)
	var total int64
	var pageTotal *int64
	projection := ""
	if request.Cursor == nil {
		pageTotal = &total
		projection = ",COUNT(*) OVER ()"
	}
	cursor := ""
	if request.Cursor != nil {
		cursor = ` AND (updated_at<? OR (updated_at=? AND id>?))`
		args = append(args, request.Cursor.Time, request.Cursor.Time, request.Cursor.ID)
	}
	args = append(args, limit+1)
	rows, err := repository.db.Query(base+` SELECT id,updated_at`+projection+` FROM eligible WHERE 1=1`+cursor+` ORDER BY updated_at DESC,id LIMIT ?`, args...)
	if err != nil {
		return GlobalCardPage{}, fmt.Errorf("load important cards: %w", err)
	}
	candidates, err := scanPlanningCandidates(rows, pageTotal)
	if err != nil {
		return GlobalCardPage{}, err
	}
	return repository.buildGlobalCardPage(candidates, total, limit)
}

type nowRow struct {
	stale                    bool
	id, status, updatedAt    string
	dueAt, recentlyFocusedAt *string
	flagged                  bool
}

type rankedNow struct {
	row   nowRow
	queue string
}

func (repository *Repository) LoadNowCards(request NowCardQuery) (NowCardPage, error) {
	page := NowCardPage{Cards: []Card{}, Kanbans: []KanbanShell{}, Candidates: []NowCandidate{}, RecentNoteIDs: []string{}}
	if !validTimestamp(request.Now) {
		return page, ErrInvalidGlobalCardQuery
	}
	visible, e := repository.visibleNowProjects(request.ProjectIDs)
	if e != nil {
		return page, e
	}
	request.ProjectIDs = visible
	projects := uniqueNonEmpty(request.ProjectIDs, 1000)
	todayIDs := uniqueNonEmpty(request.TodayCardIDs, 100)
	skippedIDs := uniqueNonEmpty(request.SkippedCardIDs, 1000)
	skipped := map[string]bool{}
	for _, id := range todayIDs {
		skipped[id] = true
	}
	for _, id := range skippedIDs {
		skipped[id] = true
	}
	limit := boundedGlobalLimit(request.Limit, 24, 30)
	projectPredicate := ""
	if len(projects) > 0 {
		projectPredicate = " AND (b.project_id='' OR b.project_id IN (" + sqlPlaceholders(len(projects)) + "))"
	}

	if request.SmartVisible != nil {
		return repository.smartNow(request, page, projects, todayIDs, append(skippedIDs, todayIDs...), projectPredicate)
	}
	source, items, err := repository.planningSources()
	if err != nil {
		return page, err
	}
	args := stringsToAny(projects)
	args = append(args, request.Now, request.Now)
	rows, err := repository.db.Query(`SELECT c.id,c.status,c.updated_at,c.due_at,c.flagged,recent.recently_focused_at
		FROM `+source+` c JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
		LEFT JOIN (SELECT target_id,MAX(completed_at) AS recently_focused_at FROM focus_records
			WHERE target_type='card' GROUP BY target_id) recent ON recent.target_id=c.id
		WHERE c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL
		AND c.status IN ('staged','in_progress') AND c.card_type='task' AND b.status='active'
		AND (b.project_id='' OR (p.archived_at IS NULL AND p.deleted_at IS NULL))`+projectPredicate+
		familyVisibility(source, items)+` AND NOT `+waitingSQL("c", "b", items, source != items, globalWaiting), args...)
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
	focus := request.activeFocus()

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
		case focus[row.id] || row.recentlyFocusedAt != nil:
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
	sort.Slice(ranked, func(i, j int) bool { return ranked[i].row.id < ranked[j].row.id })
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

	return repository.finishNow(page, selected, eligible, todayIDs, projects, projectPredicate, focus, now)
}
func (repository *Repository) finishNow(page NowCardPage, selected []rankedNow, eligible map[string]nowRow, todayIDs, projects []string, projectPredicate string, focus map[string]bool, now time.Time) (NowCardPage, error) {
	recentArgs := stringsToAny(projects)
	metadata, err := itemMetadataTable(repository.db)
	if err != nil {
		return page, err
	}
	recentRows, err := repository.db.Query(`SELECT c.id FROM note_documents d CROSS JOIN `+metadata+` c ON d.note_id=c.id
		JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
		WHERE c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL
		AND c.status<>'deleted' AND c.id NOT GLOB 'ys-home-v1:*' AND c.card_type='note' AND b.status='active'
		AND (b.project_id='' OR (p.archived_at IS NULL AND p.deleted_at IS NULL))`+projectPredicate+
		visibleAncestryFrom("c", metadata)+` ORDER BY d.updated_at DESC,c.id LIMIT 5`, recentArgs...)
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
		AND dependent.status IN ('staged','in_progress') AND dependent.lifecycle_status='normal' AND dependent.deleted_at IS NULL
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
		if focus[card.ID] {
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
		if item.row.stale {
			signals = append(signals, "stale_important")
		}
		if card.Flagged {
			signals = append(signals, "flagged")
		}
		if item.row.recentlyFocusedAt != nil && !focus[card.ID] {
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
	return parseScheduleTimestamp(&value)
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
	tags := uniqueNonEmpty(request.TagIDs, len(request.TagIDs))
	tagGroups := normalizeTagGroups(request.TagGroups)
	excludedTagGroups := normalizeTagGroups(request.ExcludedTagGroups)
	if request.MatchAll {
		for _, tag := range tags {
			tagGroups = append(tagGroups, []string{tag})
		}
		tags = nil
	}
	if !request.TaggedOnly && !request.Untagged && len(tags) == 0 && len(tagGroups) == 0 && len(excludedTagGroups) == 0 {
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
	statusPredicate, statusArgs, err := repository.derivedStatusPredicate(statuses, request.Now, "c", "b")
	if err != nil {
		return GlobalCardPage{}, err
	}
	tagPredicate := ""
	tagArgs := []any{}
	if request.TaggedOnly {
		tagPredicate += ` AND c.id IN (SELECT assigned.card_id FROM card_tags assigned JOIN tags live ON live.id=assigned.tag_id WHERE live.deleted_at IS NULL)`
	}
	if request.Untagged {
		tagPredicate += ` AND c.id NOT IN (SELECT assigned.card_id FROM card_tags assigned JOIN tags live ON live.id=assigned.tag_id WHERE live.deleted_at IS NULL AND assigned.card_id IS NOT NULL)`
	}
	if len(tags) > 0 {
		tagPredicate += " AND c.id IN (SELECT card_id FROM card_tags selected_tag WHERE selected_tag.tag_id IN (SELECT value FROM json_each(?)))"
		data, _ := json.Marshal(tags)
		tagArgs = append(tagArgs, string(data))
	}
	if len(tagGroups) > 0 {
		data, _ := json.Marshal(tagGroups)
		tagPredicate += ` AND c.id IN (SELECT matched.card_id FROM json_each(?) groupset JOIN json_each(groupset.value) member JOIN card_tags matched ON matched.tag_id=member.value GROUP BY matched.card_id HAVING COUNT(DISTINCT groupset.key)=?)`
		tagArgs = append(tagArgs, string(data), len(tagGroups))
	}
	if len(excludedTagGroups) > 0 {
		data, _ := json.Marshal(excludedTagGroups)
		tagPredicate += ` AND c.id NOT IN (SELECT excluded.card_id FROM json_each(?) groupset JOIN json_each(groupset.value) member JOIN card_tags excluded ON excluded.tag_id=member.value WHERE excluded.card_id IS NOT NULL)`
		tagArgs = append(tagArgs, string(data))
	}
	table, items, err := repository.planningSources()
	if err != nil {
		return GlobalCardPage{}, err
	}
	// With both waiting and in-progress selected the status predicate is
	// constant for compact rows. Match inherited tags on the rule once.
	split := false
	if table != items && len(statusArgs) == 0 {
		var inherited bool
		if err = repository.db.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ys_instance')").Scan(&inherited); err != nil {
			return GlobalCardPage{}, err
		}
		if inherited {
			if err = repository.db.QueryRow("SELECT NOT EXISTS(SELECT 1 FROM ys_runs WHERE inherits<>1)").Scan(&split); err != nil {
				return GlobalCardPage{}, err
			}
		}
	}
	visible := familyVisibility(table, items)
	if split {
		table = items
	}
	active := ` JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
		WHERE b.status='active' AND (b.project_id='' OR (p.archived_at IS NULL AND p.deleted_at IS NULL))` + tagPredicate + projectPredicate + visible
	ordinary := active
	sourceTags := "card_tags"
	if split {
		// Avoid expanding inherited slots when collecting stored tag matches.
		const storedTags = `(SELECT card_id,tag_id FROM ys_direct_tags
			UNION ALL SELECT x.id,t.tag_id FROM ys_instance x JOIN ys_direct_tags t ON t.card_id=x.rule WHERE x.tags IS NULL
			UNION ALL SELECT x.id,j.value FROM ys_instance x JOIN json_each(x.tags) j JOIN tags t ON t.id=j.value)`
		sourceTags = storedTags
		ordinary = strings.ReplaceAll(active, " card_tags ", " "+storedTags+" ")
	}
	base := `WITH tagged AS (SELECT c.id,c.updated_at,1 AS amount FROM ` + table + ` c` + ordinary + `
		AND c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL AND c.status<>'deleted' AND c.id NOT GLOB 'ys-home-v1:*'
		AND (` + statusPredicate + `)`
	args := append(tagArgs, stringsToAny(projects)...)
	args = append(args, statusArgs...)
	if split && globalContainsString(statuses, "in_progress") {
		// Match before expanding. A cursor may cut a run in half, so apply it
		// inside the per-run limit as well as on the combined page.
		runs := `SELECT c.* FROM (SELECT seq,lo,hi,created,rule AS id,rule AS parent_id,board AS board_id FROM ys_runs) c` + strings.ReplaceAll(active, " card_tags ", " ys_direct_tags ")
		args = append(args, tagArgs...)
		args = append(args, stringsToAny(projects)...)
		if countOnly || request.IncludeTagSetCounts {
			base += ` UNION ALL SELECT r.id,NULL,(SELECT COUNT(*) FROM ys_slots s WHERE s.id BETWEEN r.lo AND r.hi AND +s.batch=r.seq) FROM (` + runs + `) r`
		} else {
			seek := ""
			if request.Cursor != nil {
				seek = " AND (r.created<? OR (r.created=? AND s.id>?))"
				args = append(args, request.Cursor.Time, request.Cursor.Time, request.Cursor.ID)
			}
			base += ` UNION ALL SELECT j.value,r.created,1 FROM (` + runs + `) r CROSS JOIN json_each((
				SELECT json_group_array(id) FROM (SELECT s.id FROM ys_slots s WHERE s.id BETWEEN r.lo AND r.hi AND +s.batch=r.seq` + seek + ` ORDER BY s.id LIMIT ?))) j`
			args = append(args, limit+1)
		}
	}
	base += ")"
	if request.IncludeTagSetCounts && !countOnly {
		// Compact runs share their rule's tags. Weight the set by the number of visible slots.
		rows, err := repository.db.Query(base+`, weights AS (SELECT id,SUM(amount) n FROM tagged GROUP BY id),
 pairs AS (SELECT DISTINCT w.id,w.n,a.tag_id FROM weights w JOIN `+sourceTags+` a ON a.card_id=w.id JOIN tags live ON live.id=a.tag_id WHERE live.deleted_at IS NULL ORDER BY w.id,a.tag_id),
 sets AS (SELECT id,n,json_group_array(tag_id) ids FROM pairs GROUP BY id,n)
 SELECT ids,SUM(n) FROM sets GROUP BY ids`, args...)
		if err != nil {
			return GlobalCardPage{}, err
		}
		defer rows.Close()
		page := emptyGlobalCardPage()
		for rows.Next() {
			var raw string
			var set TagSetCount
			if err = rows.Scan(&raw, &set.Count); err != nil {
				return GlobalCardPage{}, err
			}
			if err = json.Unmarshal([]byte(raw), &set.TagIDs); err != nil {
				return GlobalCardPage{}, err
			}
			page.TagSetCounts = append(page.TagSetCounts, set)
			page.Total += set.Count
		}
		return page, rows.Err()
	}
	if countOnly {
		var total int64
		if err := repository.db.QueryRow(base+` SELECT COALESCE(SUM(amount),0) FROM tagged`, args...).Scan(&total); err != nil {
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
	// Tag views never merge repetitions. Avoid sorting entire card payloads
	// into one window partition per card for these queries.
	qualified := `qualified AS MATERIALIZED (SELECT id,updated_at,display_status FROM eligible` + statusFilter + `)`
	if request.MergeWaitingRepeats && (!filterStatuses || globalContainsString(statuses, "waiting")) {
		qualified = `ranked AS (SELECT id,updated_at,display_status,ROW_NUMBER() OVER (PARTITION BY CASE
			WHEN display_status='waiting' AND repeat_instance=1 THEN 'repeat:'||COALESCE(generated_by_rule_id,parent_id,id)
			ELSE 'card:'||id END ORDER BY updated_at DESC,id) AS repeat_rank FROM eligible` + statusFilter + `),
			qualified AS MATERIALIZED (SELECT id,updated_at,display_status FROM ranked WHERE repeat_rank=1)`
	}
	table, metadata, err := repository.planningSources()
	if err != nil {
		return GlobalCardPage{}, err
	}
	compactSource := table != metadata
	var build *statusBuild
	if _, snap := repository.db.(snapshot); snap && repository.stats != nil && metadata != "cards" && (request.Cursor != nil || !request.IncludeTagSetCounts || !request.MergeWaitingRepeats) && globalContainsString(cardTypes, "task") && !globalContainsString(cardTypes, "note") {
		build, err = repository.prepareStatus(request)
		if err != nil {
			return GlobalCardPage{}, err
		}
		if build != nil && len(build.dirty) == 0 {
			page, e := repository.statusFirstPage(build, request, statuses, limit)
			if e != errStatusMiss {
				return page, e
			}
		}
		if request.Cursor != nil {
			build = nil
		}
	}
	// Parallel compact siblings have identical eligibility within a run.
	// Serial ordering, per-card dependencies and grouping need individual rows.
	runColumn, pageSource := "", "qualified"
	batched := false
	if table != metadata && (build != nil || !request.MergeWaitingRepeats) && !request.IncludeTagSetCounts && request.Cursor == nil {
		err = repository.db.QueryRow(`SELECT NOT EXISTS(SELECT 1 FROM ys_runs r JOIN task_cards t ON t.id=r.rule WHERE t.child_mode='serial')
			AND NOT EXISTS(SELECT 1 FROM card_dependencies LIMIT 1)`).Scan(&batched)
		if err != nil {
			return GlobalCardPage{}, err
		}
	}
	summaryRuns := batched && build != nil
	batched = batched && build == nil
	if build != nil {
		// Bind dirty partitions inside both branches before eligibility work.
		compact := table != metadata
		const fields = "id,board_id,parent_id,status,updated_at,generated_by_rule_id,repeat_instance,card_type,deleted_at,lifecycle_status,note_archived_at,available_at,sort,created_at,due_at"
		table = "(SELECT " + fields + ",0 AS part FROM " + metadata + " WHERE board_id IN (SELECT value FROM json_each(?))"
		args = []any{build.boards}
		if compact && summaryRuns {
			// A compact run has one rule, creation instant and status. No
			// per-slot dependency, serial order or tag can affect this query.
			table += ` UNION ALL SELECT CAST(b.seq AS TEXT),b.board,b.rule,'in_progress',b.created,b.rule,1,'task',NULL,'normal',NULL,NULL,b.first_sort,b.created,NULL,b.seq/16+1 FROM ys_runs b
            WHERE (b.board,b.seq/16+1) IN (SELECT value->>0,value->>1 FROM json_each(?))`
			args = append(args, build.chunks)
		} else if compact {
			table += ` UNION ALL SELECT s.id,b.board,b.rule,'in_progress',b.created,b.rule,1,'task',NULL,'normal',NULL,NULL,b.first_sort+s.pos,b.created,` + slotDueSQL + `,b.seq/16+1 FROM ys_runs b CROSS JOIN ys_slots s ON b.seq=+s.batch AND s.id BETWEEN b.lo AND b.hi
            WHERE (b.board,b.seq/16+1) IN (SELECT value->>0,value->>1 FROM json_each(?))`
			args = append(args, build.chunks)
		}
		table += ")"
		// All cached partitions cover the same three types. Apply the
		// caller's type filter only when combining their separate heads.
		cardTypes = []string{"task", "directory", "recurrence_rule"}
		args = append(args, request.ProjectID, "task", "directory", "recurrence_rule", request.Now, request.Now)
		runColumn = "card.board_id,card.part,card.card_type,"
	} else {
		// Status never needs text or inherited flags. Keep only fields
		// needed for filtering, waiting and paging in the compound scan.
		if table != metadata && !batched {
			table = `(SELECT id,board_id,parent_id,status,updated_at,generated_by_rule_id,repeat_instance,card_type,deleted_at,lifecycle_status,note_archived_at,available_at,sort,created_at,due_at FROM ` + metadata + `
        UNION ALL SELECT s.id,b.board,b.rule,'in_progress',b.created,b.rule,1,'task',NULL,'normal',NULL,NULL,b.first_sort+s.pos,b.created,` + slotDueSQL + ` FROM ys_runs b CROSS JOIN ys_slots s ON b.seq=+s.batch AND s.id BETWEEN b.lo AND b.hi)`
		}
	}
	if batched {
		table = `(SELECT id,board_id,parent_id,status,updated_at,generated_by_rule_id,repeat_instance,card_type,deleted_at,lifecycle_status,note_archived_at,available_at,sort,created_at,due_at,NULL AS run_id FROM ` + metadata + `
			UNION ALL SELECT lo,board,rule,'in_progress',created,rule,1,'task',NULL,'normal',NULL,NULL,first_sort,created,NULL,seq FROM ys_runs)`
		runColumn = "card.run_id,"
		qualified = `qualified AS MATERIALIZED (SELECT id,updated_at,display_status,run_id FROM eligible` + statusFilter + `),
			weighted AS MATERIALIZED (SELECT display_status,CASE WHEN run_id IS NULL THEN 1 ELSE
			(SELECT COUNT(*) FROM ys_slots s WHERE s.id BETWEEN r.lo AND r.hi AND +s.batch=r.seq) END AS amount
			FROM qualified q LEFT JOIN ys_runs r ON r.seq=q.run_id)`
		pageSource = `(SELECT id,updated_at FROM qualified WHERE run_id IS NULL
			UNION ALL SELECT j.value,q.updated_at FROM qualified q JOIN ys_runs r ON r.seq=q.run_id
			CROSS JOIN json_each((SELECT json_group_array(id) FROM (SELECT s.id FROM ys_slots s
				WHERE s.id BETWEEN r.lo AND r.hi AND +s.batch=r.seq ORDER BY s.id LIMIT ?))) j)`
		args = append(args, limit+1)
	}
	waiting := waitingSQL("card", "", metadata, compactSource, globalWaiting)
	witnesses, join := "", ""
	if metadata != "cards" && !batched {
		// One earlier active sibling proves waiting for a serial occurrence.
		// For the witness itself, older rows and compact-only families, use
		// the full predecessor predicate (including ties and dependencies).
		witnesses = `witnesses AS MATERIALIZED (
          SELECT t.id AS family, w.id,w.due_at,w.sort,w.created_at
          FROM task_cards t JOIN workspace_items parent ON parent.id=t.id
          CROSS JOIN ` + metadata + ` w ON w.id=(
            SELECT preceding.id FROM ` + metadata + ` preceding
            WHERE preceding.parent_id=t.id AND ` + activeSibling + ` LIMIT 1)
          WHERE t.child_mode='serial' AND parent.card_type IN ('task','recurrence_rule')), `
		join = " LEFT JOIN witnesses w ON w.family=card.parent_id "
		waiting = `(CASE WHEN card.card_type='task' AND card.repeat_instance=1 AND w.id IS NOT NULL
          AND (coalesce(w.due_at,'9999-12-31T23:59:59.999Z'),w.sort,w.created_at,w.id)
            < (coalesce(card.due_at,'9999-12-31T23:59:59.999Z'),card.sort,card.created_at,card.id)
          THEN 1 ELSE ` + waiting + ` END)`
	}
	// Stream the computed status to the single materialized result. OFFSET 0
	// prevents SQLite from inlining the waiting test into every consumer.
	familyTable := table
	if !compactSource {
		familyTable = metadata
	}
	base := `WITH hidden_parents AS MATERIALIZED (` + hiddenFamilies(familyTable, metadata) + `), ` + witnesses + `project_cards AS (SELECT c.* FROM ` + table + ` c
 WHERE c.board_id IN (SELECT b.id FROM boards b JOIN projects p ON p.id=b.project_id
		WHERE b.project_id=? AND b.status='active' AND p.archived_at IS NULL AND p.deleted_at IS NULL)
		AND c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL AND c.status<>'deleted' AND c.id NOT GLOB 'ys-home-v1:*'
		AND c.card_type IN (` + sqlPlaceholders(len(cardTypes)) + `) AND (c.parent_id IS NULL OR c.parent_id NOT IN (SELECT parent_id FROM hidden_parents))),
	eligible AS NOT MATERIALIZED (SELECT ` + runColumn + `card.id,card.updated_at,card.parent_id,card.generated_by_rule_id,card.repeat_instance,CASE WHEN card.status='in_progress' AND ` + waiting + ` THEN 'waiting' ELSE card.status END AS display_status
		FROM project_cards card` + join + ` LIMIT -1 OFFSET 0)`
	if build != nil {
		if err = repository.fillStatus(build, request, base, args, summaryRuns); err != nil {
			return GlobalCardPage{}, err
		}
		return repository.statusFirstPage(build, request, statuses, limit)
	}
	base += ", " + qualified + `,
`
	aggregate, from := "COUNT(*)", "qualified"
	if batched {
		aggregate, from = "SUM(amount)", "weighted"
	}
	base += "counts AS (SELECT "
	for i, status := range []string{"waiting", "staged", "in_progress", "done", "abandoned"} {
		if i > 0 {
			base += ","
		}
		base += "COALESCE(" + aggregate + " FILTER (WHERE display_status='" + status + "'),0) AS " + status + "_count"
	}
	base += " FROM " + from + ")"
	tagCounts := "NULL"
	if request.IncludeTagSetCounts && request.Cursor == nil {
		tagCounts = `CASE WHEN ROW_NUMBER() OVER (ORDER BY updated_at DESC, id) = 1 THEN (
      SELECT json_group_array(json_object('tagIds', json(tag_ids), 'count', amount))
      FROM (
        SELECT (SELECT json_group_array(tag_id) FROM (
          SELECT tag_id FROM card_tags WHERE card_id = q.id ORDER BY tag_id
        )) AS tag_ids, COUNT(*) AS amount
        FROM qualified q GROUP BY tag_ids
      )
    ) END`
	}
	cursor := ""
	if request.Cursor != nil {
		cursor = ` WHERE updated_at<? OR (updated_at=? AND id>?)`
		args = append(args, request.Cursor.Time, request.Cursor.Time, request.Cursor.ID)
	}
	args = append(args, limit+1)
	rows, err := repository.db.Query(base+`, candidate_page AS (SELECT id,updated_at,
		(SELECT waiting_count FROM counts),(SELECT staged_count FROM counts),(SELECT in_progress_count FROM counts),
		(SELECT done_count FROM counts),(SELECT abandoned_count FROM counts) FROM `+pageSource+cursor+` ORDER BY updated_at DESC,id LIMIT ?) SELECT *, `+tagCounts+` FROM candidate_page ORDER BY updated_at DESC,id`, args...)
	if err != nil {
		return GlobalCardPage{}, fmt.Errorf("load project status cards: %w", err)
	}
	type statusItem struct {
		id, time string
		counts   [5]int64
	}
	items := []statusItem{}
	var tagSets []TagSetCount
	for rows.Next() {
		var item statusItem
		var groups []byte
		if err := rows.Scan(&item.id, &item.time, &item.counts[0], &item.counts[1], &item.counts[2], &item.counts[3], &item.counts[4], &groups); err != nil {
			rows.Close()
			return GlobalCardPage{}, err
		}
		if len(groups) > 0 {
			if err := json.Unmarshal(groups, &tagSets); err != nil {
				rows.Close()
				return GlobalCardPage{}, err
			}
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
	built.TagSetCounts = tagSets
	return built, nil
}

func emptyStatusPage() GlobalCardPage {
	page := emptyGlobalCardPage()
	page.StatusCounts = map[string]int64{"waiting": 0, "staged": 0, "in_progress": 0, "done": 0, "abandoned": 0}
	return page
}

type globalCandidate struct{ id, time string }

type candidateRows interface {
	Next() bool
	Scan(...any) error
	Close() error
	Err() error
}

func scanGlobalCandidates(rows candidateRows) ([]globalCandidate, error) {
	return scanPlanningCandidates(rows, nil)
}
func scanPlanningCandidates(rows candidateRows, total *int64) ([]globalCandidate, error) {
	items := []globalCandidate{}
	for rows.Next() {
		var item globalCandidate
		fields := []any{&item.id, &item.time}
		if total != nil {
			fields = append(fields, total)
		}
		if err := rows.Scan(fields...); err != nil {
			rows.Close()
			return nil, fmt.Errorf("load global cards: %w", err)
		}
		items = append(items, item)
	}
	if err := rows.Close(); err != nil {
		return nil, fmt.Errorf("load global cards: %w", err)
	}
	return items, rows.Err()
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

func globalVisibleAncestry(alias string) string { return visibleAncestryFrom(alias, "cards") }
func visibleAncestryFrom(alias, table string) string {
	return ` AND NOT EXISTS (WITH RECURSIVE parents(id,parent_id,status,lifecycle_status,note_archived_at,card_type,path) AS (
		SELECT parent.id,parent.parent_id,parent.status,parent.lifecycle_status,parent.note_archived_at,parent.card_type,','||` + alias + `.id||','||parent.id||','
		FROM ` + table + ` parent WHERE parent.id=` + alias + `.parent_id UNION ALL
		SELECT parent.id,parent.parent_id,parent.status,parent.lifecycle_status,parent.note_archived_at,parent.card_type,parents.path||parent.id||','
		FROM parents JOIN ` + table + ` parent ON parent.id=parents.parent_id WHERE instr(parents.path,','||parent.id||',')=0)
		SELECT 1 FROM parents WHERE status='deleted' OR (status='done' AND card_type IN ('task','recurrence_rule')) OR lifecycle_status<>'normal' OR note_archived_at IS NOT NULL LIMIT 1)`
}

func (repository *Repository) derivedStatusPredicate(statuses []string, now, cardAlias, boardAlias string) (string, []any, error) {
	qualification, parameters, err := repository.cardQualification(&CardPageQuery{Statuses: statuses,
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
	if len(ids) == 0 {
		return []KanbanShell{}, nil
	}
	table, err := itemMetadataTable(repository.db)
	if err != nil {
		return nil, err
	}
	return repository.loadKanbanShellsWithHomes(ids, table)
}

func (repository *Repository) loadKanbanShellsWithHomes(ids []string, table string) ([]KanbanShell, error) {
	cardCount, rootCount := homeCountSQL(table)
	result := []KanbanShell{}
	for _, id := range ids {
		kanban, err := readKanbanWithHomes(repository.db, id, cardCount, rootCount)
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
	seen := map[string]bool{}
	result := []string{}
	for _, value := range values {
		if value != "" && !seen[value] {
			seen[value] = true
			result = append(result, value)
			if len(result) == limit {
				break
			}
		}
	}
	return result
}

func normalizeTagGroups(groups [][]string) [][]string {
	result := [][]string{}
	for _, group := range groups {
		normalized := uniqueNonEmpty(group, len(group))
		if len(normalized) == 0 {
			continue
		}
		result = append(result, normalized)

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
	_, ok := parseGlobalTime(value)
	return ok
}
