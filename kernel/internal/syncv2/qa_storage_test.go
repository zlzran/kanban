package syncv2

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"testing"
)

// TestQAStorageGrowth is deliberately opt-in for the long runs. All files
// belong to this test, including the WAL. No user data or bucket is opened.
func TestQAStorageGrowth(t *testing.T) {
	n := 100
	if raw := os.Getenv("YS_QA_STORAGE_STEPS"); raw != "" {
		var err error
		n, err = strconv.Atoi(raw)
		if err != nil || n < 4 || n > 1000000 {
			t.Fatal("invalid storage steps")
		}
	}
	path := filepath.Join(t.TempDir(), "storage.sqlite")
	now := int64(1800000000000)
	s := open(t, path, mac, &now)
	if err := s.CompactCards(); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec("PRAGMA journal_mode=WAL"); err != nil {
		t.Fatal(err)
	}
	scalar := func(query string) int64 {
		t.Helper()
		var x int64
		if err := s.db.QueryRow(query).Scan(&x); err != nil {
			t.Fatal(err)
		}
		return x
	}
	measure := func(phase string, i int) int64 {
		t.Helper()
		if _, err := s.db.Exec("PRAGMA wal_checkpoint(TRUNCATE)"); err != nil {
			t.Fatal(err)
		}
		size := func(file string) int64 {
			f, err := os.Stat(file)
			if os.IsNotExist(err) && file != path {
				return 0
			}
			if err != nil {
				t.Fatal(err)
			}
			return f.Size()
		}
		bytes := size(path) + size(path+"-wal")
		live := (scalar("PRAGMA page_count") - scalar("PRAGMA freelist_count")) * scalar("PRAGMA page_size")
		t.Logf("QA_STORAGE phase=%s steps=%d bytes=%d liveBytes=%d history=%d receipts=%d", phase, i, bytes, live, scalar("SELECT count(*) FROM v2_history"), scalar("SELECT count(*) FROM v2_receipts"))
		return bytes
	}
	measure("base", 0)
	for i := 1; i <= n; i++ {
		now++
		op := remote("pending", now, fmt.Sprintf("\"title-%07d\"", i))
		var err error
		op.ID, err = streamID(op, int64(i))
		if err != nil {
			t.Fatal(err)
		}
		if _, err = s.Receive(op); err != nil {
			t.Fatal(i, err)
		}
		if i == 10 || i == 1000 || i == 10000 || i == n {
			measure("edit", i)
			if scalar("SELECT count(*) FROM v2_history") != 3 {
				t.Fatal("history must retain exactly three old values", i)
			}
		}
	}
	if err := s.db.Close(); err != nil {
		t.Fatal(err)
	}
	s = open(t, path, mac, &now)
	verify := func() {
		t.Helper()
		v, _, err := s.Read(card)
		if err != nil || string(v["title"].Data) != fmt.Sprintf("\"title-%07d\"", n) {
			t.Fatal("wrong current title", err)
		}
		h, err := s.History(card, "title", 10)
		if err != nil || len(h) != 3 {
			t.Fatal("history", len(h), err)
		}
		for j, old := range h {
			if string(old.Data) != fmt.Sprintf("\"title-%07d\"", n-j-1) {
				t.Fatal("wrong history order", j)
			}
		}
		if scalar("SELECT count(*) FROM v2_inbox")+scalar("SELECT count(*) FROM v2_outbox") != 0 {
			t.Fatal("queues not drained")
		}
	}
	verify()
	if scalar("SELECT count(*) FROM v2_receipts") != 0 || scalar("SELECT count(*) FROM v2_received_ranges") != 1 || scalar("SELECT hi FROM v2_received_ranges WHERE lo=1") != int64(n) {
		t.Fatal("unbounded receipts or incomplete checkpoint")
	}
	idle := func() {
		t.Helper()
		action, _, err := s.ObjectStep(t.Context(), "gen", nil)
		if err != nil || action == nil || action.Kind != "list" {
			t.Fatal("expected list", err)
		}
		action, more, err := s.ObjectStep(t.Context(), "gen", []ObjectResult{*action})
		if err != nil || action != nil || more {
			t.Fatal("unexpected idle activity", action, more, err)
		}
		slice, err := s.ApplySlice(t.Context())
		if err != nil || slice.More || len(slice.Changed) != 0 || slice.Blocked != 0 || slice.Deferred != 0 {
			t.Fatal("unexpected apply", err)
		}
	}
	idle()
	before := measure("idle-start", 0)
	receipts := scalar("SELECT count(*) FROM v2_receipts")
	for i := 0; i < n; i++ {
		idle()
	}
	after := measure("idle-end", n)
	if after > before || scalar("SELECT count(*) FROM v2_receipts") != receipts {
		t.Fatal("idle storage grew")
	}
	verify()
}
