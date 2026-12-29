package workspace

import (
	"context"
	"database/sql"
	"path/filepath"
	"reflect"
	"testing"
)

func TestPersistentSearchFamilies(t *testing.T) {
	r, add := querySlotFixture(t)
	add(0, 3)
	exec := func(q string) {
		t.Helper()
		if _, e := r.db.Exec(q); e != nil {
			t.Fatal(e)
		}
	}
	exec(timelineIndexes)
	exec(`WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<1150)
 INSERT INTO cards(id,board_id,parent_id,repeat_instance,generated_by_rule_id,title,created_at,updated_at)
 SELECT 'old-'||x,'board','rule',1,'rule',CASE WHEN x=1 THEN '高频单例' ELSE '高频' END,'2025','2025' FROM n`)
	drain := func() {
		t.Helper()
		for i := 0; i < 50; i++ {
			more, e := r.search.refreshFamilies()
			if e != nil {
				t.Fatal(e)
			}
			if !more {
				return
			}
		}
		t.Fatal("build did not drain")
	}
	drain()
	check := func(ready bool) {
		t.Helper()
		s, end, e := r.ReadSnapshot(context.Background())
		if e != nil {
			t.Fatal(e)
		}
		defer end()
		for _, merge := range []bool{false, true} {
			_, omit, ok := s.familyTitles("高频", nil, merge)
			if ok != ready || ok && omit < 600 {
				t.Fatalf("ready %v omitted %d", ok, omit)
			}
			q := SearchRequest{Query: "高频", Now: "2026-01-01T00:00:00Z", Limit: 50, Filters: SearchFilters{SortBy: "relevance", MergeRepeats: merge}}
			for i := 0; i < 2; i++ {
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
				if !reflect.DeepEqual(got, want) {
					t.Fatalf("merge=%v page=%d total=%d expected=%d", merge, i, got.Total, want.Total)
				}
				if got.NextCursor == nil {
					break
				}
				q.Cursor = got.NextCursor
			}
		}
	}
	check(true)
	for _, q := range []string{
		"UPDATE task_cards SET title='低频' WHERE id='old-2'",
		"UPDATE workspace_items SET status='abandoned' WHERE id='old-4'",
		"DELETE FROM cards WHERE id='old-1'",
		"DROP TRIGGER local_search_family1_task_cards_UPDATE; UPDATE task_cards SET title='更新' WHERE id='old-9'",
	} {
		exec(q)
		check(false)
		drain()
		check(true)
	}

	exec("CREATE INDEX IF NOT EXISTS local_plain_search ON workspace_items(id) WHERE repeat_instance=0; CREATE INDEX IF NOT EXISTS local_body_search ON task_cards(id) WHERE content<>''")
	check(true)
	path := filepath.Join(t.TempDir(), "bootstrap.sqlite")
	if e := r.ExportBootstrap(path); e != nil {
		t.Fatal(e)
	}
	db, e := sql.Open("sqlite", path)
	if e != nil {
		t.Fatal(e)
	}
	defer db.Close()
	var n int
	if e = db.QueryRow("SELECT count(*) FROM sqlite_schema WHERE name GLOB 'local_search_*' OR name IN ('local_plain_search','local_body_search')").Scan(&n); e != nil || n != 0 {
		t.Fatalf("local search state in bootstrap: %d err=%v", n, e)
	}
}
