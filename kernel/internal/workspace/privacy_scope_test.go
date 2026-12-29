package workspace

import (
	"context"
	"path/filepath"
	"testing"
)

func TestConflictVisibilityChangesWithPrivacyScope(t *testing.T) {
	path := filepath.Join(t.TempDir(), "scope.sqlite")
	if !CreateLocalWorkspace(path, "ab50ba02-6fc2-4749-a544-83ba25e83d30", "fixture") {
		t.Fatal("create")
	}
	r, err := OpenReadWrite(path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	for _, id := range []string{"private", "public"} {
		if _, err = r.CreateProject("create-"+id, Project{ID: id, Title: id}); err != nil {
			t.Fatal(err)
		}
		if _, err = r.db.Exec(`INSERT INTO sync_conflicts(id,change_id,entity_type,entity_id,conflicting_fields_json,local_payload_json,remote_payload_json,created_at)
 VALUES(?,?,'project',?,'["title"]','{}','{"title":"remote"}','2026-12-01')`, id, id, id); err != nil {
			t.Fatal(err)
		}
	}
	yes := true
	access := func(q PrivacyRequest) {
		t.Helper()
		if _, e := r.PrivacyAccess(q); e != nil {
			t.Fatal(e)
		}
	}
	access(PrivacyRequest{Action: "setup", Password: "test-only"})
	access(PrivacyRequest{Action: "set", ProjectID: "private", Private: &yes})
	verify := func(n int64) {
		t.Helper()
		reader, release, e := r.ReadSnapshot(context.Background())
		if e != nil {
			t.Fatal(e)
		}
		defer release()
		totals, e := reader.LoadWorkspaceSummary()
		if e != nil || totals.ProjectCount != n {
			t.Fatal("workspace summary privacy", e, totals)
		}
		hits, e := reader.SearchWorkspace(SearchRequest{Query: "p", Filters: SearchFilters{SortBy: "relevance", ResultTypes: []string{"project"}}, Now: "2026-12-01T00:00:00Z"})
		if e != nil || hits.Total != n || n == 1 && hits.Results[0].ID != "public" {
			t.Fatal("search privacy", e, hits)
		}
		page, e := reader.LoadSyncConflicts(50)
		if e != nil || page.Total != n || int64(len(page.Items)) != n || n == 1 && page.Items[0].ID != "public" {
			t.Fatal(e, page)
		}
		status, e := reader.LoadSyncStatus()
		if e != nil || status.UnresolvedConflictCount != n {
			t.Fatal(e, status)
		}
	}
	verify(2)
	access(PrivacyRequest{Action: "lock"})
	verify(1)
	no := false
	if _, e := r.PrivacyAccess(PrivacyRequest{Action: "set", ProjectID: "private", Private: &no}); e == nil {
		t.Fatal("locked project changed")
	}
	if _, e := r.PrivacyAccess(PrivacyRequest{Action: "unlock", Password: "incorrect"}); e == nil {
		t.Fatal("wrong password accepted")
	}
	verify(1)
	access(PrivacyRequest{Action: "unlock", Password: "test-only"})
	verify(2)
	access(PrivacyRequest{Action: "set", ProjectID: "private", Private: &no})
	access(PrivacyRequest{Action: "lock"})
	verify(2)
}
