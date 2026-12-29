package workspace

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"golang.org/x/crypto/scrypt"
	"testing"
	"yishankanban/kernel/internal/syncv2"
)

func assertV2(t *testing.T, s *SyncStage, query string, want any) {
	t.Helper()
	var got any
	if err := s.db.QueryRow(query).Scan(&got); err != nil || fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("%s got %v want %v err %v", query, got, want, err)
	}
}
func TestSyncV2BusinessRoundTrip(t *testing.T) {
	a, b := newStage(t, "mac"), newStage(t, "phone")
	change(t, a, "project", "project", "p", `{"title":"Project","sort":1}`, 0)
	change(t, a, "board", "board", "b", `{"title":"Board","placement":{"project":"p","order":1}}`, 0)
	change(t, a, "tag", "tag", "t", `{"title":"Tag","placement":{"parent":"","order":1}}`, 0)
	change(t, a, "card", "card", "c", `{"title":"Task","tag:t":true,"position":{"board":"b","parent":"","order":1}}`, 0)
	change(t, a, "rem", "reminder_settings", "c", `{"specs":[{"anchor":"at","offsetMinutes":0,"at":"2030-01-01T10:00:00.000Z"}]}`, 0)
	change(t, a, "note", "card", "n", `{"title":"Note","type":{"kind":"note"},"position":{"board":"b","parent":"","order":2}}`, 0)
	change(t, a, "doc", "note_document", "n", `{"format":"blocks_v1"}`, 0)
	change(t, a, "block", "note_block", "x", `{"noteId":"n","block":{"type":"paragraph","content":[{"type":"text","text":"Hello","styles":{}}],"extension":"kept"},"placement":{"parent":"","order":1}}`, 0)
	change(t, a, "link", "card_relation", "rel", `{"link":{"sourceCardId":"c","targetType":"note_block","targetId":"x","relationKind":"related"}}`, 0)
	change(t, a, "origin", "card", "c", `{"origin":{"note":"n","block":"x","missing":false}}`, 1)
	change(t, a, "habit", "habit", "h", `{"title":"Habit","plan":{"kind":"boolean","targetValue":1,"unit":"","weekdays":[0,1,2,3,4,5,6],"monthDays":[],"startDate":"2026-01-01","endDate":null,"projectId":null}}`, 0)
	change(t, a, "checkin", "habit_checkin", "h:2026-10-22", `{"entry":{"value":1,"targetAtCheckin":1,"completed":true,"note":"ok","completedAt":"2026-10-22T10:00:00Z"}}`, 0)
	change(t, a, "prefs", "app_state", pageKey, `{"pref:business":true}`, 0)
	change(t, a, "rule", "card", "r", `{"title":"Rule","position":{"board":"b","parent":"","order":3},"type":{"kind":"recurrence_rule","repeatInterval":1,"repeatUnit":"day","repeatStart":"2026-01-01T08:00","repeatPolicy":null,"repeatWeekdays":[],"repeatMonthDays":[],"repeatPaused":false,"repeatPausedAt":null,"repeatDueEnabled":false,"repeatDueUnit":"day","repeatDueInterval":1,"repeatAutoAbandonEnabled":false,"repeatAutoAbandonAfter":1}}`, 0)
	change(t, a, "instance", "card", occurrenceID("r", "2026-01-02T08:00"), `{"title":"Instance","position":{"board":"b","parent":"r","order":1},"occurrence":{"rule":"r","trigger":"2026-01-02T08:00"}}`, 0)
	const credit = `{"credit":{"targetType":"card","targetId":"c","projectId":"p","minutes":3,"pomodoros":0.1,"completedAt":"2026-01-01T12:00:00Z"}}`
	for _, id := range []string{"credit1", "credit2"} {
		change(t, a, id, "focus_record", id, credit, 0)
	}
	ops := pendingV2(t, a)
	for i := len(ops) - 1; i >= 0; i-- {
		if ops[i].ID == "checkin" {
			if _, err := b.Receive(ops[i]); !errors.Is(err, syncv2.ErrMissing) {
				t.Fatal(err)
			}
		}
	}
	transfer := func() {
		for _, op := range pendingV2(t, a) {
			for range 2 {
				if _, err := b.Receive(op); err != nil {
					t.Fatal(op.ID, err)
				}
			}
		}
	}
	transfer()
	for _, s := range []*SyncStage{a, b} {
		assertV2(t, s, "SELECT count(*) FROM reminders WHERE card_id='c'", 1)
		assertV2(t, s, "SELECT count(*) FROM card_tags", 1)
		assertV2(t, s, "SELECT count(*) FROM habit_checkins WHERE target_at_checkin=1", 1)
		assertV2(t, s, "SELECT focus_minutes FROM cards WHERE id='c'", 6)
		assertV2(t, s, "SELECT content FROM cards WHERE id='n'", "Hello")
		assertV2(t, s, "SELECT json_extract(document_json,'$.blocks[0].extension') FROM note_documents WHERE note_id='n'", "kept")
		assertV2(t, s, "SELECT count(*) FROM entity_references WHERE source_id='c'", 1)
		assertV2(t, s, "SELECT count(*) FROM cards WHERE generated_by_rule_id='r'", 1)
		assertV2(t, s, "SELECT count(*) FROM sync_outbox", 0)
	}
	change(t, a, "reassign", "focus_record", "credit2", `{"credit":{"targetType":"board","targetId":"b","projectId":"p","minutes":3,"pomodoros":0.1,"completedAt":"2026-01-01T12:00:00Z"}}`, 1)
	transfer()
	assertV2(t, b, "SELECT focus_minutes FROM cards WHERE id='c'", 3)
	assertV2(t, b, "SELECT focus_minutes FROM boards WHERE id='b'", 3)
	change(t, a, "del", "focus_record", "credit1", `{"deleted":true}`, 1)
	change(t, a, "drop", "note_block", "x", `{"deleted":true}`, 1)
	change(t, a, "edit", "note_block", "x", `{"block":{"type":"paragraph","content":[]}}`, 2)
	change(t, a, "uncheck", "habit_checkin", "h:2026-10-22", `{"entry":null}`, 1)
	transfer()
	assertV2(t, b, "SELECT focus_minutes FROM cards WHERE id='c'", 0)
	assertV2(t, b, "SELECT count(*) FROM habit_checkins", 0)
	assertV2(t, b, "SELECT count(*) FROM note_blocks WHERE block_id='x'", 0)
	for _, bad := range []struct {
		k, id, key, v string
		version       int64
	}{{"card", "n", "content", `"not projection"`, 1}, {"app_state", pageKey, "pref:pageFocusTargets", "{}", 1}, {"app_state", privacyKey, "pref:test", "true", 0}, {"app_state", "theme", "pref:test", "true", 0}} {
		if _, err := a.Write("bad"+bad.id, syncv2.Entity{Kind: bad.k, Key: bad.id}, syncv2.Fields{bad.key: json.RawMessage(bad.v)}, bad.version); err == nil {
			t.Fatal(bad)
		}
	}
}
func TestSyncV2Protected(t *testing.T) {
	a, b := newStage(t, "mac"), newStage(t, "phone")
	salt := make([]byte, 16)
	key, _ := scrypt.Key([]byte("test-pass"), salt, 16384, 8, 1, 32)
	p := privacyPolicy{1, base64.StdEncoding.EncodeToString(salt), base64.StdEncoding.EncodeToString(key), []string{"p"}}
	raw, _ := json.Marshal(map[string]any{"previous": "", "value": p})
	target := syncv2.Entity{Kind: "privacy", Key: privacyKey}
	fields := syncv2.Fields{"policy": raw}
	if _, err := a.Write("privacy", target, fields, 0); err == nil {
		t.Fatal("unguarded")
	}
	if _, err := a.PrivacyStore("", "test-pass").Write("privacy", target, fields, 0); err != nil {
		t.Fatal(err)
	}
	op := pendingV2(t, a)[0]
	if _, err := b.PrivacyStore("", "wrong").Receive(op); err == nil {
		t.Fatal("wrong password")
	}
	if _, err := b.PrivacyStore("", "test-pass").Receive(op); err != nil {
		t.Fatal(err)
	}
	if _, err := b.PrivacyStore("test-pass", "test-pass").Write("stale", target, fields, 1); !errors.Is(err, syncv2.ErrStale) {
		t.Fatal(err)
	}
	data := []byte("fixture")
	name := fmt.Sprintf("%x.png", sha256.Sum256(data))
	change(t, a, "board", "board", "b", `{"title":"Board"}`, 0)
	change(t, a, "card", "card", "c", `{"title":"task","content":"yishankanban-attachment://image/`+name+`","position":{"board":"b","parent":"","order":1}}`, 0)
	if missing, err := a.MissingImages(); err != nil || len(missing) != 1 {
		t.Fatal(missing, err)
	}
	if a.AcceptImage(name, []byte("bad")) == nil || a.AcceptImage(name, data) != nil {
		t.Fatal("integrity")
	}
	if missing, err := a.MissingImages(); err != nil || len(missing) != 0 {
		t.Fatal(missing, err)
	}
}

func TestSyncV2BusinessConcurrent(t *testing.T) {
	a, b := newStage(t, "mac"), newStage(t, "phone")
	deliver := func(from, to *SyncStage) {
		for _, op := range pendingV2(t, from) {
			if _, err := to.Receive(op); err != nil {
				t.Fatal(op.ID, err)
			}
			if err := from.Ack(op); err != nil {
				t.Fatal(err)
			}
		}
	}
	change(t, a, "board", "board", "b", `{"title":"Board"}`, 0)
	change(t, a, "task", "card", "c", `{"title":"Task","position":{"board":"b","parent":"","order":1}}`, 0)
	change(t, a, "tagA", "tag", "a", `{"title":"A"}`, 0)
	change(t, a, "tagB", "tag", "b", `{"title":"B"}`, 0)
	change(t, a, "note", "card", "n", `{"title":"Note","type":{"kind":"note"},"position":{"board":"b","parent":"","order":2}}`, 0)
	change(t, a, "doc", "note_document", "n", `{"format":"blocks_v1"}`, 0)
	change(t, a, "block", "note_block", "x", `{"noteId":"n","block":{"type":"paragraph","content":[]},"placement":{"parent":"","order":1}}`, 0)
	deliver(a, b)
	change(t, a, "parentA", "tag", "a", `{"placement":{"parent":"b","order":1}}`, 1)
	change(t, b, "parentB", "tag", "b", `{"placement":{"parent":"a","order":1}}`, 1)
	change(t, a, "assignA", "card", "c", `{"tag:a":true}`, 1)
	change(t, b, "assignB", "card", "c", `{"tag:b":true}`, 1)
	change(t, a, "move", "note_block", "x", `{"placement":{"parent":"","order":4}}`, 1)
	change(t, b, "text", "note_block", "x", `{"block":{"type":"paragraph","content":[{"type":"text","text":"Edited","styles":{}}]}}`, 1)
	deliver(a, b)
	deliver(b, a)
	var root string
	if err := a.db.QueryRow("SELECT id FROM tags WHERE parent_id IS NULL").Scan(&root); err != nil {
		t.Fatal(err)
	}
	for _, s := range []*SyncStage{a, b} {
		assertV2(t, s, "SELECT count(*) FROM tags WHERE parent_id IS NULL", 1)
		assertV2(t, s, "SELECT id FROM tags WHERE parent_id IS NULL", root)
		assertV2(t, s, "SELECT count(*) FROM card_tags WHERE card_id='c'", 2)
		assertV2(t, s, "SELECT content FROM cards WHERE id='n'", "Edited")
		assertV2(t, s, "SELECT sort FROM note_block_sync WHERE block_id='x'", 4)
		assertV2(t, s, "SELECT count(*) FROM sync_conflicts", 0)
	}
	other := "a"
	if root == other {
		other = "b"
	}
	change(t, a, "break", "tag", other, `{"placement":{"parent":"","order":1}}`, 2)
	deliver(a, b)
	assertV2(t, b, "SELECT id FROM tags WHERE parent_id IS NULL", other)
	assertV2(t, b, "SELECT count(*) FROM tags WHERE parent_id IS NULL", 1)
}

func TestSyncV2ConcurrentTagDepthAndRestore(t *testing.T) {
	mac, phone := newStage(t, "mac"), newStage(t, "phone")
	send := func(a, b *SyncStage) {
		for _, op := range pendingV2(t, a) {
			if _, err := b.Receive(op); err != nil {
				t.Fatal(err)
			}
			if err := a.Ack(op); err != nil {
				t.Fatal(err)
			}
		}
	}
	for _, id := range []string{"a", "b", "c", "d"} {
		change(t, mac, "create-"+id, "tag", id, `{"title":"Label","placement":{"parent":"","order":1}}`, 0)
	}
	send(mac, phone)
	change(t, mac, "b-under-a", "tag", "b", `{"placement":{"parent":"a","order":1}}`, 1)
	change(t, mac, "c-under-b", "tag", "c", `{"placement":{"parent":"b","order":1}}`, 1)
	change(t, phone, "d-under-c", "tag", "d", `{"placement":{"parent":"c","order":1}}`, 1)
	send(mac, phone)
	send(phone, mac)
	for _, s := range []*SyncStage{mac, phone} {
		assertV2(t, s, "SELECT count(*) FROM tags WHERE id='d' AND parent_id IS NULL", 1)
		assertV2(t, s, "SELECT parent_id FROM tags WHERE id='c'", "b")
	}
	change(t, mac, "b-root", "tag", "b", `{"placement":{"parent":"","order":1}}`, 2)
	send(mac, phone)
	for _, s := range []*SyncStage{mac, phone} {
		assertV2(t, s, "SELECT parent_id FROM tags WHERE id='d'", "c")
	}
}

func TestOfflineSameTitleTagsPreserveBothMemberships(t *testing.T) {
	a, b := newStage(t, "mac"), newStage(t, "phone")
	send := func(from, to *SyncStage) {
		for _, op := range pendingV2(t, from) {
			if _, err := to.Receive(op); err != nil {
				t.Fatal(err)
			}
			if err := from.Ack(op); err != nil {
				t.Fatal(err)
			}
		}
	}
	change(t, a, "board", "board", "b", `{"title":"Board"}`, 0)
	change(t, a, "task", "card", "c", `{"title":"Task","position":{"board":"b","parent":"","order":1}}`, 0)
	send(a, b)
	change(t, a, "desktop", "tag", "a", `{"title":"Review","placement":{"parent":"","order":1}}`, 0)
	change(t, b, "mobile", "tag", "b", `{"title":"Review","placement":{"parent":"","order":1}}`, 0)
	change(t, a, "linkA", "card", "c", `{"tag:a":true}`, 1)
	change(t, b, "linkB", "card", "c", `{"tag:b":true}`, 1)
	send(a, b)
	send(b, a)
	for _, stage := range []*SyncStage{a, b} {
		assertV2(t, stage, "SELECT count(*) FROM card_tags ct JOIN tags t ON t.id=ct.tag_id WHERE ct.card_id='c' AND t.title='Review'", 2)
	}
}
