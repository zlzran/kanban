package workspace

import (
	"testing"
	"time"
)

func TestDraftPreviewPolicy(t *testing.T) {
	p := `{"count":3}`
	d := TriggerDraft{Start: "2026-01-01T08:00:00", Unit: "day", Interval: 1, Policy: &p}
	got, e := previewTriggers(d, time.Date(2026, 1, 1, 8, 0, 0, 0, time.UTC))
	if e != nil || len(got.Next) != 2 || got.Next[0] != "2026-01-02T08:00:00Z" {
		t.Fatalf("%v %v", got, e)
	}
}
