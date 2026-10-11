package workspace

import (
	"database/sql"
	"path/filepath"
	"testing"
)

func TestCalendarCardsAreRangeScopedPagedAndProjectFiltered(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "calendar.sqlite")
	createCardFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`UPDATE cards SET available_at='2026-01-03T08:00:00Z',due_at='2026-01-03T09:00:00Z',updated_at='2026-01-03T08:00:00Z' WHERE id='root-1';
		UPDATE cards SET available_at='2026-01-03T10:00:00Z',due_at='2026-01-03T11:00:00Z',updated_at='2026-01-03T10:00:00Z' WHERE id='root-2';
		UPDATE cards SET available_at='2026-02-03T08:00:00Z',due_at='2026-02-03T09:00:00Z' WHERE id='root-3';
		CREATE TABLE reminders(id TEXT PRIMARY KEY,card_id TEXT NOT NULL,anchor TEXT NOT NULL,
			offset_minutes INTEGER NOT NULL,trigger_at TEXT NOT NULL,status TEXT NOT NULL,
			created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
		INSERT INTO reminders VALUES('reminder-1','root-2','start',10,'2026-01-03T09:50:00Z','pending','2026-01-01','2026-01-01');`)
	_ = db.Close()
	if err != nil {
		t.Fatal(err)
	}
	repository, err := OpenReadOnly(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	query := CalendarCardQuery{ProjectIDs: []string{"project-a"}, Statuses: []string{"waiting", "in_progress"},
		Now: "2026-01-03T07:00:00Z", RangeStart: "2026-01-03T00:00:00Z", RangeEnd: "2026-01-03T23:59:59Z", Limit: 1}
	first, err := repository.LoadCalendarCards(query)
	if err != nil {
		t.Fatal(err)
	}
	if first.Total != 2 || len(first.Cards) != 1 || first.Cards[0].ID != "root-2" || first.NextCursor == nil || len(first.Kanbans) != 1 {
		t.Fatalf("unexpected first calendar page: %#v", first)
	}
	if first.CalendarDayCounts["2026-01-03"] != 2 || first.Cards[0].ReminderCount != 1 {
		t.Fatalf("missing calendar day/reminder counts: %#v", first)
	}
	query.Cursor = first.NextCursor
	second, err := repository.LoadCalendarCards(query)
	if err != nil {
		t.Fatal(err)
	}
	if second.Total != 1 || len(second.Cards) != 1 || second.Cards[0].ID != "root-1" || second.NextCursor != nil {
		t.Fatalf("unexpected second calendar page: %#v", second)
	}
}

func TestScheduleAndOverdueOrdering(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "planning.sqlite")
	createCardFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`UPDATE cards SET available_at='2026-01-04T08:00:00Z',due_at='2026-01-04T09:00:00Z' WHERE id='root-1';
		UPDATE cards SET available_at='2026-01-02T08:00:00Z',due_at='2026-01-02T09:00:00Z' WHERE id='root-2';`)
	_ = db.Close()
	if err != nil {
		t.Fatal(err)
	}
	repository, err := OpenReadOnly(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	statuses := []string{"waiting", "in_progress"}
	schedule, err := repository.LoadScheduleCards(ScheduleCardQuery{ProjectIDs: []string{"project-a"}, Statuses: statuses,
		Now: "2026-01-03T12:00:00Z", AnchorDate: "2026-01-03", Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(schedule.Cards) != 2 || schedule.Cards[0].ID != "root-1" || schedule.Cards[1].ID != "root-2" || schedule.Total != 2 {
		t.Fatalf("unexpected schedule order: %#v", schedule)
	}
	overdue, err := repository.LoadOverdueCards(OverdueCardQuery{ProjectIDs: []string{"project-a"}, Statuses: statuses,
		Now: "2026-01-03T12:00:00Z", Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(overdue.Cards) != 1 || overdue.Cards[0].ID != "root-2" || overdue.Total != 1 {
		t.Fatalf("unexpected overdue page: %#v", overdue)
	}
}

func TestImportantAndTagPagesUseBoundedGlobalQueries(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "global.sqlite")
	createCardFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`UPDATE cards SET flagged=1,updated_at='2026-01-03T09:00:00Z' WHERE id='root-1'`)
	_ = db.Close()
	if err != nil {
		t.Fatal(err)
	}
	repository, err := OpenReadOnly(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	important, err := repository.LoadImportantCards(ImportantCardQuery{ProjectIDs: []string{"project-a"}, Statuses: []string{"waiting", "in_progress"}, Now: "2026-01-03T12:00:00Z", Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if important.Total != 1 || len(important.Cards) != 1 || important.Cards[0].ID != "root-1" {
		t.Fatalf("unexpected important page: %#v", important)
	}
	query := TagCardQuery{TagIDs: []string{"tag-a"}, ProjectIDs: []string{"project-a"}, Statuses: []string{"waiting", "in_progress"}, Now: "2026-01-03T12:00:00Z", Limit: 10}
	tagPage, err := repository.LoadTagCards(query)
	if err != nil {
		t.Fatal(err)
	}
	count, err := repository.CountTagCards(query)
	if err != nil {
		t.Fatal(err)
	}
	if count != 1 || len(tagPage.Cards) != 1 || tagPage.Cards[0].ID != "root-1" {
		t.Fatalf("unexpected tag result: page=%#v count=%d", tagPage, count)
	}
}

func TestProjectStatusCardsPreserveDerivedCountsAndStablePagination(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "project-status.sqlite")
	createCardFixture(t, filename)
	repository, err := OpenReadOnly(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()

	query := ProjectStatusCardQuery{
		ProjectID: "project-a", Now: "2026-01-03T12:00:00Z",
		MergeWaitingRepeats: true, Limit: 2,
	}
	first, err := repository.LoadProjectStatusCards(query)
	if err != nil {
		t.Fatal(err)
	}
	wantCounts := map[string]int64{"waiting": 1, "staged": 1, "in_progress": 2, "done": 0, "abandoned": 0}
	for status, want := range wantCounts {
		if first.StatusCounts[status] != want {
			t.Fatalf("unexpected %s count: got=%d want=%d page=%#v", status, first.StatusCounts[status], want, first)
		}
	}
	if first.Total != 4 || len(first.Cards) != 2 || first.Cards[0].ID != "root-3" || first.Cards[1].ID != "root-2" || first.NextCursor == nil {
		t.Fatalf("unexpected first status page: %#v", first)
	}

	query.Cursor = first.NextCursor
	second, err := repository.LoadProjectStatusCards(query)
	if err != nil {
		t.Fatal(err)
	}
	if len(second.Cards) != 2 || second.Cards[0].ID != "child-1" || second.Cards[1].ID != "root-1" || second.NextCursor != nil {
		t.Fatalf("unexpected second status page: %#v", second)
	}
	if second.Total != 4 || second.StatusCounts["waiting"] != 1 || second.StatusCounts["in_progress"] != 2 {
		t.Fatalf("later pages must retain full-query status totals: %#v", second)
	}

	waiting, err := repository.LoadProjectStatusCards(ProjectStatusCardQuery{
		ProjectID: "project-a", Now: "2026-01-03T12:00:00Z", MergeWaitingRepeats: true,
		Statuses: []string{"waiting"}, Limit: 10,
	})
	if err != nil {
		t.Fatal(err)
	}
	if waiting.Total != 1 || len(waiting.Cards) != 1 || waiting.Cards[0].ID != "root-2" || waiting.StatusCounts["waiting"] != 1 {
		t.Fatalf("unexpected waiting status page: %#v", waiting)
	}
}
