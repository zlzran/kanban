package workspace

import (
	"database/sql"
	"path/filepath"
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
