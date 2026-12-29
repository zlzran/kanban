package workspace

import (
	"bufio"
	"encoding/json"
	"os"
	"testing"
	"time"
)

func TestCalendarSlotsAcrossClockChanges(t *testing.T) {
	for _, tc := range []struct{ zone, anchor, expected string }{
		{"America/New_York", "2026-03-08T02:30", "2026-03-08T03:30:00-04:00"},
		{"America/Santiago", "2026-09-06T00:15", "2026-09-06T01:15:00-03:00"},
		{"Europe/Berlin", "2026-10-25T02:30", "2026-10-25T02:30:00+02:00"},
		{"Australia/Lord_Howe", "2026-10-04T02:15", "2026-10-04T02:45:00+11:00"},
	} {
		zone, err := time.LoadLocation(tc.zone)
		if err != nil {
			t.Fatal(err)
		}
		slot, ok := parseRecurrenceSlot(tc.anchor, zone)
		if !ok || slot.Format(time.RFC3339) != tc.expected {
			t.Fatalf("%s: %s became %v", tc.zone, tc.anchor, slot)
		}
		clock, _ := time.Parse("2006-01-02T15:04", tc.anchor)
		start := recurrenceWallTime(clock.AddDate(0, 0, -8), clock, zone)
		for _, unit := range []string{"day", "week", "month"} {
			schedule := recurrenceSchedule{Unit: unit, Interval: 1, Weekdays: []int{int(clock.Weekday())}, MonthDays: []int{clock.Day()}}
			got, err := nextRecurrenceOccurrence(schedule, start, slot.Add(-6*time.Hour))
			if err != nil || !got.Equal(slot) {
				t.Fatalf("%s %s: got %v, want %v (%v)", tc.zone, unit, got, slot, err)
			}
		}
	}
}

func TestMacCalendarDates(t *testing.T) {
	path := os.Getenv("YISHAN_RECURRENCE_CASES")
	if path == "" {
		t.Skip("run node scripts/check-recurrence-zones.mjs to generate the Mac cases")
	}
	input, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer input.Close()
	scanner := bufio.NewScanner(input)
	zones := map[string]*time.Location{}
	excluded := map[string]int{}
	verified := map[string]bool{}
	checked, mismatches, tzDifferences := 0, 0, 0
	for scanner.Scan() {
		var c struct {
			Zone, Key        string
			Noon, After, End int64
			Offsets          [49]int
			Rows             [][5]int64
		}
		if err := json.Unmarshal(scanner.Bytes(), &c); err != nil {
			t.Fatal(err)
		}
		zone := zones[c.Zone]
		if zone == nil {
			zone, err = time.LoadLocation(c.Zone)
			if err != nil {
				t.Fatal(err)
			}
			zones[c.Zone] = zone
		}
		local := func(ms int64) time.Time { return time.UnixMilli(ms).In(zone) }
		noon := local(c.Noon)
		var offsets [49]int
		for i := range offsets {
			_, seconds := noon.Add(time.Duration(i-24) * time.Hour).Zone()
			offsets[i] = -seconds / 60
		}
		anchorMismatch := false
		for _, row := range c.Rows {
			_, seconds := local(row[0]).Zone()
			if int64(-seconds/60) != row[4] {
				anchorMismatch = true
				break
			}
		}
		// Different system and Node tzdata versions can have different legislation.
		if offsets != c.Offsets || anchorMismatch {
			tzDifferences++
			excluded[c.Zone]++
			continue
		}
		verified[c.Zone] = true
		raw := `{"date":"` + c.Key + `"}`
		policy, err := decodeRecurrencePolicy(&raw, zone)
		if err != nil || policy.Through == nil || policy.Through.UnixMilli() != c.End {
			t.Fatalf("%s %s: deadline %v, Mac %v (%v)", c.Zone, c.Key, policy.Through, local(c.End), err)
		}
		for _, row := range c.Rows {
			for i, unit := range []string{"day", "week", "month"} {
				schedule := recurrenceSchedule{Unit: unit, Interval: 1, Weekdays: []int{int(noon.Weekday())}, MonthDays: []int{noon.Day()}}
				got, err := nextRecurrenceOccurrence(schedule, local(row[0]), local(c.After))
				checked++
				if err != nil || got.UnixMilli() != row[i+1] {
					if mismatches < 8 {
						t.Logf("%s %s from %v: got %v, Mac %v (%v)", c.Zone, unit, local(row[0]), got, local(row[i+1]), err)
					}
					mismatches++
				}
			}
		}
	}
	if err := scanner.Err(); err != nil {
		t.Fatal(err)
	}
	if len(excluded) > 0 {
		t.Logf("Dates excluded because timezone rules differ, by zone: %v", excluded)
		for zone := range excluded {
			if !verified[zone] {
				t.Logf("No comparable dates for %s", zone)
			}
		}
	}
	t.Logf("%d of %d zones compared, %d comparisons, %d different, %d days with different time zone data", len(verified), len(zones), checked, mismatches, tzDifferences)
	if checked == 0 || mismatches != 0 {
		t.Fail()
	}
}
