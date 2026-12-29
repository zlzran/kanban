package workspace

import (
	"fmt"
	"path/filepath"
	"testing"
)

func TestJournalRetentionAcrossReopen(t *testing.T) {
	path := filepath.Join(t.TempDir(), "writer")
	s, e := CreateSyncStage(path, stageWorkspace, "writer")
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	check(e)
	defer func() {
		if s != nil {
			s.Close()
		}
	}()
	check(s.CompactCards())
	repo := &Repository{db: s.db, writable: true}
	check(repo.ensureKernelSchema(""))
	change(t, s, "board", "board", "b", `{"title":"QA"}`, 0)
	change(t, s, "card", "card", "c", `{"title":"initial","content":"original","position":{"board":"b","parent":"","order":1}}`, 0)
	id := func(n int) string { return fmt.Sprintf("edit-%d:yc1:%013d", n, 1800000000000+n) }
	patch := func(cmd string, version int64, title string) error {
		_, err := repo.PatchTaskCard(cmd, "c", version, map[string]any{"title": title})
		return err
	}
	check(patch("legacy-id", 1, "legacy-id"))
	for n := 1; n <= 520; n++ {
		check(patch(id(n), int64(n+1), fmt.Sprint(n)))
	}
	assertV2(t, s, "SELECT COUNT(*) FROM kernel_commands", 257)
	assertV2(t, s, "SELECT COUNT(*) FROM kernel_events", 512)
	check(s.Close())
	s, e = OpenSyncStage(path, "writer")
	check(e)
	repo = &Repository{db: s.db, writable: true}
	check(repo.ensureKernelSchema(""))
	check(patch(id(520), 521, "520"))
	check(patch("legacy-id", 1, "legacy-id"))
	if patch(id(1), 522, "unsafe") == nil {
		t.Fatal("replayed retired command")
	}
	assertV2(t, s, "SELECT title FROM cards WHERE id='c'", "520")
	assertV2(t, s, "SELECT MAX(sequence) FROM kernel_events", 521)
	events, e := repo.ListEvents(1, 1)
	check(e)
	if len(events) != 1 || events[0].Sequence != 10 {
		t.Fatal(events)
	}
	check(patch(id(521), 522, "fresh"))
	assertV2(t, s, "SELECT title FROM cards WHERE id='c'", "fresh")
}

func TestLegacyCommandUpgrade(t *testing.T) {
	s := newStage(t, "old")
	repo := &Repository{db: s.db, writable: true}
	if err := repo.ensureKernelSchema(""); err != nil {
		t.Fatal(err)
	}
	change(t, s, "board", "board", "b", `{"title":"QA"}`, 0)
	change(t, s, "card", "card", "c", `{"title":"before","position":{"board":"b","parent":"","order":1}}`, 0)
	if _, e := s.db.Exec(`DROP TRIGGER kernel_legacy_fence;
 WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<100000)
 INSERT INTO kernel_commands SELECT 'legacy-id-'||n,'{}','same' FROM ids`); e != nil {
		t.Fatal(e)
	}
	for i := 0; i < 2; i++ {
		if e := repo.ensureKernelSchema(""); e != nil {
			t.Fatal(e)
		}
		assertV2(t, s, "SELECT count(*) FROM kernel_commands", 256)
		assertV2(t, s, "SELECT count(*) FROM kernel_commands WHERE command_id='legacy-id-100000'", 1)
	}
	if _, e := repo.PatchTaskCard("legacy-id-1", "c", 1, map[string]any{"title": "unsafe"}); !IsRetiredCommand(e) {
		t.Fatal("old request executed")
	}
	assertV2(t, s, "SELECT title FROM cards WHERE id='c'", "before")
	assertV2(t, s, "SELECT count(*) FROM kernel_events", 0)
	assertV2(t, s, "SELECT count(*) FROM v2_outbox", 2)
	if _, e := repo.PatchTaskCard("new:yc1:1800000000001", "c", 1, map[string]any{"title": "ok"}); e != nil {
		t.Fatal(e)
	}
	assertV2(t, s, "SELECT title FROM cards WHERE id='c'", "ok")
}
