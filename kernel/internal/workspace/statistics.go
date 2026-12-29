package workspace

import (
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
)

type TaskStatisticsRequest struct {
	LockedProjectIDs []string          `json:"lockedProjectIds,omitempty"`
	Trend            *TaskTrendRequest `json:"trend,omitempty"`
	ProjectIDs       []string          `json:"projectIds"`
	Now              string            `json:"now"`
	TodayStart       string            `json:"todayStart"`
	WeekStart        string            `json:"weekStart"`
	MonthStart       string            `json:"monthStart"`
	YearStart        string            `json:"yearStart"`
}

type TaskStatisticsSummary struct {
	Trend               *TaskTrendResult `json:"trend,omitempty"`
	Started             int64            `json:"started"`
	Important           int64            `json:"important"`
	Overdue             int64            `json:"overdue"`
	ImportantOverdue    int64            `json:"importantOverdue"`
	TotalCompletedCards int64            `json:"totalCompletedCards"`
	TodayCompletedCards int64            `json:"todayCompletedCards"`
	WeekCompletedCards  int64            `json:"weekCompletedCards"`
	MonthCompletedCards int64            `json:"monthCompletedCards"`
	YearCompletedCards  int64            `json:"yearCompletedCards"`
}

type FocusDistributionRange struct {
	Start string `json:"start"`
	End   string `json:"end"`
}

type FocusDay struct {
	Date     string  `json:"date"`
	Minutes  float64 `json:"minutes"`
	Sessions int64   `json:"sessions"`
}

type FocusProjectTotal struct {
	ProjectID string  `json:"projectId"`
	Title     string  `json:"title"`
	Minutes   float64 `json:"minutes"`
	Sessions  int64   `json:"sessions"`
}

type FocusStatisticsRequest struct {
	Distribution     *FocusDistributionRange `json:"distribution,omitempty"`
	LockedProjectIDs []string                `json:"lockedProjectIds,omitempty"`

	IncludeJournals bool `json:"includeJournals,omitempty"`
	// Desktop bottom bar requests only unassigned global credits, without date buckets.
	GlobalOnly bool     `json:"globalOnly,omitempty"`
	ProjectIDs []string `json:"projectIds"`
	TodayStart string   `json:"todayStart"`
	WeekStart  string   `json:"weekStart"`
	MonthStart string   `json:"monthStart"`
	YearStart  string   `json:"yearStart"`
}

type FocusJournalEntry struct {
	Legacy      bool                 `json:"legacy,omitempty"`
	Summary     *FocusHistorySummary `json:"summary,omitempty"`
	TargetType  string               `json:"targetType"`
	ID          string               `json:"id"`
	CompletedAt string               `json:"completedAt"`
	Minutes     float64              `json:"minutes"`
	Journal     string               `json:"journal"`
	Title       string               `json:"title"`
}

type UnassignedFocus struct {
	ID          string  `json:"id"`
	Minutes     float64 `json:"minutes"`
	CompletedAt string  `json:"completedAt"`
}

type FocusStatisticsSummary struct {
	AllMinutes    *float64            `json:"allMinutes,omitempty"`
	Days          []FocusDay          `json:"days,omitempty"`
	ProjectTotals []FocusProjectTotal `json:"projectTotals,omitempty"`

	Latest        *UnassignedFocus `json:"latest,omitempty"`
	TotalSessions int64            `json:"totalSessions"`
	TodaySessions int64            `json:"todaySessions"`
	WeekSessions  int64            `json:"weekSessions"`
	MonthSessions int64            `json:"monthSessions"`
	YearSessions  int64            `json:"yearSessions"`

	RecentJournals []FocusJournalEntry `json:"recentJournals,omitempty"`
	TotalPomodoros float64             `json:"totalPomodoros"`
	TotalMinutes   float64             `json:"totalMinutes"`
	TodayPomodoros float64             `json:"todayPomodoros"`
	TodayMinutes   float64             `json:"todayMinutes"`
	WeekPomodoros  float64             `json:"weekPomodoros"`
	WeekMinutes    float64             `json:"weekMinutes"`
	MonthPomodoros float64             `json:"monthPomodoros"`
	MonthMinutes   float64             `json:"monthMinutes"`
	YearPomodoros  float64             `json:"yearPomodoros"`
	YearMinutes    float64             `json:"yearMinutes"`
}

// All totals, project groups and journals share the same historical ownership
// and current-target privacy checks. Legacy credits contribute time only.
func (r *Repository) focusStatisticsScope(request FocusStatisticsRequest) (string, []any, error) {
	// Compact slots cannot be notes. Probe the metadata primary key directly
	// instead of expanding every card payload for each focus credit.
	items, err := itemMetadataTable(r.db)
	if err != nil {
		return "", nil, err
	}

	scope := `WITH scoped AS NOT MATERIALIZED (
 SELECT fr.*, (fr.id NOT GLOB 'legacy-card-*' AND fr.id NOT GLOB 'legacy-board-*' AND fr.id NOT GLOB 'legacy-project-*') session_count
 FROM focus_records fr WHERE NOT (fr.target_type='card' AND EXISTS (
 SELECT 1 FROM ` + items + ` c WHERE c.id=fr.target_id AND (c.card_type='note' OR c.kind='note')))`
	var args []any
	if len(request.ProjectIDs) > 0 {
		ids, _ := json.Marshal(request.ProjectIDs)
		scope += " AND fr.project_id IN (SELECT value FROM json_each(?))"
		args = append(args, string(ids))
	}
	if len(request.LockedProjectIDs) > 0 {
		board := "SELECT board_id FROM " + items + " WHERE id=fr.target_id"
		if items != "cards" {
			var slots bool
			if err := r.db.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ys_slots')").Scan(&slots); err != nil {
				return "", nil, err
			}
			if slots {
				// A moved target may now belong to a locked project even
				// when the original focus record was created elsewhere.
				board += " UNION ALL SELECT run.board FROM ys_slots s JOIN ys_runs run ON run.seq=s.batch AND s.id BETWEEN run.lo AND run.hi WHERE s.id=fr.target_id"
			}
		}
		hidden, _ := json.Marshal(request.LockedProjectIDs)
		scope += ` AND COALESCE(fr.project_id,'') NOT IN (SELECT value FROM json_each(?))
 AND COALESCE(CASE fr.target_type WHEN 'project' THEN fr.target_id
 WHEN 'board' THEN (SELECT project_id FROM boards WHERE id=fr.target_id)
 WHEN 'card' THEN (SELECT project_id FROM boards WHERE id=(` + board + `))
 END,'') NOT IN (SELECT value FROM json_each(?))`
		args = append(args, string(hidden), string(hidden))
	}
	return scope + ") ", args, nil
}

func (repository *Repository) LoadFocusStatistics(request FocusStatisticsRequest) (FocusStatisticsSummary, error) {
	if request.GlobalOnly {
		if len(request.ProjectIDs) != 0 {
			return FocusStatisticsSummary{}, ErrInvalidTaskCard
		}
		var totals FocusStatisticsSummary
		totals.AllMinutes = new(float64)
		err := repository.db.QueryRow(`SELECT (SELECT COALESCE(SUM(minutes),0) FROM focus_records), MAX(0, COALESCE(SUM(minutes),0)),
			MAX(0, COALESCE(SUM(pomodoros),0)) FROM focus_records WHERE target_type='global'`).
			Scan(totals.AllMinutes, &totals.TotalMinutes, &totals.TotalPomodoros)
		if err != nil {
			return totals, err
		}
		var last UnassignedFocus
		err = repository.db.QueryRow("SELECT id,minutes,completed_at FROM focus_records WHERE target_type='global' ORDER BY completed_at DESC,id DESC LIMIT 1").Scan(&last.ID, &last.Minutes, &last.CompletedAt)
		if errors.Is(err, sql.ErrNoRows) {
			return totals, nil
		}
		if err == nil {
			totals.Latest = &last
		}
		return totals, err
	}
	if len(request.ProjectIDs) > 1000 || !validStatisticsTime(request.TodayStart) ||
		!validStatisticsTime(request.WeekStart) || !validStatisticsTime(request.MonthStart) || !validStatisticsTime(request.YearStart) {
		return FocusStatisticsSummary{}, ErrInvalidTaskCard
	}
	scope, scopeArgs, scopeErr := repository.focusStatisticsScope(request)
	if scopeErr != nil {
		return FocusStatisticsSummary{}, scopeErr
	}
	arguments := append([]any{}, scopeArgs...)
	arguments = append(arguments, request.TodayStart, request.TodayStart, request.WeekStart, request.WeekStart,
		request.MonthStart, request.MonthStart, request.YearStart, request.YearStart, request.TodayStart, request.WeekStart, request.MonthStart, request.YearStart)
	extra := ""
	var result FocusStatisticsSummary
	var raw, daily string
	fields := []any{&result.TotalPomodoros, &result.TotalMinutes, &result.TodayPomodoros, &result.TodayMinutes,
		&result.WeekPomodoros, &result.WeekMinutes, &result.MonthPomodoros, &result.MonthMinutes,
		&result.YearPomodoros, &result.YearMinutes, &result.TotalSessions, &result.TodaySessions, &result.WeekSessions, &result.MonthSessions, &result.YearSessions}
	if period := request.Distribution; period != nil {
		if !validStatisticsTime(period.Start) || !validStatisticsTime(period.End) || period.Start >= period.End {
			return result, ErrInvalidTaskCard
		}
		extra = `, (SELECT json_group_array(json_object('projectId',pid,'title',COALESCE(p.title,''),'minutes',minutes,'sessions',sessions))
 FROM (SELECT COALESCE(fr.project_id,'') pid,SUM(fr.minutes) minutes,SUM(fr.session_count) sessions
 FROM scoped fr WHERE fr.completed_at>=? AND fr.completed_at<? GROUP BY COALESCE(fr.project_id,'')) totals
 LEFT JOIN projects p ON p.id=totals.pid),
 (SELECT json_group_array(json_object('date',day,'minutes',minutes,'sessions',sessions))
 FROM (SELECT date(completed_at,'localtime') day,SUM(minutes) minutes,SUM(session_count) sessions
 FROM scoped WHERE completed_at>=? AND completed_at<? GROUP BY 1 ORDER BY 1))`
		arguments = append(arguments, period.Start, period.End, period.Start, period.End)
		fields = append(fields, &raw, &daily)
	}
	row := repository.db.QueryRow(scope+`SELECT
		COALESCE(SUM(fr.pomodoros),0),COALESCE(SUM(fr.minutes),0),
		COALESCE(SUM(CASE WHEN fr.completed_at>=? THEN fr.pomodoros ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN fr.completed_at>=? THEN fr.minutes ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN fr.completed_at>=? THEN fr.pomodoros ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN fr.completed_at>=? THEN fr.minutes ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN fr.completed_at>=? THEN fr.pomodoros ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN fr.completed_at>=? THEN fr.minutes ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN fr.completed_at>=? THEN fr.pomodoros ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN fr.completed_at>=? THEN fr.minutes ELSE 0 END),0),
 COALESCE(SUM(fr.session_count),0),
 COALESCE(SUM(fr.session_count) FILTER (WHERE fr.completed_at>=?),0),
 COALESCE(SUM(fr.session_count) FILTER (WHERE fr.completed_at>=?),0),
 COALESCE(SUM(fr.session_count) FILTER (WHERE fr.completed_at>=?),0),
 COALESCE(SUM(fr.session_count) FILTER (WHERE fr.completed_at>=?),0)
 `+extra+` FROM scoped fr`, arguments...)
	if err := row.Scan(fields...); err != nil {
		return FocusStatisticsSummary{}, err
	}
	if request.Distribution != nil {
		if err := json.Unmarshal([]byte(daily), &result.Days); err != nil {
			return FocusStatisticsSummary{}, err
		}
		if err := json.Unmarshal([]byte(raw), &result.ProjectTotals); err != nil {
			return FocusStatisticsSummary{}, err
		}
	}
	if request.IncludeJournals {
		rows, err := repository.db.Query(scope+`, recent AS MATERIALIZED (
            SELECT * FROM scoped WHERE session_count=1 ORDER BY completed_at DESC,id DESC LIMIT 20
        ), titles AS MATERIALIZED (
            SELECT id,title,board_id FROM cards WHERE id IN (SELECT target_id FROM recent WHERE target_type='card')
        ) SELECT fr.id,fr.completed_at,fr.minutes,COALESCE(fr.journal,''),fr.target_type,
		 COALESCE(CASE fr.target_type
		 WHEN 'card' THEN (SELECT c.title FROM titles c WHERE c.id=fr.target_id AND EXISTS (SELECT 1 FROM boards b WHERE b.id=c.board_id AND b.project_id IS fr.project_id))
		 WHEN 'project' THEN (SELECT title FROM projects WHERE id=fr.target_id)
		 WHEN 'board' THEN (SELECT title FROM boards WHERE id=fr.target_id AND project_id=fr.project_id)
		 END,'')
		 FROM recent fr ORDER BY fr.completed_at DESC,fr.id DESC`, scopeArgs...)
		if err != nil {
			return FocusStatisticsSummary{}, err
		}
		defer rows.Close()
		for rows.Next() {
			var entry FocusJournalEntry
			if err := rows.Scan(&entry.ID, &entry.CompletedAt, &entry.Minutes, &entry.Journal, &entry.TargetType, &entry.Title); err != nil {
				return FocusStatisticsSummary{}, err
			}
			result.RecentJournals = append(result.RecentJournals, entry)
		}
		if err := rows.Err(); err != nil {
			return FocusStatisticsSummary{}, err
		}
	}
	return result, nil
}

const (
	startedTasks          = "status='in_progress' AND waiting=0"
	importantTasks        = "status='in_progress' AND flagged=1"
	overdueTasks          = "status='in_progress' AND due_at IS NOT NULL AND due_at<?"
	importantOverdueTasks = "status='in_progress' AND flagged=1 AND due_at IS NOT NULL AND due_at<?"
	completedTasks        = "status='done'"
)

func (repository *Repository) LoadTaskStatistics(request TaskStatisticsRequest) (TaskStatisticsSummary, error) {
	if len(request.ProjectIDs) > 1000 || !validStatisticsTime(request.Now) || !validStatisticsTime(request.TodayStart) ||
		!validStatisticsTime(request.WeekStart) || !validStatisticsTime(request.MonthStart) || !validStatisticsTime(request.YearStart) {
		return TaskStatisticsSummary{}, ErrInvalidTaskCard
	}
	_, snapshotRead := repository.db.(snapshot)
	summary := request.Trend == nil || request.Trend.Metric == "" || request.Trend.Metric == "backlog" && request.Trend.Bucket == ""
	indexed := repository.stats != nil && snapshotRead && (summary || request.Trend.Bucket == "" && request.Trend.Metric == "review")
	if indexed {
		// Restore/import and schema work can replace tables while the process
		// stays alive. Fail closed to the reference query without every observer.
		if err := repository.db.QueryRow(statsObserversReady).Scan(&indexed); err != nil {
			return TaskStatisticsSummary{}, err
		}
	}
	projectIDs := uniqueStrings(request.ProjectIDs)
	projectFilter := ""
	arguments := make([]any, 0, len(projectIDs)+8)
	if len(projectIDs) > 0 {
		projectFilter = "AND b.project_id IN (" + strings.TrimSuffix(strings.Repeat("?,", len(projectIDs)), ",") + ")"
		for _, id := range projectIDs {
			arguments = append(arguments, id)
		}
	}
	if len(request.LockedProjectIDs) > 0 {
		hidden, _ := json.Marshal(request.LockedProjectIDs)
		projectFilter += " AND COALESCE(b.project_id,'') NOT IN (SELECT value FROM json_each(?))"
		arguments = append(arguments, string(hidden))
	}
	// Apply the metric and page cursor before traversing parents. Waiting
	// classification still inspects all siblings, including those outside the page.
	candidateFilter, stamp := "1", ""
	if request.Trend == nil && !indexed {
		// Other statuses contribute to no summary metric. Their rows remain
		// visible to the independent ancestor and sibling checks.
		candidateFilter = "c.status IN ('done','in_progress')"
	}
	if q := request.Trend; q != nil {
		if err := q.validate(); err != nil {
			return TaskStatisticsSummary{}, err
		}
		if (!indexed || !summary) && q.Scope == "ordinary" {
			projectFilter += " AND c.generated_by_rule_id IS NULL AND COALESCE(c.repeat_instance,0)<>1"
		}
		if (!indexed || !summary) && q.Scope == "recurring" {
			projectFilter += " AND (c.generated_by_rule_id IS NOT NULL OR c.repeat_instance=1)"
		}
		if q.Metric == "review" {
			// Keep an extra day on either side for floating local trigger times.
			// The review still applies the exact timezone-aware interval.
			candidateFilter = `((c.status='done' AND COALESCE(c.status_changed_at,c.updated_at)>=? AND COALESCE(c.status_changed_at,c.updated_at)<?)
				OR ((c.generated_by_rule_id IS NOT NULL OR c.repeat_instance=1)
				AND julianday(c.trigger_at) BETWEEN julianday(?)-1 AND julianday(?)+1))`
			arguments = append(arguments, q.Bounds[0], q.Bounds[1], q.Bounds[0], q.Bounds[1])
		} else if q.Metric != "" && !(indexed && q.Metric == "backlog") {
			candidateFilter, stamp, arguments = q.candidates(arguments, request.Now)
		}
	}
	arguments = append(arguments, request.Now)
	// Compact occurrences are leaves. Only persisted items can be parents or
	// rules. Avoid expanding the payload and occurrence view for each ancestor.
	var split, slots, inherited bool
	if err := repository.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='workspace_items'),
		EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ys_slots'),
		EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ys_instance')`).Scan(&split, &slots, &inherited); err != nil {
		return TaskStatisticsSummary{}, err
	}
	items, tasks, serialParents := "cards", "cards", "SELECT id FROM cards WHERE card_type IN ('task','recurrence_rule') AND child_mode='serial'"
	if split {
		metadata, e := itemMetadataTable(repository.db)
		if e != nil {
			return TaskStatisticsSummary{}, e
		}
		items, tasks = metadata, metadata
		serialParents = "SELECT t.id FROM task_cards t JOIN workspace_items i ON i.id=t.id WHERE i.card_type IN ('task','recurrence_rule') AND t.child_mode='serial'"
	}
	parents := "SELECT DISTINCT parent_id FROM " + items + " WHERE parent_id IS NOT NULL"
	dependencies := "SELECT d.card_id FROM card_dependencies d CROSS JOIN " + items + " p ON p.id=d.prerequisite_card_id WHERE p.status<>'done'"
	if slots {
		parents += " UNION SELECT rule FROM ys_runs"
		dependencies += " UNION ALL SELECT d.card_id FROM card_dependencies d CROSS JOIN ys_slots s ON s.id=d.prerequisite_card_id JOIN ys_runs run ON run.seq=s.batch JOIN boards visible ON visible.id=run.board"
		tasks = planningProjection(inherited, items)
	}
	// Stream candidates through indexed kanban lookups. Letting SQLite put
	// boards first builds a wide temporary index over every occurrence.
	parentFields, candidateFields, shortcut := "", "", ""
	detail := snapshotRead && slots && !summary && request.Trend.Metric != "review"
	if split && (summary || detail && (request.Trend.Metric == "started" || request.Trend.Metric == "backlog")) {
		// Cache one witness per serial parent, not one sibling search per
		// occurrence. Any earlier active sibling proves waiting. Ties and
		// smaller sort values still use the exact predicate below.
		serialAncestors := serialParents
		if indexed || request.Trend == nil {
			serialAncestors += " AND t.id=ancestry.parent_key"
		}
		parentFields = `, CASE WHEN ancestry.parent_key IN (` + serialAncestors + `) THEN
          (SELECT x.sort FROM workspace_items x WHERE x.parent_id=ancestry.parent_key
             AND x.card_type='task' AND x.status NOT IN ('staged','done','abandoned','deleted') LIMIT 1)
          END AS witness_sort`
		candidateFields = ",flags.witness_sort"
		shortcut = "WHEN c.witness_sort<c.sort THEN 1 "
	}
	serialCondition := "c.parent_id IN (" + serialParents + ")"
	part := ""
	var projection func(string) string
	ruleVisible := `COALESCE(c.generated_by_rule_id,CASE WHEN c.repeat_instance=1 THEN c.parent_id END,'')
                NOT IN (SELECT id FROM ` + items + ` WHERE card_type='recurrence_rule' AND status='done' AND id<>'')`
	if indexed || split && request.Trend == nil {
		// Never build a workspace-wide list of completed rules or serial
		// parents when refreshing a single kanban.
		ruleVisible = `NOT EXISTS(SELECT 1 FROM workspace_items owner WHERE owner.id=
      coalesce(c.generated_by_rule_id,CASE WHEN c.repeat_instance=1 THEN c.parent_id END)
      AND owner.id<>'' AND owner.card_type='recurrence_rule' AND owner.status='done')`
		// The family flags already reject a completed parent rule. Only
		// detached origins need a separate owner probe.
		ruleVisible = "(c.generated_by_rule_id IS NULL AND COALESCE(c.repeat_instance,0)<>1 OR c.parent_id IS NOT NULL AND coalesce(c.generated_by_rule_id,CASE WHEN c.repeat_instance=1 THEN c.parent_id END)=c.parent_id OR " + ruleVisible + ")"
		parentFields += ", ancestry.parent_key IN (" + serialParents + " AND t.id=ancestry.parent_key) AS is_serial"
		candidateFields += ",flags.is_serial"
		serialCondition = "c.is_serial"
	}
	if indexed {
		parentFields += ",MAX(CASE WHEN ancestor.card_type IN ('task','recurrence_rule') THEN ancestor.available_at END) AS parent_start"
		candidateFields += ",flags.parent_start"
		part = ",0 AS stats_part,c.id AS tag_owner"
		if !slots {
			projectFilter = " AND b.id IN (SELECT value FROM json_each(?)) " + projectFilter
		} else {
			part = ",c.stats_part,c.tag_owner"
			slotOwner := "s.id"
			if inherited {
				slotOwner = "CASE WHEN b.inherits THEN b.rule ELSE s.id END"
			}
			// Group only inherited, parallel leaves without dependency edges.
			// Use a real surviving slot for eligibility, then read every live
			// deadline and flagged ID when building the timeline.
			group := "0"
			if inherited && summary {
				group = `u.inherits=1 AND NOT EXISTS(SELECT 1 FROM task_cards t WHERE t.id=u.rule AND t.child_mode='serial')
				 AND NOT EXISTS(SELECT 1 FROM card_dependencies)`
			}
			runs := `(SELECT u.seq,u.rule,u.board,u.created,u.first_sort,u.due_seconds,u.lo,u.grouped,
				CASE WHEN u.grouped THEN (SELECT x.id FROM ys_slots x WHERE x.id BETWEEN u.lo AND u.hi AND +x.batch=u.seq ORDER BY x.id LIMIT 1)
				ELSE u.hi END AS hi`
			if inherited {
				runs += ",u.inherits"
			}
			runs += ` FROM (SELECT u.*,(` + group + `) AS grouped FROM ys_runs u WHERE (u.board,u.seq/16+1) IN
 (SELECT value->>0,value->>1 FROM json_each(?))) u)`
			part += ",c.stats_batch"
			projection = func(hint string) string {
				return planningProjectionParts(inherited, items, runs, ",0 AS stats_part,i.id AS tag_owner,NULL AS stats_batch", ",b.seq/16+1,"+slotOwner+",CASE WHEN b.grouped THEN b.seq END", " WHERE "+hint+"i.board_id IN (SELECT value FROM json_each(?))")
			}
		}
	}
	eligibleSQL := func(tasks string, hint string) string {
		if projection != nil {
			tasks = projection(hint)
		}

		boardFields := "b.project_id,b.execution_mode"
		boardJoin := " CROSS JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id"
		boardFilter := "b.status='active' AND (b.project_id='' OR (p.archived_at IS NULL AND p.deleted_at IS NULL)) " + projectFilter
		if indexed && summary || request.Trend == nil {
			// Each partition already carries its project ID. Check board visibility
			// once per board instead of joining two tables per generated occurrence.
			boardFields = "CASE WHEN c.board_id IN (SELECT id FROM boards WHERE execution_mode='serial') THEN 'serial' END AS execution_mode"
			boardJoin = ""
			if !indexed && len(projectIDs) == 0 {
				hint = "+"
			}
			boardFilter = hint + "c.board_id IN (SELECT b.id FROM boards b LEFT JOIN projects p ON p.id=b.project_id WHERE " + boardFilter + ")"
		}

		return `WITH RECURSIVE candidates AS (
		SELECT c.id,c.board_id,c.parent_id,c.status,c.flagged,c.due_at,c.trigger_at,c.available_at,c.sort,c.created_at,c.updated_at,
 c.status_changed_at,c.generated_by_rule_id,c.repeat_instance,` + boardFields + part + ` FROM ` + tasks + ` c` + boardJoin + `
		WHERE c.card_type='task' AND c.is_directory=0 AND c.deleted_at IS NULL
			AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL AND c.status<>'deleted'
			AND ` + boardFilter + `
	), active_cards AS (
 SELECT c.* FROM candidates c WHERE ` + candidateFilter + `
 ), ancestry(parent_key,ancestor_id,path) AS (
 SELECT parent_id,parent_id,','||parent_id||',' FROM (` + parents + `)
		UNION ALL SELECT ancestry.parent_key,parent.parent_id,ancestry.path||parent.id||','
		FROM ancestry JOIN ` + items + ` parent ON parent.id=ancestry.ancestor_id
		WHERE parent.parent_id IS NOT NULL AND instr(ancestry.path,','||parent.id||',')=0
	), ancestor_flags AS (
		SELECT ancestry.parent_key,
			MAX(CASE WHEN ancestor.card_type IN ('task','recurrence_rule') AND ancestor.status='done' THEN 1 ELSE 0 END) AS has_done,
			MAX(CASE WHEN ancestor.card_type IN ('task','recurrence_rule') AND ancestor.status IN ('staged','abandoned','deleted') THEN 1 ELSE 0 END) AS has_blocked,
			MAX(CASE WHEN ancestor.card_type IN ('task','recurrence_rule') AND ancestor.available_at IS NOT NULL AND ancestor.available_at>? THEN 1 ELSE 0 END) AS has_future,
			MAX(CASE WHEN ancestor.lifecycle_status<>'normal' OR ancestor.note_archived_at IS NOT NULL THEN 1 ELSE 0 END) AS has_hidden` + parentFields + `
		FROM ancestry JOIN ` + items + ` ancestor ON ancestor.id=ancestry.ancestor_id GROUP BY ancestry.parent_key
	), eligible AS (
		SELECT c.*,COALESCE(flags.has_blocked,0) AS ancestor_blocked,COALESCE(flags.has_future,0) AS ancestor_future` + candidateFields + `
		FROM active_cards c LEFT JOIN ancestor_flags flags ON flags.parent_key=c.parent_id
		WHERE COALESCE(flags.has_hidden,0)=0 AND (c.status='done' OR COALESCE(flags.has_done,0)=0)
			AND (c.status='done' OR ` + ruleVisible + `)
	)`
	}
	if q := request.Trend; q != nil && q.Metric == "review" {
		if indexed {
			return repository.indexedStatistics(request, func(hint string) string { return eligibleSQL(tasks, hint) }, arguments, slots, inherited)
		}
		trend, err := repository.taskReview(eligibleSQL(tasks, ""), arguments, q, request.Now)
		return TaskStatisticsSummary{Trend: trend}, err
	}
	// Persisted siblings can use the parent index directly. Only probe
	// compact occurrences if no persisted sibling already blocks the task.
	slotPredecessor := ""
	if slots {
		slotPredecessor = ` OR EXISTS (SELECT 1 FROM ys_runs run CROSS JOIN ys_slots s
 ON run.seq=+s.batch AND s.id BETWEEN run.lo AND run.hi JOIN boards visible ON visible.id=run.board
 WHERE run.rule=c.parent_id AND (run.first_sort+s.pos,run.created)<(c.sort,c.created_at))`
	}
	blockers := `, blockers AS (
		SELECT c.*,(
			(c.available_at IS NOT NULL AND c.available_at>?) OR c.ancestor_future=1) AS future_wait,
			CASE WHEN c.parent_id IS NULL AND c.execution_mode='serial' THEN EXISTS (
				SELECT 1 FROM ` + items + ` preceding
				WHERE preceding.board_id=c.board_id AND preceding.parent_id IS NULL
				AND preceding.card_type='task'
				AND preceding.status NOT IN ('staged','done','abandoned','deleted')
				AND (preceding.sort,preceding.created_at)<(c.sort,c.created_at))
			` + shortcut + `WHEN ` + serialCondition + ` THEN EXISTS (
				SELECT 1 FROM ` + items + ` preceding WHERE preceding.parent_id=c.parent_id
				AND preceding.card_type='task'
				AND preceding.status NOT IN ('staged','done','abandoned','deleted')
				AND (preceding.sort,preceding.created_at)<(c.sort,c.created_at))` + slotPredecessor + `
			ELSE 0 END AS serial_wait, c.id IN (` + dependencies + `)
		AS dependency_wait FROM eligible c
 ), scored AS (SELECT *,CASE WHEN status='in_progress' AND (future_wait OR ancestor_blocked OR serial_wait OR dependency_wait) THEN 1 ELSE 0 END AS waiting FROM blockers
	)`
	arguments = append(arguments, request.Now)
	if indexed {
		return repository.indexedStatistics(request, func(hint string) string { return eligibleSQL(tasks, hint) + blockers }, arguments, slots, inherited)
	}
	eligible := eligibleSQL(tasks, "")
	scored := eligible + blockers
	var result TaskStatisticsSummary
	if request.Trend != nil {
		if q := request.Trend; q.Dimension != "" && q.Metric == "" {
			groups, err := repository.taskComparison(scored, arguments, q, request.Now)
			result.Trend = &TaskTrendResult{Groups: groups, SupportsDetails: true}
			return result, err
		}
		if q := request.Trend; q.Metric == "backlog" {
			projection := "c.*"
			if q.Bucket == "" {
				projection = "c.id,c.project_id,c.board_id,c.flagged,c.waiting,c.future_wait,c.ancestor_blocked,c.serial_wait,c.dependency_wait"
			}
			blockers += backlogSQL(projection)
			scored = eligible + blockers
			arguments = append(arguments, request.Now, request.Now, request.Now)
			if q.Bucket == "" {
				data, err := repository.taskBacklog(scored, arguments, split)
				result.Trend = data
				return result, err
			}
		}
		if request.Trend.Metric != "" {
			if detail {
				// Keep the two ordered scans separate so SQLite can seek persisted
				// deadlines by index. Both reads share the same snapshot and cursor.
				flag, _, _ := planningFields(inherited)
				persisted := items
				q := request.Trend
				if inherited && (q.Metric == "important" || q.Metric == "importantOverdue" || q.Bucket == "stale") {
					persisted = "(SELECT " + flag + " AS flagged,i.* FROM " + items + " i" + ")"
				}
				a, err := repository.taskTrendPage(eligibleSQL(persisted, "")+blockers, arguments, q, stamp)
				if err != nil {
					return result, err
				}
				if q.Scope == "ordinary" || q.Metric == "completed" || q.Metric == "totalCompletedCards" {
					result.Trend = a
					return result, nil
				}
				compact := planningProjectionParts(inherited, items, "ys_runs", "", "", " WHERE 0")
				b, err := repository.taskTrendPage(eligibleSQL(compact, "")+blockers, arguments, q, stamp)
				if err != nil {
					return result, err
				}
				result.Trend = mergeDetailPages(a, b)
				return result, nil
			}
			page, err := repository.taskTrendPage(scored, arguments, request.Trend, stamp)
			result.Trend = page
			return result, err
		}
	}
	arguments = append(arguments, request.Now, request.Now, request.TodayStart, request.WeekStart, request.MonthStart, request.YearStart)
	extra := ""
	var raw string
	fields := []any{&result.Started, &result.Important, &result.Overdue, &result.ImportantOverdue,
		&result.TotalCompletedCards, &result.TodayCompletedCards, &result.WeekCompletedCards,
		&result.MonthCompletedCards, &result.YearCompletedCards}
	if request.Trend != nil {
		extra = request.Trend.aggregateSQL(&arguments)
		fields = append(fields, &raw)
	}
	row := repository.db.QueryRow(scored+` SELECT
		COALESCE(SUM(CASE WHEN `+startedTasks+` THEN 1 ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN `+importantTasks+` THEN 1 ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN `+overdueTasks+` THEN 1 ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN `+importantOverdueTasks+` THEN 1 ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN `+completedTasks+` THEN 1 ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN status='done' AND COALESCE(status_changed_at,updated_at)>=? THEN 1 ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN status='done' AND COALESCE(status_changed_at,updated_at)>=? THEN 1 ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN status='done' AND COALESCE(status_changed_at,updated_at)>=? THEN 1 ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN status='done' AND COALESCE(status_changed_at,updated_at)>=? THEN 1 ELSE 0 END),0)
	`+extra+` FROM scored`, arguments...)
	if err := row.Scan(fields...); err != nil {
		return result, err
	}
	if request.Trend != nil {
		result.Trend = &TaskTrendResult{SupportsDetails: true}
		if err := json.Unmarshal([]byte(raw), &result.Trend.Days); err != nil {
			return TaskStatisticsSummary{}, err
		}
	}
	return result, nil
}

func validStatisticsTime(value string) bool {
	_, ok := parseScheduleTimestamp(&value)
	return ok
}

func uniqueStrings(values []string) []string {
	seen := map[string]bool{}
	result := make([]string, 0, len(values))
	for _, value := range values {
		if !seen[value] {
			seen[value] = true
			result = append(result, value)
		}
	}
	return result
}
