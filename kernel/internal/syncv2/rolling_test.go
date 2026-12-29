package syncv2

import (
	"context"
	"errors"
	"fmt"
	"testing"
)

type interruptedLog struct {
	testObjects
	failDelete bool
	badRead    bool
}

func (s *interruptedLog) Delete(_ context.Context, k string) error {
	if s.failDelete {
		return ErrStale
	}
	delete(s.testObjects, k)
	return nil
}
func (s *interruptedLog) Get(_ context.Context, k string) ([]byte, error) {
	if s.badRead && len(s.testObjects) > 1 {
		return []byte("bad"), nil
	}
	return s.testObjects[k], nil
}

func editAt(t *testing.T, n int64) Operation {
	t.Helper()
	op := remote("temp", 1800000000000+n, fmt.Sprintf(`"v%d"`, n))
	op.Target.Key = fmt.Sprint(n % 2)
	var e error
	op.ID, e = streamID(op, n)
	if e != nil {
		t.Fatal(e)
	}
	return op
}

func TestRollingOfflineInterruptedAndRetry(t *testing.T) {
	ctx := t.Context()
	for _, badRead := range []bool{true, false} {
		objects := &interruptedLog{testObjects: testObjects{}}
		log := ObjectLog{objects, "gen"}
		writer := Request{Identity: editAt(t, 1).Origin}
		reader := Request{Identity: mac}
		for n := int64(1); n <= 20; n++ {
			writer.Upload = []Operation{editAt(t, n)}
			if n == 7 {
				objects.badRead = badRead
				objects.failDelete = !badRead
				if _, e := log.Exchange(ctx, writer); e == nil || len(objects.testObjects) != 2 {
					t.Fatal("unsafe cleanup", e)
				}
				objects.failDelete = false
				objects.badRead = false
			}
			reply, e := log.Exchange(ctx, writer)
			if e != nil || reply.Accepted != 1 || len(objects.testObjects) != 1 {
				t.Fatal(n, reply, e)
			}
			if n == 2 {
				got, e := log.Exchange(ctx, reader)
				if e != nil || !got.More {
					t.Fatal(got, e)
				}
				reader.Cursor = got.Cursor
			}
			if n == 8 {
				again, e := log.Exchange(ctx, writer)
				if e != nil || again.Cursor != reply.Cursor || again.Accepted != 1 {
					t.Fatal("lost ACK", e)
				}
				writer.Upload = []Operation{editAt(t, n+1)}
				if _, e = log.Exchange(ctx, writer); !errors.Is(e, ErrFork) {
					t.Fatal(e)
				}
			}
			writer.Cursor = reply.Cursor
		}
		for _, r := range []Request{reader, {Identity: mac}} {
			history, e := log.Exchange(ctx, r)
			if e != nil || !history.More || len(history.Download) != 6 || history.Download[5].ID != editAt(t, 19).ID {
				t.Fatal(history, e)
			}
			r.Cursor = history.Cursor
			latest, e := log.Exchange(ctx, r)
			if e != nil || latest.More || len(latest.Download) != 1 || latest.Download[0].ID != editAt(t, 20).ID {
				t.Fatal(latest, e)
			}
		}
	}
}

func TestRollingDoesNotDiscardUnsafeOperations(t *testing.T) {
	prev := segment{Sequence: 1, Operations: []Operation{editAt(t, 1)}}
	for _, change := range []func(*Operation){
		func(o *Operation) { o.Fields["lifecycle"] = []byte(`"deleted"`) },
		func(o *Operation) { o.Target.Kind = "focus_record" },
		func(o *Operation) { o.Origin.Device = "other" },
		func(o *Operation) { o.At.Wall -= 2 },
	} {
		op := editAt(t, 2)
		change(&op)
		op.ID, _ = streamID(op, 2)
		if roll(prev, segment{Sequence: 2, Operations: []Operation{op}}).First != 0 {
			t.Fatal(op)
		}
	}
	if roll(prev, segment{Sequence: 2, Operations: []Operation{editAt(t, 3)}}).First != 0 {
		t.Fatal("rolled across missing operation")
	}
}
