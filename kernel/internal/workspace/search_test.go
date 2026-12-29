package workspace

import (
	"context"
	"database/sql"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestWorkspaceSearchMixesTypesAndKeepsIndependentCursors(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "search.sqlite")
	createCardFixture(t, filename)
	repository, err := OpenReadOnly(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()

	request := SearchRequest{
		Filters: SearchFilters{ResultTypes: []string{"card"}, Lifecycles: []string{"active"}},
		Now:     "2026-01-03T12:00:00Z", Limit: 2,
	}
	first, err := repository.SearchWorkspace(request)
	if err != nil {
		t.Fatal(err)
	}
	if first.Total != 4 || len(first.Results) != 2 || first.Results[0].ID != "root-3" || first.Results[1].ID != "root-2" || first.NextCursor == nil || first.NextCursor.Card == nil {
		t.Fatalf("unexpected first search page: %#v", first)
	}
	if first.Results[1].CardStatus == nil || *first.Results[1].CardStatus != "waiting" {
		t.Fatalf("serial card must use derived waiting status: %#v", first.Results[1])
	}

	request.Cursor = first.NextCursor
	second, err := repository.SearchWorkspace(request)
	if err != nil {
		t.Fatal(err)
	}
	if second.Total != 4 || len(second.Results) != 2 || second.Results[0].ID != "child-1" || second.Results[1].ID != "root-1" || second.NextCursor != nil {
		t.Fatalf("unexpected second search page: %#v", second)
	}
}

func TestWorkspaceSearchUsesTrigramIndexForLongCardQueries(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "search-fts.sqlite")
	createCardFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`CREATE VIRTUAL TABLE cards_fts USING fts5(title,content,content='cards',content_rowid='rowid',tokenize='trigram');
		INSERT INTO cards_fts(cards_fts) VALUES('rebuild');`)
	_ = db.Close()
	if err != nil {
		t.Fatal(err)
	}
	repository, err := OpenReadOnly(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()

	page, err := repository.SearchWorkspace(SearchRequest{
		Query: "First", Filters: SearchFilters{ResultTypes: []string{"card"}, Lifecycles: []string{"active"}},
		Now: "2026-01-03T12:00:00Z", Limit: 10,
	})
	if err != nil {
		t.Fatal(err)
	}
	if page.Total != 1 || len(page.Results) != 1 || page.Results[0].ID != "root-1" {
		t.Fatalf("unexpected FTS search page: %#v", page)
	}
}

func TestWorkspaceSearchPreservesProjectAndWaitingFilters(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "search-filter.sqlite")
	createCardFixture(t, filename)
	repository, err := OpenReadOnly(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()

	projectID := "project-a"
	waiting, err := repository.SearchWorkspace(SearchRequest{
		Filters: SearchFilters{ResultTypes: []string{"card"}, Lifecycles: []string{"active"}, CardStatuses: []string{"waiting"}, ProjectID: &projectID},
		Now:     "2026-01-03T12:00:00Z", Limit: 10,
	})
	if err != nil {
		t.Fatal(err)
	}
	if waiting.Total != 1 || len(waiting.Results) != 1 || waiting.Results[0].ID != "root-2" {
		t.Fatalf("unexpected filtered search: %#v", waiting)
	}

	projects, err := repository.SearchWorkspace(SearchRequest{
		Query: "Al", Filters: SearchFilters{ResultTypes: []string{"project"}, Lifecycles: []string{"active"}},
		Now: "2026-01-03T12:00:00Z", Limit: 10,
	})
	if err != nil {
		t.Fatal(err)
	}
	if projects.Total != 1 || len(projects.Results) != 1 || projects.Results[0].ID != "project-a" || !projects.Results[0].Navigable {
		t.Fatalf("unexpected project search: %#v", projects)
	}
}

func TestSearchHonorsRuntimeScopeBeforeCounting(t *testing.T) {
	path := filepath.Join(t.TempDir(), "scope.sqlite")
	createCardFixture(t, path)
	repo, err := OpenReadOnly(path)
	if err != nil {
		t.Fatal(err)
	}
	defer repo.Close()
	for _, kind := range []string{"project", "board", "card"} {
		request := SearchRequest{Filters: SearchFilters{ResultTypes: []string{kind}, ProjectIDs: []string{"__no_visible_projects__"}}, Now: "2026-01-03T12:00:00Z", Limit: 10}
		page, err := repo.SearchWorkspace(request)
		if err != nil || page.Total != 0 || len(page.Results) != 0 {
			t.Fatalf("%s leaked data: %#v %v", kind, page, err)
		}
		request.Filters.ProjectIDs = []string{"project-a", "missing"}
		page, err = repo.SearchWorkspace(request)
		if err != nil || page.Total == 0 {
			t.Fatalf("%s missing visible data: %#v %v", kind, page, err)
		}
	}
}

func TestUnfilteredSearchMatchesExplicitLifecyclesAcrossPages(t *testing.T) {
	file := filepath.Join(t.TempDir(), "pages.sqlite")
	createCardFixture(t, file)
	repo, err := OpenReadOnly(file)
	if err != nil {
		t.Fatal(err)
	}
	defer repo.Close()
	q := SearchRequest{Filters: SearchFilters{ResultTypes: []string{"card"}}, Now: "2026-01-03T12:00:00Z", Limit: 1}
	for page := 0; page < 20; page++ {
		got, err := repo.SearchWorkspace(q)
		if err != nil {
			t.Fatal(err)
		}
		ref := q
		ref.Filters.Lifecycles = []string{"active", "archived", "deleted"}
		want, err := repo.SearchWorkspace(ref)
		if err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("page %d: got %#v, want %#v", page, got, want)
		}
		if got.NextCursor == nil {
			if page < 3 {
				t.Fatal("missing results")
			}
			return
		}
		q.Cursor = got.NextCursor
	}
	t.Fatal("cursor did not advance")
}

func TestShortSearchMergedCompactPages(t *testing.T) {
	r, add := querySlotFixture(t)
	add(0, 3)
	if _, e := r.db.Exec(`INSERT INTO projects(id,title,created_at,updated_at) VALUES('p','Project','2020','2020');
 UPDATE boards SET project_id='p' WHERE id='board';
 UPDATE task_cards SET title='核对测试',content='核对' WHERE id='rule';
 INSERT INTO cards(id,title,board_id,created_at,updated_at) VALUES ('both','核对','board','2020','2020'),('literal','%_','board','2020','2020');`); e != nil {
		t.Fatal(e)
	}
	id := occurrenceID("rule", "2024-01-01T00:00:00Z")
	if _, err := r.PatchTaskCard("override-short", id, 1, map[string]any{"title": "改写", "content": "改写"}); err != nil {
		t.Fatal(err)
	}
	for term, n := range map[string]int64{"核对": 3, "改写": 1, "%_": 1, "red": 2, "测试": 2} {
		q := SearchRequest{Query: term, Now: "2026-01-03T12:00:00Z", Limit: 1, Filters: SearchFilters{ProjectIDs: []string{"p"}, ResultTypes: []string{"card"}, MergeRepeats: true, SortBy: "relevance"}}
		seen := map[string]bool{}
		for {
			got, e := r.SearchWorkspace(q)
			if e != nil {
				t.Fatal(e)
			}
			ref := q
			ref.Filters.Lifecycles = []string{"active", "archived", "deleted"}
			want, e := r.SearchWorkspace(ref)
			if e != nil {
				t.Fatal(e)
			}
			if !reflect.DeepEqual(got, want) || got.Total != n || len(got.Results) != 1 || seen[got.Results[0].ID] {
				t.Fatalf("%s: total %d vs %d, want %d", term, got.Total, want.Total, n)
			}
			hit := got.Results[0]
			seen[hit.ID] = true
			if hit.ID == id && !strings.Contains(hit.LocationPath, "核对测试") {
				t.Fatal("missing owner path")
			}
			if got.NextCursor == nil {
				break
			}
			q.Cursor = got.NextCursor
		}
		if int64(len(seen)) != n {
			t.Fatal("incomplete page")
		}
	}
}

func TestBroadShortSearchMatchesFullRanking(t *testing.T) {
	r, add := querySlotFixture(t)
	add(0, 3)
	_, err := r.db.Exec(`INSERT INTO projects(id,title,created_at,updated_at) VALUES('p','Project','2020','2020');
 UPDATE boards SET project_id='p' WHERE id='board';
 UPDATE task_cards SET title='测试' WHERE id='rule';
 WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<2100)
 INSERT INTO cards(id,title,board_id,parent_id,generated_by_rule_id,repeat_instance,trigger_at,status,execution_status,created_at,updated_at)
 SELECT printf('test-%04d',i),'测试','board','rule','rule',1,datetime('2025-01-01','+'||i||' minutes'),'done','done','2025','2025' FROM n;
 INSERT INTO cards(id,title,board_id,created_at,updated_at) VALUES ('ordinary','测试','board','2020','2020')`)
	if err != nil {
		t.Fatal(err)
	}
	s, close, e := r.ReadSnapshot(context.Background())
	if e != nil {
		t.Fatal(e)
	}
	defer close()
	for _, project := range []string{"p", "other"} {
		q := SearchRequest{Query: "测试", Now: "2026-01-03T12:00:00Z", Limit: 50, Filters: SearchFilters{ProjectIDs: []string{project}, ResultTypes: []string{"card"}, MergeRepeats: true, SortBy: "relevance"}}
		got, e := s.SearchWorkspace(q)
		if e != nil {
			t.Fatal(e)
		}
		q.Filters.Lifecycles = []string{"active", "archived", "deleted"}
		want, e := s.SearchWorkspace(q)
		if e != nil {
			t.Fatal(e)
		}
		if !reflect.DeepEqual(got, want) || project == "p" && got.Total != 3 || project == "other" && got.Total != 0 {
			t.Fatalf("merged results differ: %d vs %d", got.Total, want.Total)
		}
	}
}

func TestRelevanceSearchPageBeforeAncestry(t *testing.T) {
	r, add := querySlotFixture(t)
	add(0, 3)
	s, release, err := r.ReadSnapshot(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	for _, term := range []string{"Da", "Daily", "Daily review"} {
		q := SearchRequest{Query: term, Now: "2026-01-03T12:00:00Z", Limit: 10, Filters: SearchFilters{ResultTypes: []string{"card"}, SortBy: "relevance"}}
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
			if !reflect.DeepEqual(got, want) || got.NextCursor == nil || got.Total != 1501 {
				t.Fatalf("term %s page %d mismatch %d vs %d", term, i, got.Total, want.Total)
			}
			q.Cursor = got.NextCursor
		}
	}
}
