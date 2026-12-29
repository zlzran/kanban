package workspace

import (
	"encoding/json"
	"strconv"
	"testing"
)

func TestUntimedFocus(t *testing.T) {
	s := FocusState{CardID: "a", TargetType: "card", Untimed: true}
	if !validFocusState(s) {
		t.Fatal("untimed card refused")
	}
	if ms, ok := focusElapsed(s, ""); !ok || ms != 0 {
		t.Fatal("untimed should count without time")
	}
	s.Running = true
	if validFocusState(s) {
		t.Fatal("untimed clock running")
	}
	s.Running = false
	s.TargetType = "global"
	if validFocusState(s) {
		t.Fatal("untimed quick focus")
	}
}

func TestFocusElapsedBoundary(t *testing.T) {
	state := FocusState{DurationMS: 1800000, RemainingMS: 1740001}
	if ms, ok := focusElapsed(state, ""); ok || ms != 59999 {
		t.Fatal(ms, ok)
	}
	state.RemainingMS = 1740000
	if ms, ok := focusElapsed(state, ""); !ok || ms != 60000 {
		t.Fatal(ms, ok)
	}
	prior := float64(500)
	state.ElapsedMS = &prior
	if ms, ok := focusElapsed(state, ""); ok || ms != 500 {
		t.Fatal(ms, ok)
	}
	state.Running = true
	state.StartedAt = 1000
	if ms, ok := focusElapsed(state, "1970-01-01T01:00:01Z"); !ok || ms != 3600500 {
		t.Fatal(ms, ok)
	}
}

func TestSixtyUnfinishedFocusSessions(t *testing.T) {
	state := FocusState{CardID: "a", Running: true}
	for i := 0; i < 59; i++ {
		id := strconv.Itoa(i)
		state.PausedSessions = append(state.PausedSessions, FocusState{CardID: id})
	}
	if !withinFocusLimit("", state) {
		t.Fatal("sixty sessions should fit")
	}
	state.PausedSessions = append(state.PausedSessions, FocusState{CardID: "g"})
	if withinFocusLimit("", state) {
		t.Fatal("61st session accepted")
	}
	old, err := json.Marshal(state)
	if err != nil {
		t.Fatal(err)
	}
	state.CardID, state.PausedSessions[0].CardID = "0", "a"
	if !withinFocusLimit(string(old), state) {
		t.Fatal("legacy switch refused")
	}
	state.PausedSessions[0].CardID = "new"
	if withinFocusLimit(string(old), state) {
		t.Fatal("legacy queue accepted a new target")
	}
}
