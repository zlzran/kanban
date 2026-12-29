package workspace

import (
	"testing"
	"time"
)

// A deadline can move a trigger onto another local date. Enumerate even the
// hidden intermediate slots to verify both seek windows and their boundaries.
func FuzzCalendarDeadlinePlacement(f *testing.F) {
	var days []time.Time
	for i, seed := range []struct{ zone, date string }{
		{"America/New_York", "2026-03-08"}, {"America/New_York", "2026-11-01"},
		{"Australia/Lord_Howe", "2026-04-05"}, {"America/Santiago", "2026-09-06"},
		{"Asia/Kathmandu", "2026-02-01"}, {"America/Nuuk", "2026-10-24"},
	} {
		zone, err := time.LoadLocation(seed.zone)
		if err != nil {
			f.Fatal(err)
		}
		civil, err := time.Parse(time.DateOnly, seed.date)
		if err != nil {
			f.Fatal(err)
		}
		days = append(days, nextCivilDayStart(civil.AddDate(0, 0, -1), zone))
		f.Add(uint8(i), uint8(1), uint16(60), uint8(0))
		f.Add(uint8(i), uint8(47), uint16(4000), uint8(12))
	}
	f.Fuzz(func(t *testing.T, index, stride uint8, offset uint16, phase uint8) {
		from := days[int(index)%len(days)]
		until := nextCivilDayStart(from, from.Location())
		due := time.Duration(offset%10080+1) * time.Minute
		step := time.Duration(stride%120+5) * time.Minute
		start := from.Add(-due).Add(time.Duration(phase) * time.Minute % step)
		raw := start.UTC().Format(time.RFC3339)
		rule := Card{ID: "deadline", RepeatStart: &raw, RepeatEnabled: true, Status: "in_progress",
			RepeatUnit: "minute", RepeatInterval: int64(step / time.Minute), RepeatDueEnabled: true,
			RepeatDueUnit: "minute", RepeatDueInterval: int64(due / time.Minute)}
		occupied := map[int64]bool{}
		var want []time.Time
		for at := start; at.Before(until); at = at.Add(step) {
			if at.Minute() == 12 {
				occupied[at.UnixMilli()] = true
				continue
			}
			placement := at
			if at.Format(time.DateOnly) != at.Add(due).Format(time.DateOnly) {
				placement = at.Add(due)
			}
			if !placement.Before(from) && placement.Before(until) {
				want = append(want, at)
			}
		}
		var out CalendarForecast
		appendCalendarForecast(&out, rule, from, until, "today", occupied)
		if out.Limited || len(out.Items) != len(want) {
			t.Fatalf("day %v interval %v due %v: got %d slots, want %d", from, step, due, len(out.Items), len(want))
		}
		for i, item := range out.Items {
			if *item.TriggerAt != want[i].UTC().Format(time.RFC3339) || *item.DueAt != want[i].Add(due).UTC().Format(time.RFC3339) {
				t.Fatalf("day %v: wrong trigger or deadline at %d", from, i)
			}
		}
	})
}

// Compare the preview's jumps over full days with direct elapsed-time enumeration.
// Start several months before the window to cover precision at the inclusive edge.
func FuzzCalendarElapsedForecast(f *testing.F) {
	type window struct {
		zone string
		date string
	}
	windows := []window{
		{"UTC", "2026-04-01"},
		{"America/Santiago", "2026-09-05"},
		{"America/New_York", "2026-11-01"},
		{"Australia/Lord_Howe", "2026-10-03"},
		{"Europe/Berlin", "2026-03-29"},
		{"Africa/Cairo", "2026-04-23"},
		{"Pacific/Apia", "2011-12-29"},
		{"America/Nuuk", "2026-03-28"},
	}
	var anchors []time.Time
	for i, w := range windows {
		zone, err := time.LoadLocation(w.zone)
		if err != nil {
			f.Fatal(err)
		}
		day, err := time.ParseInLocation("2006-01-02", w.date, zone)
		if err != nil {
			f.Fatal(err)
		}
		anchors = append(anchors, day)
		f.Add(uint8(i), uint8(0), uint16(0), uint8(0))
		f.Add(uint8(i), uint8(4), uint16(1), uint8(11))
	}
	f.Fuzz(func(t *testing.T, region, stride uint8, shift uint16, options uint8) {
		from := anchors[int(region)%len(anchors)].Add(time.Duration(shift%720) * time.Minute)
		until := from.Add(74 * time.Hour)
		unit, interval := "minute", time.Minute
		if options&1 != 0 {
			unit, interval = "hour", time.Hour
		}
		step := int64(stride%61) + 1
		period := time.Duration(step) * interval
		first := from.Add(time.Duration(shift%17) * time.Minute % period)
		anchor := first.Add(-(180 * 24 * time.Hour / period) * period)
		raw := anchor.UTC().Format(time.RFC3339)
		rule := Card{ID: "example", RepeatStart: &raw, Status: "in_progress", RepeatEnabled: true,
			RepeatUnit: unit, RepeatInterval: step}
		mode, quota := "month", 24
		if options&2 != 0 {
			mode, quota = "week", 96
		}
		occupied := map[int64]bool{}
		byDay := map[string]int{}
		limited := false
		var want []string
		for at := first; at.Before(until); at = at.Add(period) {
			if options&4 != 0 && at.Minute()%5 == 0 {
				occupied[at.UnixMilli()] = true
				continue
			}
			day := at.Format(time.DateOnly)
			if byDay[day] == quota {
				limited = true
				continue
			}
			byDay[day]++
			want = append(want, at.UTC().Format(time.RFC3339))
		}
		var got CalendarForecast
		appendCalendarForecast(&got, rule, from, until, mode, occupied)
		if len(got.Items) != len(want) || limited != got.Limited {
			t.Fatalf("%v: want %d (limited=%v), got %d (limited=%v)", from, len(want), limited, len(got.Items), got.Limited)
		}
		for i, item := range got.Items {
			if *item.TriggerAt != want[i] {
				t.Fatalf("%v: slot %d: want %s, got %s", from, i, want[i], *item.TriggerAt)
			}
		}
	})
}
