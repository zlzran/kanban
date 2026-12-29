package workspace

import (
	"encoding/json"
	"testing"
)

func TestTagMoveOnlyMapsChangedCombinations(t *testing.T) {
	var q TagMove
	err := json.Unmarshal([]byte(`{"categories":["a","b"],"targets":["x",null],"current":["external","deep","y"],"tags":[{"id":"x","parentId":"a"},{"id":"deep","parentId":"x"},{"id":"y","parentId":"b"},{"id":"a","parentId":"deep"}],"mappings":{"x|unassigned":"done"}}`), &q)
	if err != nil {
		t.Fatal(err)
	}
	change, err := PlanTagMove(q)
	if err != nil || change.Status != "done" || len(change.Add) != 0 || len(change.Remove) != 1 || change.Remove[0] != "y" {
		t.Fatal(change, err)
	}
	q.Current = []string{"external", "deep"}
	if v, e := PlanTagMove(q); e != nil || v.Status != "" || len(v.Add)+len(v.Remove) > 0 {
		t.Fatal("dropping in the same displayed column rewrote a descendant", v, e)
	}
	q.Current = []string{"external", "x"}
	if v, e := PlanTagMove(q); e != nil || v.Status != "" || len(v.Add)+len(v.Remove) > 0 {
		t.Fatal(v, e)
	}
	q.Targets[0] = nil
	if v, e := PlanTagMove(q); e != nil || v.Status != "" || len(v.Remove) != 1 {
		t.Fatal(v, e)
	}
	q.Targets[1] = &q.Current[1]
	if _, e := PlanTagMove(q); e == nil {
		t.Fatal("wrong category accepted")
	}
}

func TestReminderQuietDSTAndGrouping(t *testing.T) {
	for _, tc := range []struct{ now, end, want string }{
		{"2026-03-08T06:00:00Z", "02:30", "2026-03-08T07:30:00.000Z"},
		{"2026-11-01T04:30:00Z", "01:30", "2026-11-01T05:30:00.000Z"},
	} {
		q := ReminderPlanQuery{Zone: "America/New_York", Quiet: true, Start: "22:00", End: tc.end, Now: tc.now, Triggers: []string{tc.now, tc.now}}
		v, e := PlanReminders(q)
		if e != nil || v.Until != tc.want || len(v.Buckets) != 1 || v.Buckets[0].Fire != tc.want {
			t.Fatal(v, e)
		}
		q.Quiet = false
		if p, e := PlanReminders(q); e != nil || len(p.Buckets) != 2 || p.Until != "" {
			t.Fatal(p, e)
		}
		q.Group = true
		if p, e := PlanReminders(q); e != nil || len(p.Buckets) != 1 {
			t.Fatal(p, e)
		}
	}
}

func TestSmartRefillDoesNotConsumeDeferredPositionsOnRefresh(t *testing.T) {
	pool := []*choice{}
	for _, id := range []string{"1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "20"} {
		pool = append(pool, &choice{rankedNow: rankedNow{row: nowRow{id: id}}})
	}
	_, ids, _, _ := rankNow(pool, nowBatch{}, false)
	b := nowBatch{IDs: ids, Seen: ids, Deferred: []deferredPick{{ID: "2", Position: 6}}}
	_, ids, _, remaining := rankNow(pool, b, false)
	if nowJSON(ids) != `["1","7","3","4","5","6"]` {
		t.Fatal(ids)
	}
	b.IDs, b.Seen, b.Deferred = ids, append(b.Seen, "7"), remaining
	_, _, _, remaining = rankNow(pool, b, false)
	if len(remaining) != 1 || remaining[0].Position != 5 {
		t.Fatal(remaining)
	}
	_, ids, _, remaining = rankNow(pool, b, true)
	if nowJSON(ids) != `["8","9","10","11","2","12"]` {
		t.Fatal(ids)
	}
	b.IDs, b.Deferred = ids, remaining
	pool[len(pool)-1].urgent = true
	_, ids, _, _ = rankNow(pool, b, false)
	if ids[5] != "20" {
		t.Fatal(ids)
	}
}
