package workspace

import (
	"path/filepath"
	"testing"
)

func TestTaskReview(t *testing.T) {
	path := filepath.Join(t.TempDir(), "review.sqlite")
	createCardFixture(t, path)
	r, err := OpenReadWrite(path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	_, err = r.db.Exec(`INSERT INTO cards(id,board_id,status,created_at,status_changed_at,due_at,trigger_at,repeat_instance,updated_at) VALUES
 ('a','kanban-a','done','2026-01-01T10:00:00Z','2026-01-01T12:00:00.000Z','2026-01-01T20:00:00+08:00',NULL,0,'x'),
 ('b','kanban-a','done','2025-12-31T12:00:00Z','2026-01-01T12:00:00.000Z','2026-01-01T11:59:00Z','2026-01-01T01:00:00Z',1,'x'),
 ('c','kanban-a','done','2026-01-03T12:00:00Z','2026-01-01T12:00:00.000Z',NULL,NULL,0,'x'),
 ('d','kanban-a','abandoned','2026-01-01T10:00:00Z',NULL,NULL,'2026-01-01T10:00:00Z',1,'x'),
 ('e','kanban-a','in_progress','2026-01-01T10:00:00Z',NULL,NULL,'2026-01-02T00:00:00Z',1,'x');`)
	if err != nil {
		t.Fatal(err)
	}
	now := "2026-01-02T00:00:00.000Z"
	q := TaskStatisticsRequest{Now: now, TodayStart: now, WeekStart: now, MonthStart: now, YearStart: now, Trend: &TaskTrendRequest{Metric: "review", Bounds: []string{"2026-01-01T00:00:00.000Z", now}}}
	s, err := r.LoadTaskStatistics(q)
	if err != nil {
		t.Fatal(err)
	}
	data := s.Trend.Review
	if data.MedianMinutes != 780 || data.MeanMinutes != 780 {
		t.Fatal(data)
	}
	for key, want := range map[string]int{"onTime": 1, "late": 1, "noDue": 1, "invalidDuration": 1, "duration": 2, "underDay": 1, "underWeek": 1, "overWeek": 0, "instanceDone": 1, "instanceOpen": 1} {
		q.Trend.Bucket = key
		d, e := r.LoadTaskStatistics(q)
		if e != nil || data.Counts[key] != want || len(d.Trend.Items) != want {
			t.Fatal(key, data, e)
		}
	}
	q.Trend.Bucket = ""
	q.Trend.Scope = "ordinary"
	s, err = r.LoadTaskStatistics(q)
	if err != nil || s.Trend.Review.Counts["instanceDone"] != 0 || s.Trend.Review.Counts["late"] != 0 {
		t.Fatal(err, s)
	}

	if _, err = r.db.Exec("UPDATE cards SET status='in_progress' WHERE id='b'"); err != nil {
		t.Fatal(err)
	}
	q.Trend.Scope = "recurring"
	q.Now = "2026-01-01T05:00:00.000Z"
	s, err = r.LoadTaskStatistics(q)
	if err != nil {
		t.Fatal(err)
	}
	counts := s.Trend.Review.Counts
	if counts["instanceDone"] != 0 || counts["instanceOpen"] != 1 || counts["duration"] != 0 {
		t.Fatal(counts)
	}
}
