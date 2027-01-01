package workspace

type TaskComparison struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Created   int    `json:"created"`
	Completed int    `json:"completed"`
	Started   int    `json:"started"`
	Important int    `json:"important"`
	Overdue   int    `json:"overdue"`
}

const boardLabels = `SELECT b.id,coalesce(p.title||' / ','')||b.title label FROM boards b LEFT JOIN projects p ON p.id=b.project_id`

const liveTaskTags = `SELECT 1 FROM card_tags ct JOIN tags t ON t.id=ct.tag_id AND t.deleted_at IS NULL WHERE ct.card_id=c.id`

func (r *Repository) taskComparison(scored string, args []any, q *TaskTrendRequest, now string) ([]TaskComparison, error) {
	// Resolve live assignments before the left join so a deleted tag cannot
	// contribute a second, untagged row for a task with another live tag.
	grouping := `, grouped AS (SELECT c.*,c.project_id gid,COALESCE(p.title,'') label
 FROM scored c LEFT JOIN projects p ON p.id=c.project_id)`
	if q.Dimension == "board" {
		grouping = `, grouped AS (SELECT c.*,c.board_id gid,b.label FROM scored c JOIN (` + boardLabels + `) b ON b.id=c.board_id)`
	} else if q.Dimension == "tag" {
		grouping = `, assignments AS (SELECT ct.card_id,t.id,COALESCE(parent.title||' / ','')||t.title label
 FROM card_tags ct JOIN tags t ON t.id=ct.tag_id AND t.deleted_at IS NULL
 LEFT JOIN tags parent ON parent.id=t.parent_id AND parent.deleted_at IS NULL),
 grouped AS (SELECT c.*,COALESCE(a.id,'') gid,COALESCE(a.label,'') label
 FROM scored c LEFT JOIN assignments a ON a.card_id=c.id)`
	}
	args = append(args, q.Bounds[0], q.Bounds[1], q.Bounds[0], q.Bounds[1], now)
	rows, err := r.db.Query(scored+grouping+`
 SELECT gid,label,count(*) FILTER(WHERE created_at>=? AND created_at<?) added,
 count(*) FILTER(WHERE status='done' AND COALESCE(status_changed_at,updated_at)>=? AND COALESCE(status_changed_at,updated_at)<?) finished,
 count(*) FILTER(WHERE `+startedTasks+`) active,
 count(*) FILTER(WHERE `+importantTasks+`) important,
 count(*) FILTER(WHERE `+overdueTasks+`) late
 FROM grouped GROUP BY gid,label HAVING added+finished+active+important+late>0 ORDER BY finished DESC,label,gid`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var groups []TaskComparison
	for rows.Next() {
		var g TaskComparison
		if err := rows.Scan(&g.ID, &g.Title, &g.Created, &g.Completed, &g.Started, &g.Important, &g.Overdue); err != nil {
			return nil, err
		}
		groups = append(groups, g)
	}
	return groups, rows.Err()
}
