package workspace

import (
	"strings"
	"testing"
)

func TestKanbanStatisticsContributorScope(t *testing.T) {
	r, add := querySlotFixture(t)
	add(0, 1)
	addMoveBoard(t, r)
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	id := occurrenceID("rule", "2024-01-01T00:05:00Z")
	_, err := r.PatchTaskCard("stats-edit", id, 1, map[string]any{"title": "focused"})
	check(err)
	_, err = r.db.Exec("UPDATE workspace_items SET focus_minutes=25 WHERE id=?", id)
	check(err)
	_, err = r.ReorderTaskCards("stats-rule-move", []CardPosition{{ID: "rule", BoardID: "dest"}})
	check(err)
	_, err = r.db.Exec(`INSERT INTO cards(id,board_id,title,created_at,updated_at,focus_minutes,pomodoro_count)
 VALUES('plain','board','T','2020','2020',0,0),('credit','board','T','2020','2020',7,2);
 INSERT INTO cards(id,board_id,title,created_at,updated_at,kind,card_type)
 VALUES('ys-home-v1:test','board','Home','2020','2020','note','note'),('n','board','N','2020','2020','note','note')`)
	check(err)
	stats, err := r.LoadKanbanStatistics([]string{"board", "dest", "board", "missing"})
	check(err)
	if len(stats) != 2 || stats["board"] != (KanbanStatistics{CardCount: 3, NoteCardCount: 1, CardFocusMinutes: 7, CardPomodoroCount: 2}) ||
		stats["dest"].CardFocusMinutes != 25 || stats["dest"].CardPomodoroCount != 0.5 {
		t.Fatal(stats)
	}
	_, err = r.db.Exec("UPDATE cards SET lifecycle_status='deleted',status='deleted',deleted_at='2026' WHERE id='credit'")
	check(err)
	stats, err = r.LoadKanbanStatistics([]string{"board"})
	check(err)
	if stats["board"].CardFocusMinutes != 0 || stats["board"].CardCount != 2 {
		t.Fatal(stats)
	}
	items, err := itemMetadataTable(r.db)
	check(err)
	rows, err := r.db.Query("EXPLAIN QUERY PLAN "+kanbanStatisticsQuery(items, 1), "board")
	check(err)
	defer rows.Close()
	var plan string
	for rows.Next() {
		var a, b, c int
		var detail string
		check(rows.Scan(&a, &b, &c, &detail))
		plan += detail + "\n"
	}
	check(rows.Err())
	for _, name := range []string{"local_stats_by_board", "local_stats_by_rule", "local_stats_locations"} {
		if !strings.Contains(plan, name) {
			t.Fatal(plan)
		}
	}
}
