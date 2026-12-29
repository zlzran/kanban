package workspace

import (
	"fmt"
	"slices"
	"testing"
)

func TestNowDeferredOfferAccounting(t *testing.T) {
	var pool []*choice
	for i := 0; i < 15; i++ {
		id := fmt.Sprint(i)
		pool = append(pool, &choice{rankedNow: rankedNow{row: nowRow{id: id}}, project: id})
	}
	original := []string{"0", "1", "2", "3", "4", "5"}
	b := nowBatch{IDs: original, Deferred: []deferredPick{{"14", 7}}}
	_, ids, _, pending := rankNow(pool, b, false)
	if !slices.Equal(ids, original) || !slices.Equal(pending, b.Deferred) {
		t.Fatal("refresh changed batch", ids, pending)
	}
	_, b.IDs, _, b.Deferred = rankNow(pool[1:], b, false)
	if !slices.Equal(b.IDs, []string{"6", "1", "2", "3", "4", "5"}) || !slices.Equal(b.Deferred, []deferredPick{{"14", 6}}) {
		t.Fatal("replacement", b)
	}
	_, ids, _, pending = rankNow(pool, b, true)
	if len(ids) != 6 || ids[5] != "14" || len(pending) != 0 {
		t.Fatal("sixth offer", ids, pending)
	}
	_, ids, _, pending = rankNow(pool[:14], b, true)
	if len(ids) != 6 || slices.Contains(ids, "14") || len(pending) != 0 {
		t.Fatal("ineligible offer", ids, pending)
	}
	pool[9].urgent = true
	_, ids, _, _ = rankNow(pool, nowBatch{IDs: original}, false)
	if !slices.Equal(ids, []string{"0", "1", "2", "3", "4", "9"}) {
		t.Fatal("urgent insertion", ids)
	}
}

func TestNowSkipReservesUniquePositionAndUndo(t *testing.T) {
	b := nowBatch{IDs: []string{"a"}}
	for p := 6; p <= 30; p++ {
		if p != 19 {
			b.Deferred = append(b.Deferred, deferredPick{fmt.Sprint(p), p})
		}
	}
	before := slices.Clone(b.Deferred)
	b.act(&NowAction{Kind: "skip", CardID: "a"})
	if len(b.Deferred) != 25 || b.Deferred[24] != (deferredPick{"a", 19}) {
		t.Fatal(b.Deferred)
	}
	b.act(&NowAction{Kind: "undo", CardID: "other"})
	if len(b.Deferred) != 25 {
		t.Fatal("wrong undo")
	}
	b.act(&NowAction{Kind: "undo", CardID: "a"})
	if !slices.Equal(b.Deferred, before) || b.Undo != nil {
		t.Fatal("undo", b)
	}
	b.act(&NowAction{Kind: "reset"})
	if len(b.Deferred) != 0 {
		t.Fatal("reset", b)
	}
}
