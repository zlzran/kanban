package workspace

import (
	"fmt"
	"math/rand"
	"os"
	"path/filepath"
	"strconv"
	"testing"
)

// The source is the only writer. Offline batches and repeated deliveries must
// converge to the independently maintained model without echoing changes.
func TestQADisconnectedEdits(t *testing.T) {
	if os.Getenv("YS_QA_STEPS") == "" {
		t.Skip("run npm run qa")
	}
	steps, err := strconv.Atoi(os.Getenv("YS_QA_STEPS"))
	if err != nil || steps < 1 {
		t.Fatal("invalid steps")
	}
	seed, err := strconv.ParseInt(os.Getenv("YS_QA_SEED"), 10, 64)
	if err != nil {
		t.Fatal(err)
	}
	rng := rand.New(rand.NewSource(seed))
	dir := t.TempDir()
	if root := os.Getenv("YS_QA_OUTPUT"); root != "" {
		dir, err = os.MkdirTemp(root, "devices-")
		if err != nil {
			t.Fatal(err)
		}
	}
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	path := filepath.Join(dir, "writer.sqlite")
	a, err := CreateSyncStage(path, stageWorkspace, "writer")
	check(err)
	defer func() { a.Close() }()
	b, err := CreateSyncStage(filepath.Join(dir, "reader.sqlite"), stageWorkspace, "reader")
	check(err)
	defer b.Close()
	repo := &Repository{db: a.db, writable: true}
	check(repo.ensureKernelSchema(""))
	change(t, a, "board", "board", "b", `{"title":"QA"}`, 0)
	type card struct {
		title, body string
		flag        bool
	}
	var model [12]card
	var versions [12]int64
	for i := range model {
		model[i] = card{"initial", "original", false}
		versions[i] = 1
		change(t, a, fmt.Sprintf("init-%d", i), "card", fmt.Sprint(i), fmt.Sprintf(`{"title":"initial","content":"original","position":{"board":"b","parent":"","order":%d}}`, i+1), 0)
	}
	verify := func(s *SyncStage) {
		t.Helper()
		rows, e := s.db.Query("SELECT id,title,content,flagged,record_version FROM cards")
		check(e)
		defer rows.Close()
		seen := map[int]bool{}
		for rows.Next() {
			var id int
			var got card
			var v int64
			check(rows.Scan(&id, &got.title, &got.body, &got.flag, &v))
			if id < 0 || id >= len(model) || seen[id] || got != model[id] || s == a && v != versions[id] {
				t.Fatalf("id=%d got=%+v version=%d expected=%+v versions=%v", id, got, v, model, versions)
			}
			seen[id] = true
		}
		check(rows.Err())
		if len(seen) != len(model) {
			t.Fatal("missing cards", seen)
		}
	}
	flush := func() {
		t.Helper()
		for _, op := range pendingV2(t, a) {
			_, e := b.Receive(op)
			check(e)
			if rng.Intn(3) == 0 {
				_, e = b.Receive(op)
				check(e)
			}
			check(a.Ack(op))
		}
		verify(b)
		if len(pendingV2(t, b))+len(pendingV2(t, a)) != 0 {
			t.Fatal("unexpected queue after delivery")
		}
	}
	flush()
	for n := 1; n <= steps; n++ {
		i := rng.Intn(len(model))
		next := model[i]
		cmd := fmt.Sprintf("qa-step-%08d:yc1:%013d", n, 1800000000000+n)
		patch := map[string]any{}
		switch rng.Intn(3) {
		case 0:
			next.title = "标题" + cmd
			patch["title"] = next.title
		case 1:
			next.body = "正文 📌\n" + cmd
			patch["content"] = next.body
		case 2:
			next.flag = !next.flag
			patch["flagged"] = next.flag
		}
		v := versions[i]
		action := rng.Intn(10)
		if action == 0 && v > 1 {
			v--
		}
		t.Logf("step=%d id=%d version=%d action=%d patch=%v", n, i, v, action, patch)
		if action == 1 {
			_, e := a.db.Exec("CREATE TRIGGER qa_fail BEFORE INSERT ON v2_outbox BEGIN SELECT RAISE(ABORT,'qa_fault'); END")
			check(e)
		}
		_, e := repo.PatchTaskCard(cmd, fmt.Sprint(i), v, patch)
		if action == 1 {
			if e == nil {
				t.Fatal("failed publication accepted")
			}
			_, err = a.db.Exec("DROP TRIGGER qa_fail")
			check(err)
			verify(a)
			_, e = repo.PatchTaskCard(cmd, fmt.Sprint(i), v, patch)
		}
		if v != versions[i] {
			if e != ErrConflict {
				t.Fatal("stale version", e)
			}
		} else {
			check(e)
			versions[i]++
			model[i] = next
			if action == 2 {
				_, e = repo.PatchTaskCard(cmd, fmt.Sprint(i), v, patch)
				check(e)
			}
		}
		if n%43 == 0 {
			check(a.Close())
			reopened, e := OpenSyncStage(path, "writer")
			check(e)
			a = reopened
			repo.db = a.db
		}
		verify(a)
		if n%31 == 0 || action == 3 || n == steps {
			flush()
		}
	}
	for _, s := range []*SyncStage{a, b} {
		assertV2(t, s, "PRAGMA integrity_check", "ok")
		assertV2(t, s, "SELECT count(*) FROM pragma_foreign_key_check", 0)
	}
}
