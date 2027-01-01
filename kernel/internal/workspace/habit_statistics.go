package workspace

import (
	"encoding/json"
	"time"
)

// Unassigned habits are eligible only when the caller has not chosen a project.
// The permission-filtered project list is supplied by the platform adapter.
type HabitScope struct {
	HabitID           string   `json:"habitId,omitempty"`
	ProjectIDs        []string `json:"projectIds"`
	IncludeUnassigned bool     `json:"includeUnassigned"`
}

func (s HabitScope) filter(column string) (string, []any) {
	if len(s.ProjectIDs) == 0 {
		return "", nil
	}
	ids, _ := json.Marshal(s.ProjectIDs)
	predicate := column + " IN (SELECT value FROM json_each(?))"
	if s.IncludeUnassigned {
		predicate = column + " IS NULL OR " + predicate
	}
	return " AND (" + predicate + ")", []any{string(ids)}
}

type HabitStatisticsQuery struct {
	LockedProjectIDs []string `json:"lockedProjectIds,omitempty"`
	ProjectIDs       []string `json:"projectIds"`
	Today            string   `json:"today"`
	TodayStart       string   `json:"todayStart"`
	WeekStart        string   `json:"weekStart"`
	MonthStart       string   `json:"monthStart"`
	YearStart        string   `json:"yearStart"`
}
type HabitPeriod struct {
	Completed int      `json:"completed"`
	Planned   int      `json:"planned"`
	Rate      *float64 `json:"rate"`
}
type HabitSummary struct {
	HabitCount int         `json:"habitCount"`
	Today      HabitPeriod `json:"today"`
	Week       HabitPeriod `json:"week"`
	Month      HabitPeriod `json:"month"`
	Year       HabitPeriod `json:"year"`
}

func (repository *Repository) HabitStatistics(q HabitStatisticsQuery) (HabitSummary, error) {
	var result HabitSummary
	for _, date := range []string{q.Today, q.TodayStart, q.WeekStart, q.MonthStart, q.YearStart} {
		if !validHabitDate(date) {
			return result, ErrInvalidScopedRead
		}
	}
	start, _ := time.Parse("2006-01-02", q.YearStart)
	end, _ := time.Parse("2006-01-02", q.Today)
	if end.Before(start) || end.Sub(start) > 366*24*time.Hour || len(q.ProjectIDs) > 1000 {
		return result, ErrInvalidScopedRead
	}
	predicate, ids := (HabitScope{ProjectIDs: q.ProjectIDs}).filter("h.project_id")
	if len(q.LockedProjectIDs) > 0 {
		hidden, _ := json.Marshal(q.LockedProjectIDs)
		predicate += " AND (h.project_id IS NULL OR h.project_id NOT IN (SELECT value FROM json_each(?)))"
		ids = append(ids, string(hidden))
	}
	args := append([]any{q.YearStart, q.Today}, ids...)
	for _, day := range []string{q.TodayStart, q.WeekStart, q.MonthStart, q.YearStart} {
		args = append(args, day, day)
	}
	periods := []*HabitPeriod{&result.Today, &result.Week, &result.Month, &result.Year}
	fields := []any{&result.HabitCount}
	for _, period := range periods {
		fields = append(fields, &period.Planned, &period.Completed)
	}
	err := repository.db.QueryRow(`WITH RECURSIVE dates(day) AS (
      SELECT date(?)
      UNION ALL SELECT date(day, '+1 day') FROM dates WHERE day < date(?)
    ), active_habits AS (
      SELECT h.id, h.weekdays_json, h.month_days_json, h.start_date, h.end_date
      FROM habits h
      WHERE h.archived_at IS NULL AND h.deleted_at IS NULL `+predicate+`
    ), scheduled AS (
      SELECT h.id AS habit_id, dates.day
      FROM active_habits h CROSS JOIN dates
      WHERE dates.day >= h.start_date AND (h.end_date IS NULL OR dates.day <= h.end_date)
        AND (
          (json_array_length(COALESCE(h.month_days_json, '[]')) > 0 AND EXISTS (
            SELECT 1 FROM json_each(COALESCE(h.month_days_json, '[]'))
            WHERE CAST(value AS INTEGER) = CAST(strftime('%d', dates.day) AS INTEGER)
          ))
          OR
          (json_array_length(COALESCE(h.month_days_json, '[]')) = 0 AND EXISTS (
            SELECT 1 FROM json_each(COALESCE(h.weekdays_json, '[]'))
            WHERE CAST(value AS INTEGER) = CAST(strftime('%w', dates.day) AS INTEGER)
          ))
        )
    ), facts AS (
      SELECT scheduled.day, CASE WHEN checkin.completed = 1 THEN 1 ELSE 0 END AS completed
      FROM scheduled LEFT JOIN habit_checkins checkin
        ON checkin.habit_id = scheduled.habit_id AND checkin.date = scheduled.day
    )
    SELECT
      (SELECT COUNT(*) FROM active_habits) AS habit_count,
      COALESCE(SUM(CASE WHEN day >= ? THEN 1 ELSE 0 END), 0) AS today_planned,
      COALESCE(SUM(CASE WHEN day >= ? THEN completed ELSE 0 END), 0) AS today_completed,
      COALESCE(SUM(CASE WHEN day >= ? THEN 1 ELSE 0 END), 0) AS week_planned,
      COALESCE(SUM(CASE WHEN day >= ? THEN completed ELSE 0 END), 0) AS week_completed,
      COALESCE(SUM(CASE WHEN day >= ? THEN 1 ELSE 0 END), 0) AS month_planned,
      COALESCE(SUM(CASE WHEN day >= ? THEN completed ELSE 0 END), 0) AS month_completed,
      COALESCE(SUM(CASE WHEN day >= ? THEN 1 ELSE 0 END), 0) AS year_planned,
      COALESCE(SUM(CASE WHEN day >= ? THEN completed ELSE 0 END), 0) AS year_completed
    FROM facts`, args...).Scan(fields...)
	if err != nil {
		return HabitSummary{}, err
	}
	for _, period := range periods {
		if period.Planned > 0 {
			rate := float64(period.Completed) / float64(period.Planned)
			period.Rate = &rate
		}
	}
	return result, nil
}
