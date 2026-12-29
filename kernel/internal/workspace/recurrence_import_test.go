package workspace

import (
	"testing"
	"time"
)

func TestImportedRecurrenceSlot(t *testing.T) {
	zone := time.FixedZone("local", 8*3600)
	for _, raw := range []string{"2026-08-16 00:40", "2026-08-16 00:40:00"} {
		got, ok := parseRecurrenceSlot(raw, zone)
		if !ok || !got.Equal(time.Date(2026, 8, 16, 0, 40, 0, 0, zone)) {
			t.Fatal(raw, got)
		}
	}
	if _, ok := parseRecurrenceSlot("2026-02-30 00:40", zone); ok {
		t.Fatal("invalid date")
	}
}
