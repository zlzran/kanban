package workspace

import (
	"encoding/json"
	"strings"
)

type TaskBacklog struct {
	Counts map[string]int `json:"counts"`
	Groups []BacklogGroup `json:"groups"`
}
type BacklogGroup struct {
	Kind    string `json:"kind"`
	ID      string `json:"id"`
	Title   string `json:"title"`
	Project string `json:"project"`
	Count   int    `json:"count"`
}

// Deadline dates are local calendar days. Creation and focus records are instants.
func backlogSQL(projection string) string {
	return `, clock AS (SELECT julianday(?,'utc') instant),
 backlog AS (SELECT ` + projection + `,due_at<? late,
 julianday(substr(?,1,10))-julianday(substr(due_at,1,10)) age,
 COALESCE(generated_by_rule_id,CASE WHEN repeat_instance=1 THEN parent_id END) rule_id,
 instant-julianday(created_at) elapsed,instant
 FROM scored c CROSS JOIN clock)`
}

func idleFilter(days string) string {
	return `elapsed>=` + days + ` AND NOT EXISTS(SELECT 1 FROM focus_records f WHERE f.target_type='card' AND f.target_id=c.id AND f.completed_at>=strftime('%Y-%m-%dT%H:%M:%fZ',instant-` + days + `))`
}

var backlogFilters = map[string]string{
	"today": "late AND age=0", "d1": "late AND age BETWEEN 1 AND 3",
	"d4": "late AND age BETWEEN 4 AND 7", "d8": "late AND age BETWEEN 8 AND 15",
	"d16": "late AND age BETWEEN 16 AND 30", "d31": "late AND age>30",
	"old":   "elapsed>=30",
	"idle7": idleFilter("7"), "idle14": idleFilter("14"), "idle30": idleFilter("30"),
	"stale":   `flagged=1 AND elapsed>=7 AND NOT EXISTS(SELECT 1 FROM focus_records f WHERE f.target_type='card' AND f.target_id=c.id AND f.completed_at>=strftime('%Y-%m-%dT%H:%M:%fZ',instant-7))`,
	"waiting": "waiting", "future": "future_wait", "parent": "ancestor_blocked", "serial": "serial_wait", "dependency": "dependency_wait",
}
var backlogGroups = map[string]string{"project": "project_id", "board": "board_id", "rule": "rule_id"}

func (q *TaskTrendRequest) validBucket() bool {
	if backlogGroups[q.Bucket] != "" {
		return q.GroupID != "" || q.Bucket == "project"
	}
	return q.GroupID == "" && (backlogFilters[q.Bucket] != "" || (q.Bucket == "" && q.Before == nil))
}

func (r *Repository) taskBacklog(sql string, args []any, split bool) (*TaskTrendResult, error) {
	// Collapse repeated occurrences to one row per project/kanban/rule
	// before computing rankings. A large rule can have hundreds of thousands
	// of instances, so avoid sorting and rescanning its individual rows.
	fields, totals := []string{}, []string{}
	for key, filter := range backlogFilters {
		fields = append(fields, "count(*) FILTER(WHERE "+filter+") AS n_"+key)
		totals = append(totals, "'"+key+"',COALESCE(sum(n_"+key+"),0)")
	}
	sql += `, rollup AS MATERIALIZED (
 SELECT project_id,board_id,rule_id,count(*) FILTER(WHERE late) n_late,` + strings.Join(fields, ",") + `
 FROM backlog c GROUP BY project_id,board_id,rule_id)`
	return r.rankBacklog(sql, args, split, "json_object("+strings.Join(totals, ",")+")")
}
func (r *Repository) rankBacklog(sql string, args []any, split bool, countSQL string) (*TaskTrendResult, error) {
	parts := []string{`SELECT 'counts','',` + countSQL + `,'',0 FROM rollup`}
	for _, kind := range []string{"project", "board", "rule"} {
		col := backlogGroups[kind]
		title, project, join, minCount := "p.title", "''", "LEFT JOIN projects p ON p.id=g.id", "1"
		switch kind {
		case "board":
			title, project, join = "b.title", "p.title", "JOIN boards b ON b.id=g.id LEFT JOIN projects p ON p.id=b.project_id"
		case "rule":
			title, project, join, minCount = "(SELECT title FROM cards WHERE id=g.id)", "p.title", "JOIN boards b ON b.id=(SELECT board_id FROM cards WHERE id=g.id) LEFT JOIN projects p ON p.id=b.project_id", "2"
			// Rules are persisted task payloads, never compact occurrences.
			// Looking up two fields through the mixed cards view builds two
			// full temporary indexes just to display the top five rules.
			if split {
				title = "t.title"
				join = "JOIN workspace_items i ON i.id=g.id JOIN task_cards t ON t.id=i.id JOIN boards b ON b.id=i.board_id LEFT JOIN projects p ON p.id=b.project_id"
			}
		}
		parts = append(parts, `SELECT '`+kind+`',g.id,COALESCE(`+title+`,''),COALESCE(`+project+`,''),g.n FROM
 (SELECT `+col+` id,sum(n_late) n FROM rollup WHERE `+col+` IS NOT NULL GROUP BY 1 HAVING sum(n_late)>=`+minCount+` ORDER BY n DESC,1 LIMIT 5) g `+join)
	}
	rows, err := r.db.Query(sql+" "+strings.Join(parts, " UNION ALL "), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	data := &TaskBacklog{Counts: map[string]int{}, Groups: []BacklogGroup{}}
	for rows.Next() {
		var g BacklogGroup
		if err := rows.Scan(&g.Kind, &g.ID, &g.Title, &g.Project, &g.Count); err != nil {
			return nil, err
		}
		if g.Kind != "counts" {
			data.Groups = append(data.Groups, g)
		} else {
			if err := json.Unmarshal([]byte(g.Title), &data.Counts); err != nil {
				return nil, err
			}
		}
	}
	return &TaskTrendResult{Backlog: data}, rows.Err()
}
