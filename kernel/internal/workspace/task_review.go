package workspace

import "strings"

type TaskReview struct {
	Counts        map[string]int `json:"counts"`
	MeanMinutes   float64        `json:"meanMinutes"`
	MedianMinutes float64        `json:"medianMinutes"`
}

// A completion is attributed to its last transition to done. Instances belong
// to their original trigger window even when completed in a later period.
var reviewFilters = map[string]string{
	"onTime":          "finishedHere AND finish<=deadline",
	"late":            "finishedHere AND finish>deadline",
	"noDue":           "finishedHere AND deadline IS NULL",
	"duration":        "finishedHere AND elapsed>=0",
	"underDay":        "finishedHere AND elapsed>=0 AND elapsed<86400",
	"underWeek":       "finishedHere AND elapsed>=86400 AND elapsed<604800",
	"overWeek":        "finishedHere AND elapsed>=604800",
	"invalidDuration": "finishedHere AND (elapsed IS NULL OR elapsed<0)",
	"instanceDone":    "triggeredHere AND status='done'",
	"instanceOpen":    "triggeredHere AND status<>'done'",
}

func (r *Repository) taskReview(eligible string, args []any, q *TaskTrendRequest, now string) (*TaskTrendResult, error) {
	sql, args := reviewSource(eligible, args, q, now)
	if q.Bucket != "" {
		stamp := "c.finished"
		if strings.HasPrefix(q.Bucket, "instance") {
			stamp = "c.trigger_at"
		}
		return r.taskTrendPage(sql, args, q, stamp)
	}
	fields := []string{}
	values := []any{}
	counts := map[string]*int{}
	for k, predicate := range reviewFilters {
		fields = append(fields, "count(*) FILTER(WHERE "+predicate+")")
		counts[k] = new(int)
		values = append(values, counts[k])
	}
	data := &TaskReview{Counts: map[string]int{}}
	values = append(values, &data.MeanMinutes, &data.MedianMinutes)
	err := r.db.QueryRow(sql+`, ranked AS (
 SELECT elapsed,row_number() OVER(ORDER BY elapsed) pos,count(*) OVER() n FROM review WHERE `+reviewFilters["duration"]+`)
 SELECT `+strings.Join(fields, ",")+`,
 COALESCE(avg(elapsed) FILTER(WHERE `+reviewFilters["duration"]+`)/60,0),
 COALESCE((SELECT avg(elapsed)/60 FROM ranked WHERE pos IN ((n+1)/2,(n+2)/2)),0)
 FROM review`, args...).Scan(values...)
	if err != nil {
		return nil, err
	}
	for k, v := range counts {
		data.Counts[k] = *v
	}
	return &TaskTrendResult{Review: data}, nil
}

func reviewSource(eligible string, args []any, q *TaskTrendRequest, now string) (string, []any) {
	sql := eligible + `, clock AS (SELECT ? instant), dates AS MATERIALIZED (
 SELECT e.*,COALESCE(status_changed_at,updated_at) finished,
 ` + scheduleInstant("due_at") + ` deadline,` + scheduleInstant("trigger_at") + ` triggered
 FROM eligible e WHERE status='done' OR generated_by_rule_id IS NOT NULL OR repeat_instance=1
 ), review AS MATERIALIZED (
 SELECT d.*,julianday(finished) finish,round((julianday(finished)-julianday(created_at))*86400,3) elapsed,
 (status='done' AND finished>=? AND finished<?) finishedHere,
 ((generated_by_rule_id IS NOT NULL OR repeat_instance=1) AND triggered>=julianday(?) AND triggered<julianday(?) AND triggered<=` + scheduleInstant("clock.instant") + `) triggeredHere FROM dates d CROSS JOIN clock
 )`
	// Bind the local clock separately from project scope arguments.

	args = append(args, now, q.Bounds[0], q.Bounds[1], q.Bounds[0], q.Bounds[1])
	return sql, args
}
