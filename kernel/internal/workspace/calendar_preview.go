package workspace

import (
	"encoding/json"
	"time"
)

// Calendar forecasts are read-only projections. They are never passed to a
// mutation or recorded as instances, and use only rules already in the page.
type TriggerDraft struct {
	Start, Unit         string
	Interval            int64
	Weekdays, MonthDays []int
	Policy              *string
}
type CalendarPreviewQuery struct {
	Draft *TriggerDraft `json:"draft,omitempty"`

	RuleIDs []string `json:"ruleIds"`
	From    string   `json:"from"`
	Until   string   `json:"until"`
	Mode    string   `json:"mode"`
	Zone    string   `json:"zone,omitempty"`
}
type CalendarForecast struct {
	Next    []string `json:"next,omitempty"`
	Items   []Card   `json:"items"`
	Limited bool     `json:"limited"`
}

func (r *Repository) CalendarPreviews(q CalendarPreviewQuery) (CalendarForecast, error) {
	out := CalendarForecast{Items: []Card{}}
	from, e := time.Parse(time.RFC3339Nano, q.From)
	until, e2 := time.Parse(time.RFC3339Nano, q.Until)
	if e != nil || e2 != nil || !until.After(from) || until.Sub(from) > 43*24*time.Hour || len(q.RuleIDs) > 120 {
		return out, ErrInvalidGlobalCardQuery
	}
	if q.Draft != nil {
		zone, err := time.LoadLocation(q.Zone)
		if err != nil {
			return out, ErrInvalidGlobalCardQuery
		}
		return previewTriggers(*q.Draft, from.In(zone))
	}
	if len(q.RuleIDs) == 0 {
		return out, nil
	}
	// Forecasts inherit rule tags but do not display child or reminder counts.
	rules, e := r.loadCardRows(uniqueBoundedIDs(q.RuleIDs, 120), nil, false)
	if e != nil {
		return out, e
	}
	zone := time.Local
	if q.Zone != "" {
		// A mobile process can use UTC while the calendar is in the device's
		// local zone. Date boundaries and floating triggers must use one clock.
		zone, e = time.LoadLocation(q.Zone)
		if e != nil {
			// Foundation also exposes fixed offset identifiers such as GMT+0530.
			if q.Zone != "GMT"+from.Format("-0700") {
				return out, ErrInvalidGlobalCardQuery
			}
			_, offset := from.Zone()
			zone = time.FixedZone(q.Zone, offset)
		}
	}
	existing := map[string]map[int64]bool{}
	for _, rule := range rules {
		if rule.CardType == "recurrence_rule" && rule.LifecycleStatus == "normal" && rule.RepeatEnabled && !rule.RepeatPaused && rule.Status == "in_progress" && rule.RepeatStart != nil {
			existing[rule.ID] = map[int64]bool{}
		}
	}
	if len(existing) == 0 {
		return out, nil
	}
	source, items, e := r.planningSources()
	if e != nil {
		return out, e
	}
	// Bound both the visible interval and any separate earlier deadline
	// interval. Retain exact trigger comparisons inside each surviving run.
	windows := make([][3]string, 0, len(rules)*2)
	for _, rule := range rules {
		if _, ok := existing[rule.ID]; !ok {
			continue
		}
		add := func(left, right time.Time) {
			windows = append(windows, [3]string{rule.ID, left.Add(-48 * time.Hour).Format(time.DateOnly), right.Add(48 * time.Hour).Format(time.DateOnly)})
		}
		add(from, until)
		left, right := earlierPreviewRange(rule, from.In(zone), until.In(zone))
		if left.Before(from) {
			add(left, right)
		}
	}
	data, e := json.Marshal(windows)
	if e != nil {
		return out, e
	}
	sql := `WITH windows(rule,lo,hi) AS MATERIALIZED (SELECT value->>0,value->>1,value->>2 FROM json_each(?))
	SELECT w.rule,c.trigger_at FROM windows w CROSS JOIN ` + items + ` c
	WHERE c.repeat_instance=1 AND c.generated_by_rule_id=w.rule AND c.trigger_at>=w.lo AND c.trigger_at<w.hi`
	if source != items {
		sql += ` UNION ALL SELECT w.rule,s.stamp FROM windows w CROSS JOIN ys_runs r ON r.rule=w.rule
		JOIN boards visible ON visible.id=r.board
		CROSS JOIN ys_slots s ON s.id BETWEEN r.lo AND r.hi AND +s.batch=r.seq
		WHERE substr(r.lo,length(r.rule)+6,8)<replace(w.hi,'-','')
		 AND substr(r.hi,length(r.rule)+6,8)>=replace(w.lo,'-','') AND s.stamp>=w.lo AND s.stamp<w.hi`
	}
	rows, e := r.db.Query(sql, string(data))
	if e != nil {
		return out, e
	}
	defer rows.Close()
	for rows.Next() {
		var id, trigger string
		if e = rows.Scan(&id, &trigger); e != nil {
			return out, e
		}
		if date, ok := parseRecurrenceSlot(trigger, zone); ok {
			existing[id][date.UnixMilli()] = true
		}
	}
	if e = rows.Err(); e != nil {
		return out, e
	}
	for _, rule := range rules {
		if occupied, ok := existing[rule.ID]; ok {
			appendCalendarForecast(&out, rule, from.In(zone), until.In(zone), q.Mode, occupied)
		}
	}
	return out, nil
}

// For a long deadline offset the two windows can be years apart. Do not scan
// the intervening minute slots or spend today's preview budget on them.
func earlierPreviewRange(rule Card, from, until time.Time) (time.Time, time.Time) {
	if !rule.RepeatDueEnabled {
		return from, from
	}
	amount := -max(int64(1), rule.RepeatDueInterval)
	left, err := shiftRecurrenceTime(from, amount, rule.RepeatDueUnit)
	through := until.Add(-time.Millisecond)
	right, endErr := shiftRecurrenceTime(through, amount, rule.RepeatDueUnit)
	if err != nil || endErr != nil || !left.Before(from) {
		return from, from
	}
	// A clamped month offset is many-to-one. January 28 through 31 can all
	// have a deadline on February 28, including when the trigger rule ended.
	if rule.RepeatDueUnit == "month" && recurrenceCivilDate(through).AddDate(0, 0, 1).Day() == 1 {
		last := time.Date(right.Year(), right.Month()+1, 0, 0, 0, 0, 0, time.UTC)
		right = recurrenceWallTime(last, through, from.Location())
	}
	right = right.Add(time.Millisecond)
	if right.After(from) {
		right = from
	}
	return left, right
}

func appendCalendarForecast(out *CalendarForecast, rule Card, from, until time.Time, mode string, occupied map[int64]bool) {
	if rule.RepeatStart == nil || rule.RepeatPaused || !rule.RepeatEnabled || rule.Status != "in_progress" {
		return
	}
	start, ok := parseRecurrenceSlot(*rule.RepeatStart, from.Location())
	if !ok {
		return
	}
	start = start.In(from.Location())
	schedule := recurrenceSchedule{Interval: rule.RepeatInterval, Unit: rule.RepeatUnit, Weekdays: rule.RepeatWeekdays, MonthDays: rule.RepeatMonthDays}
	policy, e := decodeRecurrencePolicy(rule.RepeatPolicy, from.Location())
	if e != nil {
		return
	}
	last, e := policy.deadline(schedule, start)
	if e != nil {
		return
	}
	quota := 1500
	if rule.RepeatUnit == "minute" || rule.RepeatUnit == "hour" {
		if mode == "week" {
			quota = 96
		} else if mode == "month" {
			quota = 24
		}
	}
	left, right := earlierPreviewRange(rule, from, until)
	if left.Before(right) {
		appendCalendarWindow(out, rule, schedule, start, last, left, right, from, until, quota, occupied)
	}
	appendCalendarWindow(out, rule, schedule, start, last, from, until, from, until, quota, occupied)
}

func appendCalendarWindow(out *CalendarForecast, rule Card, schedule recurrenceSchedule, start time.Time, last *time.Time,
	left, right, from, until time.Time, quota int, occupied map[int64]bool) {
	cursor := left.Add(-time.Nanosecond)
	count, day := 0, ""
	for {
		if len(out.Items) >= 2048 {
			out.Limited = true
			return
		}
		at, err := nextRecurrenceOccurrence(schedule, start, cursor)
		if err != nil || !at.After(cursor) || !at.Before(right) || last != nil && at.After(*last) {
			return
		}
		cursor = at
		if occupied[at.UnixMilli()] {
			continue
		}
		if key := at.Format("2006-01-02"); key != day {
			day = key
			count = 0
		}
		if count >= quota {
			out.Limited = true
			end := nextCivilDayStart(at, at.Location()).Add(-time.Nanosecond)
			if !end.After(cursor) {
				return
			}
			cursor = end
			continue
		}
		var deadline *string
		if rule.RepeatDueEnabled {
			due, err := recurrenceOccurrence(at, 1, rule.RepeatDueInterval, rule.RepeatDueUnit)
			if err != nil {
				return
			}
			placement := at
			if at.Year() != due.Year() || at.YearDay() != due.YearDay() {
				placement = due
			}
			if !placement.Before(until) && (rule.RepeatDueUnit == "second" || rule.RepeatDueUnit == "minute" || rule.RepeatDueUnit == "hour") {
				// Elapsed offsets are monotonic. Skip to the next day if later
				// triggers may switch back to same-day placement.
				cursor = nextCivilDayStart(at, at.Location()).Add(-time.Nanosecond)
				if !cursor.After(at) {
					return
				}
				continue
			}
			if placement.Before(from) || !placement.Before(until) {
				continue
			}
			value := due.UTC().Format(time.RFC3339Nano)
			deadline = &value
		}
		item := generatedCardFromRule(rule, occurrenceTimestamp(rule, at), 0, at.UTC().Format(time.RFC3339Nano))
		item.ID = "preview:" + item.ID
		item.TagIDs = []string{}
		item.Flagged = rule.Flagged
		item.DueAt = deadline
		count++
		out.Items = append(out.Items, item)
	}
}

// Preview unsaved settings without creating instances or advancing checkpoints.
func previewTriggers(d TriggerDraft, after time.Time) (CalendarForecast, error) {
	out := CalendarForecast{Items: []Card{}}
	start, ok := parseRecurrenceSlot(d.Start, after.Location())
	if !ok || d.Interval < 1 || d.Interval > 10000 {
		return out, ErrInvalidGlobalCardQuery
	}
	start = start.In(after.Location())
	schedule := recurrenceSchedule{Interval: d.Interval, Unit: d.Unit, Weekdays: d.Weekdays, MonthDays: d.MonthDays}
	policy, err := decodeRecurrencePolicy(d.Policy, after.Location())
	if err != nil {
		return out, err
	}
	last, err := policy.deadline(schedule, start)
	if err != nil {
		return out, err
	}
	for i := 0; i < 5; i++ {
		at, err := nextRecurrenceOccurrence(schedule, start, after)
		if err != nil || !at.After(after) {
			return out, ErrInvalidGlobalCardQuery
		}
		if last != nil && at.After(*last) {
			break
		}
		out.Next = append(out.Next, at.Format(time.RFC3339))
		after = at
	}
	return out, nil
}
