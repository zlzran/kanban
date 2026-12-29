package workspace

import "testing"

func TestStatisticsSlotProjection(t *testing.T) {
	for _, inherited := range []bool{false, true} {
		r := openSlotFixture(t, "stats")
		if inherited {
			if _, err := r.db.Exec("UPDATE metadata SET value='slots2-test' WHERE key='sync_v2_generation'; UPDATE cards SET flagged=1 WHERE id='rule'"); err != nil {
				t.Fatal(err)
			}
		}
		res, err := r.ExpandRecurrenceRule("generate", "rule", 1, "2020-01-02T00:00:00Z", 3)
		if err != nil {
			t.Fatal(err)
		}
		if inherited {
			if _, err = r.PatchTaskCard("instance-clear", res.Cards[0].ID, 1, map[string]any{"flagged": false}); err != nil {
				t.Fatal(err)
			}
		}
		items, err := itemMetadataTable(r.db)
		if err != nil {
			t.Fatal(err)
		}
		const columns = "id,board_id,parent_id,status,flagged,due_at,trigger_at,available_at,sort,created_at,updated_at,status_changed_at,generated_by_rule_id,repeat_instance,card_type,is_directory,deleted_at,lifecycle_status,note_archived_at,repeat_enabled,repeat_start,repeat_paused"
		for _, pair := range [][2]string{{"cards", planningProjection(inherited, items)}, {planningProjection(inherited, items), "cards"}} {
			var diff int
			if err = r.db.QueryRow("SELECT count(*) FROM (SELECT " + columns + " FROM " + pair[0] + " EXCEPT SELECT " + columns + " FROM " + pair[1] + ")").Scan(&diff); err != nil || diff != 0 {
				t.Fatalf("inherited=%v diff=%d err=%v", inherited, diff, err)
			}
		}
		const now = "2020-01-03T00:00:00.000Z"
		v, err := r.LoadTaskStatistics(TaskStatisticsRequest{Now: now, TodayStart: now, WeekStart: now, MonthStart: now, YearStart: now})
		if err != nil || inherited && v.Important != 2 {
			t.Fatalf("%+v %v", v, err)
		}
	}
}

func TestStatisticsSerialSlotsAndMaterializedSibling(t *testing.T) {
	r := openSlotFixture(t, "stats-serial")
	if _, err := r.db.Exec("UPDATE task_cards SET child_mode='serial' WHERE id='rule'"); err != nil {
		t.Fatal(err)
	}
	res, err := r.ExpandRecurrenceRule("generate", "rule", 1, "2020-01-02T00:00:00Z", 3)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = r.PatchTaskCard("edit-slot", res.Cards[2].ID, 1, map[string]any{"flagged": true}); err != nil {
		t.Fatal(err)
	}
	const now = "2020-01-03T00:00:00.000Z"
	q := TaskStatisticsRequest{Now: now, TodayStart: now, WeekStart: now, MonthStart: now, YearStart: now}
	s, err := r.LoadTaskStatistics(q)
	if err != nil || s.Started != 1 {
		t.Fatal(s, err)
	}
	q.Trend = &TaskTrendRequest{Metric: "backlog"}
	s, err = r.LoadTaskStatistics(q)
	if err != nil || s.Trend.Backlog.Counts["serial"] != 2 {
		t.Fatal(s, err)
	}
	q.Trend.Bucket = "serial"
	s, err = r.LoadTaskStatistics(q)
	if err != nil || len(s.Trend.Items) != 2 {
		t.Fatal(s, err)
	}
}

func TestStatisticsFocusMovedCompactSlot(t *testing.T) {
	r := openSlotFixture(t, "stats-private-slot")
	res, err := r.ExpandRecurrenceRule("generate", "rule", 1, "2020-01-02T00:00:00Z", 3)
	if err != nil {
		t.Fatal(err)
	}
	const now = "2020-01-03T00:00:00.000Z"
	if _, err = r.db.Exec("INSERT INTO focus_records(id,target_type,target_id,project_id,completed_at,minutes) VALUES('f','card',?,'old',?,25)", res.Cards[0].ID, now); err != nil {
		t.Fatal(err)
	}
	q := FocusStatisticsRequest{LockedProjectIDs: []string{"hidden"}, TodayStart: now, WeekStart: now, MonthStart: now, YearStart: now}
	check := func(want float64) {
		t.Helper()
		s, err := r.LoadFocusStatistics(q)
		if err != nil || float64(s.TotalMinutes) != want {
			t.Fatalf("minutes=%v, expected %v, err=%v", s.TotalMinutes, want, err)
		}
	}
	check(25)
	if _, err = r.db.Exec("INSERT INTO projects(id,title,created_at,updated_at) VALUES('hidden','Hidden','2020','2020'); UPDATE boards SET project_id='hidden' WHERE id='board'"); err != nil {
		t.Fatal(err)
	}
	check(0)
}

func TestStatisticsCompactStampBoundaries(t *testing.T) {
	for _, tc := range []struct {
		first, now string
		offset     int
	}{
		{"2024-02-29T23:58", "2024-03-01T00:01", 120},
		{"2025-12-31T23:58:30Z", "2026-01-01T00:01", 75},
		{"2025-12-31T23:58:30Z", "2026-01-01T00:01", 0},
	} {
		r, _ := querySlotFixture(t)
		tx, err := r.db.Begin()
		if err != nil {
			t.Fatal(err)
		}
		run := slotRun{Inherit: true, Board: "board", Rule: "rule", First: tc.first, Created: "2024-01-01T00:00:00Z", Count: 5, Interval: 1, Unit: "minute", DueSeconds: int64(tc.offset)}
		if err = applyRun(tx, run, true); err != nil {
			tx.Rollback()
			t.Fatal(err)
		}
		if err = tx.Commit(); err != nil {
			t.Fatal(err)
		}
		rows, err := run.rows()
		if err != nil {
			t.Fatal(err)
		}
		if _, err = r.db.Exec("DELETE FROM ys_slots WHERE id=?", rows[1][0]); err != nil {
			t.Fatal(err)
		}
		q := statsQuery()
		q.Now = tc.now
		compareStats(t, r, q)
		q.Trend = &TaskTrendRequest{Metric: "backlog"}
		compareStats(t, r, q)
	}
}
