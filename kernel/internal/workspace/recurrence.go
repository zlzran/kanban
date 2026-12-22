package workspace

import (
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

// planRecurrenceExpansion derives only the bounded mutation set for one rule.
// Persistence consumes this plan in a single transaction in the next layer.
func planRecurrenceExpansion(rule Card, children []Card, start, at time.Time) (recurrenceExpansionPlan, error) {
	if !rule.RepeatEnabled || rule.RepeatPaused || rule.Status != "in_progress" {
		return recurrenceExpansionPlan{}, nil
	}
	schedule := recurrenceSchedule{Interval: rule.RepeatInterval, Unit: rule.RepeatUnit,
		Weekdays: rule.RepeatWeekdays, MonthDays: rule.RepeatMonthDays}
	existing := map[string]bool{}
	active := 0
	hasFuture := false
	plan := recurrenceExpansionPlan{}
	for _, child := range children {
		if !child.RepeatInstance || child.GeneratedByRuleID == nil || *child.GeneratedByRuleID != rule.ID || child.TriggerAt == nil {
			continue
		}
		trigger, ok := parseScheduleTimestamp(child.TriggerAt)
		if !ok {
			continue
		}
		existing[occurrenceTimestamp(rule, trigger)] = true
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
	cursor := start.Add(-time.Nanosecond)
	for count := 0; count < 500; count++ {
		occurrence, err := nextRecurrenceOccurrence(schedule, start, cursor)
		if err != nil {
			return recurrenceExpansionPlan{}, err
		}
		if occurrence.After(at) {
			break
		}
		if !existing[occurrenceTimestamp(rule, occurrence)] {
			plan.MissingOccurrences = append(plan.MissingOccurrences, occurrence)
			existing[occurrenceTimestamp(rule, occurrence)] = true
			active++
		}
		cursor = occurrence
	}
	futureCursor := at
	for attempts := 0; (active < 2 || !hasFuture) && attempts < 500; attempts++ {
		occurrence, err := nextRecurrenceOccurrence(schedule, start, futureCursor)
		if err != nil {
			return recurrenceExpansionPlan{}, err
		}
		futureCursor = occurrence
		if existing[occurrenceTimestamp(rule, occurrence)] {
			continue
		}
		plan.MissingOccurrences = append(plan.MissingOccurrences, occurrence)
		existing[occurrenceTimestamp(rule, occurrence)] = true
		active++
		hasFuture = true
	}
	return plan, nil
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
		index := int64(math.Floor(float64(after.Sub(start)) / (float64(interval) * float64(unitDuration))))
		index++
		if index < 0 {
			index = 0
		}
		return recurrenceOccurrence(start, index, interval, schedule.Unit)
	case "day":
		index := int64(math.Floor(float64(after.Sub(start))/float64(24*time.Hour))) - 1
		if index < 0 {
			index = 0
		}
		for {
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
		anchorWeekStart := localMidnight(start).AddDate(0, 0, -int(start.Weekday()))
		cursor := time.Date(after.Year(), after.Month(), after.Day(), start.Hour(), start.Minute(), start.Second(), start.Nanosecond(), start.Location())
		for offset := 0; offset < 366000; offset++ {
			occurrence := cursor.AddDate(0, 0, offset)
			weekStart := localMidnight(occurrence).AddDate(0, 0, -int(occurrence.Weekday()))
			elapsedWeeks := int64(math.Round(weekStart.Sub(anchorWeekStart).Hours() / (7 * 24)))
			if occurrence.After(after) && !occurrence.Before(start) && elapsedWeeks >= 0 &&
				containsInt(weekdays, int(occurrence.Weekday())) && elapsedWeeks%interval == 0 {
				return occurrence, nil
			}
		}
	case "month":
		monthDays := normalizedRecurrenceDays(schedule.MonthDays, start.Day(), 1, 31)
		for monthOffset := 0; monthOffset < 120000; monthOffset++ {
			month := time.Date(after.Year(), after.Month()+time.Month(monthOffset), 1,
				start.Hour(), start.Minute(), start.Second(), start.Nanosecond(), start.Location())
			elapsedMonths := int64((month.Year()-start.Year())*12 + int(month.Month()) - int(start.Month()))
			if elapsedMonths < 0 || elapsedMonths%interval != 0 {
				continue
			}
			lastDay := time.Date(month.Year(), month.Month()+1, 0, 0, 0, 0, 0, start.Location()).Day()
			for _, day := range monthDays {
				if day > lastDay {
					continue
				}
				occurrence := time.Date(month.Year(), month.Month(), day, start.Hour(), start.Minute(), start.Second(), start.Nanosecond(), start.Location())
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
	amount := interval * index
	switch unit {
	case "second":
		return time.Date(start.Year(), start.Month(), start.Day(), start.Hour(), start.Minute(), start.Second()+int(amount), start.Nanosecond(), start.Location()), nil
	case "minute":
		return time.Date(start.Year(), start.Month(), start.Day(), start.Hour(), start.Minute()+int(amount), start.Second(), start.Nanosecond(), start.Location()), nil
	case "hour":
		return time.Date(start.Year(), start.Month(), start.Day(), start.Hour()+int(amount), start.Minute(), start.Second(), start.Nanosecond(), start.Location()), nil
	case "day":
		return start.AddDate(0, 0, int(amount)), nil
	case "week":
		return start.AddDate(0, 0, int(amount*7)), nil
	case "month":
		monthStart := time.Date(start.Year(), start.Month()+time.Month(amount), 1, start.Hour(), start.Minute(), start.Second(), start.Nanosecond(), start.Location())
		lastDay := time.Date(monthStart.Year(), monthStart.Month()+1, 0, 0, 0, 0, 0, start.Location()).Day()
		day := start.Day()
		if day > lastDay {
			day = lastDay
		}
		return time.Date(monthStart.Year(), monthStart.Month(), day, start.Hour(), start.Minute(), start.Second(), start.Nanosecond(), start.Location()), nil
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
	if unit == "month" {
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

func containsInt(values []int, target int) bool {
	for _, value := range values {
		if value == target {
			return true
		}
	}
	return false
}

func localMidnight(value time.Time) time.Time {
	return time.Date(value.Year(), value.Month(), value.Day(), 0, 0, 0, 0, value.Location())
}
