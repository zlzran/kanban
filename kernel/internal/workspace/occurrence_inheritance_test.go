package workspace

import (
	"path/filepath"
	"testing"
)

func TestSlotInheritance(t *testing.T) {
	for _, full := range []bool{false, true} {
		t.Run(map[bool]string{true: "full", false: "compact"}[full], func(t *testing.T) { testSlotInheritance(t, full) })
	}
}
func testSlotInheritance(t *testing.T, full bool) {
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	a, b := openSlotFixture(t, "first"), openSlotFixture(t, "second")
	for _, r := range []*Repository{a, b} {
		_, e := r.db.Exec(`UPDATE metadata SET value='slots2-test' WHERE key='sync_v2_generation';
 INSERT INTO v2_fields VALUES('card','rule','position',CAST('{"board":"board","parent":"","order":0}' AS BLOB),0,0,'baseline','baseline');
 INSERT INTO v2_fields VALUES('card','rule','tag:t',CAST('true' AS BLOB),0,0,'baseline','baseline');
 UPDATE cards SET content='first',flagged=1 WHERE id='rule';
 INSERT INTO tags(id,title,created_at,updated_at) VALUES('t','test','2020','2020');
 INSERT INTO card_tags(card_id,tag_id) VALUES('rule','t')`)
		check(e)
		if full {
			_, e = r.db.Exec("UPDATE cards SET repeat_auto_abandon_enabled=1,repeat_auto_abandon_after=10000 WHERE id='rule'")
			check(e)
		}
	}
	result, e := a.ExpandRecurrenceRule("generate", "rule", 1, "2020-01-02T00:00:00Z", 3)
	check(e)
	id := result.Cards[0].ID
	usage := TagCardQuery{TaggedOnly: true, IncludeTagSetCounts: true, Statuses: []string{"waiting", "staged", "in_progress", "done", "abandoned"}, Now: "2020-01-02T00:00:00Z"}
	stats, e := a.LoadTagCards(usage)
	check(e)
	usage.IncludeTagSetCounts = false
	count, e := a.CountTagCards(usage)
	check(e)
	if count < 3 || stats.Total != count || len(stats.TagSetCounts) != 1 || stats.TagSetCounts[0].Count != count {
		t.Fatalf("slot usage %v vs %d", stats, count)
	}
	turn := mixedExchange(t, map[string][]byte{}, check)
	pump := func(r *Repository) {
		for i := 0; i < 40; i++ {
			if !turn(&SyncStage{Store: r.v2}) {
				return
			}
		}
		t.Fatal("sync")
	}
	sync := func() { pump(a); pump(b); pump(a); pump(b) }
	read := func(r *Repository, key string) Card {
		t.Helper()
		tx, e := r.db.Begin()
		check(e)
		defer tx.Rollback()
		c, e := readTaskCardTx(tx, key)
		check(e)
		return c
	}
	patch := func(r *Repository, cmd, key string, p map[string]any) {
		t.Helper()
		_, e := r.PatchTaskCard("instance-"+cmd, key, read(r, key).RecordVersion, p)
		check(e)
	}
	verify := func(r *Repository, title, body string, flag bool, tags int) {
		t.Helper()
		c := read(r, id)
		if c.Title != title || c.Content != body || c.Flagged != flag || len(c.TagIDs) != tags {
			t.Fatalf("got %q %q %v %v", c.Title, c.Content, c.Flagged, c.TagIDs)
		}
	}
	verify(a, "Daily review", "first", true, 1)
	initial, e := a.LoadCardEntities([]string{id})
	check(e)
	if len(initial) != 1 || initial[0].InstanceOverrides == nil || len(*initial[0].InstanceOverrides) != 0 {
		t.Fatal("missing inheritance marker")
	}
	sync()
	verify(b, "Daily review", "first", true, 1)
	patch(b, "edit", id, map[string]any{"content": "", "flagged": false, "removeTagIds": []any{"t"}})
	sync()
	patch(a, "parent", "rule", map[string]any{"title": "second", "content": "body"})
	sync()
	for _, r := range []*Repository{a, b} {
		verify(r, "second", "", false, 0)
	}
	path := filepath.Join(t.TempDir(), "inherit-bootstrap.sqlite")
	check(b.RestoreBootstrap(path, nil))
	restored, err := OpenReadWrite(path)
	check(err)
	defer restored.Close()
	verify(restored, "second", "", false, 0)
	inherited, err := restored.LoadCardEntities([]string{id})
	check(err)
	if len(inherited) != 1 || inherited[0].InstanceOverrides == nil || len(*inherited[0].InstanceOverrides) != 3 {
		t.Fatal("bootstrap lost override state")
	}
	if _, err = restored.PatchTaskCard("stale-restore", id, 1, map[string]any{"restoreInheritance": "content"}); err == nil {
		t.Fatal("accepted stale reset")
	}
	verify(restored, "second", "", false, 0)
	patch(a, "reset", id, map[string]any{"content": nil, "flagged": nil, "tagIds": nil})
	sync()
	for _, r := range []*Repository{a, b} {
		verify(r, "second", "body", true, 1)
		refs, err := r.SearchReferenceTargets("body", 10)
		check(err)
		if len(refs) != 4 {
			t.Fatalf("missing inherited references: %d", len(refs))
		}
		var n int
		check(r.db.QueryRow("SELECT count(*) FROM task_cards WHERE id=? AND title='' AND content=''", id).Scan(&n))
		if n != 1 {
			t.Fatal("copied inherited text")
		}
	}
	patch(b, "independent-title", id, map[string]any{"title": "personal", "status": "done", "executionStatus": "done", "lifecycleStatus": "normal", "statusChangedAt": "2020-01-02T00:01:00Z"})
	sync()
	patch(a, "parent-changed", "rule", map[string]any{"title": "new", "content": "changed", "removeTagIds": []any{"t"}})
	sync()
	for _, r := range []*Repository{a, b} {
		verify(r, "personal", "changed", true, 0)
		if read(r, id).Status != "done" {
			t.Fatal("lost completion")
		}
	}
	patch(a, "reset-title", id, map[string]any{"restoreInheritance": "title"})
	sync()
	verify(b, "new", "changed", true, 0)
	override := func(key string, value any) map[string]any {
		return map[string]any{"reapplyOverride": map[string]any{key: value}}
	}
	patch(a, "undo-title", id, override("title", map[string]any{"title": "personal", "titleAutoGenerated": false}))
	sync()
	verify(b, "personal", "changed", true, 0)
	patch(a, "redo-title", id, map[string]any{"restoreInheritance": "title"})
	patch(a, "undo-tags", id, override("tagIds", []any{"t"}))
	sync()
	verify(b, "new", "changed", true, 1)
	patch(a, "redo-tags", id, map[string]any{"restoreInheritance": "tagIds"})
	patch(a, "undo-empty-body", id, override("content", ""))
	patch(a, "undo-importance", id, override("flagged", false))
	sync()
	verify(b, "new", "", false, 0)
	if _, err := a.PatchTaskCard("overwritten-override", id, read(a, id).RecordVersion, override("flagged", true)); err != ErrConflict {
		t.Fatal("overwrote an explicit value", err)
	}
	patch(a, "redo-empty-body", id, map[string]any{"restoreInheritance": "content"})
	patch(a, "redo-importance", id, map[string]any{"restoreInheritance": "flagged"})
	patch(a, "same-as-parent", id, override("content", "changed"))
	sync()
	patch(b, "parent-content", "rule", map[string]any{"content": "updated again"})
	sync()
	verify(a, "new", "changed", true, 0)
	patch(a, "redo-same-as-parent", id, map[string]any{"restoreInheritance": "content"})
	sync()
	verify(b, "new", "updated again", true, 0)
	_, e = a.SaveCardReminderSettings("rule", []ReminderSpec{{Anchor: "start", OffsetMinutes: 5}})
	check(e)
	sync()
	_, e = b.SaveCardReminderSettings(id, []ReminderSpec{})
	check(e)
	sync()
	specs, e := a.LoadCardReminderSettings(id)
	check(e)
	if len(specs) != 0 {
		t.Fatal("empty reminder override lost")
	}
	patch(a, "reset-reminders", id, map[string]any{"restoreInheritance": "reminders"})
	sync()
	specs, e = b.LoadCardReminderSettings(id)
	check(e)
	if len(specs) != 1 || specs[0].OffsetMinutes != 5 {
		t.Fatal("reminder reset failed", specs)
	}
	patch(a, "undo-reminders", id, override("reminders", []any{}))
	sync()
	specs, e = b.LoadCardReminderSettings(id)
	check(e)
	if len(specs) != 0 {
		t.Fatal("lost explicit empty reminder override", specs)
	}
	if _, err := a.PatchTaskCard("stale-reminder-reset", id, read(a, id).RecordVersion, map[string]any{"restoreInheritance": "reminders", "expectedReminders": []any{map[string]any{"anchor": "start", "offsetMinutes": 5}}}); err != ErrConflict {
		t.Fatal(err)
	}
	patch(a, "redo-reminders", id, map[string]any{"restoreInheritance": "reminders", "expectedReminders": []any{}})
	sync()
	specs, e = b.LoadCardReminderSettings(id)
	check(e)
	if len(specs) != 1 {
		t.Fatal(specs)
	}
}

// A metadata change alone cannot safely convert an old run. Existing titles
// may be snapshots of renamed or independently edited tasks.
func TestSlotInheritanceRefusesMixedGeneration(t *testing.T) {
	r := openSlotFixture(t, "legacy")
	result, err := r.ExpandRecurrenceRule("original-run", "rule", 1, "2020-01-02T00:00:00Z", 2)
	if err != nil {
		t.Fatal(err)
	}
	id := result.Cards[0].ID
	if _, err = r.PatchTaskCard("prior-override", id, 1, map[string]any{"title": "keep", "content": "private copy"}); err != nil {
		t.Fatal(err)
	}
	if _, err = r.db.Exec("UPDATE metadata SET value='slots2-test' WHERE key='sync_v2_generation'"); err != nil {
		t.Fatal(err)
	}
	if _, err = r.ExpandRecurrenceRule("unsafe-switch", "rule", 1, "2020-01-03T00:00:00Z", 3); err == nil {
		t.Fatal("accepted mixed slot generations")
	}
	var unchanged, total int
	if err = r.db.QueryRow("SELECT count(*),sum(id=? AND title='keep' AND content='private copy') FROM cards WHERE repeat_instance=1", id).Scan(&total, &unchanged); err != nil || unchanged != 1 || total != 2 {
		t.Fatal(total, unchanged, err)
	}
}
