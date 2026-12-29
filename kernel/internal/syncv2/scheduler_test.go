package syncv2

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"testing"
	"time"
)

type link func(context.Context, Request) (Reply, error)

func (f link) Exchange(ctx context.Context, r Request) (Reply, error) { return f(ctx, r) }
func page(cursor string, ops ...Operation) link {
	return func(context.Context, Request) (Reply, error) { return Reply{Cursor: cursor, Download: ops}, nil }
}
func drain(t *testing.T, s *Store) Slice {
	t.Helper()
	var total Slice
	for range 10000 {
		r, err := s.ApplySlice(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		total.Applied += r.Applied
		total.Changed = append(total.Changed, r.Changed...)
		total.Blocked += r.Blocked
		total.Deferred += r.Deferred
		if !r.More {
			return total
		}
	}
	t.Fatal("did not drain")
	return total
}
func TestSyncV2QueueRecovery(t *testing.T) {
	ctx := t.Context()
	now := int64(1800000000000)
	path := filepath.Join(t.TempDir(), "queue.db")
	a := open(t, path, mac, &now)
	for i := range 2 {
		if _, err := a.Write(fmt.Sprint("local", i), card, Fields{"title": json.RawMessage(fmt.Sprintf("\"%d\"", i))}, int64(i)); err != nil {
			t.Fatal(err)
		}
	}
	bad, good := remote("reject", now+1, `"reject"`), remote("good", now+2, `"ok"`)
	good.Target.Key = "two"
	send := func(ctx context.Context, req Request) (Reply, error) {
		if len(req.Upload) != 2 || req.Cursor != "" {
			t.Fatal(req)
		}
		return Reply{Accepted: 1, Cursor: "one", Download: []Operation{bad, good}}, nil
	}
	if _, err := a.db.Exec("CREATE TRIGGER fail_ack BEFORE DELETE ON v2_outbox BEGIN SELECT RAISE(ABORT,'fail'); END"); err != nil {
		t.Fatal(err)
	}
	if _, err := a.exchange(ctx, link(send)); err == nil {
		t.Fatal("ack failure ignored")
	}
	if _, err := a.db.Exec("DROP TRIGGER fail_ack"); err != nil {
		t.Fatal(err)
	}
	if r := drain(t, a); r.Applied != 0 || r.Deferred != 0 || r.Blocked != 0 || r.More || len(r.Changed) != 0 {
		t.Fatal(r)
	}
	if more, err := a.exchange(ctx, link(send)); err != nil || !more {
		t.Fatal(more, err)
	}
	if err := a.db.Close(); err != nil {
		t.Fatal(err)
	}
	s := open(t, path, mac, &now)
	req, _, err := s.prepare(ctx)
	if err != nil || req.Cursor != "one" || len(req.Upload) != 1 || req.Upload[0].ID != "local1" {
		t.Fatal(req, err)
	}
	s.jobs.foreground.Add(1)
	if r, err := s.ApplySlice(ctx); err != nil || !r.More || r.Applied != 0 {
		t.Fatal(r, err)
	}
	s.jobs.foreground.Add(-1)
	if r := drain(t, s); r.Applied != 1 || r.Blocked != 1 {
		t.Fatal(r)
	}
	reviews, err := s.PendingReview(ctx, 0)
	if err != nil || len(reviews) != 1 || reviews[0].ID != "reject" {
		t.Fatal(reviews, err)
	}
	var title string
	if err = s.db.QueryRow("SELECT title FROM materialized WHERE id='one'").Scan(&title); err != nil || title != `"1"` {
		t.Fatal(title, err)
	}
	if _, err = s.exchange(ctx, page("two", good)); err != nil {
		t.Fatal(err)
	}
	if r := drain(t, s); r.Applied != 1 {
		t.Fatal(r)
	}
	if _, version, err := s.Read(good.Target); err != nil || version != 1 {
		t.Fatal(version, err)
	}
}
func TestSyncV2Dependency(t *testing.T) {
	now := int64(1800000000000)
	s := open(t, filepath.Join(t.TempDir(), "dep.db"), mac, &now)
	original := s.project
	ready := false
	s.project = func(tx *sql.Tx, e Entity, f Fields, stamp Stamp) error {
		if !ready {
			return ErrMissing
		}
		return original(tx, e, f, stamp)
	}
	if _, err := s.exchange(t.Context(), page("one", remote("dep", now, `"ok"`))); err != nil {
		t.Fatal(err)
	}
	if r := drain(t, s); r.Deferred != 1 {
		t.Fatal(r)
	}
	if r := drain(t, s); r.Applied != 0 || r.Deferred != 0 || r.Blocked != 0 || r.More || len(r.Changed) != 0 {
		t.Fatal(r)
	}
	ready = true
	now += 250
	if r := drain(t, s); r.Applied != 1 {
		t.Fatal(r)
	}
}
func TestSyncV2RunOffline(t *testing.T) {
	now := int64(1800000000000)
	s := open(t, filepath.Join(t.TempDir(), "run.db"), mac, &now)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	started := make(chan struct{})
	release := make(chan struct{})
	done := make(chan error, 1)
	calls := 0
	network := link(func(ctx context.Context, r Request) (Reply, error) {
		calls++
		switch calls {
		case 1:
			close(started)
			select {
			case <-ctx.Done():
				return Reply{}, ctx.Err()
			case <-release:
				return Reply{}, errors.New("offline")
			}
		case 2:
			return Reply{Accepted: len(r.Upload), Cursor: "p", Download: []Operation{remote("remote", now+1, `"reply"`)}}, nil
		default:
			<-ctx.Done()
			return Reply{}, ctx.Err()
		}
	})
	events := make(chan Event, 8)
	go func() { done <- s.Run(ctx, network, events) }()
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	if err := s.Run(ctx, network, nil); !errors.Is(err, ErrRunning) {
		t.Fatal(err)
	}
	if _, err := s.Write("edit", card, Fields{"title": json.RawMessage(`"edit"`)}, 0); err != nil {
		t.Fatal(err)
	}
	close(release)
	for {
		select {
		case ev := <-events:
			if ev.Err != nil {
				s.Wake()
			}
			if ev.Slice.Applied == 1 {
				cancel()
				if err := <-done; !errors.Is(err, context.Canceled) {
					t.Fatal(err)
				}
				if pending, err := s.Pending(2); err != nil || len(pending) != 0 {
					t.Fatal(pending, err)
				}
				return
			}
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
}

func TestSyncV2Shutdown(t *testing.T) {
	now := int64(1800000000000)
	s := open(t, filepath.Join(t.TempDir(), "stop.db"), mac, &now)
	started := make(chan struct{})
	peer := link(func(ctx context.Context, _ Request) (Reply, error) {
		close(started)
		<-ctx.Done()
		return Reply{}, ctx.Err()
	})
	done := make(chan error, 1)
	go func() { done <- s.Run(t.Context(), peer, nil) }()
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("no exchange")
	}
	s.Shutdown()
	if !errors.Is(<-done, context.Canceled) || !errors.Is(s.Run(t.Context(), peer, nil), context.Canceled) {
		t.Fatal("late worker")
	}
}
func TestSyncV2PackBounds(t *testing.T) {
	now := int64(1800000000000)
	s := open(t, filepath.Join(t.TempDir(), "bytes.db"), mac, &now)
	title := make([]byte, PackBytes/2)
	for i := range title {
		title[i] = 'a'
	}
	raw, _ := json.Marshal(string(title))
	for i := range 2 {
		if _, err := s.Write(fmt.Sprint(i), Entity{"card", fmt.Sprint(i)}, Fields{"title": raw}, 0); err != nil {
			t.Fatal(err)
		}
	}
	req, _, err := s.prepare(t.Context())
	if err != nil || len(req.Upload) != 1 {
		t.Fatal(err)
	}
	if _, err = s.exchange(t.Context(), page("bad", remote("a", now, string(raw)), remote("b", now, string(raw)))); !errors.Is(err, ErrInvalid) {
		t.Fatal(err)
	}
	if _, err = s.exchange(t.Context(), page("ok", remote("a", now, string(raw)))); err != nil {
		t.Fatal(err)
	}
	if r := drain(t, s); r.Applied != 1 {
		t.Fatal(r)
	}
}
func TestSyncV2FlushFallback(t *testing.T) {
	now := int64(1800000000000)
	s := open(t, filepath.Join(t.TempDir(), "flush.db"), mac, &now)
	original := s.project
	s = s.WithBatch(func() (Project, func(*sql.Tx) error) { return original, func(*sql.Tx) error { return ErrInvalid } })
	if _, err := s.exchange(t.Context(), page("one", remote("id", now, `"safe"`))); err != nil {
		t.Fatal(err)
	}
	if r := drain(t, s); r.Applied != 1 {
		t.Fatal(r)
	}
	if _, v, err := s.Read(card); err != nil || v != 1 {
		t.Fatal(v, err)
	}
}

func TestSyncV2QueuedPrivacy(t *testing.T) {
	now := int64(1800000000000)
	s := open(t, filepath.Join(t.TempDir(), "privacy.db"), mac, &now)
	op := remote("private", now, `"private"`)
	op.Target = Entity{"privacy", "project_privacy_access"}
	op.Fields = Fields{"policy": json.RawMessage(`{"previous":"","value":{}}`)}
	if _, err := s.exchange(t.Context(), page("one", op)); err != nil {
		t.Fatal(err)
	}
	if r := drain(t, s); r.Blocked != 1 {
		t.Fatal(r)
	}
	if err := s.ApprovePrivacy(t.Context(), op.ID); !errors.Is(err, ErrInvalid) {
		t.Fatal(err)
	}
	denied := s.WithPrivacyCheck(func(*sql.Tx, Operation) error { return ErrStale })
	if err := denied.ApprovePrivacy(t.Context(), op.ID); !errors.Is(err, ErrStale) {
		t.Fatal(err)
	}
	approved := s.WithPrivacyCheck(func(*sql.Tx, Operation) error { return nil })
	if err := approved.ApprovePrivacy(t.Context(), op.ID); err != nil {
		t.Fatal(err)
	}
	if reviews, err := s.PendingReview(t.Context(), 0); err != nil || len(reviews) > 0 {
		t.Fatal(reviews, err)
	}
	if err := approved.Run(t.Context(), page("no"), nil); !errors.Is(err, ErrInvalid) {
		t.Fatal(err)
	}
}
