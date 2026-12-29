package workspace

import (
	"context"
	"testing"
)

func TestRootCountsInvalidateAndFallback(t *testing.T) {
	r, add := querySlotFixture(t)
	add(0, 2)
	check := func(n int64) {
		t.Helper()
		s, release, e := r.ReadSnapshot(context.Background())
		if e != nil {
			t.Fatal(e)
		}
		defer release()
		p, e := s.ListRootCards(CardPageRequest{KanbanID: "board", Limit: 20})
		if e != nil {
			t.Fatal(e)
		}
		if len(p.Cards) != 1 || p.Cards[0].ID != "rule" || p.Cards[0].DirectChildCount != n {
			t.Fatalf("expected %d direct children", n)
		}
	}
	exec := func(q string) {
		t.Helper()
		if _, e := r.db.Exec(q); e != nil {
			t.Fatal(e)
		}
	}
	check(1000)
	exec("DELETE FROM cards WHERE id=(SELECT id FROM ys_slots WHERE pos=7 LIMIT 1)")
	check(999)
	exec("DROP TRIGGER local_run_delete; UPDATE local_run_counts SET live=9999; DELETE FROM cards WHERE id=(SELECT id FROM ys_slots WHERE pos=8 LIMIT 1)")
	check(998)
}
