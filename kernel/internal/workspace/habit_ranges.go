package workspace

import "time"

// Dates are civil days. Count whole weeks in constant time and visit only
// months for monthly plans, skipping impossible dates such as February 31.
func plannedDays(h Habit, first, last string) int64 {
	first = max(first, h.StartDate)
	if h.EndDate != nil {
		last = min(last, *h.EndDate)
	}
	if first > last {
		return 0
	}
	from, e := time.Parse(time.DateOnly, first)
	if e != nil {
		return 0
	}
	to, e := time.Parse(time.DateOnly, last)
	if e != nil {
		return 0
	}
	var count int64
	if len(h.MonthDays) == 0 {
		days := (to.Unix()-from.Unix())/86400 + 1
		for _, w := range h.Weekdays {
			offset := int64((w - int(from.Weekday()) + 7) % 7)
			if offset < days {
				count += 1 + (days-1-offset)/7
			}
		}
		return count
	}
	for m := time.Date(from.Year(), from.Month(), 1, 0, 0, 0, 0, time.UTC); !m.After(to); m = m.AddDate(0, 1, 0) {
		lo, hi := 1, m.AddDate(0, 1, -1).Day()
		if m.Before(from) {
			lo = from.Day()
		}
		if m.Year() == to.Year() && m.Month() == to.Month() {
			hi = to.Day()
		}
		for _, d := range h.MonthDays {
			if d >= lo && d <= hi {
				count++
			}
		}
	}
	return count
}

type habitAccumulator struct {
	out                                 *HabitWithStats
	today, start, end, last, monthStart string
	running, done30                     int64
}

func newHabitAccumulator(out *HabitWithStats, today, start, end string) *habitAccumulator {
	out.StatisticsPlannedDays = plannedDays(out.Habit, start, end)
	return &habitAccumulator{out: out, today: today, start: start, end: end, monthStart: habitStatisticsStart(today, "30d")}
}
func (a *habitAccumulator) add(day string, value float64, done bool) {
	h := a.out
	if !habitScheduled(h.Habit, day) {
		return
	}
	if day >= a.start && day <= a.end {
		h.StatisticsTotalValue += max(0, value)
		if done {
			h.StatisticsCompletedDays++
		}
	}
	if !done {
		return
	}
	if day >= a.monthStart {
		a.done30++
	}
	// Inclusive endpoints are both completions. Any extra scheduled day breaks the run.
	if a.last != "" && plannedDays(h.Habit, a.last, day) > 2 {
		a.running = 0
	}
	a.running++
	a.last = day
	h.LongestStreak = max(h.LongestStreak, a.running)
}
func (a *habitAccumulator) finish() {
	h := a.out
	if a.last != "" {
		allowed := int64(1)
		if a.last != a.today && habitScheduled(h.Habit, a.today) {
			allowed++
		}
		if plannedDays(h.Habit, a.last, a.today) <= allowed {
			h.CurrentStreak = a.running
		}
	}
	if n := plannedDays(h.Habit, a.monthStart, a.today); n > 0 {
		h.CompletionRate30 = float64(a.done30) / float64(n)
	}
	if n := float64(h.StatisticsPlannedDays); n > 0 {
		h.StatisticsCompletionRate = float64(h.StatisticsCompletedDays) / n
		h.StatisticsAverageValue = h.StatisticsTotalValue / n
	}
}
