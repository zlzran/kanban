package workspace

import (
	"database/sql"
	"os"
	"path/filepath"
	"testing"
)

func TestFocusAllocationTargets(t *testing.T) {
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	path := filepath.Join(t.TempDir(), "focus.sqlite")
	raw, e := os.ReadFile("empty_workspace.sql")
	check(e)
	db, e := sql.Open("sqlite", path)
	check(e)
	_, e = db.Exec(string(raw) + `
 INSERT INTO metadata(key,value) VALUES('replica_id','focus-test');
 INSERT INTO projects(id,title,created_at,updated_at) VALUES('p','P','now','now');
 INSERT INTO boards(id,project_id,title,created_at,updated_at) VALUES('b','p','B','now','now');`)
	check(e)
	check(db.Close())
	r, e := OpenReadWrite(path)
	check(e)
	defer r.Close()

	_, e = r.CreateTaskCards("seed-focus", []Card{
		{ID: "t", BoardID: "b", Kind: "task", CardType: "task", Title: "Task"},
		{ID: "d", BoardID: "b", Kind: "task", CardType: "directory", IsDirectory: true, Title: "Dir"},
		{ID: "n", BoardID: "b", Kind: "note", CardType: "note", Title: "Note"},
	})
	check(e)
	for _, q := range []struct{ kind, parent, id string }{{"project", "", "p"}, {"board", "p", "b"}, {"card", "b", "t"}} {
		choices, err := r.FocusChoices(q.kind, q.parent, 0)
		check(err)
		if len(choices) != 1 || choices[0].ID != q.id {
			t.Fatalf("%s: %+v", q.kind, choices)
		}
		focus := FocusState{CardID: "__global_focus__", TargetType: "global", DurationMS: 600000, RemainingMS: 300000, EndsAt: 600000}
		_, err = r.SaveFocusState("focus-start-"+q.id, &focus)
		check(err)
		input := FocusCompletion{RecordID: "record-" + q.id, CardID: focus.CardID, TargetType: "global", DurationMS: focus.DurationMS, EndsAt: focus.EndsAt, CompletedAt: "2026-12-20T10:00:00Z", Allocation: &FocusAllocation{Type: q.kind, ID: q.id}}
		for i := 0; i < 2; i++ {
			result, err := r.CompleteFocusSession("focus-end-"+q.id, input)
			check(err)
			if !result.Applied {
				t.Fatal(q.id)
			}
		}
		var minutes float64
		check(r.db.QueryRow("SELECT minutes FROM focus_records WHERE target_id=? AND target_type=? AND project_id='p'", q.id, q.kind).Scan(&minutes))
		if minutes != 5 {
			t.Fatal(minutes)
		}
	}
	history, e := r.FocusHistory(FocusHistoryQuery{WithSummary: true, ProjectIDs: []string{"p"}, Kind: "card", BoardID: "b", Start: "2026-12-20", End: "2026-12-21"})
	check(e)
	if len(history) != 1 || history[0].Title != "Task" || history[0].Minutes != 5 || history[0].Summary == nil || history[0].Summary.Sessions != 1 || history[0].Summary.ActiveDays != 1 {
		t.Fatal(history)
	}
	history, e = r.FocusHistory(FocusHistoryQuery{CardID: "missing"})
	check(e)
	if len(history) != 0 {
		t.Fatal(history)
	}
	history, e = r.FocusHistory(FocusHistoryQuery{Before: "2026-12-20T10:00:00Z", BeforeID: "record-p"})
	check(e)
	if len(history) != 1 || history[0].ID != "record-b" {
		t.Fatal(history)
	}
	source := FocusState{CardID: "t", TargetType: "card", DurationMS: 600000, RemainingMS: 300000, EndsAt: 600000}
	_, e = r.SaveFocusState("reassign-start", &source)
	check(e)
	choice := FocusCompletion{RecordID: "reassigned", CardID: "t", TargetType: "card", DurationMS: 600000, EndsAt: 600000, CompletedAt: "2026-12-20T11:00:00Z", Allocation: &FocusAllocation{Type: "card", ID: "n"}}
	if _, err := r.CompleteFocusSession("reassign-invalid", choice); err == nil {
		t.Fatal("note received focus")
	}
	choice.Allocation = &FocusAllocation{Type: "project", ID: "p"}
	for i := 0; i < 2; i++ {
		result, err := r.CompleteFocusSession("reassign-valid", choice)
		check(err)
		if !result.Applied {
			t.Fatal("reassignment failed")
		}
	}
	all, err := r.FocusHistory(FocusHistoryQuery{ProjectIDs: []string{"p"}, WithSummary: true, IncludeLegacy: true})
	check(err)
	if len(all) != 4 || all[0].TargetType != "project" || all[0].Summary.Minutes != 20 || all[0].Summary.Sessions != 4 {
		t.Fatal(all)
	}
	_, e = r.db.Exec(`INSERT INTO focus_records(id,target_type,target_id,project_id,completed_at,minutes)
VALUES ('legacy-card-t','card','t','p','2026-12-21T10:00:00Z',15);
WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<65)
INSERT INTO focus_records(id,target_type,target_id,project_id,completed_at,minutes)
SELECT 'extra-'||i,'card','t','p','2026-12-20T10:00:00Z',1 FROM n`)
	check(e)
	first, e := r.FocusHistory(FocusHistoryQuery{WithSummary: true, IncludeLegacy: true, CardID: "t", ProjectIDs: []string{"p"}})
	check(e)
	if len(first) != 61 || !first[0].Legacy || first[0].Summary == nil || first[0].Summary.Sessions != 66 || first[0].Summary.Minutes != 85 || first[0].Summary.LegacyMinutes != 15 || first[0].Summary.ActiveDays != 1 {
		t.Fatal("whole-history summary must exclude imports from session counts", first)
	}
	next, e := r.FocusHistory(FocusHistoryQuery{WithSummary: true, IncludeLegacy: true, CardID: "t", ProjectIDs: []string{"p"}, Before: first[59].CompletedAt, BeforeID: first[59].ID})
	check(e)
	if len(next) != 7 || next[0].ID != first[60].ID || next[0].Summary != nil {
		t.Fatal("unexpected continuation", next)
	}
	_, e = r.db.Exec("UPDATE projects SET archived_at='2026-12-20' WHERE id='p'")
	check(e)
	choices, e := r.FocusChoices("card", "b", 0)
	check(e)
	if len(choices) != 0 {
		t.Fatal(choices)
	}

	parked := FocusState{CardID: "t", TargetType: "card", DurationMS: 600000, RemainingMS: 300000, EndsAt: 600000}
	head := FocusState{CardID: "__global_focus__", TargetType: "global", Running: true, StartedAt: 1000, DurationMS: 600000, RemainingMS: 600000, EndsAt: 601000, PausedSessions: []FocusState{parked}}
	_, e = r.SaveFocusState("parked-save", &head)
	check(e)
	stop := FocusCompletion{Paused: true, RecordID: "parked-record", CardID: "t", TargetType: "card", DurationMS: 600000, EndsAt: 600000, CompletedAt: "2026-12-20T10:00:00Z"}
	for i := 0; i < 2; i++ {
		result, err := r.CompleteFocusSession("parked-finish", stop)
		check(err)
		if !result.Applied {
			t.Fatal("parked completion failed")
		}
	}
	left, e := r.LoadFocusState()
	check(e)
	if left == nil || !left.Running || left.EndsAt != head.EndsAt || len(left.PausedSessions) != 0 {
		t.Fatalf("foreground changed: %+v", left)
	}
}
