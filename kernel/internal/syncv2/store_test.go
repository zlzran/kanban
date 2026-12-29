package syncv2

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand"
	_ "modernc.org/sqlite"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

var card = Entity{"card", "one"}
var mac = Identity{"space", "mac", "a"}

func open(t *testing.T, path string, id Identity, now *int64) *Store {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+path+"?_txlock=immediate&_pragma=busy_timeout(5000)")
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { db.Close() })
	if _, err = db.Exec("CREATE TABLE IF NOT EXISTS materialized(id TEXT PRIMARY KEY,title TEXT)"); err != nil {
		t.Fatal(err)
	}
	s, err := Open(db, id, func(tx *sql.Tx, e Entity, f Fields, _ Stamp) error {
		if title, ok := f["title"]; ok {
			if _, err := tx.Exec("INSERT OR REPLACE INTO materialized VALUES(?,?)", e.Key, string(title)); err != nil {
				return err
			}
			if string(title) == `"reject"` {
				return ErrInvalid
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	s.now = func() time.Time { return time.UnixMilli(*now) }
	return s
}
func remote(id string, ms int64, v string) Operation {
	return Operation{2, Identity{"space", "phone", "b"}, id, Clock{Wall: ms}, card, Fields{"title": json.RawMessage(v)}}
}

func TestSyncV2ClockReplay(t *testing.T) {
	now := int64(1800000000000)
	path := filepath.Join(t.TempDir(), "clock.db")
	s := open(t, path, mac, &now)
	r, err := s.Receive(remote("1", now+10, `"A"`))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Receive(remote("2", now+40, `"A"`)); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Receive(remote("3", now+20, `"old"`)); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Receive(remote("2", now+40, `"other"`)); !errors.Is(err, ErrReuse) {
		t.Fatal(err)
	}
	if _, err = s.Receive(remote("4", now+600000, `"future"`)); !errors.Is(err, ErrClock) {
		t.Fatal(err)
	}
	if _, err = s.Receive(remote("5", now+60, `"reject"`)); !errors.Is(err, ErrInvalid) {
		t.Fatal(err)
	}
	if _, err = s.Receive(remote("5", now+30, `"older"`)); err != nil {
		t.Fatal(err)
	}
	var title string
	if err = s.db.QueryRow("SELECT title FROM materialized").Scan(&title); err != nil || title != `"A"` {
		t.Fatal(title, err)
	}
	s.db.Close()
	now -= 10000
	s = open(t, path, mac, &now)
	next, err := s.Write("local", card, Fields{"title": json.RawMessage(`"B"`)}, r.Version)
	if err != nil || next.Stamp.Logical != 1 || next.Stamp.Wall != now+10040 {
		t.Fatal(next, err)
	}
	if _, err = Open(s.db, Identity{"space", "phone", "c"}, s.project); !errors.Is(err, ErrIdentity) {
		t.Fatal(err)
	}
	cross := remote("6", now, `"cross"`)
	cross.Origin.Workspace = "another"
	if _, err = s.Receive(cross); !errors.Is(err, ErrIdentity) {
		t.Fatal(err)
	}
	now -= 600000
	if _, err = s.Write("blocked", card, Fields{"title": json.RawMessage(`"C"`)}, next.Version); !errors.Is(err, ErrClock) {
		t.Fatal(err)
	}
	if ops, err := s.Pending(100); err != nil || len(ops) != 1 {
		t.Fatal(err, len(ops))
	}
}
func TestSyncV2CAS(t *testing.T) {
	now := int64(1800000000000)
	path := filepath.Join(t.TempDir(), "cas.db")
	stores := []*Store{open(t, path, mac, &now), open(t, path, mac, &now)}
	results := make(chan error, 2)
	var wg sync.WaitGroup
	for i, s := range stores {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := s.Write(fmt.Sprint(i), card, Fields{"title": json.RawMessage(fmt.Sprintf("\"%d\"", i))}, 0)
			results <- err
		}()
	}
	wg.Wait()
	close(results)
	count := 0
	for err := range results {
		if err == nil {
			count++
		} else if !errors.Is(err, ErrStale) {
			t.Fatal(err)
		}
	}
	if count != 1 {
		t.Fatal(count)
	}
}
func TestSyncV2Permutation(t *testing.T) {
	now := int64(1800000000000)
	for round := 0; round < 10; round++ {
		s := open(t, filepath.Join(t.TempDir(), "perm.db"), mac, &now)
		for _, i := range rand.New(rand.NewSource(int64(round))).Perm(100) {
			op := remote(fmt.Sprintf("op%02d", i), now+int64(i/4), fmt.Sprintf("\"value%d\"", i))
			if i%2 == 1 {
				op.Origin.Replica = "c"
			}
			if _, err := s.Receive(op); err != nil {
				t.Fatal(err)
			}
			dup, err := s.Receive(op)
			if err != nil || !dup.Duplicate {
				t.Fatal(err)
			}
		}
		values, _, err := s.Read(card)
		if err != nil || string(values["title"].Data) != `"value99"` {
			t.Fatal(err, values)
		}
		history, err := s.History(card, "title", 100)
		if err != nil || len(history) != 3 || string(history[0].Data) != `"value97"` || string(history[1].Data) != `"value98"` || string(history[2].Data) != `"value96"` {
			t.Fatal(len(history), err)
		}
	}
}

func TestSyncV2AtomicScheduleAndVersion(t *testing.T) {
	now := int64(1800000000000)
	s := open(t, filepath.Join(t.TempDir(), "times.db"), mac, &now)
	for _, invalid := range []string{`{"start":null}`, `{"start":"2026-01-01T12:30","due":"2026-01-01T01:20"}`, `{"start":"2026-02-31T02:20","due":null}`} {
		op := remote("atomic", now, `"should not persist"`)
		op.Fields["schedule"] = json.RawMessage(invalid)
		if _, err := s.Receive(op); !errors.Is(err, ErrInvalid) {
			t.Fatal(err)
		}
		if _, _, err := s.Read(card); !errors.Is(err, sql.ErrNoRows) {
			t.Fatal(err)
		}
	}
	op := remote("atomic", now, `"accepted"`)
	op.Version = 1
	if _, err := s.Receive(op); !errors.Is(err, ErrInvalid) {
		t.Fatal(err)
	}
	op.Version = 2
	if _, err := s.Receive(op); err != nil {
		t.Fatal(err)
	}
}
