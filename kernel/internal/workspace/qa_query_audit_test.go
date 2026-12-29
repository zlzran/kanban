package workspace

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"reflect"
	"testing"
	"time"
)

func TestQueryAudit(t *testing.T) {
	repo, add := querySlotFixture(t)
	if _, err := repo.db.Exec("INSERT INTO projects(id,title,created_at,updated_at) VALUES('p','Project','2020','2020');UPDATE boards SET project_id='p' WHERE id='board'"); err != nil {
		t.Fatal(err)
	}
	n := 1
	if os.Getenv("YS_QUERY_MILLION") == "1" {
		n = 2000
	}
	for i := 0; i < n; i += 100 {
		add(i, min(100, n-i))
	}
	const start = "2024-01-01T00:00:00Z"
	const now = "2024-01-01T06:00:00Z"
	ids := []string{"rule"}
	var leaf string
	if err := repo.db.QueryRow("SELECT id FROM ys_slots ORDER BY id LIMIT 1").Scan(&leaf); err != nil {
		t.Fatal(err)
	}
	statuses := []string{"in_progress", "waiting", "staged", "done"}
	smart := true
	tag := TagCardQuery{Statuses: statuses, TagIDs: []string{"red"}, Now: now, Limit: 20}
	cases := []struct {
		name string
		run  func(*Repository) (any, error)
	}{
		{"projects.list", func(r *Repository) (any, error) { return r.ListProjects(nil, 20, false) }},
		{"kanbans.list", func(r *Repository) (any, error) { return r.ListKanbanShells("p") }},
		{"cards.root.list", func(r *Repository) (any, error) {
			return r.ListRootCards(CardPageRequest{KanbanID: "board", Limit: 20})
		}},
		{"cards.children.list", func(r *Repository) (any, error) { return r.ListChildCards("rule", nil, 20, nil) }},
		{"cards.hierarchy.summary", func(r *Repository) (any, error) { return r.LoadHierarchySummary("rule") }},
		{"cards.hierarchy.statistics", func(r *Repository) (any, error) { return r.LoadHierarchyStatistics(ids, now) }},
		{"kanbans.statistics", func(r *Repository) (any, error) { return r.LoadKanbanStatistics([]string{"board"}) }},
		{"projects.has-active-notes", func(r *Repository) (any, error) { return r.HasActiveProjectNotes("p") }},
		{"workspace.summary", func(r *Repository) (any, error) { return r.LoadWorkspaceSummary() }},
		{"workspace.catalog", func(r *Repository) (any, error) { return r.WorkspaceCatalog() }},
		{"notes.task-groups", func(r *Repository) (any, error) { return r.NoteTaskGroups("board", now) }},
		{"cards.entities.list", func(r *Repository) (any, error) { return r.LoadCardEntities(ids) }},
		{"cards.project-path", func(r *Repository) (any, error) { return r.LoadProjectCardPath("rule") }},
		{"cards.context.get", func(r *Repository) (any, error) { return r.LoadCardContext(leaf) }},
		{"cards.execution-context.get", func(r *Repository) (any, error) { return r.LoadCardExecutionContext("rule", false) }},
		{"cards.execution-contexts.list", func(r *Repository) (any, error) { return r.LoadCardExecutionContexts(ids) }},
		{"inbox.cards.list", func(r *Repository) (any, error) {
			return r.ListRootCards(CardPageRequest{KanbanID: "__yishankanban_inbox__", Limit: 20})
		}},
		{"calendar.previews", func(r *Repository) (any, error) {
			return r.CalendarPreviews(CalendarPreviewQuery{From: start, Until: now, RuleIDs: ids, Zone: "UTC"})
		}},
		{"calendar.cards.list", func(r *Repository) (any, error) {
			return r.LoadCalendarCards(CalendarCardQuery{Statuses: statuses, RangeStart: start, RangeEnd: now, Now: now, Limit: 20})
		}},
		{"schedule.cards.list", func(r *Repository) (any, error) {
			return r.LoadScheduleCards(ScheduleCardQuery{Statuses: statuses, Now: now, Limit: 20, MergeRepeats: true})
		}},
		{"overdue.cards.list", func(r *Repository) (any, error) {
			return r.LoadOverdueCards(OverdueCardQuery{Statuses: statuses, Now: now, Limit: 20, MergeRepeats: true})
		}},
		{"important.cards.list", func(r *Repository) (any, error) {
			return r.LoadImportantCards(ImportantCardQuery{Statuses: statuses, Now: now, Limit: 20})
		}},
		{"tags.cards.list", func(r *Repository) (any, error) { return r.LoadTagCards(tag) }},
		{"tags.cards.count", func(r *Repository) (any, error) { return r.CountTagCards(tag) }},
		{"project-status.cards.list", func(r *Repository) (any, error) {
			return r.LoadProjectStatusCards(ProjectStatusCardQuery{ProjectID: "p", Now: now, Limit: 20})
		}},
		{"search.query", func(r *Repository) (any, error) {
			return r.SearchWorkspace(SearchRequest{Query: "absentkey", Now: now, Limit: 20})
		}},
		{"statistics.tasks", func(r *Repository) (any, error) {
			return r.LoadTaskStatistics(TaskStatisticsRequest{Now: now, TodayStart: start, WeekStart: start, MonthStart: start, YearStart: start})
		}},
		{"statistics.focus", func(r *Repository) (any, error) {
			return r.LoadFocusStatistics(FocusStatisticsRequest{TodayStart: start, WeekStart: start, MonthStart: start, YearStart: start, IncludeJournals: true})
		}},
		{"statistics.habits", func(r *Repository) (any, error) {
			return r.HabitStatistics(HabitStatisticsQuery{Today: "2024-01-01", TodayStart: start[:10], WeekStart: start[:10], MonthStart: start[:10], YearStart: start[:10]})
		}},
		{"habits.list", func(r *Repository) (any, error) {
			return r.LoadHabitPage("2024-01-01", "2024-01-02", "7d", "2024-01-02")
		}},
		{"data-management.deletion-impact", func(r *Repository) (any, error) { return r.LoadDeletionImpact("project", "p") }},
		{"data-management.list", func(r *Repository) (any, error) { return r.LoadDataManagementPage("deleted", 20, "", "", nil) }},
		{"references.targets.search", func(r *Repository) (any, error) { return r.SearchReferenceTargets("absentkey", 20) }},
		{"references.backlinks.list", func(r *Repository) (any, error) { return r.LoadBacklinks("card", "rule") }},
		{"references.card.list", func(r *Repository) (any, error) { return r.LoadCardReferences("rule") }},
		{"references.resolve", func(r *Repository) (any, error) { return r.ResolveReferenceTarget("card", "rule") }},
		{"notes.metadata", func(r *Repository) (any, error) { return r.NoteSearchFields(ids) }},
		{"notes.document.get", func(r *Repository) (any, error) { return r.LoadNoteDocument("ys-home-v1:kanban:board") }},
		{"tags.list", func(r *Repository) (any, error) { return r.ListTags() }},
		{"events.list", func(r *Repository) (any, error) { return r.ListEvents(0, 20) }},
		{"events.cursor", func(r *Repository) (any, error) { return r.CurrentEventSequence() }},
		{"recurrence.due", func(r *Repository) (any, error) { return r.ListDueRecurrenceRules(now, "", 20) }},
		{"sync.conflicts.list", func(r *Repository) (any, error) { return r.LoadSyncConflicts(20) }},
		{"sync.outbox", func(r *Repository) (any, error) { return r.PendingSyncOperations(20) }},
		{"sync.status", func(r *Repository) (any, error) { return r.LoadSyncStatus() }},
		{"reminders.plan", func(r *Repository) (any, error) {
			return r.PlanCardReminders(ids, ReminderPlanQuery{Now: now, Zone: "UTC"})
		}},
		{"reminders.pending.list", func(r *Repository) (any, error) { return r.LoadPendingReminders(20) }},
		{"reminders.card.get", func(r *Repository) (any, error) { return r.LoadCardReminderSettings("rule") }},
		{"reminders.activity.list", func(r *Repository) (any, error) { return r.LoadReminderActivity(20) }},
		{"focus.state.get", func(r *Repository) (any, error) { return r.LoadFocusState() }},
		{"focus.choices", func(r *Repository) (any, error) { return r.FocusChoices("card", "board", 0) }},
		{"focus.history", func(r *Repository) (any, error) { return r.FocusHistory(FocusHistoryQuery{}) }},
		{"app-state.get", func(r *Repository) (any, error) { return r.LoadAppState("page_filter_settings") }},
		{"sync.cursor", func(r *Repository) (any, error) { return r.SyncCursor() }},
		{"now-overdue", func(r *Repository) (any, error) {
			stamp := "2026-01-01T00:00:00Z"
			at, _ := parseGlobalTime(stamp)
			got, err := r.nowShortlist(NowCardQuery{Now: stamp}, at, nowBatch{}, false, nil, nil, "")
			if err != nil {
				return nil, err
			}
			if len(got) != nowPoolLimit {
				return nil, fmt.Errorf("overdue quota %d", len(got))
			}
			for i, id := range got {
				want := time.Date(2024, 1, 1, 0, n*500-i-1, 0, 0, time.UTC)
				if id != occurrenceID("rule", want.Format(time.RFC3339)) {
					return nil, fmt.Errorf("rank %d: %s", i, id)
				}
			}
			return got, nil
		}},
		{"now", func(r *Repository) (any, error) {
			return r.LoadNowCards(NowCardQuery{SmartVisible: &smart, Now: now, Limit: 20})
		}},
	}
	for _, q := range cases {
		t.Run(q.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
			defer cancel()
			r, end, e := repo.ReadSnapshot(ctx)
			if e != nil {
				t.Fatal(e)
			}
			defer end()
			s := time.Now()
			v, e := q.run(r)
			d := time.Since(s)
			if e != nil {
				t.Fatal(e)
			}
			total := int64(n * 500)
			switch x := v.(type) {
			case NoteDocument:
				// An unsaved home receives a fresh paragraph UUID on every read.
				// Validate its shape before normalizing only that ID for the digest.
				blocks := x.Document["blocks"].([]any)
				if x.Revision != 0 || x.Format != "blocks_v1" || len(blocks) != 1 {
					t.Fatal("unexpected home draft")
				}
				paragraph := blocks[0].(map[string]any)
				if id, ok := paragraph["id"].(string); !ok || id == "" || paragraph["type"] != "paragraph" {
					t.Fatal("invalid home paragraph")
				}
				paragraph["id"] = "draft"
			case WorkspaceSummary:
				if x.CardCount != total+1 {
					t.Fatal(x)
				}
			case HierarchySummary:
				if x.DescendantCount != total || x.UnfinishedDirectChildCount != total {
					t.Fatal(x)
				}
			case map[string]HierarchyStatistics:
				h := x["rule"]
				if h.DescendantCount != total || h.OverdueDescendantCount != 359 {
					t.Fatal(h)
				}
			case DeletionImpact:
				if x.TotalCardCount != total+1 || x.UniqueCardCount != 1 {
					t.Fatal(x)
				}
			case TaskStatisticsSummary:
				if x.Started != total {
					t.Fatal(x)
				}
			case []FocusChoice:
				if len(x) != 1 || x[0].ID != leaf {
					t.Fatal(x)
				}
			case GlobalCardPage:
				if q.name == "project-status.cards.list" && x.Total != total {
					t.Fatal(x.Total)
				}
				if q.name == "tags.cards.list" && (len(x.Cards) != 20 || x.NextCursor == nil) {
					t.Fatal("tag page")
				}
			}
			if q.name == "tags.cards.count" && v.(int64) != total+1 {
				t.Fatal(v)
			}
			b, e := json.Marshal(v)
			if e != nil {
				t.Fatal(e)
			}
			t.Logf("%s %v %x", q.name, d, sha256.Sum256(b))
		})
	}
}

// Promote the first slot and remove another, leaving holes in a run. Compare
// optimized aggregates and pagination with the expanded compatibility view.
func TestQueryAuditMixed(t *testing.T) {
	r, add := querySlotFixture(t)
	exec := func(statement string, args ...any) {
		t.Helper()
		if _, err := r.db.Exec(statement, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec("INSERT INTO projects(id,title,created_at,updated_at) VALUES('p','Project','2020','2020');UPDATE boards SET project_id='p' WHERE id='board';UPDATE cards SET flagged=1 WHERE id='rule'")
	add(0, 2)
	const now = "2024-01-01T06:00:00Z"
	first := occurrenceID("rule", "2024-01-01T00:00:00Z")
	if _, err := r.PatchTaskCard("override-one", first, 1, map[string]any{"flagged": false, "title": "Only override"}); err != nil {
		t.Fatal(err)
	}
	exec("UPDATE ys_instance SET tags='[]' WHERE id=?", first)
	exec("DELETE FROM cards WHERE id=?", occurrenceID("rule", "2024-01-01T00:01:00Z"))
	compareStats(t, r, statsQuery())
	choices, err := r.FocusChoices("card", "board", 0)
	if err != nil || len(choices) != 1 || choices[0].ID != first {
		t.Fatal(choices, err)
	}
	for _, term := range []string{"Only override", "Daily review"} {
		page, err := r.SearchWorkspace(SearchRequest{Query: term, Now: now, Limit: 10})
		var want int64
		if err != nil {
			t.Fatal(err)
		}
		if err = r.db.QueryRow("SELECT count(*) FROM cards WHERE title LIKE ?", "%"+term+"%").Scan(&want); err != nil || page.Total != want {
			t.Fatal(term, page.Total, want, err)
		}
	}
	tag := TagCardQuery{TagIDs: []string{"red"}, ProjectIDs: []string{"p"}, Statuses: []string{"waiting", "in_progress", "staged"}, Now: now, Limit: 9}
	rows, err := r.db.Query("SELECT c.id FROM cards c JOIN card_tags t ON t.card_id=c.id WHERE t.tag_id='red' ORDER BY c.updated_at DESC,c.id")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var want []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			t.Fatal(err)
		}
		want = append(want, id)
	}
	if err = rows.Err(); err != nil {
		t.Fatal(err)
	}
	if n, err := r.CountTagCards(tag); err != nil || n != int64(len(want)) {
		t.Fatal(n, len(want), err)
	}
	for i := 0; i < 2; i++ {
		page, err := r.LoadTagCards(tag)
		if err != nil || len(page.Cards) != 9 || page.NextCursor == nil {
			t.Fatal(err, len(page.Cards))
		}
		for j, c := range page.Cards {
			if c.ID != want[9*i+j] {
				t.Fatal("cursor mismatch", c.ID, want[9*i+j])
			}
		}
		tag.Cursor = page.NextCursor
	}
	for _, state := range []string{"in_progress", "staged", "done"} {
		exec("UPDATE cards SET status=? WHERE id='rule'", state)
		compareStats(t, r, statsQuery())
		q := ProjectStatusCardQuery{ProjectID: "p", Now: now, Limit: 9}
		got, err := r.LoadProjectStatusCards(q)
		if err != nil {
			t.Fatal(err)
		}
		q.IncludeTagSetCounts = true
		ref, err := r.LoadProjectStatusCards(q)
		if err != nil {
			t.Fatal(err)
		}
		ref.TagSetCounts = nil
		if !reflect.DeepEqual(got, ref) {
			t.Fatalf("state %s got %v expected %v", state, got.StatusCounts, ref.StatusCounts)
		}
	}
}
