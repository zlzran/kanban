package workspace

import (
	"encoding/json"
	"errors"
	"math"
	"sort"
	"time"
)

var errInvalidRecurrence = errors.New("invalid recurrence")

type recurrenceSchedule struct {
	Interval  int64
	Unit      string
	Weekdays  []int
	MonthDays []int
}

type recurrenceExpansionPlan struct {
	MissingOccurrences []time.Time
	ExpiredInstanceIDs []string
}

type recurrencePolicy struct {
	Through *time.Time
	Count   *int64
}

func (p recurrencePolicy) deadline(schedule recurrenceSchedule, start time.Time) (*time.Time, error) {
	if p.Count == nil {
		return p.Through, nil
	}
	count := *p.Count
	if count < 1 || count > 10000 {
		return nil, errInvalidRecurrence
	}
	var last time.Time
	var err error
	if schedule.Unit == "week" || schedule.Unit == "month" {
		last = start.Add(-time.Nanosecond)
		for i := int64(0); i < count; i++ {
			last, err = nextRecurrenceOccurrence(schedule, start, last)
			if err != nil || (p.Through != nil && last.After(*p.Through)) {
				return p.Through, err
			}
		}
	} else {
		last, err = recurrenceOccurrence(start, count-1, schedule.Interval, schedule.Unit)
	}
	if p.Through != nil && last.After(*p.Through) {
		return p.Through, err
	}
	return &last, err
}

// planRecurrenceExpansion derives only the bounded mutation set for one rule.
// Persistence consumes this plan in a single transaction in the next layer.
func planRecurrenceExpansion(rule Card, children []Card, start, at time.Time) (recurrenceExpansionPlan, error) {
	policy, err := decodeRecurrencePolicy(rule.RepeatPolicy, time.Local)
	if err != nil {
		return recurrenceExpansionPlan{}, err
	}
	return planWithRecurrencePolicy(rule, children, start, at, policy)
}

func decodeRecurrencePolicy(raw *string, zone *time.Location) (recurrencePolicy, error) {
	if raw == nil {
		return recurrencePolicy{}, nil
	}
	var data struct {
		Date   *string `json:"date"`
		Count  *int64  `json:"count"`
		Missed string  `json:"missed"`
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal([]byte(*raw), &fields) != nil || fields == nil {
		return recurrencePolicy{}, errInvalidRecurrence
	}
	for key, value := range fields {
		if (key != "count" && key != "date" && key != "missed") || string(value) == "null" {
			return recurrencePolicy{}, errInvalidRecurrence
		}
	}
	if json.Unmarshal([]byte(*raw), &data) != nil || (fields["missed"] != nil && data.Missed == "") || (data.Count != nil && (*data.Count < 1 || *data.Count > 10000)) ||
		(data.Missed != "" && data.Missed != "all" && data.Missed != "skip" && data.Missed != "latest") {
		return recurrencePolicy{}, errInvalidRecurrence
	}
	policy := recurrencePolicy{Count: data.Count}
	if data.Date != nil {
		day, err := time.Parse(time.DateOnly, *data.Date)
		if err != nil {
			return recurrencePolicy{}, errInvalidRecurrence
		}
		end := nextCivilDayStart(day, zone).Add(-time.Millisecond)
		if end.Format(time.DateOnly) != *data.Date {
			return recurrencePolicy{}, errInvalidRecurrence
		}
		policy.Through = &end
	}
	return policy, nil
}

func planWithRecurrencePolicy(rule Card, children []Card, start, at time.Time, policy recurrencePolicy) (recurrenceExpansionPlan, error) {
	instances := make([]recurrenceInstance, 0, len(children))
	for i := range children {
		child := &children[i]
		if child.RepeatInstance && child.GeneratedByRuleID != nil && *child.GeneratedByRuleID == rule.ID {
			instances = append(instances, recurrenceInstance{child.ID, child.Status, child.TriggerAt, child.RepeatCycleInterval, child.RepeatCycleUnit})
		}
	}
	return planInstances(rule, instances, start, at, policy)
}

// Keep only the five scheduling fields while scanning a long-running rule.
type recurrenceInstance struct {
	ID, Status          string
	TriggerAt           *string
	RepeatCycleInterval *int64
	RepeatCycleUnit     *string
}

func planInstances(rule Card, children []recurrenceInstance, start, at time.Time, policy recurrencePolicy) (recurrenceExpansionPlan, error) {
	if !rule.RepeatEnabled || rule.RepeatPaused || rule.Status != "in_progress" {
		return recurrenceExpansionPlan{}, nil
	}
	schedule := recurrenceSchedule{Interval: rule.RepeatInterval, Unit: rule.RepeatUnit,
		Weekdays: rule.RepeatWeekdays, MonthDays: rule.RepeatMonthDays}
	existing := make(map[string]bool, len(children))
	active := 0
	hasFuture := false
	plan := recurrenceExpansionPlan{}
	for _, child := range children {
		if child.TriggerAt == nil {
			continue
		}
		trigger, ok := parseRecurrenceSlot(*child.TriggerAt, start.Location())
		if !ok {
			continue
		}
		existing[occurrenceTimestamp(rule, trigger.In(start.Location()))] = true
		unfinished := child.Status != "done" && child.Status != "staged" && child.Status != "abandoned" && child.Status != "deleted"
		if unfinished {
			active++
			if trigger.After(at) {
				hasFuture = true
			}
		}
		if rule.RepeatAutoAbandonEnabled && child.Status == "in_progress" {
			interval := rule.RepeatInterval
			unit := rule.RepeatUnit
			if child.RepeatCycleInterval != nil {
				interval = *child.RepeatCycleInterval
			}
			if child.RepeatCycleUnit != nil {
				unit = *child.RepeatCycleUnit
			}
			if recurrenceInstanceExpired(trigger, at, rule.RepeatAutoAbandonAfter, interval, unit) {
				plan.ExpiredInstanceIDs = append(plan.ExpiredInstanceIDs, child.ID)
				active--
			}
		}
	}
	_, _, err := fillSlots(&plan, rule, schedule, policy, start, at, start.Add(-time.Nanosecond), active, hasFuture, 498, math.MaxInt, func(slot string) (bool, error) { return existing[slot], nil })
	return plan, err
}

// Only elapsed slots verified present or scheduled in this transaction may
// advance the cursor. The preview of future instances never advances it.
func fillSlots(plan *recurrenceExpansionPlan, rule Card, schedule recurrenceSchedule, policy recurrencePolicy,
	start, at, cursor time.Time, active int, hasFuture bool, budget, steps int, exists func(string) (bool, error)) (time.Time, bool, error) {
	end, err := policy.deadline(schedule, start)
	if err != nil {
		return cursor, false, err
	}
	planned := map[string]bool{}
	add := func(t time.Time) error {
		slot := occurrenceTimestamp(rule, t)
		if planned[slot] {
			return nil
		}
		found, e := exists(slot)
		if e != nil {
			return e
		}
		if !found {
			plan.MissingOccurrences = append(plan.MissingOccurrences, t)
			planned[slot] = true
			active++
			if t.After(at) {
				hasFuture = true
			}
		}
		return nil
	}
	for ; steps > 0; steps-- {
		next, e := nextRecurrenceOccurrence(schedule, start, cursor)
		if e != nil || !next.After(cursor) {
			return cursor, false, errInvalidRecurrence
		}
		if next.After(at) || (end != nil && next.After(*end)) {
			break
		}
		if e = add(next); e != nil {
			return cursor, false, e
		}
		cursor = next
		if len(plan.MissingOccurrences) >= budget {
			return cursor, true, nil
		}
	}
	if steps == 0 {
		return cursor, true, nil
	}
	future := at
	for attempts := 0; (active < 2 || !hasFuture) && attempts < 500; attempts++ {
		next, e := nextRecurrenceOccurrence(schedule, start, future)
		if e != nil || !next.After(future) {
			return cursor, false, errInvalidRecurrence
		}
		if end != nil && next.After(*end) {
			break
		}
		future = next
		if e = add(next); e != nil {
			return cursor, false, e
		}
		if len(plan.MissingOccurrences) >= budget {
			return cursor, active < 2 || !hasFuture, nil
		}
	}
	return cursor, false, nil
}

// nextRecurrenceOccurrence is the Kernel authority for the first occurrence
// strictly after the cursor. All calendar arithmetic stays in the anchor's
// location so DST and local wall-clock trigger times remain intact.
func nextRecurrenceOccurrence(schedule recurrenceSchedule, start, after time.Time) (time.Time, error) {
	interval := schedule.Interval
	if interval < 1 {
		interval = 1
	}
	switch schedule.Unit {
	case "minute", "hour":
		unitDuration := time.Minute
		if schedule.Unit == "hour" {
			unitDuration = time.Hour
		}
		if after.Before(start) {
			return start, nil
		}
		// A query begins one nanosecond before its inclusive lower bound.
		// Converting old anchors to float64 rounds that nanosecond away.
		index := int64(after.Sub(start)/unitDuration)/interval + 1
		return recurrenceOccurrence(start, index, interval, schedule.Unit)
	case "day":
		index := int64(math.Floor(float64(after.Sub(start))/(float64(interval)*float64(24*time.Hour)))) - 1
		if index < 0 {
			index = 0
		}
		for attempts := 0; attempts < 8; attempts++ {
			occurrence, err := recurrenceOccurrence(start, index, interval, "day")
			if err != nil {
				return time.Time{}, err
			}
			if occurrence.After(after) {
				return occurrence, nil
			}
			index++
		}
	case "week":
		weekdays := normalizedRecurrenceDays(schedule.Weekdays, int(start.Weekday()), 0, 6)
		anchorWeekStart := recurrenceCivilDate(start).AddDate(0, 0, -int(start.Weekday()))
		// Jump to the next eligible week. Duration.Sub saturates after 292 years,
		// so compare local week starts in Unix seconds instead.
		local := after.In(start.Location())
		week := recurrenceCivilDate(local).AddDate(0, 0, -int(local.Weekday()))
		elapsed := int64(math.Round(float64(week.Unix()-anchorWeekStart.Unix()) / 604800))
		first := int64(0)
		if elapsed > 0 {
			first = (elapsed-1)/interval + 1
		}
		for cycle := first; cycle <= first+1 && cycle <= 522000/interval; cycle++ {
			for _, day := range weekdays {
				date := anchorWeekStart.AddDate(0, 0, int(cycle*interval*7)+day)
				occurrence := recurrenceWallTime(date, start, start.Location())
				if occurrence.Year() <= 9999 && occurrence.After(after) && !occurrence.Before(start) {
					return occurrence, nil
				}
			}
		}
	case "month":
		monthDays := normalizedRecurrenceDays(schedule.MonthDays, start.Day(), 1, 31)
		after = after.In(start.Location())
		months := int64((after.Year()-start.Year())*12 + int(after.Month()) - int(start.Month()))
		first := int64(0)
		if months > 0 {
			first = (months-1)/interval + 1
		}
		for cycle := first; cycle <= first+4800; cycle++ {
			if cycle > 120000/interval {
				break
			}
			monthOffset := int(cycle*interval - months)
			month := time.Date(after.Year(), after.Month()+time.Month(monthOffset), 1, 0, 0, 0, 0, time.UTC)
			elapsedMonths := int64((month.Year()-start.Year())*12 + int(month.Month()) - int(start.Month()))
			if elapsedMonths < 0 || elapsedMonths%interval != 0 {
				continue
			}
			lastDay := month.AddDate(0, 1, -1).Day()
			for _, day := range monthDays {
				if day > lastDay {
					continue
				}
				occurrence := recurrenceWallTime(month.AddDate(0, 0, day-1), start, start.Location())
				if occurrence.After(after) && !occurrence.Before(start) {
					return occurrence, nil
				}
			}
		}
	default:
		return time.Time{}, errInvalidRecurrence
	}
	return time.Time{}, errInvalidRecurrence
}

func recurrenceOccurrence(start time.Time, index, interval int64, unit string) (time.Time, error) {
	if interval < 1 {
		interval = 1
	}
	if index < 0 || index > math.MaxInt64/interval {
		return time.Time{}, errInvalidRecurrence
	}
	return shiftRecurrenceTime(start, interval*index, unit)
}

// Calendar previews also need to find earlier triggers whose due time is visible.
func shiftRecurrenceTime(start time.Time, amount int64, unit string) (time.Time, error) {
	switch unit {
	case "minute", "hour", "second":
		duration := map[string]time.Duration{"minute": time.Minute, "hour": time.Hour, "second": time.Second}[unit]
		if amount > math.MaxInt64/int64(duration) || amount < math.MinInt64/int64(duration) {
			return time.Time{}, errInvalidRecurrence
		}
		return start.Add(time.Duration(amount) * duration), nil
	case "day", "week":
		if unit == "week" {
			if amount > 522000 || amount < -522000 {
				return time.Time{}, errInvalidRecurrence
			}
			amount *= 7
		}
		if amount > 3652500 || amount < -3652500 {
			return time.Time{}, errInvalidRecurrence
		}
		date := recurrenceCivilDate(start).AddDate(0, 0, int(amount))
		return recurrenceWallTime(date, start, start.Location()), nil
	case "month":
		if amount > 120000 || amount < -120000 {
			return time.Time{}, errInvalidRecurrence
		}
		monthStart := time.Date(start.Year(), start.Month()+time.Month(amount), 1, 0, 0, 0, 0, time.UTC)
		day := min(start.Day(), monthStart.AddDate(0, 1, -1).Day())
		return recurrenceWallTime(monthStart.AddDate(0, 0, day-1), start, start.Location()), nil
	default:
		return time.Time{}, errInvalidRecurrence
	}
}

func recurrenceInstanceExpired(trigger, at time.Time, threshold, interval int64, unit string) bool {
	if at.Before(trigger) {
		return false
	}
	if threshold < 1 {
		threshold = 1
	}
	if interval < 1 {
		interval = 1
	}
	if unit == "month" || unit == "day" || unit == "week" {
		expiresAt, err := recurrenceOccurrence(trigger, threshold, interval, unit)
		return err == nil && !expiresAt.After(at)
	}
	unitDuration := map[string]time.Duration{
		"minute": time.Minute, "hour": time.Hour, "day": 24 * time.Hour, "week": 7 * 24 * time.Hour,
	}[unit]
	if unitDuration == 0 {
		return false
	}
	return int64(math.Floor(float64(at.Sub(trigger))/(float64(interval)*float64(unitDuration)))) >= threshold
}

func normalizedRecurrenceDays(values []int, fallback, minimum, maximum int) []int {
	seen := map[int]bool{}
	result := make([]int, 0, len(values))
	for _, value := range values {
		if value < minimum || value > maximum || seen[value] {
			continue
		}
		seen[value] = true
		result = append(result, value)
	}
	if len(result) == 0 {
		result = append(result, fallback)
	}
	sort.Ints(result)
	return result
}

// Avoid shifting a week of selected days when a local midnight does not exist.
func recurrenceCivilDate(value time.Time) time.Time {
	return time.Date(value.Year(), value.Month(), value.Day(), 0, 0, 0, 0, time.UTC)
}

// Match JS Date: choose the earlier pass of a fold and advance by the gap.
// Go's time.Date may normalize a nonexistent clock time in either direction.
func recurrenceWallTime(day, clock time.Time, zone *time.Location) time.Time {
	y, m, d := day.Date()
	h, minute, sec := clock.Clock()
	ns := clock.Nanosecond()
	value := time.Date(y, m, d, h, minute, sec, ns, zone)
	_, offset := value.Zone()
	requested := time.Date(y, m, d, h, minute, sec, ns, time.UTC)
	delta := requested.Unix() - (value.Unix() + int64(offset))
	if delta > 0 {
		return value.Add(time.Duration(delta) * time.Second)
	}
	return firstPass(value)
}

// nextCivilDayStart uses the supplied date fields, not its instant. Walk constant
// offset segments so that a missing midnight starts at the transition itself,
// a repeated midnight uses its first pass, and a skipped date advances safely.
func nextCivilDayStart(day time.Time, zone *time.Location) time.Time {
	y, m, d := day.Date()
	target := time.Date(y, m, d+1, 0, 0, 0, 0, time.UTC)
	at := target.Add(-24 * time.Hour).In(zone)
	for {
		_, offset := at.Zone()
		candidate := target.Add(-time.Duration(offset) * time.Second).In(zone)
		if !candidate.After(at) {
			return at
		}
		_, end := at.ZoneBounds()
		if end.IsZero() || !end.After(at) || end.After(candidate) {
			return candidate
		}
		at = end
	}
}
