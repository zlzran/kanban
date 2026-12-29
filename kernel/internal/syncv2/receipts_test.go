package syncv2

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"testing"
)

func numbered(t *testing.T, n, wall int64, value string) Operation {
	t.Helper()
	op := remote("generate", wall, value)
	var err error
	op.ID, err = streamID(op, n)
	if err != nil {
		t.Fatal(err)
	}
	return op
}

func TestReceiptHolesAndRestart(t *testing.T) {
	now := int64(1800000000000)
	path := filepath.Join(t.TempDir(), "holes.db")
	s := open(t, path, mac, &now)
	for _, n := range []int64{4, 2, 1, 6, 5} {
		if _, err := s.Receive(numbered(t, n, now+n, fmt.Sprintf("\"%d\"", n))); err != nil {
			t.Fatal(err)
		}
	}
	check := func(count, first int) {
		t.Helper()
		var got, hi int
		if err := s.db.QueryRow("SELECT count(*),min(hi) FROM v2_received_ranges").Scan(&got, &hi); err != nil || got != count || hi != first {
			t.Fatal(got, hi, err)
		}
	}
	check(2, 2)
	if err := s.db.Close(); err != nil {
		t.Fatal(err)
	}
	s = open(t, path, mac, &now)
	// A later arrival can carry an independent field.
	op := numbered(t, 3, now+3, `"3"`)
	op.Fields = Fields{"flagged": json.RawMessage("true")}
	op.ID, _ = streamID(op, 3)
	if _, err := s.Receive(op); err != nil {
		t.Fatal(err)
	}
	check(1, 6)
	_, v, err := s.Read(card)
	if err != nil {
		t.Fatal(err)
	}
	if r, e := s.Receive(op); e != nil || !r.Duplicate {
		t.Fatal(r, e)
	}
	op.Fields["flagged"] = json.RawMessage("false")
	if _, e := s.Receive(op); !errors.Is(e, ErrReuse) {
		t.Fatal(e)
	}
	values, after, e := s.Read(card)
	if e != nil || after != v || string(values["flagged"].Data) != "true" || string(values["title"].Data) != `"6"` {
		t.Fatal(after, e)
	}
	// Failed projection must not consume sequence 7.
	if _, e = s.Receive(numbered(t, 7, now+7, `"reject"`)); e == nil {
		t.Fatal("expected rollback")
	}
	check(1, 6)
	if _, e = s.Receive(numbered(t, 7, now+7, `"ok"`)); e != nil {
		t.Fatal(e)
	}
	check(1, 7)
	other := numbered(t, 1, now+8, `"another"`)
	other.Origin.Replica = "c"
	other.ID, _ = streamID(other, 1)
	if r, e := s.Receive(other); e != nil || r.Duplicate {
		t.Fatal(r, e)
	}
}

func TestReceiptExactAck(t *testing.T) {
	now := int64(1800000000000)
	s := open(t, filepath.Join(t.TempDir(), "acks.db"), mac, &now)
	send := func(title string, version int64) {
		t.Helper()
		tx, err := s.db.Begin()
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback()
		op := Operation{Version: 2, Origin: mac, ID: "generated", Target: card, Fields: Fields{"title": json.RawMessage(title)}}
		if _, err = s.mergeOperation(tx, op, &version, true); err != nil {
			t.Fatal(err)
		}
		if err = tx.Commit(); err != nil {
			t.Fatal(err)
		}
	}
	send(`"one"`, 0)
	send(`"one"`, 1)
	send(`"two"`, 1)
	ops, err := s.Pending(10)
	if err != nil || len(ops) != 2 {
		t.Fatal(err, len(ops))
	}
	for i, op := range ops {
		if n, e := sequence(op); e != nil || n != int64(i+1) {
			t.Fatal(n, e)
		}
	}
	count := func(want int) {
		t.Helper()
		var got int
		if e := s.db.QueryRow("select count(*) from v2_receipts").Scan(&got); e != nil || got != want {
			t.Fatal(got, e)
		}
	}
	bad := ops[0]
	bad.Fields = Fields{"title": json.RawMessage(`"oops"`)}
	if e := s.Ack(bad); !errors.Is(e, ErrReuse) {
		t.Fatal(e)
	}
	count(2)
	if _, e := s.exchange(t.Context(), link(func(context.Context, Request) (Reply, error) { return Reply{}, ErrFork })); !errors.Is(e, ErrFork) {
		t.Fatal(e)
	}
	count(2)
	if _, e := s.exchange(t.Context(), link(func(context.Context, Request) (Reply, error) { return Reply{Accepted: 1}, nil })); e != nil {
		t.Fatal(e)
	}
	count(1)
	if e := s.Ack(ops[0]); e != nil {
		t.Fatal(e)
	}
	if e := s.Ack(ops[1]); e != nil {
		t.Fatal(e)
	}
	count(0)
	if _, e := s.Receive(remote("legacy", now+50, `"old"`)); e != nil {
		t.Fatal(e)
	}
	count(1)
	if _, e := s.Receive(remote("legacy", now+51, `"other"`)); !errors.Is(e, ErrReuse) {
		t.Fatal(e)
	}
}

func TestReceiptLostAckRestartAndReplay(t *testing.T) {
	now := int64(1800000000000)
	path := filepath.Join(t.TempDir(), "writer.db")
	writer := open(t, path, mac, &now)
	version := int64(0)
	tx, e := writer.db.Begin()
	if e != nil {
		t.Fatal(e)
	}
	op := Operation{Version: 2, Origin: mac, ID: "temporary", Target: card, Fields: Fields{"title": json.RawMessage(`"persist"`)}}
	if _, e = writer.mergeOperation(tx, op, &version, true); e != nil {
		tx.Rollback()
		t.Fatal(e)
	}
	if e = tx.Commit(); e != nil {
		t.Fatal(e)
	}
	objects := testObjects{}
	log := ObjectLog{objects, "gen"}
	if _, e = writer.db.Exec("CREATE TRIGGER fail_retire BEFORE DELETE ON v2_receipts BEGIN SELECT RAISE(ABORT,'lost'); END"); e != nil {
		t.Fatal(e)
	}
	if _, e = writer.exchange(t.Context(), log); e == nil || len(objects) != 1 {
		t.Fatal("retirement did not roll back", e)
	}
	if e = writer.db.Close(); e != nil {
		t.Fatal(e)
	}
	writer = open(t, path, mac, &now)
	pending, e := writer.Pending(1)
	if e != nil || len(pending) != 1 {
		t.Fatal("pending lost", e)
	}
	if _, e = writer.db.Exec("DROP TRIGGER fail_retire"); e != nil {
		t.Fatal(e)
	}
	if _, e = writer.exchange(t.Context(), log); e != nil || len(objects) != 1 {
		t.Fatal(e)
	}
	if pending, e := writer.Pending(1); e != nil || len(pending) != 0 {
		t.Fatal(e)
	}
	reader := open(t, filepath.Join(t.TempDir(), "reader.db"), Identity{"space", "phone", "b"}, &now)
	if _, e = reader.exchange(t.Context(), log); e != nil {
		t.Fatal(e)
	}
	if got := drain(t, reader); got.Applied != 1 || len(got.Changed) != 1 {
		t.Fatal(got)
	}
	if _, e = reader.exchange(t.Context(), page("replayed", pending[0])); e != nil {
		t.Fatal(e)
	}
	if got := drain(t, reader); got.Applied != 1 || len(got.Changed) != 0 {
		t.Fatal(got)
	}
	_, ver, e := reader.Read(card)
	if e != nil || ver != 1 {
		t.Fatal(ver, e)
	}
}

func TestLegacyAcknowledgedWindow(t *testing.T) {
	now := int64(1800000000000)
	path := filepath.Join(t.TempDir(), "legacy.db")
	s := open(t, path, mac, &now)
	f := Fields{"title": json.RawMessage(`"saved"`)}
	if _, e := s.Write("pending", card, f, 0); e != nil {
		t.Fatal(e)
	}
	if _, e := s.Receive(remote("remote", now, `"old"`)); e != nil {
		t.Fatal(e)
	}
	if _, e := s.db.Exec(`WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<100000)
 INSERT INTO v2_receipts SELECT 'legacy'||n,x'11',x'22',1,0,1,1 FROM ids`); e != nil {
		t.Fatal(e)
	}
	s.Shutdown()
	if e := s.db.Close(); e != nil {
		t.Fatal(e)
	}
	s = open(t, path, mac, &now)
	count := func(want int) {
		var n int
		if e := s.db.QueryRow("SELECT COUNT(*) FROM v2_receipts").Scan(&n); e != nil || n != want {
			t.Fatal(n, e)
		}
	}
	count(258)
	if _, e := s.Write("legacy1", Entity{"card", "other"}, f, 0); !errors.Is(e, ErrReuse) {
		t.Fatal(e)
	}
	if _, e := s.Receive(remote("remote", now, `"different"`)); !errors.Is(e, ErrReuse) {
		t.Fatal(e)
	}
	ops, e := s.Pending(1)
	if e != nil || len(ops) != 1 || ops[0].ID != "pending" {
		t.Fatal(e)
	}
	if e = s.Ack(ops[0]); e != nil {
		t.Fatal(e)
	}
	count(257)
}
