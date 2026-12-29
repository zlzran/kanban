package workspace

import (
	"context"
	"reflect"
	"testing"
)

func TestSearchWindowFreshness(t *testing.T) {
	r, add := querySlotFixture(t)
	add(0, 3)
	exec := func(q string) {
		t.Helper()
		if _, e := r.db.Exec(q); e != nil {
			t.Fatal(e)
		}
	}
	exec(`UPDATE task_cards SET title='高频' WHERE id='rule';
 INSERT INTO cards(id,title,board_id,created_at,updated_at) VALUES ('top','高频','board','2025','2025'),('next','高频','board','2024','2024')`)
	check := func(merge bool, expected int64, hidden bool) {
		t.Helper()
		s, release, e := r.ReadSnapshot(context.Background())
		if e != nil {
			t.Fatal(e)
		}
		defer release()
		if hidden {
			tx := s.db.(snapshot).tx
			if _, e = tx.Exec(`PRAGMA query_only=OFF; CREATE TEMP TABLE hidden_projects(id TEXT);INSERT INTO hidden_projects VALUES('test');
 CREATE TEMP VIEW boards AS SELECT * FROM main.boards WHERE 0; PRAGMA query_only=ON`); e != nil {
				t.Fatal(e)
			}
		}
		q := SearchRequest{Query: "高频", Now: "2026-01-01T00:00:00Z", Limit: 2, Filters: SearchFilters{SortBy: "relevance", MergeRepeats: merge}}
		for i := 0; i < 3; i++ {
			got, e := s.SearchWorkspace(q)
			if e != nil {
				t.Fatal(e)
			}
			ref := q
			ref.Filters.Lifecycles = []string{"active", "archived", "deleted"}
			want, e := s.SearchWorkspace(ref)
			if e != nil {
				t.Fatal(e)
			}
			if got.Total != expected || !reflect.DeepEqual(got, want) {
				t.Fatalf("merge=%v page=%d total=%d vs %d want %d", merge, i, got.Total, want.Total, expected)
			}
			if got.NextCursor == nil {
				break
			}
			q.Cursor = got.NextCursor
		}
	}
	for _, merge := range []bool{false, true} {
		n := int64(1503)
		if merge {
			n = 4
		}
		check(merge, n, false)
		check(merge, n, false)
		check(merge, 0, true)
		check(merge, n, false)
		exec("UPDATE task_cards SET title='调整' WHERE id='top'")
		check(merge, n-1, false)
		exec("UPDATE task_cards SET title='高频' WHERE id='top';UPDATE workspace_items SET updated_at='2027' WHERE id='next'")
		check(merge, n, false)
		exec("DELETE FROM cards WHERE id='next'")
		check(merge, n-1, false)
		exec("INSERT INTO cards(id,title,board_id,created_at,updated_at) VALUES ('next','高频','board','2024','2024')")
		check(merge, n, false)
	}
}
