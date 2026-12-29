package workspace

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestSlotSoak(t *testing.T) {
	for _, tc := range []struct {
		name, config string
		step         time.Duration
		single       bool
	}{
		{"daily", "repeat_unit='day'", 24 * time.Hour, true},
		{"due", "repeat_due_enabled=1,repeat_due_interval=2,repeat_due_unit='hour'", time.Minute, false},
		{"expiry", "repeat_auto_abandon_enabled=1,repeat_auto_abandon_after=3", time.Minute, false},
		{"weekly", "repeat_unit='week',repeat_weekdays='[1,3,5]'", 7 * 24 * time.Hour, false},
		{"month", "repeat_unit='month',repeat_month_days='[1,15,31]'", 31 * 24 * time.Hour, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			check := func(e error) {
				t.Helper()
				if e != nil {
					t.Fatal(e)
				}
			}
			n := 20
			if os.Getenv("YS_SLOT_LONG") == "1" {
				n = 10000
				if tc.name == "daily" {
					n = 3653
				}
			}
			a := openSlotFixture(t, "mac")
			_, e := a.db.Exec("UPDATE cards SET " + tc.config + " WHERE id='rule'")
			check(e)
			// The fixture inserts its parent directly, so seed the common V2
			// position as bootstrap would before replaying child creation packets.
			_, e = a.db.Exec(`INSERT INTO v2_fields VALUES('card','rule','position',CAST('{"board":"board","parent":"","order":0}' AS BLOB),0,0,'baseline','baseline')`)
			check(e)
			path := filepath.Join(t.TempDir(), "peer.sqlite")
			check(a.RestoreBootstrap(path, nil))
			b, e := OpenReadWrite(path)
			check(e)
			defer b.Close()
			objects := map[string][]byte{}
			turn := mixedExchange(t, objects, check)
			pump := func(r *Repository) {
				for i := 0; i < 2000; i++ {
					if !turn(&SyncStage{Store: r.v2}) {
						return
					}
				}
				t.Fatal("drain")
			}
			start := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
			count := 0
			for i := 0; i < 2*n; i++ {
				at := start.Add(time.Duration(n-2) * tc.step)
				if tc.single {
					at = start.Add(time.Duration(i) * tc.step)
				}
				if tc.name == "weekly" {
					at = start.AddDate(0, 0, 7*n/3)
				}
				if tc.name == "month" {
					at = start.AddDate(0, n/2, 0)
				}
				batch, e := a.ExpandRecurrenceRule(fmt.Sprintf("soak:yc1:%013d", 1800000000000+i), "rule", 1, at.Format(time.RFC3339), 500)
				check(e)
				if tc.single && i > 0 && len(batch.Cards) != 1 {
					t.Fatalf("step %d creates %d", i, len(batch.Cards))
				}
				count += len(batch.Cards)
				if i%500 == 499 {
					pump(a)
					pump(b)
					t.Log(i+1, count)
				}
				if tc.single && i == n-2 || !tc.single && !batch.HasMore {
					break
				}
			}
			pump(a)
			pump(b)
			pump(b)
			var want string
			for _, r := range []*Repository{a, b} {
				var total, distinct, scheduled, paused, bad, size int
				check(r.db.QueryRow("SELECT count(*),count(distinct trigger_at),count(due_at),sum(execution_status='paused') FROM cards WHERE repeat_instance=1").Scan(&total, &distinct, &scheduled, &paused))
				check(r.db.QueryRow("SELECT count(*) FROM pragma_foreign_key_check").Scan(&bad))
				check(r.db.QueryRow("SELECT page_count*page_size FROM pragma_page_count,pragma_page_size").Scan(&size))
				t.Logf("rows=%d unique=%d due=%d paused=%d bytes=%d", total, distinct, scheduled, paused, size)
				if total < n-2 || distinct != total || bad != 0 || tc.name == "due" && scheduled != total || tc.name == "expiry" && paused < total-5 {
					t.Fail()
				}
				if tc.name == "due" {
					var wrong, slots int
					check(r.db.QueryRow("SELECT count(*) FROM cards WHERE repeat_instance=1 AND due_at IS NOT strftime('%Y-%m-%dT%H:%M:%SZ',trigger_at,'+2 hours')").Scan(&wrong))
					check(r.db.QueryRow("SELECT count(*) FROM ys_slots").Scan(&slots))
					if wrong != 0 || slots != n {
						t.Fatal("incorrect compact due times", wrong, slots)
					}
				}
				state := fmt.Sprint(total, distinct, scheduled, paused)
				if want != "" && state != want {
					t.Fatal("replica mismatch")
				}
				want = state
			}
		})
	}
}
