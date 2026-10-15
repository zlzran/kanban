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
	_, err = db.Exec(`UPDATE cards SET flagged=1,updated_at='2026-01-03T09:00:00Z' WHERE id='root-1';
		INSERT INTO card_tags VALUES ('root-1','tag-b');
		INSERT INTO card_tags VALUES ('root-2','tag-a');`)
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
	if count != 2 || len(tagPage.Cards) != 2 {
		t.Fatalf("unexpected tag result: page=%#v count=%d", tagPage, count)
	}
	allPage, err := repository.LoadTagCards(TagCardQuery{TagIDs: []string{"tag-a", "tag-b"},
		ProjectIDs: []string{"project-a"}, Statuses: []string{"waiting", "in_progress"}, MatchAll: true,
		Now: "2026-01-03T12:00:00Z", Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	allCount, err := repository.CountTagCards(TagCardQuery{TagIDs: []string{"tag-a", "tag-b"},
		ProjectIDs: []string{"project-a"}, Statuses: []string{"waiting", "in_progress"}, MatchAll: true,
		Now: "2026-01-03T12:00:00Z", Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if allCount != 1 || len(allPage.Cards) != 1 || allPage.Cards[0].ID != "root-1" {
		t.Fatalf("match-all tag query returned the wrong cards: %#v", allPage)
	}
	groupPage, err := repository.LoadTagCards(TagCardQuery{TagGroups: [][]string{{"tag-a", "tag-a-child"}, {"tag-b"}},
		ProjectIDs: []string{"project-a"}, Statuses: []string{"waiting", "in_progress"},
		Now: "2026-01-03T12:00:00Z", Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(groupPage.Cards) != 1 || groupPage.Cards[0].ID != "root-1" {
		t.Fatalf("tag groups must use OR within a dimension and AND between dimensions: %#v", groupPage)
	}
	excludedPage, err := repository.LoadTagCards(TagCardQuery{ExcludedTagGroups: [][]string{{"tag-a", "tag-b"}},
		ProjectIDs: []string{"project-a"}, Statuses: []string{"waiting", "in_progress"},
		Now: "2026-01-03T12:00:00Z", Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(excludedPage.Cards) != 1 || excludedPage.Cards[0].ID != "child-1" {
		t.Fatalf("excluded tag groups must preserve cards without a category value: %#v", excludedPage)
	}
}

func TestNowCardsUseSharedRecommendationRulesAndPreserveTodayChoices(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "now.sqlite")
	createCardFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`UPDATE boards SET execution_mode='parallel' WHERE id='kanban-a';
		UPDATE cards SET flagged=1,due_at='2026-01-03T13:00:00Z',updated_at='2026-01-03T08:00:00Z' WHERE id='root-1';
		UPDATE cards SET updated_at='2025-12-20T08:00:00Z' WHERE id='root-3';
		CREATE TABLE focus_records(id TEXT PRIMARY KEY,target_type TEXT NOT NULL,target_id TEXT NOT NULL,
			started_at TEXT NOT NULL,completed_at TEXT NOT NULL,focus_minutes REAL NOT NULL,pomodoro_count REAL NOT NULL,
			created_at TEXT NOT NULL,record_version INTEGER NOT NULL DEFAULT 1,sync_revision INTEGER NOT NULL DEFAULT 0);
		INSERT INTO focus_records VALUES('focus-1','card','root-2','2026-01-02T09:00:00Z','2026-01-02T09:25:00Z',25,1,'2026-01-02T09:25:00Z',1,0);
		CREATE TABLE note_documents(note_id TEXT PRIMARY KEY,updated_at TEXT NOT NULL);
		INSERT INTO cards(id,board_id,title,kind,card_type,content_mode,status,execution_status,sort,created_at,updated_at)
			VALUES('root-4','kanban-a','Stale in progress','task','task','task','in_progress','in_progress',8,'2025-12-19T00:00:00Z','2025-12-20T07:00:00Z');
		INSERT INTO cards(id,board_id,title,kind,card_type,content_mode,status,execution_status,sort,created_at,updated_at)
			VALUES('note-1','kanban-a','Recent note','note','note','note','in_progress','in_progress',9,'2026-01-01T00:00:00Z','2026-01-03T11:00:00Z');
		INSERT INTO note_documents VALUES('note-1','2026-01-03T11:00:00Z');`)
	_ = db.Close()
	if err != nil {
		t.Fatal(err)
	}
	repository, err := OpenReadOnly(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	page, err := repository.LoadNowCards(NowCardQuery{ProjectIDs: []string{"project-a"}, Now: "2026-01-03T12:00:00Z",
		TodayCardIDs: []string{"root-2"}, Limit: 30})
	if err != nil {
		t.Fatal(err)
	}
	if page.Total != 4 || len(page.Candidates) != 4 || len(page.RecentNoteIDs) != 1 || page.RecentNoteIDs[0] != "note-1" {
		t.Fatalf("unexpected now page: %#v", page)
	}
	byID := map[string]NowCandidate{}
	for _, candidate := range page.Candidates {
		byID[candidate.CardID] = candidate
	}
	if byID["root-1"].Queue != "quadrant_1" || byID["root-2"].Queue != "focused_unfinished" ||
		byID["root-3"].Queue != "backlog" || byID["root-4"].Queue != "backlog" {
		t.Fatalf("unexpected now queues: %#v", byID)
	}
	cardIDs := map[string]bool{}
	for _, card := range page.Cards {
		cardIDs[card.ID] = true
	}
	if !cardIDs["root-2"] || !cardIDs["note-1"] {
		t.Fatalf("today/recent rows were not retained: %#v", cardIDs)
	}
}

func TestNowCardsBalanceUrgentImportantDueSoonAndLongOverdue(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "now-balanced-urgent.sqlite")
	createCardFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`UPDATE boards SET execution_mode='parallel' WHERE id='kanban-a';
		UPDATE cards SET status='done',execution_status='done' WHERE board_id='kanban-a';
		CREATE TABLE focus_records(id TEXT PRIMARY KEY,target_type TEXT NOT NULL,target_id TEXT NOT NULL,
			started_at TEXT NOT NULL,completed_at TEXT NOT NULL,focus_minutes REAL NOT NULL,pomodoro_count REAL NOT NULL,
			created_at TEXT NOT NULL,record_version INTEGER NOT NULL DEFAULT 1,sync_revision INTEGER NOT NULL DEFAULT 0);
		CREATE TABLE note_documents(note_id TEXT PRIMARY KEY,updated_at TEXT NOT NULL);
		INSERT INTO cards(id,board_id,title,kind,card_type,content_mode,status,execution_status,flagged,due_at,sort,created_at,updated_at) VALUES
			('overdue-1','kanban-a','Oldest overdue','task','task','task','in_progress','in_progress',1,'2025-12-01T12:00:00Z',10,'2025-12-01T00:00:00Z','2026-01-03T10:00:00Z'),
			('overdue-2','kanban-a','Older overdue','task','task','task','in_progress','in_progress',1,'2025-12-20T12:00:00Z',11,'2025-12-01T00:00:00Z','2026-01-03T10:00:00Z'),
			('overdue-3','kanban-a','Recent overdue','task','task','task','in_progress','in_progress',1,'2026-01-03T11:00:00Z',12,'2025-12-01T00:00:00Z','2026-01-03T10:00:00Z'),
			('overdue-4','kanban-a','Latest overdue','task','task','task','in_progress','in_progress',1,'2026-01-03T11:30:00Z',16,'2025-12-01T00:00:00Z','2026-01-03T10:00:00Z'),
			('due-1','kanban-a','Due first','task','task','task','in_progress','in_progress',1,'2026-01-03T13:00:00Z',13,'2025-12-01T00:00:00Z','2026-01-03T10:00:00Z'),
			('due-2','kanban-a','Due second','task','task','task','in_progress','in_progress',1,'2026-01-04T12:00:00Z',14,'2025-12-01T00:00:00Z','2026-01-03T10:00:00Z'),
			('due-3','kanban-a','Due third','task','task','task','in_progress','in_progress',1,'2026-01-05T12:00:00Z',15,'2025-12-01T00:00:00Z','2026-01-03T10:00:00Z'),
			('due-4','kanban-a','Due fourth','task','task','task','in_progress','in_progress',1,'2026-01-06T12:00:00Z',17,'2025-12-01T00:00:00Z','2026-01-03T10:00:00Z');`)
	_ = db.Close()
	if err != nil {
		t.Fatal(err)
	}
	repository, err := OpenReadOnly(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	page, err := repository.LoadNowCards(NowCardQuery{ProjectIDs: []string{"project-a"}, Now: "2026-01-03T12:00:00Z", Limit: 30})
	if err != nil {
		t.Fatal(err)
	}
	if page.Total != 8 || len(page.Candidates) != 6 {
		t.Fatalf("urgent-important queue must expose three candidates from each bucket: %#v", page)
	}
	selected := map[string]bool{}
	for _, candidate := range page.Candidates {
		selected[candidate.CardID] = true
	}
	if !selected["overdue-1"] || !selected["overdue-2"] || !selected["overdue-3"] || selected["overdue-4"] ||
		!selected["due-1"] || !selected["due-2"] || !selected["due-3"] || selected["due-4"] {
		t.Fatalf("urgent-important queue selected the wrong balance: %#v", selected)
	}
	skippedPage, err := repository.LoadNowCards(NowCardQuery{ProjectIDs: []string{"project-a"}, Now: "2026-01-03T12:00:00Z",
		SkippedCardIDs: []string{"overdue-1", "due-1"}, Limit: 30})
	if err != nil {
		t.Fatal(err)
	}
	if skippedPage.Total != 6 || len(skippedPage.Candidates) != 6 {
		t.Fatalf("skipping must refill both balanced queues: %#v", skippedPage)
	}
	refilled := map[string]bool{}
	for _, candidate := range skippedPage.Candidates {
		refilled[candidate.CardID] = true
	}
	if refilled["overdue-1"] || refilled["due-1"] || !refilled["overdue-4"] || !refilled["due-4"] {
		t.Fatalf("skipped candidates were not replaced: %#v", refilled)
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

func TestProjectStatusCardsCanQueryActiveNotes(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "project-notes.sqlite")
	createCardFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(`UPDATE cards SET card_type='note',kind='note',content_mode='blocks_v1' WHERE id='root-1'`); err != nil {
		db.Close()
		t.Fatal(err)
	}
	_ = db.Close()
	repository, err := OpenReadOnly(filename)
	if err != nil {
		t.Fatal(err)
	}
	page, err := repository.LoadProjectStatusCards(ProjectStatusCardQuery{
		ProjectID: "project-a", Now: "2026-01-03T12:00:00Z", CardTypes: []string{"note"}, Limit: 10,
	})
	repository.Close()
	if err != nil {
		t.Fatal(err)
	}
	if page.Total != 1 || len(page.Cards) != 1 || page.Cards[0].ID != "root-1" {
		t.Fatalf("active note query returned the wrong cards: %#v", page)
	}
}
