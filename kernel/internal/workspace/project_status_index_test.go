package workspace

import (
	"context"
	"reflect"
	"testing"
)

func compareStatusSnapshot(t *testing.T, r *Repository, q ProjectStatusCardQuery) GlobalCardPage {
	t.Helper()
	s, end, err := r.ReadSnapshot(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer end()
	got, err := s.LoadProjectStatusCards(q)
	if err != nil {
		t.Fatal(err)
	}
	ref := &Repository{db: s.db}
	expected, err := ref.LoadProjectStatusCards(q)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, expected) {
		t.Fatalf("status page differs from reference: totals %d/%d, counts %v/%v, cursors %v/%v", got.Total, expected.Total, got.StatusCounts, expected.StatusCounts, got.NextCursor, expected.NextCursor)
	}
	return got
}

func TestProjectStatusIndexWindowsAndMutation(t *testing.T) {
	r := openSlotFixture(t, "page-index")
	exec := func(sql string) {
		t.Helper()
		if _, err := r.db.Exec(sql); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO projects(id,title,created_at,updated_at) VALUES('p','P','now','now');
 UPDATE boards SET project_id='p' WHERE id='board';
 INSERT INTO boards(id,project_id,title,created_at,updated_at) VALUES('other','p','Other','now','now');
 WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<530)
 INSERT INTO cards(id,board_id,title,created_at,updated_at,status,sort)
 SELECT printf('row-%04d',i),'board','test','2020-01-01','2020-01-01','in_progress',i FROM n;
 INSERT INTO cards(id,board_id,title,created_at,updated_at,status,available_at) VALUES('future','other','future','2020','2020','in_progress','2026-01-03T00:00:00Z')`)
	q := ProjectStatusCardQuery{ProjectID: "p", Now: "2026-01-01T00:00:00Z", Limit: 240}
	n := 0
	for {
		page := compareStatusSnapshot(t, r, q)
		n += len(page.Cards)
		if page.NextCursor == nil {
			break
		}
		q.Cursor = page.NextCursor
	}
	if n != 531 {
		t.Fatalf("wrong count %d", n)
	}
	q.Cursor = nil
	part := func(board string) *statusPart { return r.stats.status.projects["p"].parts[statsPartition{board, 0}] }
	a, b := part("board"), part("other")
	if a == nil || b == nil {
		t.Fatal("missing cached partitions")
	}
	q.Limit = 2
	exec("UPDATE workspace_items SET updated_at='2026-01-02' WHERE id='row-0530'")
	if compareStatusSnapshot(t, r, q).Cards[0].ID != "row-0530" {
		t.Fatal("sort change lost")
	}
	if part("board") == a || part("other") != b {
		t.Fatal("wrong dirty partition")
	}
	exec("UPDATE workspace_items SET status='done' WHERE id='row-0530'")
	q.Statuses = []string{"done"}
	compareStatusSnapshot(t, r, q)
	q.Statuses = []string{"waiting"}
	for _, now := range []string{"2026-01-02T23:59:00Z", "2026-01-03T00:00:00Z", "2026-01-01T00:00:00Z"} {
		q.Now = now
		compareStatusSnapshot(t, r, q)
	}
	q.Statuses = nil
	exec("UPDATE boards SET status='archived' WHERE id='other'")
	compareStatusSnapshot(t, r, q)
	exec("UPDATE boards SET status='active' WHERE id='other'")
	compareStatusSnapshot(t, r, q)
}

func TestProjectStatusIndexSerialAppendAndMerge(t *testing.T) {
	r := openSlotFixture(t, "project-append")
	if _, e := r.db.Exec(`INSERT INTO projects(id,title,created_at,updated_at) VALUES('p','P','now','now');
 UPDATE boards SET project_id='p' WHERE id='board';
 UPDATE task_cards SET child_mode='serial' WHERE id='rule'`); e != nil {
		t.Fatal(e)
	}
	q := ProjectStatusCardQuery{ProjectID: "p", Now: "2026-01-01T00:00:00Z", Limit: 20}
	for _, id := range []string{"first-run", "second-run"} {
		res, err := r.ExpandRecurrenceRule(id, "rule", 1, "2020-01-02T00:00:00Z", 40)
		if err != nil {
			t.Fatal(err)
		}
		for _, merged := range []bool{true, false} {
			q.MergeWaitingRepeats = merged
			q.IncludeTagSetCounts = !merged
			compareStatusSnapshot(t, r, q)
		}
		if _, err = r.PatchTaskCard("flag-"+id, res.Cards[1].ID, 1, map[string]any{"flagged": true}); err != nil {
			t.Fatal(err)
		}
		compareStatusSnapshot(t, r, q)
	}
}

func TestProjectTagHistogramMutation(t *testing.T) {
	r := openSlotFixture(t, "tag-index")
	exec := func(sql string) {
		t.Helper()
		if _, e := r.db.Exec(sql); e != nil {
			t.Fatal(e)
		}
	}
	exec(`INSERT INTO projects(id,title,created_at,updated_at) VALUES('p','P','now','now');
 UPDATE boards SET project_id='p' WHERE id='board';
 INSERT INTO tags(id,title,created_at,updated_at) VALUES('a','A','now','now'),('b','B','now','now');
 INSERT INTO cards(id,board_id,title,created_at,updated_at,status) VALUES('one','board','One','now','now','done'),('two','board','Two','now','now','in_progress')`)
	q := ProjectStatusCardQuery{ProjectID: "p", Now: "2026-01-01T00:00:00Z", Limit: 1}
	compareStatusSnapshot(t, r, q)
	q.IncludeTagSetCounts = true
	compareStatusSnapshot(t, r, q)
	q.CardTypes = []string{"task", "directory", "recurrence_rule"}
	compareStatusSnapshot(t, r, q)
	exec(`INSERT INTO card_tags(card_id,tag_id) VALUES('one','b'),('one','a'),('two','b')`)
	page := compareStatusSnapshot(t, r, q)
	if len(page.TagSetCounts) != 3 || len(page.TagSetCounts[0].TagIDs) != 2 {
		t.Fatal("lost combination")
	}
	q.Statuses = []string{"done"}
	compareStatusSnapshot(t, r, q)
	exec("DELETE FROM card_tags WHERE card_id='one'")
	compareStatusSnapshot(t, r, q)
}

func TestProjectTagCountsFollowInheritedRule(t *testing.T) {
	r := openSlotFixture(t, "tag-inheritance")
	exec := func(sql string) {
		t.Helper()
		if _, err := r.db.Exec(sql); err != nil {
			t.Fatal(err)
		}
	}
	exec(`UPDATE metadata SET value='slots2-test' WHERE key='sync_v2_generation';
 INSERT INTO projects(id,title,created_at,updated_at) VALUES('p','P','now','now');
 UPDATE boards SET project_id='p' WHERE id='board';
 INSERT INTO v2_fields VALUES('card','rule','position',CAST('{"board":"board","parent":"","order":0}' AS BLOB),0,0,'baseline','baseline');
 INSERT INTO v2_fields VALUES('card','rule','tag:t',CAST('true' AS BLOB),0,0,'baseline','baseline');
 INSERT INTO tags(id,title,created_at,updated_at) VALUES('t','test','2020','2020');
 INSERT INTO card_tags(card_id,tag_id) VALUES('rule','t')`)
	if _, err := r.ExpandRecurrenceRule("generate", "rule", 1, "2020-01-02T00:00:00Z", 50); err != nil {
		t.Fatal(err)
	}
	q := ProjectStatusCardQuery{ProjectID: "p", Now: "2026-01-01T00:00:00Z", Limit: 10, IncludeTagSetCounts: true}
	page := compareStatusSnapshot(t, r, q)
	if len(page.TagSetCounts) != 1 || len(page.TagSetCounts[0].TagIDs) != 1 || page.TagSetCounts[0].Count != 50 {
		t.Fatal("expected 50 inherited tags")
	}
	exec("DELETE FROM card_tags WHERE card_id='rule'")
	page = compareStatusSnapshot(t, r, q)
	if len(page.TagSetCounts) != 1 || len(page.TagSetCounts[0].TagIDs) != 0 {
		t.Fatal("stale inherited tags")
	}
}

func TestProjectStatusRunSummary(t *testing.T) {
	for _, state := range []string{"in_progress", "staged"} {
		t.Run(state, func(t *testing.T) {
			r, add := querySlotFixture(t)
			add(0, 18)
			if _, e := r.db.Exec(`INSERT INTO projects(id,title,created_at,updated_at) VALUES('p','P','now','now');
 UPDATE boards SET project_id='p' WHERE id='board';
 UPDATE ys_runs SET created='2024-01-01T00:00:00Z';
 DELETE FROM ys_slots WHERE pos IN (0,10,499);
 UPDATE workspace_items SET status=? WHERE id='rule'`, state); e != nil {
				t.Fatal(e)
			}
			for _, merge := range []bool{true, false} {
				q := ProjectStatusCardQuery{ProjectID: "p", Now: "2026-01-01T00:00:00Z", Limit: 120, MergeWaitingRepeats: merge}
				page := compareStatusSnapshot(t, r, q)
				if page.Total == 0 {
					t.Fatal("empty test")
				}
				if page.NextCursor != nil {
					q.Cursor = page.NextCursor
					compareStatusSnapshot(t, r, q)
				}
			}
		})
	}
}
