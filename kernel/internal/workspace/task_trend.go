package workspace

import (
	"strconv"
	"time"
)

// Device-local accelerator for live task pages ordered by creation time.
// Keep the predicate aligned with the active candidate query.
const statisticsDetailIndex = `CREATE INDEX IF NOT EXISTS local_stats_created
 ON workspace_items(created_at,id) WHERE card_type='task' AND is_directory=0
 AND deleted_at IS NULL AND lifecycle_status='normal' AND note_archived_at IS NULL
 AND status='in_progress';`

// Bounds are consecutive local midnights supplied as canonical UTC instants.
// Only dated detail queries have two bounds. Current and lifetime metrics have none.
type TaskTrendRequest struct {
	Dimension string           `json:"dimension,omitempty"`
	Scope     string           `json:"taskScope,omitempty"`
	Bucket    string           `json:"bucket,omitempty"`
	GroupID   string           `json:"groupId,omitempty"`
	Bounds    []string         `json:"bounds"`
	Metric    string           `json:"metric,omitempty"`
	Before    *TaskTrendCursor `json:"before,omitempty"`
}
type TaskTrendCursor struct {
	At string `json:"at"`
	ID string `json:"id"`
}
type TaskTrendRow struct {
	CreatedAt string `json:"createdAt,omitempty"`
	DueAt     string `json:"dueAt,omitempty"`
	TaskTrendCursor
	Title     string `json:"title"`
	Project   string `json:"project"`
	Board     string `json:"board"`
	Generated bool   `json:"generated"`
}
type TaskTrendDay struct {
	Index     int `json:"index"`
	Created   int `json:"created"`
	Completed int `json:"completed"`
	Generated int `json:"generated"`
}
type TaskTrendResult struct {
	Review          *TaskReview      `json:"review,omitempty"`
	Groups          []TaskComparison `json:"groups,omitempty"`
	Backlog         *TaskBacklog     `json:"backlog,omitempty"`
	SupportsDetails bool             `json:"supportsDetails,omitempty"`
	Days            []TaskTrendDay   `json:"days,omitempty"`
	Items           []TaskTrendRow   `json:"items,omitempty"`
	Next            *TaskTrendCursor `json:"next,omitempty"`
}

func (q *TaskTrendRequest) validate() error {
	if q.Scope != "" && q.Scope != "ordinary" && q.Scope != "recurring" {
		return ErrInvalidTaskCard
	}
	if q.Dimension != "" {
		if (q.Dimension != "board" && q.Dimension != "project" && q.Dimension != "tag") || q.Bucket != "" {
			return ErrInvalidTaskCard
		}
		switch q.Metric {
		case "":
			if q.GroupID != "" || len(q.Bounds) != 2 {
				return ErrInvalidTaskCard
			}
		case "created", "completed", "overdue", "started", "important":
		default:
			return ErrInvalidTaskCard
		}
	} else if q.Metric == "review" {
		if len(q.Bounds) != 2 || q.GroupID != "" || (q.Bucket != "" && reviewFilters[q.Bucket] == "") || (q.Before != nil && q.Bucket == "") {
			return ErrInvalidTaskCard
		}
	} else if q.Metric != "backlog" && (q.Bucket != "" || q.GroupID != "") {
		return ErrInvalidTaskCard
	}
	switch q.Metric {
	case "backlog":
		if len(q.Bounds) != 0 || !q.validBucket() {
			return ErrInvalidTaskCard
		}
	case "":
		if len(q.Bounds) < 2 || len(q.Bounds) > 366 {
			return ErrInvalidTaskCard
		}
	case "created", "completed", "review":
		if len(q.Bounds) != 2 {
			return ErrInvalidTaskCard
		}
	case "started", "important", "overdue", "importantOverdue", "totalCompletedCards":
		if len(q.Bounds) != 0 {
			return ErrInvalidTaskCard
		}
	default:
		return ErrInvalidTaskCard
	}
	if q.Before != nil && (q.Metric == "" || q.Before.ID == "" || q.Before.At == "") {
		return ErrInvalidTaskCard
	}
	for i, b := range q.Bounds {
		if _, err := time.Parse("2006-01-02T15:04:05.000Z", b); err != nil || (i > 0 && b <= q.Bounds[i-1]) {
			return ErrInvalidTaskCard
		}
	}
	return nil
}

// Generate a balanced CASE expression so each event takes at most nine
// comparisons even for a full year. All timestamps remain bound parameters.
func (q *TaskTrendRequest) aggregateSQL(args *[]any) string {
	var bucket func(int, int) string
	bucket = func(lo, hi int) string {
		if hi-lo == 1 {
			return strconv.Itoa(lo)
		}
		mid := (lo + hi) / 2
		*args = append(*args, q.Bounds[mid])
		return "(CASE WHEN stamp < ? THEN " + bucket(lo, mid) + " ELSE " + bucket(mid, hi) + " END)"
	}
	last := len(q.Bounds) - 1
	expr := bucket(0, last)
	*args = append(*args, q.Bounds[0], q.Bounds[last], q.Bounds[0], q.Bounds[last])
	return `, (SELECT json_group_array(json_object('index',idx,'created',created,'completed',completed,'generated',generated))
 FROM (SELECT ` + expr + ` AS idx,SUM(1-done) created,SUM(done) completed,SUM(auto) generated FROM (
 SELECT created_at stamp,0 done,CASE WHEN generated_by_rule_id IS NOT NULL OR repeat_instance=1 THEN 1 ELSE 0 END auto
 FROM eligible WHERE created_at>=? AND created_at<?
 UNION ALL SELECT COALESCE(status_changed_at,updated_at),1,0 FROM eligible
 WHERE status='done' AND COALESCE(status_changed_at,updated_at)>=? AND COALESCE(status_changed_at,updated_at)<?
 ) GROUP BY 1))`
}

func (q *TaskTrendRequest) candidates(args []any, now string) (string, string, []any) {
	stamp := "c.created_at"
	filter := "1"
	switch q.Metric {
	case "backlog":
		switch q.Bucket {
		case "today", "d1", "d4", "d8", "d16", "d31", "project", "board", "rule":
			stamp = "c.due_at"
			filter = overdueTasks
			args = append(args, now)
		default:
			filter = "status='in_progress'"
		}
	case "started":
		filter = "status='in_progress'"
	case "important":
		filter = importantTasks
	case "overdue", "importantOverdue":
		stamp = "c.due_at"
		filter = overdueTasks
		if q.Metric == "importantOverdue" {
			filter = importantOverdueTasks
		}
		args = append(args, now)
	case "completed", "totalCompletedCards":
		stamp = "COALESCE(c.status_changed_at,c.updated_at)"
		filter = completedTasks
	}
	switch q.Dimension {
	case "board":
		filter += " AND c.board_id=?"
		args = append(args, q.GroupID)
	case "project":
		filter += " AND c.project_id=?"
		args = append(args, q.GroupID)
	case "tag":
		if q.GroupID == "" {
			filter += " AND NOT EXISTS (" + liveTaskTags + ")"
		} else {
			filter += " AND EXISTS (" + liveTaskTags + " AND t.id=?)"
			args = append(args, q.GroupID)
		}
	}
	if len(q.Bounds) == 2 {
		filter += " AND " + stamp + ">=? AND " + stamp + "<?"
		args = append(args, q.Bounds[0], q.Bounds[1])
	}
	if q.Before != nil {
		filter += " AND (" + stamp + ",c.id)<(?,?)"
		args = append(args, q.Before.At, q.Before.ID)
	}
	return filter, stamp, args
}

func (r *Repository) taskTrendPage(scored string, args []any, q *TaskTrendRequest, stamp string) (*TaskTrendResult, error) {
	filter := "1"
	if q.Metric == "started" {
		filter = startedTasks
	}
	source := "scored"
	if q.Metric == "review" {
		source = "review"
		filter = reviewFilters[q.Bucket]
		if q.Before != nil {
			filter += " AND (" + stamp + ",c.id)<(?,?)"
			args = append(args, q.Before.At, q.Before.ID)
		}
	}
	if q.Metric == "backlog" {
		source = "backlog"
		filter = backlogFilters[q.Bucket]
		if col := backlogGroups[q.Bucket]; col != "" {
			filter = "late AND " + col + "=?"
			args = append(args, q.GroupID)
		}
	}
	rows, err := r.db.Query(scored+`, page AS MATERIALIZED (
 SELECT c.id,c.board_id,`+stamp+` stamp, (c.generated_by_rule_id IS NOT NULL OR COALESCE(c.repeat_instance,0)=1) generated
 FROM `+source+` c WHERE `+filter+` ORDER BY stamp DESC,c.id DESC LIMIT 51)
 SELECT page.id,page.stamp,page.generated,t.title,b.title,COALESCE(p.title,''),t.created_at,COALESCE(t.due_at,'')
 FROM page JOIN (SELECT id,title,created_at,due_at FROM cards WHERE id IN (SELECT id FROM page)) t ON t.id=page.id JOIN boards b ON b.id=page.board_id LEFT JOIN projects p ON p.id=b.project_id
 ORDER BY page.stamp DESC,page.id DESC`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := &TaskTrendResult{}
	for rows.Next() {
		if len(result.Items) == 50 {
			result.Next = &result.Items[49].TaskTrendCursor
			break
		}
		var item TaskTrendRow
		if err := rows.Scan(&item.ID, &item.At, &item.Generated, &item.Title, &item.Board, &item.Project, &item.CreatedAt, &item.DueAt); err != nil {
			return nil, err
		}
		result.Items = append(result.Items, item)
	}
	return result, rows.Err()
}

// Both sources use descending (timestamp, ID) order. The next cursor
// belongs to the last emitted task, not the last task scanned in either source.
func mergeDetailPages(a, b *TaskTrendResult) *TaskTrendResult {
	out := &TaskTrendResult{}
	left, right := a.Items, b.Items
	for len(left)+len(right) > 0 && len(out.Items) < 50 {
		if len(right) == 0 || len(left) > 0 && (left[0].At > right[0].At || left[0].At == right[0].At && left[0].ID > right[0].ID) {
			out.Items = append(out.Items, left[0])
			left = left[1:]
		} else {
			out.Items = append(out.Items, right[0])
			right = right[1:]
		}
	}
	if len(left)+len(right) > 0 || a.Next != nil || b.Next != nil {
		out.Next = &out.Items[len(out.Items)-1].TaskTrendCursor
	}
	return out
}
