package workspace

import (
	"path/filepath"
	"testing"
)

func TestScopedHierarchyChildrenStatisticsAndSummary(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "scoped.sqlite")
	createCardFixture(t, filename)
	repository, err := OpenReadOnly(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()

	children, err := repository.ListChildCards("root-1", nil, 10, &CardPageQuery{Statuses: []string{"in_progress"}, CardTypes: []string{"task"}, Now: "2026-01-03T12:00:00Z"})
	if err != nil {
		t.Fatal(err)
	}
	if children.RootCount != 1 || len(children.Cards) != 1 || children.Cards[0].ID != "child-1" {
		t.Fatalf("unexpected child page: %#v", children)
	}
	summary, err := repository.LoadHierarchySummary("root-1")
	if err != nil {
		t.Fatal(err)
	}
	if summary.DirectChildCount != 1 || summary.DescendantCount != 1 || summary.UnfinishedDescendantCount != 1 {
		t.Fatalf("unexpected hierarchy: %#v", summary)
	}
	statistics, err := repository.LoadHierarchyStatistics([]string{"root-1", "root-2"}, "2026-01-03T12:00:00Z")
	if err != nil {
		t.Fatal(err)
	}
	if statistics["root-1"].DescendantCount != 1 || statistics["root-2"].DescendantCount != 0 {
		t.Fatalf("unexpected statistics: %#v", statistics)
	}
	kanbans, err := repository.LoadKanbanStatistics([]string{"kanban-a"})
	if err != nil {
		t.Fatal(err)
	}
	if kanbans["kanban-a"].CardCount != 7 {
		t.Fatalf("persisted kanban total was not preserved: %#v", kanbans)
	}
	workspace, err := repository.LoadWorkspaceSummary()
	if err != nil {
		t.Fatal(err)
	}
	if workspace.ProjectCount != 2 || workspace.KanbanCount != 1 || workspace.CardCount != 4 {
		t.Fatalf("unexpected workspace summary: %#v", workspace)
	}
	quotaCount, err := repository.CountProjectQuotaCards("project-a")
	if err != nil || quotaCount != 4 {
		t.Fatalf("unexpected project quota count: count=%d err=%v", quotaCount, err)
	}
	hasNotes, err := repository.HasActiveProjectNotes("project-a")
	if err != nil || hasNotes {
		t.Fatalf("unexpected note existence: value=%v err=%v", hasNotes, err)
	}
}

func TestDeletionImpactIsTargetScoped(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "impact.sqlite")
	createCardFixture(t, filename)
	repository, err := OpenReadOnly(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	impact, err := repository.LoadDeletionImpact("card", "root-1")
	if err != nil {
		t.Fatal(err)
	}
	if impact.KanbanCount != 1 || impact.TotalCardCount != 2 || impact.UniqueCardCount != 2 || len(impact.KanbanNames) != 1 {
		t.Fatalf("unexpected deletion impact: %#v", impact)
	}
}
