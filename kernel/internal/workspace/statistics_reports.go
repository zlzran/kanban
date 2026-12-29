package workspace

import (
	"encoding/json"
	"sort"
	"strings"
)

// Review is clock-dependent. Retain just the latest window for
// each report. Scope selection is applied separately for each read snapshot.
type reportCache struct {
	key   string
	parts map[statsPartition]*boardStatistics
}
type backlogRow struct {
	Project *string
	Board   string
	Rule    *string
	Late    int
}

type backlogTimeline struct {
	active, parents, serial, dependencies int
	starts                                stampSeries
	births, flagBirths                    []float64
	flags, byID                           map[string]float64
}

func (r *Repository) mergeBacklog(selected []*boardStatistics, q TaskStatisticsRequest) (*TaskTrendResult, error) {
	var rows []backlogRow
	totals := map[string]int{}
	for k := range backlogFilters {
		totals[k] = 0
	}
	var instant float64
	if err := r.db.QueryRow("SELECT julianday(?,'utc')", q.Now).Scan(&instant); err != nil {
		return nil, err
	}
	// One entry per directly focused task, with its shortest matching window.
	recent := map[string]int{}
	focused, err := r.db.Query(`SELECT target_id,CASE
 WHEN max(completed_at)>=strftime('%Y-%m-%dT%H:%M:%fZ',?1-7) THEN 7
 WHEN max(completed_at)>=strftime('%Y-%m-%dT%H:%M:%fZ',?1-14) THEN 14 ELSE 30 END
 FROM focus_records WHERE target_type='card' AND target_id IS NOT NULL
 AND completed_at>=strftime('%Y-%m-%dT%H:%M:%fZ',?1-30) GROUP BY target_id`, instant)
	if err != nil {
		return nil, err
	}
	for focused.Next() {
		var id string
		var window int
		if err = focused.Scan(&id, &window); err != nil {
			focused.Close()
			return nil, err
		}
		recent[id] = window
	}
	focused.Close()
	if err = focused.Err(); err != nil {
		return nil, err
	}
	// Fold deadlines by local date prefix before applying SQLite calendar
	// arithmetic. This also preserves imported date formats and DST semantics.
	dates := map[string]int{}
	for _, b := range selected {
		for key, g := range b.groups {
			for kind := range g.kinds {
				if kind == 1 && q.Trend.Scope == "ordinary" || kind == 0 && q.Trend.Scope == "recurring" {
					continue
				}
				t := &g.kinds[kind]
				totals["waiting"] += t.active - t.available.before(q.Now+"\x00")
				totals["future"] += t.starts.count - t.starts.before(q.Now+"\x00")
				totals["parent"] += t.parents
				totals["serial"] += t.serial
				totals["dependency"] += t.dependencies
				totals["old"] += sort.Search(len(t.births), func(i int) bool { return instant-t.births[i] < 30 })
				totals["stale"] += inactiveCount(t.flagBirths, t.flags, recent, instant, 7)
				totals["idle7"] += inactiveCount(t.births, t.byID, recent, instant, 7)
				totals["idle14"] += inactiveCount(t.births, t.byID, recent, instant, 14)
				totals["idle30"] += inactiveCount(t.births, t.byID, recent, instant, 30)
				if late := t.due.before(q.Now); late > 0 {
					row := backlogRow{Board: b.id, Late: late}
					if b.projectValid {
						row.Project = &b.project
					}
					if key.rule.Valid {
						row.Rule = &key.rule.String
					}
					rows = append(rows, row)
					prev := 0
					for i := 0; prev < late; {
						stamp := t.due.values[i]
						i++
						if len(stamp) >= 10 {
							stamp = stamp[:10]
							// Skip every other deadline on this day in one search.
							i = sort.SearchStrings(t.due.values, stamp+"\xff")
						}
						n := i
						if t.due.prefix != nil {
							n = t.due.prefix[i-1]
						}
						n = min(n, late)
						dates[stamp] += n - prev
						prev = n
					}
				}
			}
		}
	}
	if len(dates) > 0 {
		encoded, err := json.Marshal(dates)
		if err != nil {
			return nil, err
		}
		fields := []string{}
		dest := []any{}
		keys := []string{"today", "d1", "d4", "d8", "d16", "d31"}
		sums := make([]int, len(keys))
		for i, k := range keys {
			fields = append(fields, "coalesce(sum(n) FILTER(WHERE "+backlogFilters[k]+"),0)")
			dest = append(dest, &sums[i])
		}
		if err = r.db.QueryRow("SELECT "+strings.Join(fields, ",")+" FROM (SELECT 1 late,value n,julianday(substr(?,1,10))-julianday(key) age FROM json_each(?))", q.Now, string(encoded)).Scan(dest...); err != nil {
			return nil, err
		}
		for i, k := range keys {
			totals[k] = sums[i]
		}
	}
	raw, err := json.Marshal(rows)
	if err != nil {
		return nil, err
	}
	result, err := r.rankBacklog(`WITH rollup AS MATERIALIZED (
 SELECT value->>'Project' project_id,value->>'Board' board_id,value->>'Rule' rule_id,value->>'Late' n_late FROM json_each(?))`, []any{string(raw)}, true, "coalesce(min('{}'),'{}')")
	if err != nil {
		return nil, err
	}
	result.Backlog.Counts = totals
	return result, nil
}
func (r *Repository) refreshReview(eligible string, args []any, q TaskStatisticsRequest, dirty map[statsPartition]*boardStatistics) error {
	source, args := reviewSource(eligible, args, q.Trend, q.Now)
	fields := []string{}
	for k, p := range reviewFilters {
		fields = append(fields, "'"+k+"',count(*) FILTER(WHERE "+p+")")
	}
	rows, err := r.db.Query(source+` SELECT board_id,stats_part,json_object(`+strings.Join(fields, ",")+`),
 json_group_array(elapsed) FILTER(WHERE `+reviewFilters["duration"]+`) FROM review GROUP BY board_id,stats_part`, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var key statsPartition
		var counts, durations string
		if err = rows.Scan(&key.board, &key.part, &counts, &durations); err != nil {
			return err
		}
		b := dirty[key]
		b.review = &TaskReview{}
		if err = json.Unmarshal([]byte(counts), &b.review.Counts); err != nil {
			return err
		}
		if err = json.Unmarshal([]byte(durations), &b.durations); err != nil {
			return err
		}
	}
	return rows.Err()
}
func mergeReview(selected []*boardStatistics) *TaskTrendResult {
	data := &TaskReview{Counts: map[string]int{}}
	for k := range reviewFilters {
		data.Counts[k] = 0
	}
	var values []float64
	for _, b := range selected {
		if b.review == nil {
			continue
		}
		for k, n := range b.review.Counts {
			data.Counts[k] += n
		}
		values = append(values, b.durations...)
	}
	if n := len(values); n > 0 {
		sort.Float64s(values)
		// Durations were rounded to milliseconds in the same SQLite expression
		// as detail rows. Merge raw samples, never averages or medians of groups.
		var ms int64
		for _, v := range values {
			ms += int64(v*1000 + .5)
		}
		data.MeanMinutes = float64(ms) / 1000 / float64(n) / 60
		data.MedianMinutes = (values[n/2] + values[(n-1)/2]) / 120
	}
	return &TaskTrendResult{Review: data}
}

// Births include waiting tasks. Only intersect the smaller set with the other.
func inactiveCount(births []float64, byID map[string]float64, recent map[string]int, instant float64, days int) int {
	n := sort.Search(len(births), func(i int) bool { return instant-births[i] < float64(days) })
	if n == 0 {
		return 0
	}
	if len(byID) < len(recent) {
		for id, born := range byID {
			if window, ok := recent[id]; ok && window <= days && instant-born >= float64(days) {
				n--
			}
		}
	} else {
		for id, window := range recent {
			if born, ok := byID[id]; ok && window <= days && instant-born >= float64(days) {
				n--
			}
		}
	}
	return n
}
