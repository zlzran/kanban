package workspace

import (
	"path/filepath"
	"testing"
)

func TestTaskComparison(t *testing.T) {
	path := filepath.Join(t.TempDir(), "groups.sqlite")
	createCardFixture(t, path)
	r, err := OpenReadWrite(path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	_, err = r.db.Exec(`CREATE TABLE tags(id TEXT PRIMARY KEY,title TEXT,parent_id TEXT,deleted_at TEXT);
 INSERT INTO tags VALUES('tag-a','A',NULL,NULL),('b','B','tag-a',NULL),('gone','Deleted',NULL,'x');
 INSERT INTO card_tags VALUES('root-1','b'),('root-1','gone'),('root-2','gone');
 UPDATE cards SET created_at='2026-01-01T12:00:00.000Z',due_at='2026-01-01T13:00',flagged=1 WHERE id='root-1';
 UPDATE cards SET status='done',status_changed_at='2026-01-01T13:00:00.000Z' WHERE id='root-2';`)
	if err != nil {
		t.Fatal(err)
	}
	bounds := []string{"2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z"}
	now := bounds[1]
	q := TaskStatisticsRequest{Now: now, TodayStart: now, WeekStart: now, MonthStart: now, YearStart: now}
	for _, dim := range []string{"project", "tag", "board"} {
		q.Trend = &TaskTrendRequest{Dimension: dim, Bounds: bounds}
		s, e := r.LoadTaskStatistics(q)
		if e != nil {
			t.Fatal(e)
		}
		var late, done int
		for _, g := range s.Trend.Groups {
			late += g.Overdue
			done += g.Completed
			if g.ID == "gone" || (g.ID == "b" && g.Title != "A / B") {
				t.Fatal(g)
			}
			for metric, n := range map[string]int{"created": g.Created, "completed": g.Completed, "started": g.Started, "important": g.Important, "overdue": g.Overdue} {
				q.Trend = &TaskTrendRequest{Dimension: dim, GroupID: g.ID, Metric: metric}
				if metric == "created" || metric == "completed" {
					q.Trend.Bounds = bounds
				}
				d, e := r.LoadTaskStatistics(q)
				if e != nil || len(d.Trend.Items) != n {
					t.Fatal(dim, g, metric, n, e)
				}
			}
		}
		if done != 1 || dim == "tag" && late != 2 || dim == "project" && late != 1 {
			t.Fatal(s.Trend.Groups)
		}
	}
}
