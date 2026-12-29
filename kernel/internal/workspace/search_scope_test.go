package workspace

import (
	"testing"
	"time"
)

func TestSearchScopedRepeatEligibility(t *testing.T) {
	r := openSlotFixture(t, "searchqa")
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	_, e := r.db.Exec(`INSERT INTO cards(id,title,board_id,parent_id,generated_by_rule_id,repeat_instance,trigger_at,status,execution_status,flagged,created_at,updated_at)
VALUES ('s1','月度核对','board','rule','rule',1,'2026-01-01T08:00','done','done',1,'2026-01-01','2026-01-01'),('s2','月度核对','board','rule','rule',1,'2026-01-02T08:00','in_progress','in_progress',0,'2026-01-02','2026-01-02');
INSERT INTO cards(id,title,board_id,status,lifecycle_status,deleted_at,created_at,updated_at) VALUES('trash','移除任务','board','deleted','deleted','2026-01-01','2026-01-01','2026-01-01')`)
	check(e)
	q := SearchRequest{Now: "2026-09-09T00:00:00Z", Query: "月度核对", Limit: 10}
	for _, merge := range []bool{false, true} {
		for _, filter := range []string{"all", "done", "flag"} {
			q.Filters = SearchFilters{MergeRepeats: merge, FlaggedOnly: filter == "flag"}
			if filter == "done" {
				q.Filters.CardStatuses = []string{"done"}
			}
			p, e := r.SearchWorkspace(q)
			check(e)
			want := int64(1)
			if !merge && filter == "all" {
				want = 2
			}
			if p.Total != want {
				t.Fatal(merge, filter, p.Total)
			}
		}
	}
	q.Query = "移除任务"
	q.Filters = SearchFilters{Lifecycles: []string{"deleted"}}
	p, e := r.SearchWorkspace(q)
	check(e)
	if p.Total != 1 || p.Results[0].Navigable {
		t.Fatal(p)
	}
	_, e = r.db.Exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<10000)
INSERT INTO cards(id,board_id,title,created_at,updated_at) SELECT 'item'||i,'board','月度工作复盘'||i,'2026-01-01','2026-01-01' FROM n`)
	check(e)
	for _, word := range []string{"复盘", "工作复盘", "复盘9999", "工作 9999", "ydgzfp9999", "月度 \"工作复盘9999\""} {
		for _, merge := range []bool{true, false} {
			q.Query = word
			q.Limit = 150
			q.Filters = SearchFilters{SortBy: "relevance", MergeRepeats: merge, Lifecycles: []string{"active"}}
			start := time.Now()
			p, e = r.SearchWorkspace(q)
			check(e)
			if p.Total == 0 || p.Results[0].LocationPath == "" {
				t.Fatal(word)
			}
			t.Log(word, merge, p.Total, time.Since(start))
		}
	}
}

func TestSearchFiltersAndInheritedOwner(t *testing.T) {
	r := openSlotFixture(t, "find")
	_, err := r.db.Exec(`INSERT INTO projects(id,title,created_at,updated_at)VALUES('p','项目','2026-01-01','2026-01-01');
 UPDATE boards SET project_id='p' WHERE id='board';
 INSERT INTO cards(id,title,board_id,card_type,kind,created_at,updated_at)VALUES
 ('doc','复盘','board','note','note','2026-01-01','2026-01-01'),
 ('other','复盘会议','board','task','task','2026-01-02','2026-01-02');
 INSERT INTO tags(id,title,created_at,updated_at)VALUES('a','标签甲','2026','2026'),('b','标签乙','2026','2026');
 INSERT INTO card_tags VALUES('other','a'),('other','b');`)
	if err != nil {
		t.Fatal(err)
	}
	req := SearchRequest{Query: "复盘", Now: "2026-02-01T00:00:00Z", Limit: 1}
	find := func(f SearchFilters, want string, n int64) {
		t.Helper()
		req.Filters = f
		page, err := r.SearchWorkspace(req)
		if err != nil || page.Total != n || (want != "" && (len(page.Results) == 0 || page.Results[0].ID != want)) {
			t.Fatalf("%+v %+v %v", f, page, err)
		}
	}
	find(SearchFilters{SortBy: "relevance"}, "doc", 2)
	find(SearchFilters{SortBy: "created"}, "other", 2)
	find(SearchFilters{SortBy: "updated", CardScope: "note"}, "doc", 1)
	find(SearchFilters{SortBy: "due", CardScope: "task", TagIds: []string{"a", "b"}}, "other", 1)
	find(SearchFilters{SortBy: "updated", DateField: "created", DateFrom: "2026-01-02"}, "other", 1)
	menu, err := r.searchFacets(SearchFilters{ProjectIDs: []string{"p"}})
	if err != nil || len(menu.Facets) != 1 {
		t.Fatal(menu, err)
	}
	if _, err = r.db.Exec("UPDATE projects SET archived_at='2026-03-03' WHERE id='p'"); err != nil {
		t.Fatal(err)
	}
	for _, state := range []string{"archived", "deleted"} {
		if state == "deleted" {
			if _, err = r.db.Exec("UPDATE projects SET deleted_at='2026-03-04' WHERE id='p'"); err != nil {
				t.Fatal(err)
			}
		}
		for _, selected := range [][]string{{"active"}, {state}, {"active", state}} {
			want := int64(1)
			if len(selected) == 1 && selected[0] == "active" {
				want = 0
			}
			f := SearchFilters{CardScope: "note", SortBy: "relevance", ProjectIDs: []string{"p"}, Lifecycles: selected}
			find(f, "", want)
			menu, err := r.searchFacets(f)
			if err != nil || int64(len(menu.Facets)) != want {
				t.Fatal(state, selected, menu, err)
			}
		}
	}
	if _, err = r.db.Exec("UPDATE projects SET deleted_at=NULL WHERE id='p'"); err != nil {
		t.Fatal(err)
	}
	page, err := r.LoadDataManagementPage("archived", 1, "card", "doc", nil)
	if err != nil || page.Located == nil || page.Located.ID != "p" {
		t.Fatal(page, err)
	}
}

func TestSearchBlockMemoDestination(t *testing.T) {
	r := openSlotFixture(t, "memoqa")
	_, err := r.db.Exec(`INSERT INTO cards(id,board_id,title,card_type,kind,created_at,updated_at) VALUES('memo-note','board','Demo','note','note','2020','2020'); INSERT INTO note_documents(note_id,document_json,updated_at) VALUES('memo-note','{"version":1,"documentId":"memo-note","blocks":[]}', '2026-10-01T00:00:00Z')`)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = r.db.Exec(`INSERT INTO note_blocks(block_id,note_id,block_type,memo,text_preview,updated_at) VALUES('memo-block','memo-note','paragraph','季度核查','其他正文','2026-10-01T00:00:00Z')`); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{"核查", "季度核查"} {
		p, e := r.SearchWorkspace(SearchRequest{Now: "2026-09-09T00:00:00Z", Query: q, Filters: SearchFilters{SortBy: "relevance", CardScope: "note", ResultTypes: []string{"card"}}})
		if e != nil || len(p.Results) != 1 || len(p.Results[0].BlockIds) != 1 || p.Results[0].BlockIds[0] != "memo-block" || len(p.Results[0].BlockExcerpts) != 1 || p.Results[0].BlockExcerpts[0] != "季度核查" {
			t.Fatalf("%s: %+v %v", q, p, e)
		}
	}
}

func TestSearchCompactWithoutLinkedInstances(t *testing.T) {
	r := openSlotFixture(t, "compactqa")
	tx, err := r.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if err = installSlots(tx); err != nil {
		t.Fatal(err)
	}
	if e := tx.Commit(); e != nil {
		t.Fatal(e)
	}
	p, e := r.SearchWorkspace(SearchRequest{Now: "2026-09-09T00:00:00Z", Query: "Daily", Filters: SearchFilters{SortBy: "relevance", ResultTypes: []string{"card"}}})
	if e != nil || p.Total != 1 {
		t.Fatalf("%+v %v", p, e)
	}
}

func TestSearchRepeatedTerms(t *testing.T) {
	terms := searchTerms(`核查 "季度 会议" 核查 "季度 会议"`)
	if len(terms) != 2 || terms[0] != "核查" || terms[1] != "季度 会议" {
		t.Fatal(terms)
	}
}
