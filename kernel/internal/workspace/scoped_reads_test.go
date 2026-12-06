package workspace

import (
	"database/sql"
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

func TestParallelRecurrenceChildrenPageNewestFirst(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "parallel-recurrence.sqlite")
	createCardFixture(t, filename)
	database, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = database.Exec(`
		INSERT INTO cards (id,board_id,title,card_type,repeat_enabled,is_directory,child_mode,sort,created_at,updated_at) VALUES
			('repeat-rule','kanban-a','Daily run','recurrence_rule',1,1,'parallel',10,'2026-01-01','2026-01-01');
		INSERT INTO cards (id,board_id,parent_id,title,repeat_instance,generated_by_rule_id,sort,trigger_at,created_at,updated_at) VALUES
			('run-1','kanban-a','repeat-rule','Run',1,'repeat-rule',11,'2026-01-01T08:00:00Z','2026-01-01','2026-01-01'),
			('run-2','kanban-a','repeat-rule','Run',1,'repeat-rule',12,'2026-01-02T08:00:00Z','2026-01-02','2026-01-02'),
			('run-3','kanban-a','repeat-rule','Run',1,'repeat-rule',13,'2026-01-03T08:00:00Z','2026-01-03','2026-01-03');`)
	_ = database.Close()
	if err != nil {
		t.Fatal(err)
	}
	repository, err := OpenReadOnly(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()

	first, err := repository.ListChildCards("repeat-rule", nil, 2, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(first.Cards) != 2 || first.Cards[0].ID != "run-3" || first.Cards[1].ID != "run-2" || first.NextCursor == nil {
		t.Fatalf("parallel recurrence did not show newest instances first: %#v", first)
	}
	second, err := repository.ListChildCards("repeat-rule", first.NextCursor, 2, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(second.Cards) != 1 || second.Cards[0].ID != "run-1" || second.NextCursor != nil {
		t.Fatalf("descending recurrence cursor skipped or duplicated rows: %#v", second)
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
