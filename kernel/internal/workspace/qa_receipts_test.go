package workspace

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"testing"
	"yishankanban/kernel/internal/syncv2"
)

// SG-03 uses the production write path, object exchange and two independent
// projections. Only the network adapter and device clocks are local.
func TestQAReceiptGrowth(t *testing.T) {
	n := 100
	if raw := os.Getenv("YS_QA_STORAGE_STEPS"); raw != "" {
		v, e := strconv.Atoi(raw)
		if e != nil || v < 4 || v > 1000000 {
			t.Fatal(raw)
		}
		n = v
	}
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	dir := t.TempDir()
	peer := func(name string) *SyncStage {
		s, e := CreateSyncStage(filepath.Join(dir, name), stageWorkspace, name)
		check(e)
		t.Cleanup(func() { s.Close() })
		check(s.CompactCards())
		// The disposable capacity fixture is not a power-loss test.
		_, e = s.db.Exec("PRAGMA synchronous=NORMAL")
		check(e)
		return s
	}
	a, b := peer("writer"), peer("reader")
	repo := &Repository{db: a.db, writable: true}
	check(repo.ensureKernelSchema(""))
	objects := map[string][]byte{}
	var objectBytes int64
	turn := func(s *SyncStage) {
		t.Helper()
		var results []syncv2.ObjectResult
		for i := 0; i < 8; i++ {
			next, more, e := s.ObjectStep(t.Context(), "qa", results)
			check(e)
			if next == nil {
				if more {
					t.Fatal("unconsumed segment")
				}
				for {
					slice, e := s.ApplySlice(t.Context())
					check(e)
					if slice.Deferred+slice.Blocked != 0 {
						t.Fatal(slice)
					}
					if !slice.More {
						break
					}
				}
				return
			}
			r := *next
			switch r.Kind {
			case "list":
				for k := range objects {
					r.Keys = append(r.Keys, k)
				}
			case "put":
				if _, ok := objects[r.Key]; ok {
					t.Fatal("unexpected rewrite")
				}
				objects[r.Key] = r.Body
				objectBytes += int64(len(r.Body))
				r.Body = nil
			case "delete":
				objectBytes -= int64(len(objects[r.Key]))
				delete(objects, r.Key)
			case "get":
				r.Body = objects[r.Key]
			default:
				t.Fatal(r.Kind)
			}
			results = append(results, r)
		}
		t.Fatal("unfinished exchange")
	}
	scalar := func(s *SyncStage, q string) int64 {
		t.Helper()
		var v int64
		check(s.db.QueryRow(q).Scan(&v))
		return v
	}
	change(t, a, "board", "board", "b", `{"title":"QA"}`, 0)
	change(t, a, "card", "card", "c", `{"title":"initial","content":"original","position":{"board":"b","parent":"","order":1}}`, 0)
	turn(a)
	turn(b)
	type sample struct{ Receipts, Commands, Events, Objects, Cloud, Indexes, Live, Ranges int64 }
	sampleAt := func(step, pass int) sample {
		t.Helper()
		m := sample{Objects: int64(len(objects)), Cloud: objectBytes}
		for _, s := range []*SyncStage{a, b} {
			turn(s)
			assertV2(t, s, "SELECT (SELECT count(*) FROM v2_outbox)+(SELECT count(*) FROM v2_inbox)", 0)
			assertV2(t, s, "SELECT count(*) FROM cards WHERE id='c'", 1)
			if step > 0 {
				assertV2(t, s, "SELECT title FROM cards WHERE id='c'", fmt.Sprintf("title-%07d", step))
			}
			m.Receipts += scalar(s, "SELECT count(*) FROM v2_receipts")
			m.Commands += scalar(s, "SELECT count(*) FROM kernel_commands")
			m.Events += scalar(s, "SELECT count(*) FROM kernel_events")
			m.Ranges += scalar(s, "SELECT count(*) FROM v2_received_ranges")
			var busy, log, done int
			check(s.db.QueryRow("PRAGMA wal_checkpoint(TRUNCATE)").Scan(&busy, &log, &done))
			if busy != 0 {
				t.Fatal("checkpoint busy")
			}
			m.Live += (scalar(s, "PRAGMA page_count") - scalar(s, "PRAGMA freelist_count")) * scalar(s, "PRAGMA page_size")
		}
		if os.Getenv("YS_QA_STORAGE_STEPS") != "" {
			out, e := exec.Command("python3", "-c", `import sqlite3,sys,pathlib
print(sum(sqlite3.connect(pathlib.Path(p).as_uri()+"?mode=ro",uri=True).execute("select coalesce(sum(pgsize),0) from dbstat where name in (select name from sqlite_master where type='index')").fetchone()[0] for p in sys.argv[1:]),end="")`, filepath.Join(dir, "writer"), filepath.Join(dir, "reader")).CombinedOutput()
			if e != nil {
				t.Fatalf("index measurement: %v %s", e, out)
			}
			m.Indexes, e = strconv.ParseInt(string(out), 10, 64)
			check(e)
		}
		raw, _ := json.Marshal(m)
		t.Logf("QA_RECEIPTS %d %d %s", step, pass, raw)
		return m
	}
	baseline := sampleAt(0, 0)
	pending := 0
	for i := 1; i <= n; i++ {
		_, e := repo.PatchTaskCard(fmt.Sprintf("00000000-0000-4000-8000-%012d:yc1:%013d", i, 1800000000000+i), "c", int64(i), map[string]any{"title": fmt.Sprintf("title-%07d", i)})
		check(e)
		pending++
		measure := i == 10 || i == 1000 || i == 10000 || i == n
		if pending == syncv2.PackLimit || measure {
			turn(a)
			turn(b)
			pending = 0
		}
		if measure {
			m := sampleAt(i, 1)
			if m != sampleAt(i, 2) {
				t.Fatal("maintenance was not idempotent")
			}
			if m.Receipts != baseline.Receipts || m.Ranges != baseline.Ranges+1 || scalar(b, "SELECT hi FROM v2_received_ranges WHERE lo=1") != int64(i) {
				t.Fatal("receipt growth or missing sequence", m)
			}
		}
	}
}
