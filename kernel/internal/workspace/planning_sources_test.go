package workspace

import (
	"reflect"
	"testing"
)

// A single serial family can contain both compact leaves and physical items.
// Every view must see the same order, total and per-instance overrides.
func TestMixedOccurrenceReadPaths(t *testing.T) {
	r := openSlotFixture(t, "mixed-reader")
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	_, err := r.db.Exec(`UPDATE metadata SET value='slots2-test' WHERE key='sync_v2_generation';
 INSERT INTO projects(id,title,created_at,updated_at) VALUES('project','P','2020','2020');
 UPDATE boards SET project_id='project' WHERE id='board';
 UPDATE cards SET child_mode='serial',flagged=1,repeat_due_enabled=1,repeat_due_interval=1,repeat_due_unit='minute' WHERE id='rule'`)
	check(err)
	const now = "2020-01-02T00:00:00Z"
	batch, err := r.ExpandRecurrenceRule("mixed-generate", "rule", 1, now, 6)
	check(err)
	if len(batch.Cards) != 6 {
		t.Fatal(len(batch.Cards))
	}
	_, err = r.PatchTaskCard("mixed-done", batch.Cards[0].ID, 1, map[string]any{"lifecycleStatus": "normal", "executionStatus": "done", "status": "done", "statusChangedAt": now})
	check(err)
	_, err = r.PatchTaskCard("mixed-clear", batch.Cards[3].ID, 1, map[string]any{"flagged": false})
	check(err)
	var slots int
	check(r.db.QueryRow("SELECT count(*) FROM ys_slots").Scan(&slots))
	if slots != 4 {
		t.Fatal("expected four compact leaves", slots)
	}
	ids := []string{batch.Cards[1].ID, batch.Cards[2].ID, batch.Cards[3].ID}
	contexts, err := r.LoadCardExecutionContexts(ids)
	check(err)
	for _, id := range ids {
		single, err := r.LoadCardExecutionContext(id, false)
		check(err)
		if single == nil || !reflect.DeepEqual(*single, contexts[id]) {
			t.Fatal("execution batch differs from single read", id)
		}
		path, err := r.LoadProjectCardPath(id)
		check(err)
		if path == nil || path.CardID != id || len(path.Titles) != 2 {
			t.Fatalf("missing occurrence path %#v", path)
		}
		ctx, err := r.LoadCardContext(id)
		check(err)
		if ctx == nil || len(ctx.Kanban.Cards) != 2 {
			t.Fatal("locating an occurrence should only load its branch")
		}
	}
	ruleContext, err := r.LoadCardContext("rule")
	check(err)
	if ruleContext == nil || len(ruleContext.Kanban.Cards) != 7 {
		t.Fatal("incomplete rule branch")
	}
	summary, err := r.LoadHierarchySummary("rule")
	check(err)
	if summary.DescendantCount != 6 || summary.UnfinishedDirectChildCount != 5 {
		t.Fatal(summary)
	}
	byID, err := r.LoadHierarchyStatistics([]string{"rule", batch.Cards[1].ID}, now)
	check(err)
	if v := byID["rule"]; v.DirectChildCount != 6 || v.CompletedDescendantCount != 1 || v.OverdueDescendantCount != 5 {
		t.Fatal(v)
	}
	boards, err := r.ListKanbanShells("project")
	check(err)
	if len(boards) != 1 || boards[0].CardCount != 7 || boards[0].RootCardCount != 1 {
		t.Fatal(boards)
	}
	metrics, err := r.LoadKanbanStatistics([]string{"board"})
	check(err)
	if metrics["board"].CardCount != 7 {
		t.Fatal(metrics)
	}
	for _, merge := range []bool{false, true} {
		statuses := []string{"waiting", "in_progress"}
		q := OverdueCardQuery{ProjectIDs: []string{"project"}, Statuses: statuses, Now: now, FlaggedOnly: true, MergeRepeats: merge, DueFrom: "2020-01-01", DueThrough: "2020-01-02", Limit: 2}
		overdue, err := r.LoadOverdueCards(q)
		check(err)
		schedule, err := r.LoadScheduleCards(ScheduleCardQuery{Statuses: statuses, Now: now, FlaggedOnly: true, MergeRepeats: merge, Limit: 2})
		check(err)
		want := int64(4)
		if merge {
			want = 1
		}
		if overdue.Total != want || schedule.Total != want {
			t.Fatal("filtered schedule and overdue totals", merge, overdue.Total, schedule.Total)
		}
		if !merge {
			q.Cursor = overdue.NextCursor
			second, err := r.LoadOverdueCards(q)
			check(err)
			if q.Cursor == nil || len(second.Cards) != 2 || second.NextCursor != nil {
				t.Fatal("incorrect overdue pagination")
			}
		}
		q.Cursor = nil
		q.ProjectIDs = []string{"other"}
		empty, err := r.LoadOverdueCards(q)
		check(err)
		if empty.Total != 0 {
			t.Fatal("occurrences outside selected project")
		}
	}
	for _, status := range []string{"waiting", "in_progress"} {
		expected := int64(4)
		if status == "in_progress" {
			expected = 1
		}
		q := &CardPageQuery{Statuses: []string{status}, CardTypes: []string{"task"}, Now: now}
		timeline, err := r.LoadScheduleCards(ScheduleCardQuery{Statuses: q.Statuses, Now: now})
		check(err)
		if timeline.Total != expected {
			t.Fatal("timeline", status, timeline.Total)
		}
		children, err := r.ListChildCards("rule", nil, 2, q)
		check(err)
		if children.RootCount != expected {
			t.Fatalf("%s children %d want %d", status, children.RootCount, expected)
		}
		if status == "in_progress" && children.Cards[0].ID != batch.Cards[1].ID {
			t.Fatal("wrong first executable child")
		}
		project, err := r.LoadProjectStatusCards(ProjectStatusCardQuery{ProjectID: "project", Statuses: q.Statuses, Now: now})
		check(err)
		if project.Total != expected {
			t.Fatal(status, project.Total)
		}
		page, err := r.SearchWorkspace(SearchRequest{Query: "Daily", Now: now, Filters: SearchFilters{ResultTypes: []string{"card"}, CardStatuses: q.Statuses, FlaggedOnly: true}, Limit: 2})
		check(err)
		// The rule itself also matches the text and participates in search.
		var matched int64
		check(r.db.QueryRow("SELECT count(*) FROM cards WHERE flagged=1 AND title LIKE '%Daily%' AND (CASE WHEN repeat_instance=1 AND status='in_progress' AND id<>? THEN 'waiting' ELSE status END)=?", batch.Cards[1].ID, status).Scan(&matched))
		if page.Total != matched {
			t.Fatalf("%s matched %d want %d", status, page.Total, matched)
		}
		if page.Total > 2 && page.NextCursor == nil {
			t.Fatal("missing cursor")
		}
		for _, v := range page.Results {
			if v.ID == batch.Cards[3].ID {
				t.Fatal("cleared flag leaked into important search")
			}
		}
	}
}

func TestCompactPageBounds(t *testing.T) {
	r := openSlotFixture(t, "page-bounds")
	const now = "2020-01-08T00:00:00Z"
	var ids []string
	for _, command := range []string{"first", "second", "third", "fourth", "last"} {
		result, err := r.ExpandRecurrenceRule("bounds-"+command, "rule", 1, now, 3)
		if err != nil {
			t.Fatal(err)
		}
		for _, card := range result.Cards {
			ids = append(ids, card.ID)
		}
	}
	if len(ids) != 15 {
		t.Fatal(len(ids))
	}
	// A long deadline offset places the whole batch outside the window
	// for trigger times, but every due date is still in scope.
	if _, err := r.db.Exec("UPDATE ys_runs SET due_seconds=259200"); err != nil {
		t.Fatal(err)
	}
	var slots int
	if err := r.db.QueryRow("SELECT COUNT(*) FROM ys_slots").Scan(&slots); err != nil || slots != 15 {
		t.Fatal(err, slots)
	}
	statuses := []string{"waiting", "in_progress"}
	q := CalendarCardQuery{Now: now, Statuses: statuses, RangeStart: "2020-01-04T00:00:00Z", RangeEnd: "2020-01-04T23:59:59Z"}
	calendar, err := r.LoadCalendarCards(q)
	if err != nil {
		t.Fatal(err)
	}
	hits := 0
	for _, card := range calendar.Cards {
		if card.RepeatInstance {
			hits++
		}
	}
	if hits != 15 {
		t.Fatal("missed delayed deadlines", hits)
	}
	for i, id := range ids {
		if i < 3 || i >= 12 {
			if _, err = r.PatchTaskCard("override-"+id, id, 1, map[string]any{"flagged": true}); err != nil {
				t.Fatal(err)
			}
		}
	}
	for _, mode := range []string{"parallel", "serial"} {
		if _, err = r.db.Exec("UPDATE cards SET child_mode=? WHERE id='rule'", mode); err != nil {
			t.Fatal(err)
		}
		var cursor *CardCursor
		for i := range ids {
			page, err := r.ListChildCards("rule", cursor, 1, nil)
			if err != nil {
				t.Fatal(err)
			}
			want := i
			if mode == "parallel" {
				want = len(ids) - 1 - i
			}
			if page.RootCount != 15 || len(page.Cards) != 1 || page.Cards[0].ID != ids[want] {
				t.Fatalf("%s page %d", mode, i)
			}
			cursor = page.NextCursor
			if (cursor == nil) != (i == 14) {
				t.Fatal("wrong cursor", mode, i)
			}
		}
	}
}

func TestScopedPlanningAndSummary(t *testing.T) {
	r := openSlotFixture(t, "scoped-planning")
	_, err := r.db.Exec(`INSERT INTO projects(id,title,created_at,updated_at) VALUES('p','P','2020','2020'),('q','Q','2020','2020');
 UPDATE boards SET project_id='p' WHERE id='board';
 INSERT INTO boards(id,project_id,title,created_at,updated_at) VALUES('other','q','Other','2020','2020');
 INSERT INTO cards(id,board_id,title,created_at,updated_at,due_at,status) VALUES
 ('visible','board','Visible','2026','2026','2026-01-01T12:00','in_progress'),
 ('hidden','other','Hidden','2026','2026','2026-01-01T12:00','in_progress'),
 ('finished','board','Completed','2026','2026','2026-01-01T12:00','done');`)
	if err != nil {
		t.Fatal(err)
	}
	q := statsQuery()
	q.ProjectIDs = []string{"p"}
	q.Trend = nil
	compareStats(t, r, q)
	stats, err := r.LoadTaskStatistics(q)
	if err != nil || stats.Overdue != 1 || stats.TotalCompletedCards != 1 {
		t.Fatal(stats, err)
	}
	now, _ := parseGlobalTime(q.Now)
	ids, err := r.nowShortlist(NowCardQuery{Now: q.Now}, now, nowBatch{}, false, q.ProjectIDs, nil, " AND b.project_id IN (?)")
	if err != nil || len(ids) != 1 || ids[0] != "visible" {
		t.Fatal(ids, err)
	}
	statuses := []string{"in_progress", "waiting"}
	past, err := r.LoadOverdueCards(OverdueCardQuery{Now: q.Now, ProjectIDs: q.ProjectIDs, Statuses: statuses})
	if err != nil || past.Total != 1 || past.Cards[0].ID != "visible" {
		t.Fatal(past.Total, err)
	}
	schedule, err := r.LoadScheduleCards(ScheduleCardQuery{Now: q.Now, ProjectIDs: q.ProjectIDs, Statuses: statuses})
	if err != nil || schedule.Total != 1 || schedule.Cards[0].ID != "visible" {
		t.Fatal(schedule.Total, err)
	}
}
