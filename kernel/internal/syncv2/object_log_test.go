package syncv2

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

type testObjects map[string][]byte

func (o testObjects) List(_ context.Context, prefix string) ([]string, error) {
	var keys []string
	for k := range o {
		if strings.HasPrefix(k, prefix) {
			keys = append(keys, k)
		}
	}
	return keys, nil
}
func (o testObjects) Get(_ context.Context, k string) ([]byte, error)    { return o[k], nil }
func (o testObjects) Put(_ context.Context, k string, data []byte) error { o[k] = data; return nil }
func TestSyncV2ImmutableLog(t *testing.T) {
	objects := testObjects{}
	log := ObjectLog{objects, "g"}
	op := remote("one", 1800000000000, `"A"`)
	req := Request{Identity: op.Origin, Upload: []Operation{op}}
	a, err := log.Exchange(t.Context(), req)
	if err != nil || a.Accepted != 1 {
		t.Fatal(a, err)
	}
	req.Upload = append(req.Upload, remote("two", 1800000000001, `"B"`))
	replay, err := log.Exchange(t.Context(), req)
	if err != nil || replay.Accepted != 1 || len(objects) != 1 {
		t.Fatal(err)
	}
	req.Cursor = replay.Cursor
	req.Upload = req.Upload[1:]
	if _, err = log.Exchange(t.Context(), req); err != nil {
		t.Fatal(err)
	}
	first, err := log.Exchange(t.Context(), Request{Identity: mac})
	if err != nil || !first.More || first.Download[0].ID != "one" {
		t.Fatal(first, err)
	}
	next, err := log.Exchange(t.Context(), Request{Identity: mac, Cursor: first.Cursor})
	if err != nil || next.More || next.Download[0].ID != "two" {
		t.Fatal(next, err)
	}
	old := testObjects{}
	writer := ObjectLog{old, "g"}
	op.Fields["title"] = json.RawMessage(`"different"`)
	if _, err = writer.Exchange(t.Context(), Request{Identity: op.Origin, Upload: []Operation{op}}); err != nil {
		t.Fatal(err)
	}
	for k, data := range old {
		objects[k] = data
	}
	if len(objects) != 3 {
		t.Fatal("overwritten")
	}
	if _, err = log.Exchange(t.Context(), Request{Identity: mac, Cursor: next.Cursor}); !errors.Is(err, ErrFork) {
		t.Fatal(err)
	}
}

func TestSyncV2Bridge(t *testing.T) {
	op := remote("one", 1800000000000, `"A"`)
	objects := testObjects{}
	exchange := func(req Request) Reply {
		in := ExchangeInput{Generation: "g", Request: req}
		for i := 0; i < 5; i++ {
			raw, _ := json.Marshal(in)
			var input ExchangeInput
			if err := json.Unmarshal(raw, &input); err != nil {
				t.Fatal(err)
			}
			s, err := input.Step(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			if s.Reply != nil {
				return *s.Reply
			}
			r := *s.Action
			switch r.Kind {
			case "list":
				r.Keys, _ = objects.List(t.Context(), r.Key)
			case "put":
				objects[r.Key] = r.Body
				r.Body = nil
			case "get":
				r.Body = objects[r.Key]
			default:
				t.Fatal(r.Kind)
			}
			in.Results = append(in.Results, r)
		}
		t.Fatal("unbounded exchange")
		return Reply{}
	}
	if exchange(Request{Identity: op.Origin, Upload: []Operation{op}}).Accepted != 1 {
		t.Fatal("upload")
	}
	if got := exchange(Request{Identity: mac}); len(got.Download) != 1 || got.Download[0].ID != op.ID {
		t.Fatal(got)
	}
}

func TestSyncV2DurableBridge(t *testing.T) {
	now := int64(1800000000000)
	a := open(t, t.TempDir()+"/a", mac, &now)
	b := open(t, t.TempDir()+"/b", Identity{"space", "ios", "phone"}, &now)
	objects := testObjects{}
	transfer := func(store *Store, interrupt bool) {
		var results []ObjectResult
		for i := 0; i < 5; i++ {
			action, _, err := store.ObjectStep(t.Context(), "g", results)
			if err != nil {
				t.Fatal(err)
			}
			if action == nil {
				return
			}
			switch action.Kind {
			case "list":
				action.Keys, _ = objects.List(t.Context(), action.Key)
			case "put":
				objects[action.Key] = action.Body
				action.Body = nil
				if interrupt {
					return
				}
			case "get":
				action.Body = objects[action.Key]
			default:
				t.Fatal(action.Kind)
			}
			results = append(results, *action)
		}
		t.Fatal("exchange did not finish")
	}
	change, err := a.Write("one", card, Fields{"title": json.RawMessage(`"first"`)}, 0)
	if err != nil {
		t.Fatal(err)
	}
	transfer(a, true)
	if _, err = a.Write("two", card, Fields{"title": json.RawMessage(`"second"`)}, change.Version); err != nil {
		t.Fatal(err)
	}
	transfer(a, false)
	if p, e := a.Pending(10); e != nil || len(p) != 1 || p[0].ID != "two" {
		t.Fatal(p, e)
	}
	transfer(a, false)
	transfer(b, false)
	transfer(b, false)
	drain(t, b)
	var title string
	if err = b.db.QueryRow("SELECT title FROM materialized WHERE id='one'").Scan(&title); err != nil || title != `"second"` {
		t.Fatal(title, err)
	}
}
