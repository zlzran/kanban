package workspace

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"
	"strconv"
	"testing"
	"time"

	"yishankanban/kernel/internal/syncv2"
)

type v2Peer func(syncv2.Request) syncv2.Reply

func (p v2Peer) Exchange(ctx context.Context, r syncv2.Request) (syncv2.Reply, error) {
	return p(r), ctx.Err()
}

func TestSyncV2SchedulerNotes(t *testing.T) {
	a, b := newStage(t, "mac"), newStage(t, "phone")
	change(t, a, "board", "board", "b", `{"title":"Board"}`, 0)
	change(t, a, "note", "card", "n", `{"title":"Note","type":{"kind":"note"},"position":{"board":"b","parent":"","order":2}}`, 0)
	change(t, a, "doc", "note_document", "n", `{"format":"blocks_v1"}`, 0)
	for i := range 10 {
		id := fmt.Sprintf("block%d", i)
		change(t, a, id, "note_block", id, fmt.Sprintf(`{"noteId":"n","block":{"type":"paragraph","content":[{"type":"text","text":"line%d","styles":{}}]},"placement":{"parent":"","order":%d}}`, i, i), 0)
	}
	ops := pendingV2(t, a)
	// Deliberately deliver one block before its note, then replay the pack.
	ops = append([]syncv2.Operation{ops[3]}, ops...)
	peer := v2Peer(func(r syncv2.Request) syncv2.Reply {
		if r.Cursor == "" {
			return syncv2.Reply{Cursor: "first", Download: ops}
		}
		return syncv2.Reply{Cursor: r.Cursor}
	})
	runUntilApplied(t, b, peer, len(ops)-1, nil)
	assertV2(t, b, "SELECT count(*) FROM note_blocks WHERE note_id='n'", 10)
	assertV2(t, b, "SELECT count(*) FROM v2_inbox", 0)
	var left, right string
	if err := a.db.QueryRow("SELECT document_json FROM note_documents WHERE note_id='n'").Scan(&left); err != nil {
		t.Fatal(err)
	}
	if err := b.db.QueryRow("SELECT document_json FROM note_documents WHERE note_id='n'").Scan(&right); err != nil || left != right {
		t.Fatal("projection diverged", err)
	}
}

func runUntilApplied(t *testing.T, s *SyncStage, peer v2Peer, want int, tick func()) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Minute)
	defer cancel()
	events := make(chan syncv2.Event, 4096)
	done := make(chan error, 1)
	go func() { done <- s.Run(ctx, peer, events) }()
	defer func() {
		cancel()
		if err := <-done; !errors.Is(err, context.Canceled) {
			t.Error(err)
		}
	}()
	timer := time.NewTicker(25 * time.Millisecond)
	defer timer.Stop()
	deadline := time.NewTimer(20 * time.Second)
	defer deadline.Stop()
	for want > 0 {
		select {
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		case <-deadline.C:
			t.Fatalf("stalled with %d pending", want)
		case <-timer.C:
			if tick != nil {
				tick()
			}
		case event := <-events:
			if event.Err != nil || event.Slice.Blocked != 0 {
				t.Fatal(event)
			}
			if event.Slice.Applied > 0 {
				deadline.Reset(20 * time.Second)
			}
			want -= event.Slice.Applied
		}
	}
}
func TestSyncV2SchedulerLoad(t *testing.T) {
	n, err := strconv.Atoi(os.Getenv("YISHAN_V2_LOAD"))
	if err != nil || n < 1 {
		t.Skip("set YISHAN_V2_LOAD to card count")
	}
	a, b := newStage(t, "mac"), newStage(t, "phone")
	change(t, a, "board", "board", "b", `{"title":"Board"}`, 0)
	change(t, a, "task", "card", "c", `{"title":"Task","position":{"board":"b","parent":"","order":1}}`, 0)
	ops := pendingV2(t, a)
	for _, op := range ops {
		if _, err := b.Receive(op); err != nil {
			t.Fatal(err)
		}
	}
	peer := v2Peer(func(r syncv2.Request) syncv2.Reply {
		at, _ := strconv.Atoi(r.Cursor)
		reply := syncv2.Reply{Accepted: len(r.Upload)}
		for at < n && len(reply.Download) < syncv2.PackLimit {
			op := ops[1]
			op.ID = fmt.Sprint("task", at)
			op.Target.Key = op.ID
			reply.Download = append(reply.Download, op)
			at++
		}
		reply.Cursor = strconv.Itoa(at)
		reply.More = at < n
		return reply
	})
	var latency []time.Duration
	start := time.Now()
	runUntilApplied(t, b, peer, n, func() {
		i := len(latency)
		begin := time.Now()
		_, err := b.Write(fmt.Sprint("foreground", i), syncv2.Entity{Kind: "card", Key: "c"}, syncv2.Fields{"title": json.RawMessage(fmt.Sprintf("\"edit%d\"", i))}, int64(i+1))
		if err != nil {
			t.Fatal(err)
		}
		latency = append(latency, time.Since(begin))
	})
	elapsed := time.Since(start)
	assertV2(t, b, "SELECT count(*) FROM cards WHERE board_id='b'", n+1)
	assertV2(t, b, "SELECT count(*) FROM v2_inbox", 0)
	if len(latency) > 0 {
		slices.Sort(latency)
		t.Logf("cards=%d elapsed=%v throughput=%.1f/s foreground=%d p50=%v p95=%v p99=%v max=%v", n, elapsed, float64(n)/elapsed.Seconds(), len(latency), latency[len(latency)/2], latency[len(latency)*95/100], latency[len(latency)*99/100], latency[len(latency)-1])
	}
}
