package workspace

import "strings"

// FocusHistoryQuery is served from the same privacy-scoped read transaction as statistics.
type FocusHistoryQuery struct {
	IncludeLegacy    bool     `json:"includeLegacy,omitempty"`
	WithSummary      bool     `json:"withSummary,omitempty"`
	LockedProjectIDs []string `json:"lockedProjectIds,omitempty"`
	UnassignedOnly   bool     `json:"unassignedOnly,omitempty"`
	ProjectIDs       []string `json:"projectIds"`
	CardID           string   `json:"cardId,omitempty"`
	BoardID          string   `json:"boardId"`
	Kind             string   `json:"kind"`
	Start            string   `json:"start"`
	End              string   `json:"end"`
	Before           string   `json:"before"`
	BeforeID         string   `json:"beforeId"`
}

type FocusHistorySummary struct {
	Minutes       float64 `json:"minutes"`
	Sessions      int64   `json:"sessions"`
	ActiveDays    int64   `json:"activeDays"`
	LegacyMinutes float64 `json:"legacyMinutes"`
}

func (r *Repository) FocusHistory(q FocusHistoryQuery) ([]FocusJournalEntry, error) {
	scope, args, err := r.focusStatisticsScope(FocusStatisticsRequest{ProjectIDs: uniqueStrings(q.ProjectIDs), LockedProjectIDs: q.LockedProjectIDs})
	if err != nil {
		return nil, err
	}
	where := []string{"1=1"}
	if !q.IncludeLegacy {
		where = append(where, "fr.session_count=1")
	}
	if q.UnassignedOnly {
		where = append(where, "COALESCE(fr.project_id,'')=''")
	}
	if q.CardID != "" {
		where = append(where, "fr.target_type='card' AND fr.target_id=?")
		args = append(args, q.CardID)
	}
	if q.BoardID != "" {
		where = append(where, "b.id=?")
		args = append(args, q.BoardID)
	}
	if q.Kind != "" {
		where = append(where, "fr.target_type=?")
		args = append(args, q.Kind)
	}
	if q.Start != "" {
		where = append(where, "julianday(fr.completed_at)>=julianday(?)")
		args = append(args, q.Start)
	}
	if q.End != "" {
		where = append(where, "julianday(fr.completed_at)<julianday(?)")
		args = append(args, q.End)
	}
	if q.Before != "" {
		where = append(where, "(julianday(fr.completed_at),fr.id)<(julianday(?),?)")
		args = append(args, q.Before, q.BeforeID)
	}
	// Bound the compound card view to the focus targets before joining.
	filtered := `, targets AS MATERIALIZED (
 SELECT id,title,board_id FROM cards WHERE id IN (SELECT target_id FROM scoped WHERE target_type='card')
 ), filtered AS NOT MATERIALIZED (
 SELECT fr.id, fr.completed_at, fr.minutes, COALESCE(fr.journal,'') journal, fr.target_type,
 COALESCE(CASE fr.target_type WHEN 'card' THEN CASE WHEN b.id IS NOT NULL THEN c.title END WHEN 'board' THEN b.title WHEN 'project' THEN p.title END,'') title, fr.session_count
 FROM scoped fr
 LEFT JOIN targets c ON fr.target_type='card' AND c.id=fr.target_id
 LEFT JOIN boards b ON b.id=CASE fr.target_type WHEN 'card' THEN c.board_id WHEN 'board' THEN fr.target_id END AND COALESCE(b.project_id,'')=COALESCE(fr.project_id,'')
 LEFT JOIN projects p ON fr.target_type='project' AND p.id=fr.target_id AND p.id=fr.project_id
 WHERE ` + strings.Join(where, " AND ") + ") "
	// Count the entire scope in the first page's read snapshot only.
	totals, columns, join := "", "", ""
	if q.WithSummary && q.Before == "" {
		totals = `, totals AS (SELECT SUM(minutes) minutes,SUM(session_count) sessions,
            COUNT(DISTINCT CASE WHEN session_count=1 THEN date(completed_at,'localtime') END) days,
            COALESCE(SUM(minutes) FILTER(WHERE session_count=0),0) legacy FROM filtered) `
		columns = ", totals.minutes, totals.sessions, totals.days, totals.legacy"
		join = " CROSS JOIN totals "
	}
	rows, err := r.db.Query(scope+filtered+totals+`SELECT f.id,f.completed_at,f.minutes,f.journal,f.target_type,
 f.title,f.session_count=0`+columns+" FROM filtered f"+join+` ORDER BY julianday(f.completed_at) DESC,f.id DESC LIMIT 61`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []FocusJournalEntry{}
	for rows.Next() {
		var row FocusJournalEntry
		fields := []any{&row.ID, &row.CompletedAt, &row.Minutes, &row.Journal, &row.TargetType, &row.Title, &row.Legacy}
		if totals != "" {
			var total FocusHistorySummary
			fields = append(fields, &total.Minutes, &total.Sessions, &total.ActiveDays, &total.LegacyMinutes)
			if len(result) == 0 {
				row.Summary = &total
			}
		}
		if err = rows.Scan(fields...); err != nil {
			return nil, err
		}
		result = append(result, row)
	}
	return result, rows.Err()
}
