package workspace

import (
	"reflect"
	"testing"
)

func TestTimelineShortlistCountsAndPages(t *testing.T) {
	r := openSlotFixture(t, "timeline-shortlist")
	_, err := r.db.Exec(`UPDATE cards SET repeat_due_enabled=1,repeat_due_interval=1,repeat_due_unit='minute' WHERE id='rule';
 WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<18)
 INSERT INTO cards(id,board_id,title,due_at,created_at,updated_at)
 SELECT printf('test-%02d',i),'board','Stored',CASE WHEN i<=9 THEN '2019-12-31T23:59' ELSE '2020-01-01T00:03' END,'2019','2019' FROM n`)
	if err != nil {
		t.Fatal(err)
	}
	const now = "2020-01-02T00:00:00Z"
	batch, err := r.ExpandRecurrenceRule("timeline-generate", "rule", 1, now, 6)
	if err != nil || len(batch.Cards) != 6 {
		t.Fatal(err, len(batch.Cards))
	}
	for _, kind := range []string{"overdue", "bounded", "schedule"} {
		t.Run(kind, func(t *testing.T) {
			statuses := []string{"waiting", "in_progress"}
			load := func(limit int, cursor *GlobalCardCursor) (GlobalCardPage, error) {
				if kind == "schedule" {
					return r.LoadScheduleCards(ScheduleCardQuery{Now: now, AnchorDate: "2020-01-01", Statuses: statuses, Limit: limit, Cursor: cursor})
				}
				q := OverdueCardQuery{Now: now, Statuses: statuses, Limit: limit, Cursor: cursor}
				if kind == "bounded" {
					q.DueFrom = "2020-01-01"
					q.DueThrough = "2020-01-01"
				}
				return r.LoadOverdueCards(q)
			}
			want := 24
			if kind == "bounded" {
				want = 15
			}
			all, err := load(60, nil)
			if err != nil || len(all.Cards) != want || all.Total != int64(want) {
				t.Fatalf("full page count %d total %d error %v", len(all.Cards), all.Total, err)
			}
			var cursor *GlobalCardCursor
			var got, expected []string
			for _, c := range all.Cards {
				expected = append(expected, c.ID)
			}
			for len(got) <= want {
				page, e := load(2, cursor)
				if e != nil || len(page.Cards) == 0 || cursor == nil && page.Total != all.Total {
					t.Fatalf("total %d error %v", page.Total, e)
				}
				for _, c := range page.Cards {
					got = append(got, c.ID)
				}
				cursor = page.NextCursor
				if cursor == nil {
					break
				}
			}
			if !reflect.DeepEqual(expected, got) {
				t.Fatalf("order mismatch %v %v", expected, got)
			}
		})
	}
}
