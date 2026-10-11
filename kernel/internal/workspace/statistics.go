package workspace

import "strings"

type TaskStatisticsRequest struct {
	ProjectIDs []string `json:"projectIds"`
	Now        string   `json:"now"`
	TodayStart string   `json:"todayStart"`
	WeekStart  string   `json:"weekStart"`
	MonthStart string   `json:"monthStart"`
	YearStart  string   `json:"yearStart"`
}

type TaskStatisticsSummary struct {
	Started             int64 `json:"started"`
	Important           int64 `json:"important"`
	Overdue             int64 `json:"overdue"`
	ImportantOverdue    int64 `json:"importantOverdue"`
	TotalCompletedCards int64 `json:"totalCompletedCards"`
	TodayCompletedCards int64 `json:"todayCompletedCards"`
	WeekCompletedCards  int64 `json:"weekCompletedCards"`
	MonthCompletedCards int64 `json:"monthCompletedCards"`
	YearCompletedCards  int64 `json:"yearCompletedCards"`
}

type FocusStatisticsRequest struct {
	ProjectIDs []string `json:"projectIds"`
	TodayStart string   `json:"todayStart"`
	WeekStart  string   `json:"weekStart"`
	MonthStart string   `json:"monthStart"`
	YearStart  string   `json:"yearStart"`
}

type FocusStatisticsSummary struct {
	TotalPomodoros float64 `json:"totalPomodoros"`
	TotalMinutes   float64 `json:"totalMinutes"`
	TodayPomodoros float64 `json:"todayPomodoros"`
	TodayMinutes   float64 `json:"todayMinutes"`
	WeekPomodoros  float64 `json:"weekPomodoros"`
	WeekMinutes    float64 `json:"weekMinutes"`
	MonthPomodoros float64 `json:"monthPomodoros"`
	MonthMinutes   float64 `json:"monthMinutes"`
	YearPomodoros  float64 `json:"yearPomodoros"`
	YearMinutes    float64 `json:"yearMinutes"`
}

func (repository *Repository) LoadFocusStatistics(request FocusStatisticsRequest) (FocusStatisticsSummary, error) {
	if len(request.ProjectIDs) > 1000 || !validStatisticsTime(request.TodayStart) ||
		!validStatisticsTime(request.WeekStart) || !validStatisticsTime(request.MonthStart) || !validStatisticsTime(request.YearStart) {
		return FocusStatisticsSummary{}, ErrInvalidTaskCard
	}
	projectIDs := uniqueStrings(request.ProjectIDs)
	projectFilter := ""
	arguments := []any{request.TodayStart, request.TodayStart, request.WeekStart, request.WeekStart,
		request.MonthStart, request.MonthStart, request.YearStart, request.YearStart}
	if len(projectIDs) > 0 {
		projectFilter = "AND fr.project_id IN (" + strings.TrimSuffix(strings.Repeat("?,", len(projectIDs)), ",") + ")"
		for _, id := range projectIDs {
			arguments = append(arguments, id)
		}
	}
	row := repository.db.QueryRow(`SELECT
		COALESCE(SUM(fr.pomodoros),0),COALESCE(SUM(fr.minutes),0),
		COALESCE(SUM(CASE WHEN fr.completed_at>=? THEN fr.pomodoros ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN fr.completed_at>=? THEN fr.minutes ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN fr.completed_at>=? THEN fr.pomodoros ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN fr.completed_at>=? THEN fr.minutes ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN fr.completed_at>=? THEN fr.pomodoros ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN fr.completed_at>=? THEN fr.minutes ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN fr.completed_at>=? THEN fr.pomodoros ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN fr.completed_at>=? THEN fr.minutes ELSE 0 END),0)
	FROM focus_records fr WHERE NOT (fr.target_type='card' AND EXISTS (
		SELECT 1 FROM cards c WHERE c.id=fr.target_id AND (c.card_type='note' OR c.kind='note')
	)) `+projectFilter, arguments...)
	var result FocusStatisticsSummary
	if err := row.Scan(&result.TotalPomodoros, &result.TotalMinutes, &result.TodayPomodoros, &result.TodayMinutes,
		&result.WeekPomodoros, &result.WeekMinutes, &result.MonthPomodoros, &result.MonthMinutes,
		&result.YearPomodoros, &result.YearMinutes); err != nil {
		return FocusStatisticsSummary{}, err
	}
	return result, nil
}

func (repository *Repository) LoadTaskStatistics(request TaskStatisticsRequest) (TaskStatisticsSummary, error) {
	if len(request.ProjectIDs) > 1000 || !validStatisticsTime(request.Now) || !validStatisticsTime(request.TodayStart) ||
		!validStatisticsTime(request.WeekStart) || !validStatisticsTime(request.MonthStart) || !validStatisticsTime(request.YearStart) {
		return TaskStatisticsSummary{}, ErrInvalidTaskCard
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
	arguments = append(arguments, request.Now, request.Now, request.Now, request.Now,
		request.TodayStart, request.WeekStart, request.MonthStart, request.YearStart)
	row := repository.db.QueryRow(`WITH RECURSIVE active_cards AS (
		SELECT c.*, b.execution_mode FROM cards c JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
		WHERE c.card_type='task' AND c.is_directory=0 AND c.deleted_at IS NULL
			AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL AND c.status<>'deleted'
			AND b.status='active' AND (b.project_id='' OR (p.archived_at IS NULL AND p.deleted_at IS NULL)) `+projectFilter+`
	), ancestry(card_id,ancestor_id,path) AS (
		SELECT id,parent_id,','||id||',' FROM active_cards WHERE parent_id IS NOT NULL
		UNION ALL SELECT ancestry.card_id,parent.parent_id,ancestry.path||parent.id||','
		FROM ancestry JOIN cards parent ON parent.id=ancestry.ancestor_id
		WHERE parent.parent_id IS NOT NULL AND instr(ancestry.path,','||parent.id||',')=0
	), ancestor_flags AS (
		SELECT ancestry.card_id,
			MAX(CASE WHEN ancestor.card_type IN ('task','recurrence_rule') AND ancestor.status='done' THEN 1 ELSE 0 END) AS has_done,
			MAX(CASE WHEN ancestor.card_type IN ('task','recurrence_rule') AND ancestor.status IN ('staged','abandoned','deleted') THEN 1 ELSE 0 END) AS has_blocked,
			MAX(CASE WHEN ancestor.card_type IN ('task','recurrence_rule') AND ancestor.available_at IS NOT NULL AND ancestor.available_at>? THEN 1 ELSE 0 END) AS has_future,
			MAX(CASE WHEN ancestor.lifecycle_status<>'normal' OR ancestor.note_archived_at IS NOT NULL THEN 1 ELSE 0 END) AS has_hidden
		FROM ancestry JOIN cards ancestor ON ancestor.id=ancestry.ancestor_id GROUP BY ancestry.card_id
	), eligible AS (
		SELECT c.*,COALESCE(flags.has_blocked,0) AS ancestor_blocked,COALESCE(flags.has_future,0) AS ancestor_future
		FROM active_cards c LEFT JOIN ancestor_flags flags ON flags.card_id=c.id
		WHERE COALESCE(flags.has_hidden,0)=0 AND (c.status='done' OR COALESCE(flags.has_done,0)=0)
			AND (c.status='done' OR NOT EXISTS (SELECT 1 FROM cards rule
				WHERE rule.id=COALESCE(c.generated_by_rule_id,CASE WHEN c.repeat_instance=1 THEN c.parent_id END)
				AND rule.card_type='recurrence_rule' AND rule.status='done'))
	), scored AS (
		SELECT c.*,CASE WHEN c.status='in_progress' AND (
			(c.available_at IS NOT NULL AND c.available_at>?) OR c.ancestor_blocked=1 OR c.ancestor_future=1
			OR (c.parent_id IS NULL AND c.execution_mode='serial' AND EXISTS (SELECT 1 FROM cards preceding
				WHERE preceding.board_id=c.board_id AND preceding.parent_id IS NULL
				AND preceding.card_type='task'
				AND preceding.status NOT IN ('staged','done','abandoned','deleted')
				AND (preceding.sort<c.sort OR (preceding.sort=c.sort AND preceding.created_at<c.created_at))))
			OR (c.parent_id IS NOT NULL AND EXISTS (SELECT 1 FROM cards parent WHERE parent.id=c.parent_id
				AND parent.card_type IN ('task','recurrence_rule') AND parent.child_mode='serial' AND EXISTS (SELECT 1 FROM cards preceding WHERE preceding.parent_id=c.parent_id
					AND preceding.card_type='task'
					AND preceding.status NOT IN ('staged','done','abandoned','deleted')
					AND (preceding.sort<c.sort OR (preceding.sort=c.sort AND preceding.created_at<c.created_at)))))
			OR EXISTS (SELECT 1 FROM card_dependencies dependency JOIN cards prerequisite ON prerequisite.id=dependency.prerequisite_card_id
				WHERE dependency.card_id=c.id AND prerequisite.status<>'done')
		) THEN 1 ELSE 0 END AS waiting FROM eligible c
	) SELECT
		COALESCE(SUM(CASE WHEN status='in_progress' AND waiting=0 THEN 1 ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN status='in_progress' AND flagged=1 THEN 1 ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN status='in_progress' AND due_at IS NOT NULL AND due_at<? THEN 1 ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN status='in_progress' AND flagged=1 AND due_at IS NOT NULL AND due_at<? THEN 1 ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN status='done' THEN 1 ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN status='done' AND COALESCE(status_changed_at,updated_at)>=? THEN 1 ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN status='done' AND COALESCE(status_changed_at,updated_at)>=? THEN 1 ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN status='done' AND COALESCE(status_changed_at,updated_at)>=? THEN 1 ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN status='done' AND COALESCE(status_changed_at,updated_at)>=? THEN 1 ELSE 0 END),0)
	FROM scored`, arguments...)
	var result TaskStatisticsSummary
	if err := row.Scan(&result.Started, &result.Important, &result.Overdue, &result.ImportantOverdue,
		&result.TotalCompletedCards, &result.TodayCompletedCards, &result.WeekCompletedCards,
		&result.MonthCompletedCards, &result.YearCompletedCards); err != nil {
		return TaskStatisticsSummary{}, err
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
