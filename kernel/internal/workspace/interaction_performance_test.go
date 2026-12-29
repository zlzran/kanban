package workspace

import (
	"fmt"
	"sort"
	"strings"
	"testing"
	"time"
)

// Test the shipping SQL, including the compact occurrence branch. Synthetic
// timings alone miss scans on empty fixtures or fast developer machines.
func TestInteractionQueryPlan(t *testing.T) {
	r := openSlotFixture(t, "perf-plan")
	if _, err := r.ExpandRecurrenceRule("seed-plan", "rule", 1, "2020-01-02T00:00:00Z", 3); err != nil {
		t.Fatal(err)
	}
	tx, err := r.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	query, err := reminderBranchQuery(tx)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(query, "ys_slots") {
		t.Fatal("compact branch missing")
	}
	rows, err := tx.Query("EXPLAIN QUERY PLAN "+query, "rule")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var id, parent, unused int
		var detail string
		if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
			t.Fatal(err)
		}
		t.Log(detail)
		if strings.HasPrefix(detail, "SCAN ") && detail != "SCAN d" && detail != "SCAN CONSTANT ROW" && !strings.HasPrefix(detail, "SCAN descendants") {
			t.Error("unscoped scan:", detail)
		}
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
}

func TestInteractionCompletionBudget(t *testing.T) {
	r := openSlotFixture(t, "perf-completion")
	_, err := r.db.Exec("WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<2000) INSERT INTO cards(id,board_id,title,created_at,updated_at) SELECT 'item-'||n,'board','task','2020','2020' FROM seq")
	if err != nil {
		t.Fatal(err)
	}
	var times []time.Duration
	for i := 1; i <= 20; i++ {
		id := fmt.Sprintf("item-%d", i)
		start := time.Now()
		_, err := r.LoadCardExecutionContext(id, true)
		if err != nil {
			t.Fatal(err)
		}
		result, err := r.PatchTaskCard("complete-"+id, id, 1, map[string]any{"status": "done", "executionStatus": "done", "lifecycleStatus": "normal", "statusChangedAt": "2026-01-01T00:00:00Z"})
		times = append(times, time.Since(start))
		if err != nil || result.Card.Status != "done" {
			t.Fatalf("completion %s: %v", id, err)
		}
	}
	sort.Slice(times, func(i, j int) bool { return times[i] < times[j] })
	t.Logf("PERF kernel.completion n=20 p95=%v max=%v", times[18], times[19])
	if times[18] > 100*time.Millisecond {
		t.Error("completion p95 exceeds 100ms")
	}
}
