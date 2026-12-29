package workspace

import (
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"
)

func TestHierarchyIncremental(t *testing.T) {
	repo, add := querySlotFixture(t)
	n := 3
	if os.Getenv("YS_QUERY_MILLION") == "1" {
		n = 2000
	}
	for i := 0; i < n; i += 100 {
		add(i, min(n-i, 100))
	}
	total := n * 500
	base := time.Date(2024, 1, 1, 0, 0, 0, 0, time.UTC)
	stamp := func(i int) string { return base.Add(time.Duration(i) * time.Minute).Format(time.RFC3339) }
	id := func(i int) string { return occurrenceID("rule", stamp(i)) }
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	read := func(fn func(*Repository)) {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		r, end, e := repo.ReadSnapshot(ctx)
		check(e)
		defer end()
		fn(r)
	}
	measure := func(label string, fn func(*Repository)) {
		s := time.Now()
		read(fn)
		t.Log(label, time.Since(s))
	}
	stats := func(r *Repository, minute, want, late int) {
		t.Helper()
		m, e := r.LoadHierarchyStatistics([]string{"rule"}, stamp(minute))
		check(e)
		v := m["rule"]
		if v.DescendantCount != int64(want) || v.DirectChildCount != int64(want) || v.OverdueDescendantCount != int64(late) {
			t.Fatal(minute, v, want, late)
		}
	}
	measure("cold context", func(r *Repository) {
		r.stats = &statisticsIndex{}
		v, e := r.LoadCardContext("rule")
		check(e)
		if v == nil || len(v.RulePages) != 1 || v.RulePages[0].Total != int64(total) {
			t.Fatal("cold context")
		}
	})
	measure("cold", func(r *Repository) { stats(r, total, total, total-1) })
	measure("warm", func(r *Repository) { stats(r, total/2, total, total/2-1) })
	measure("summary", func(r *Repository) {
		v, e := r.LoadHierarchySummary("rule")
		check(e)
		if v.UnfinishedDirectChildCount != int64(total) {
			t.Fatal(v)
		}
	})
	var cursor *CardCursor
	measure("context", func(r *Repository) {
		v, e := r.LoadCardContext("rule")
		check(e)
		if v == nil || len(v.Kanban.Cards) != 41 || len(v.RulePages) != 1 || v.RulePages[0].Total != int64(total) {
			t.Fatal("unexpected context")
		}
		cursor = v.RulePages[0].Next
		if cursor == nil || cursor.ID != id(total-40) {
			t.Fatal(cursor)
		}
		var seen int
		for _, card := range v.Kanban.Cards {
			if card.ID == "rule" {
				continue
			}
			if card.ID != id(total-40+seen) {
				t.Fatal("first page", seen, card.ID)
			}
			seen++
		}
		data, e := json.Marshal(v)
		check(e)
		t.Log("context bytes", len(data))
	})
	if n < 2000 || os.Getenv("YS_QUERY_WALK") == "1" {
		next := cursor
		maxTime := time.Duration(0)
		start := time.Now()
		seen := 40
		for next != nil {
			begin := time.Now()
			read(func(r *Repository) {
				page, e := r.ListChildCards("rule", next, 100, nil)
				check(e)
				if page.RootCount != int64(total) || len(page.Cards) == 0 {
					t.Fatal(seen, page.RootCount)
				}
				for _, c := range page.Cards {
					if c.ID != id(total-seen-1) || c.Title != "Daily review" || len(c.TagIDs) != 1 || c.TagIDs[0] != "red" {
						t.Fatal("invalid child", seen, c.ID)
					}
					seen++
				}
				next = page.NextCursor
			})
			maxTime = max(maxTime, time.Since(begin))
			if seen%100000 == 40 || next == nil {
				t.Log("visited", seen, "elapsed", time.Since(start), "max page", maxTime)
			}
		}
		if seen != total {
			t.Fatal(seen, total)
		}
	}
	for _, offset := range []int{40, total / 2, total - 40} {
		if offset != 40 {
			cursor = &CardCursor{Sort: float64(total - offset), ID: id(total - offset)}
		}
		measure("continue", func(r *Repository) {
			p, e := r.ListChildCards("rule", cursor, 40, nil)
			check(e)
			if p.RootCount != int64(total) || len(p.Cards) != 40 || (p.NextCursor == nil) != (offset == total-40) {
				t.Fatal(p.RootCount, len(p.Cards), p.NextCursor)
			}
			for j, c := range p.Cards {
				if c.ID != id(total-offset-1-j) {
					t.Fatal(offset, j, c.ID)
				}
			}
		})
	}
	q := &CardPageQuery{Now: stamp(total), Statuses: []string{"in_progress", "done"}, CardTypes: []string{"task"}}
	measure("filtered", func(r *Repository) {
		p, e := r.ListChildCards("rule", nil, 40, q)
		check(e)
		if p.RootCount != int64(total) || len(p.Cards) != 40 {
			t.Fatal(p.RootCount, len(p.Cards))
		}
	})
	read(func(old *Repository) {
		stats(old, 1, total, 0)
		add(n, 1)
		measure("append", func(r *Repository) { stats(r, total+502, total+500, total+500) })
		stats(old, total+502, total, total)
	})
	_, e := repo.PatchTaskCard("promote-slot", id(5), 1, map[string]any{"lifecycleStatus": "normal", "executionStatus": "done", "status": "done", "statusChangedAt": stamp(20)})
	check(e)
	measure("promotion", func(r *Repository) { stats(r, total+502, total+500, total+499) })
	_, e = repo.db.Exec("DELETE FROM cards WHERE id=?", id(0))
	check(e)
	measure("hole", func(r *Repository) { stats(r, total+502, total+499, total+498) })
	_, e = repo.db.Exec("UPDATE task_cards SET child_mode='serial' WHERE id='rule'")
	check(e)
	// Independent oracle over the expanded compatibility view, including
	// a promoted completion, a removed slot and the newly appended run.
	var live, done, late int64
	check(repo.db.QueryRow(`SELECT count(*),sum(status='done'),sum(status<>'done' AND due_at<?)
	FROM cards WHERE parent_id='rule' AND deleted_at IS NULL AND lifecycle_status='normal' AND status<>'deleted' AND note_archived_at IS NULL`, stamp(total/2)).Scan(&live, &done, &late))
	m, e := repo.LoadHierarchyStatistics([]string{"rule"}, stamp(total/2))
	check(e)
	v := m["rule"]
	if v.DescendantCount != live || v.CompletedDescendantCount != done || v.OverdueDescendantCount != late {
		t.Fatal(v, live, done, late)
	}
	t.Log("reference", live, done, late)
	measure("serial", func(r *Repository) {
		p, e := r.ListChildCards("rule", nil, 40, q)
		check(e)
		if p.RootCount != 2 || len(p.Cards) != 2 || p.Cards[0].ID != id(1) || p.Cards[1].ID != id(5) {
			t.Fatal(p.RootCount, len(p.Cards))
		}
	})
}

func TestHierarchyVersionGaps(t *testing.T) {
	r, add := querySlotFixture(t)
	exec := func(q string) {
		t.Helper()
		if _, err := r.db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO projects(id,title,created_at,updated_at) VALUES('private','P','2020','2020');
 UPDATE boards SET project_id='private' WHERE id='board';
 INSERT INTO cards(id,board_id,title,card_type,is_directory,created_at,updated_at) VALUES('folder','board','Folder','directory',1,'2020','2020');
 UPDATE workspace_items SET parent_id='folder' WHERE id='rule'`)
	add(0, 1)
	check := func(want, late int64) {
		t.Helper()
		m, e := r.LoadHierarchyStatistics([]string{"folder", "rule", "rule"}, "2024-01-01T00:05:00Z")
		if e != nil || m["rule"].DescendantCount != want || m["rule"].OverdueDescendantCount != late || m["folder"].OverdueDescendantCount != late {
			t.Fatal(m, e)
		}
		if want > 0 && (m["folder"].DirectChildCount != 1 || m["folder"].DescendantCount != want+1) {
			t.Fatal(m)
		}
	}
	check(500, 4)
	exec("UPDATE ys_runs SET due_seconds=120")
	check(500, 3)
	exec("UPDATE ys_slots SET stamp='2024-01-01T00:03:00Z' WHERE pos=2")
	check(500, 2)
	exec("BEGIN; DELETE FROM ys_slots WHERE pos=0; ROLLBACK")
	check(500, 2)
	exec("DROP TRIGGER local_stats_v2_ys_slots_DELETE; DELETE FROM ys_slots WHERE pos=0")
	check(499, 1)
	access := func(q PrivacyRequest) {
		t.Helper()
		if _, e := r.PrivacyAccess(q); e != nil {
			t.Fatal(e)
		}
	}
	yes := true
	access(PrivacyRequest{Action: "setup", Password: "test-only"})
	access(PrivacyRequest{Action: "set", ProjectID: "private", Private: &yes})
	access(PrivacyRequest{Action: "lock"})
	check(0, 0)
	v, e := r.LoadCardContext("rule")
	if e != nil || v != nil {
		t.Fatal("locked rule exposed", e)
	}
	access(PrivacyRequest{Action: "unlock", Password: "test-only"})
	check(499, 1)
}

func TestPagedRuleMoveIncludesUnloadedChildren(t *testing.T) {
	r, add := querySlotFixture(t)
	add(0, 1)
	if _, err := r.db.Exec("INSERT INTO boards(id,project_id,title,created_at,updated_at) VALUES('dest','','Destination','2020','2020')"); err != nil {
		t.Fatal(err)
	}
	ctx, err := r.LoadCardContext("rule")
	if err != nil || len(ctx.RulePages) != 1 {
		t.Fatal(err)
	}
	if _, err = r.ReorderTaskCards("move-full-rule", []CardPosition{{ID: "rule", BoardID: "dest", Sort: 1}}); err != nil {
		t.Fatal(err)
	}
	var n int
	if err = r.db.QueryRow("SELECT count(*) FROM cards WHERE board_id='dest' AND parent_id='rule'").Scan(&n); err != nil || n != 500 {
		t.Fatal(n, err)
	}
}

// Race an earlier WAL snapshot with readers of the new chunk revision.
// The cached version may move in either direction without changing a result.
func TestHierarchyConcurrentSnapshots(t *testing.T) {
	r, add := querySlotFixture(t)
	add(0, 2)
	old, end, e := r.ReadSnapshot(context.Background())
	if e != nil {
		t.Fatal(e)
	}
	defer end()
	if _, e = old.LoadHierarchySummary("rule"); e != nil {
		t.Fatal(e)
	}
	add(2, 1)
	done := make(chan bool, 3)
	probe := func(reader *Repository, want int64) {
		for i := 0; i < 15; i++ {
			summary, err := reader.LoadHierarchySummary("rule")
			if err != nil || summary.DescendantCount != want {
				done <- false
				return
			}
		}
		done <- true
	}
	go probe(old, 1000)
	go probe(r, 1500)
	go probe(r, 1500)
	for range 3 {
		if !<-done {
			t.Error("snapshot mixed hierarchy versions")
		}
	}
}

func TestHierarchyFilteredCursor(t *testing.T) {
	r, add := querySlotFixture(t)
	add(0, 2)
	for _, mode := range []string{"serial", "parallel"} {
		if _, e := r.db.Exec("UPDATE task_cards SET child_mode=? WHERE id='rule'", mode); e != nil {
			t.Fatal(e)
		}
		for _, status := range []string{"waiting", "in_progress"} {
			q := &CardPageQuery{Statuses: []string{status}, CardTypes: []string{"task"}, Now: "2026-01-01T00:00:00Z"}
			want := 1000
			if mode == "serial" {
				want = 1
			}
			if status == "waiting" {
				want = 1000 - want
			}
			var cursor *CardCursor
			seen := 0
			for {
				p, e := r.ListChildCards("rule", cursor, 83, q)
				if e != nil || p.RootCount != int64(want) {
					t.Fatal(mode, status, p.RootCount, e)
				}
				for _, card := range p.Cards {
					pos := seen
					if mode == "parallel" {
						pos = 999 - seen
					} else if status == "waiting" {
						pos++
					}
					if card.Sort != float64(pos) {
						t.Fatal(mode, status, seen, card.Sort)
					}
					seen++
				}
				cursor = p.NextCursor
				if cursor == nil {
					break
				}
				if seen >= want || len(p.Cards) == 0 {
					t.Fatal("cursor does not advance")
				}
			}
			if seen != want {
				t.Fatal(seen, want)
			}
		}
	}
}
