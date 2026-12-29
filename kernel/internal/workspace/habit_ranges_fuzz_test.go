package workspace

import (
	"testing"
	"time"
)

// Compare the sparse mobile history accumulator against a day-by-day walk.
// Include dates when a user corrected an earlier check-in or cleared its value.
func FuzzHabitHistory(f *testing.F) {
	f.Add(uint16(2024), uint16(366), uint32(0x70000001), byte(9), []byte{1, 0, 2, 3, 1, 1})
	f.Add(uint16(2100), uint16(91), uint32(0x7f), byte(0), []byte{0, 1})
	f.Add(uint16(2000), uint16(59), uint32(0x10000000), byte(3), []byte{1})
	f.Fuzz(func(t *testing.T, year, length uint16, mask uint32, shift byte, edits []byte) {
		if len(edits) == 0 {
			return
		}
		year = 1800 + year%400
		first := time.Date(int(year), 1, 1, 0, 0, 0, 0, time.UTC)
		n := int(length%800) + 1
		key := func(i int) string { return first.AddDate(0, 0, i).Format(time.DateOnly) }
		h := Habit{StartDate: key(int(shift % 19))}
		if shift&2 != 0 {
			end := key(n - 1 - int(shift%17))
			h.EndDate = &end
		}
		for i := 0; i < 31; i++ {
			if mask&(1<<i) != 0 {
				if shift&1 != 0 {
					h.MonthDays = append(h.MonthDays, i+1)
				} else if i < 7 {
					h.Weekdays = append(h.Weekdays, i)
				}
			}
		}
		if len(h.MonthDays)+len(h.Weekdays) == 0 {
			h.Weekdays = []int{0}
		}
		start := int(shift) % n
		end := n - 1 - int(mask%uint32(n-start))
		out := HabitWithStats{Habit: h}
		a := newHabitAccumulator(&out, key(n-1), key(start), key(end))
		var planned, completed, running, longest, p30, c30 int64
		var total float64
		for i := 0; i < n; i++ {
			day := key(i)
			val := edits[i%len(edits)] % 4
			done := val >= 2
			if val != 0 || i%2 == 0 {
				a.add(day, float64(val), done)
			}
			if !habitScheduled(h, day) {
				continue
			}
			if i >= start && i <= end {
				planned++
				total += float64(val)
				if done {
					completed++
				}
			}
			if i >= n-30 {
				p30++
				if done {
					c30++
				}
			}
			if done {
				running++
				longest = max(longest, running)
			} else if i != n-1 {
				running = 0
			}
		}
		a.finish()
		rate := func(count, base int64) float64 {
			if base == 0 {
				return 0
			}
			return float64(count) / float64(base)
		}
		if out.StatisticsPlannedDays != planned || out.StatisticsCompletedDays != completed || out.StatisticsTotalValue != total ||
			out.CurrentStreak != running || out.LongestStreak != longest || out.CompletionRate30 != rate(c30, p30) || out.StatisticsCompletionRate != rate(completed, planned) {
			t.Fatalf("%+v want planned=%d completed=%d value=%v current=%d longest=%d last30=%d/%d", out, planned, completed, total, running, longest, c30, p30)
		}
	})
}
