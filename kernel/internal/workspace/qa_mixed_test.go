package workspace

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"strconv"
	"testing"
	"yishankanban/kernel/internal/syncv2"
)

// The writer models the capture boundary after a business transaction;
// the offline reader must reconstruct real SQLite rows from cloud bytes alone.
func TestQAMixedRetention(t *testing.T) { mixedRetention(t, false) }
func TestQAMixedFixed(t *testing.T)     { mixedRetention(t, true) }
func mixedRetention(t *testing.T, fixed bool) {
	groups := 1
	if raw := os.Getenv("YS_QA_MIXED_GROUPS"); raw != "" {
		var err error
		groups, err = strconv.Atoi(raw)
		if err != nil || groups < 1 || groups > 1000 {
			t.Fatal(raw)
		}
	}
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	a, b := newStage(t, "writer"), newStage(t, "offline")
	objects := map[string][]byte{}
	turn := mixedExchange(t, objects, check)
	seq := 0
	batch := func(start, end int, g int) {
		tx, e := a.db.Begin()
		check(e)
		defer tx.Rollback()
		emit := func(kind, id, raw string) {
			var f syncv2.Fields
			check(json.Unmarshal([]byte(raw), &f))
			seq++
			check(syncv2.Capture(tx, fmt.Sprintf("mixed%d", seq), syncv2.Entity{Kind: kind, Key: id}, f))
		}
		if g < 0 {
			emit("board", "b", `{"title":"Board"}`)
			emit("card", "n", `{"title":"Note","type":{"kind":"note"},"position":{"board":"b","parent":"","order":1}}`)
			emit("note_document", "n", `{"format":"blocks_v1"}`)
		}
		key := g
		if fixed {
			key = 0
		}
		c, x := fmt.Sprintf("card%d", key), fmt.Sprintf("block%d", key)
		for i := start; i < end; i++ {
			if fixed && g > 0 && i < 4 {
				emit("card", c, fmt.Sprintf(`{"title":"start-%d-%d"}`, g, i))
				continue
			}
			switch i {
			case 0:
				emit("card", c, `{"title":"Task","position":{"board":"b","parent":"","order":2}}`)
			case 1:
				emit("note_block", x, fmt.Sprintf(`{"noteId":"n","block":{"type":"paragraph","content":[]},"placement":{"parent":"","order":%d}}`, g))
			case 2, 3:
				emit("focus_record", fmt.Sprintf("%s-%d", c, i), fmt.Sprintf(`{"credit":{"targetType":"card","targetId":"%s","projectId":"","minutes":3,"pomodoros":0.1,"completedAt":"2026-01-01T12:00:00Z"}}`, c))
			default:
				if (fixed || g%2 == 1) && (i == 990 || i == 991) {
					emit("card", c, fmt.Sprintf(`{"title":"title-%d"}`, i))
					continue
				}
				switch i % 10 {
				case 0:
					emit("card", c, `{"lifecycle":"normal"}`)
				case 1:
					emit("note_block", x, `{"deleted":false}`)
				case 2, 5:
					emit("focus_record", fmt.Sprintf("%s-%d", c, 2+i%2), fmt.Sprintf(`{"journal":"entry-%d"}`, i))
				case 3, 6:
					emit("card", c, fmt.Sprintf(`{"title":"title-%d"}`, i))
				case 4, 7:
					emit("note_block", x, fmt.Sprintf(`{"block":{"type":"paragraph","content":[{"type":"text","text":"text-%d","styles":{}}],"extension":"kept"}}`, i))
				case 8:
					emit("note_block", x, fmt.Sprintf(`{"deleted":%t}`, i != 998 || !fixed && g%2 == 0))
				case 9:
					emit("card", c, fmt.Sprintf(`{"lifecycle":"%s"}`, map[bool]string{true: "normal", false: "deleted"}[i == 999 && (fixed || g%2 != 0)]))
				}
			}
		}
		check(tx.Commit())
		for turn(a) {
		}
	}
	batch(0, 0, -1)
	for g := 0; g < groups; g++ {
		for start := 0; start < 1000; start += 50 {
			batch(start, start+50, g)
		}
		if g == 0 || g%10 == 9 || g+1 == groups {
			size := 0
			for _, body := range objects {
				size += len(body)
			}
			if fixed && (len(objects) != 1 || size > 32000) {
				t.Fatal("fixed growth", len(objects), size)
			}
			if size > 32000+(g+1)*16000 {
				t.Fatal("cloud budget exceeded", size)
			}
			t.Logf("MIXED edits=%d objects=%d bytes=%d", (g+1)*1000, len(objects), size)
		}
	}
	assertV2(t, a, "SELECT last FROM v2_issued", seq)
	assertV2(t, a, "SELECT count(*) FROM v2_outbox", 0)
	assertV2(t, a, "SELECT count(*) FROM v2_receipts", 0)
	for i := 0; turn(b); i++ {
		if i > 2*len(objects) {
			t.Fatal("offline stalled")
		}
	}
	// Replay the entire compacted stream with the same receipt ledger.
	if _, err := b.db.Exec("UPDATE v2_progress SET cursor=''"); err != nil {
		t.Fatal(err)
	}
	for i := 0; turn(b); i++ {
		if i > 2*len(objects) {
			t.Fatal("replay stalled")
		}
	}
	deleted := (groups + 1) / 2
	if fixed {
		groups = 1
		deleted = 0
	}
	var settled int64
	for pass := 0; pass < 2; pass++ {
		var used int64
		if turn(a) || turn(b) {
			t.Fatal("not settled")
		}
		assertV2(t, b, "SELECT count(*) FROM v2_inbox", 0)
		assertV2(t, b, "SELECT count(*) FROM focus_records", groups*2)
		assertV2(t, b, "SELECT sum(minutes) FROM focus_records", groups*6)
		assertV2(t, b, "SELECT count(*) FROM focus_records WHERE id=target_id||'-2' OR id=target_id||'-3'", groups*2)
		assertV2(t, b, "SELECT count(*) FROM note_blocks WHERE note_id='n'", groups-deleted)
		assertV2(t, b, "SELECT count(*) FROM v2_receipts", 0)
		assertV2(t, b, "SELECT count(*) FROM cards WHERE title='title-996' AND focus_minutes=6", groups)
		assertV2(t, b, "SELECT count(*) FROM cards WHERE title='title-996' AND deleted_at IS NOT NULL", deleted)
		assertV2(t, b, "SELECT count(*) FROM note_block_sync WHERE json_extract(block_json,'$.extension')='kept' AND json_extract(block_json,'$.content[0].text')='text-997'", groups)
		assertV2(t, b, "SELECT count(*) FROM note_block_sync WHERE deleted_at IS NOT NULL", deleted)
		for _, s := range []*SyncStage{a, b} {
			assertV2(t, s, "SELECT max(n) FROM (SELECT count(*) n FROM v2_history GROUP BY kind,entity,field)", 3)
			assertV2(t, s, "PRAGMA integrity_check", "ok")
			var live int64
			check(s.db.QueryRow("SELECT (page_count-freelist_count)*page_size FROM pragma_page_count,pragma_freelist_count,pragma_page_size").Scan(&live))
			used += live
		}
		if pass > 0 && settled != used {
			t.Fatal("unsettled pages", settled, used)
		}
		settled = used
		t.Logf("MIXED_SETTLED pass=%d cards=%d blocks=%d credits=%d minutes=%d live=%d", pass+1, groups, groups, groups*2, groups*6, used)
	}
	if len(objects) > 1+groups/3 {
		t.Fatal("excess log segments", len(objects))
	}
}
func mixedExchange(t *testing.T, objects map[string][]byte, check func(error)) func(*SyncStage) bool {
	t.Helper()
	return func(s *SyncStage) bool {
		var results []syncv2.ObjectResult
		for i := 0; i < 8; i++ {
			next, more, e := s.ObjectStep(t.Context(), "mixed", results)
			check(e)
			if next == nil {
				for {
					slice, e := s.ApplySlice(t.Context())
					check(e)
					if slice.Blocked+slice.Deferred != 0 {
						t.Fatal(slice)
					}
					if !slice.More {
						break
					}
				}
				return more
			}
			r := *next
			switch r.Kind {
			case "list":
				for k := range objects {
					r.Keys = append(r.Keys, k)
				}
			case "get":
				r.Body = objects[r.Key]
			case "put":
				if objects[r.Key] != nil {
					t.Fatal("rewrite")
				}
				objects[r.Key] = r.Body
				r.Body = nil
			case "delete":
				if objects[r.Key] == nil {
					t.Fatal("missing")
				}
				delete(objects, r.Key)
			default:
				t.Fatal(r.Kind)
			}
			results = append(results, r)
		}
		t.Fatal("unfinished")
		return false
	}
}

func TestMixedAttachmentAndReversal(t *testing.T) {
	a, b := newStage(t, "source"), newStage(t, "reader")
	objects := map[string][]byte{}
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	turn := mixedExchange(t, objects, check)
	write := func(kind, id, raw string) {
		t.Helper()
		var f syncv2.Fields
		check(json.Unmarshal([]byte(raw), &f))
		tx, e := a.db.Begin()
		check(e)
		defer tx.Rollback()
		check(syncv2.Capture(tx, "capture", syncv2.Entity{Kind: kind, Key: id}, f))
		check(tx.Commit())
		if turn(a) {
			t.Fatal("unexpected pending changes")
		}
	}
	data := []byte("fixture")
	name := fmt.Sprintf("%x.png", sha256.Sum256(data))
	write("board", "b", `{"title":"Board"}`)
	write("card", "n", `{"title":"Note","type":{"kind":"note"},"position":{"board":"b","parent":"","order":1}}`)
	write("note_document", "n", `{"format":"blocks_v1"}`)
	write("note_block", "x", `{"noteId":"n","block":{"type":"paragraph","content":[]},"placement":{"parent":"","order":1}}`)
	for _, id := range []string{"one", "two"} {
		write("focus_record", id, `{"credit":{"targetType":"board","targetId":"b","projectId":"","minutes":7,"pomodoros":0.2,"completedAt":"2026-01-01T12:00:00Z"}}`)
	}
	for i := 0; i < 12; i++ {
		write("note_block", "x", fmt.Sprintf(`{"block":{"type":"paragraph","content":[{"type":"text","text":"v%d","styles":{}}],"extension":{"url":"yishankanban-attachment://image/%s"}}}`, i, name))
		write("note_block", "x", fmt.Sprintf(`{"deleted":%t}`, i%2 == 0))
		write("focus_record", "one", fmt.Sprintf(`{"deleted":%t}`, i%2 != 0))
	}
	if len(objects) != 1 {
		t.Fatal(len(objects))
	}
	for turn(b) {
	}
	assertV2(t, b, "SELECT focus_minutes FROM boards WHERE id='b'", 7)
	assertV2(t, b, "SELECT id FROM focus_records", "two")
	assertV2(t, b, "SELECT COUNT(*) FROM focus_records", 1)
	assertV2(t, b, "SELECT json_extract(block_json,'$.content[0].text') FROM note_block_sync WHERE block_id='x' AND deleted_at IS NULL", "v11")
	missing, e := b.MissingImages()
	check(e)
	if len(missing) != 1 || missing[0] != name || b.AcceptImage(name, []byte("bad")) == nil {
		t.Fatal(missing)
	}
	check(b.AcceptImage(name, data))
	missing, e = b.MissingImages()
	check(e)
	if len(missing) != 0 {
		t.Fatal(missing)
	}
}
