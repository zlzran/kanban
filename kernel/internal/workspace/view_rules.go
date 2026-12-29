package workspace

import (
	"strconv"
	"time"
)

type TagMove struct {
	Categories []string  `json:"categories"`
	Targets    []*string `json:"targets"`
	Current    []string  `json:"current"`
	Tags       []struct {
		ID     string  `json:"id"`
		Parent *string `json:"parentId"`
	} `json:"tags"`
	Mappings map[string]string `json:"mappings"`
}
type TagChange struct {
	Add    []string `json:"add"`
	Remove []string `json:"remove"`
	Status string   `json:"status,omitempty"`
}

func PlanTagMove(q TagMove) (TagChange, error) {
	result := TagChange{Add: []string{}, Remove: []string{}}
	if len(q.Categories) != len(q.Targets) || len(q.Targets) == 0 {
		return result, ErrInvalidTaskCard
	}
	parent := map[string]string{}
	for _, tag := range q.Tags {
		if tag.Parent != nil {
			parent[tag.ID] = *tag.Parent
		}
	}
	remove := map[string]bool{}
	key := ""
	target := map[string]bool{}
	current := map[string]bool{}
	for _, id := range q.Current {
		current[id] = true
	}
	for i, id := range q.Targets {
		if i > 0 {
			key += "|"
		}
		category := q.Categories[i]
		if id == nil {
			key += "unassigned"
		} else {
			if category == "" || parent[*id] != category {
				return result, ErrInvalidTaskCard
			}
			key += *id
		}
		// Match the displayed column, including deeper tags and cards
		// visible in multiple columns. Only rewrite dimensions that move.
		members := []string{}
		matched := false
		for _, tag := range q.Current {
			seen := map[string]bool{}
			for node := tag; node != "" && !seen[node]; node = parent[node] {
				seen[node] = true
				if parent[node] == category {
					members = append(members, tag)
					if id != nil && node == *id {
						matched = true
					}
					break
				}
			}
		}
		if matched {
			continue
		}
		for _, tag := range members {
			remove[tag] = true
		}
		if id != nil && !current[*id] && !target[*id] {
			result.Add = append(result.Add, *id)
			target[*id] = true
		}
	}
	for _, id := range q.Current {
		if remove[id] && !target[id] {
			result.Remove = append(result.Remove, id)
		}
	}
	// Never reconcile an unchanged combination on refresh or drop.
	if len(result.Add)+len(result.Remove) > 0 {
		switch status := q.Mappings[key]; status {
		case "staged", "in_progress", "done", "abandoned":
			result.Status = status
		}
	}
	return result, nil
}

type ReminderPlanQuery struct {
	Now      string   `json:"now"`
	Zone     string   `json:"zone"`
	Quiet    bool     `json:"quiet"`
	Start    string   `json:"start"`
	End      string   `json:"end"`
	Group    bool     `json:"group"`
	Triggers []string `json:"triggers"`
}
type ReminderBucket struct {
	Fire    string `json:"fire"`
	Indices []int  `json:"indices"`
}
type ReminderPlan struct {
	Until    string           `json:"until,omitempty"`
	Boundary string           `json:"boundary"`
	Buckets  []ReminderBucket `json:"buckets"`
}

// The OS adapter owns notification contents and registration receipts.
// Only instants and local quiet hours cross this boundary.
func PlanReminders(q ReminderPlanQuery) (ReminderPlan, error) {
	var result ReminderPlan
	now, err := time.Parse(time.RFC3339Nano, q.Now)
	if err != nil || len(q.Triggers) > 1000 {
		return result, ErrInvalidScopedRead
	}
	loc, err := time.LoadLocation(q.Zone)
	if err != nil {
		return result, ErrInvalidScopedRead
	}
	start, e1 := time.Parse("15:04", q.Start)
	end, e2 := time.Parse("15:04", q.End)
	if q.Quiet && (e1 != nil || e2 != nil) {
		return result, ErrInvalidScopedRead
	}
	minute := func(t time.Time) int { return t.Hour()*60 + t.Minute() }
	a, b := minute(start), minute(end)
	quietEnd := func(t time.Time) time.Time {
		t = t.In(loc)
		m := minute(t)
		if !q.Quiet || a == b || (a < b && (m < a || m >= b)) || (a > b && m < a && m >= b) {
			return time.Time{}
		}
		day := t.Day()
		if m >= b {
			day++
		}
		// Use the earlier offset for repeated times and advance across DST gaps.
		wall := time.Date(t.Year(), t.Month(), day, end.Hour(), end.Minute(), 0, 0, time.UTC)
		_, before := wall.Add(-18 * time.Hour).In(loc).Zone()
		candidate := wall.Add(-time.Duration(before) * time.Second)
		_, actual := candidate.In(loc).Zone()
		if actual != before {
			adjusted := wall.Add(-time.Duration(actual) * time.Second)
			_, offset := adjusted.In(loc).Zone()
			if offset == actual {
				candidate = adjusted
			}
		}
		// In the second pass of a repeated hour, the earlier occurrence of
		// the end time may already have passed. Use the current offset then.
		if !candidate.After(t) {
			_, current := t.Zone()
			later := wall.Add(-time.Duration(current) * time.Second)
			if later.After(t) {
				candidate = later
			}
		}
		return candidate
	}
	stamp := func(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.000Z") }
	until := quietEnd(now)
	if !until.IsZero() {
		result.Until = stamp(until)
	}
	result.Boundary = stamp(now.Add(-2 * time.Hour))
	result.Buckets = []ReminderBucket{}
	buckets := map[string]int{}
	for i, raw := range q.Triggers {
		original, e := parseGlobalTime(raw)
		if !e {
			return result, ErrInvalidScopedRead
		}
		fire := quietEnd(original)
		if original.Before(now) && !until.IsZero() {
			fire = until
		}
		delayed := !fire.IsZero()
		if !delayed {
			fire = original
		}
		key := "item:" + strconv.Itoa(i)
		if q.Group || delayed {
			key = strconv.FormatInt(fire.Unix(), 10)
		}
		index, ok := buckets[key]
		if !ok {
			index = len(result.Buckets)
			buckets[key] = index
			result.Buckets = append(result.Buckets, ReminderBucket{Fire: stamp(fire)})
		}
		result.Buckets[index].Indices = append(result.Buckets[index].Indices, i)
	}
	return result, nil
}
