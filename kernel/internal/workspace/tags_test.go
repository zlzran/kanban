package workspace

import (
	"database/sql"
	"errors"
	"path/filepath"
	"testing"

	_ "modernc.org/sqlite"
)

func TestTagCommandsAreIdempotentVersionedAndEvented(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "tags.sqlite")
	createTagFixture(t, filename)
	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()

	created, err := repository.CreateTag("command-create-1", Tag{ID: "tag-1", Title: "Important", Sort: 1})
	if err != nil {
		t.Fatal(err)
	}
	if created.Tag.RecordVersion != 1 || created.Event == nil || created.Event.Sequence != 1 {
		t.Fatalf("unexpected create result: %#v", created)
	}
	replayed, err := repository.CreateTag("command-create-1", Tag{ID: "different", Title: "Ignored", Sort: 9})
	if err != nil {
		t.Fatal(err)
	}
	if replayed.Tag.ID != "tag-1" || replayed.Event == nil || replayed.Event.EventID != created.Event.EventID {
		t.Fatalf("command was not idempotent: %#v", replayed)
	}

	patched, err := repository.PatchTag("command-patch-1", "tag-1", 1, map[string]any{"title": "Urgent", "sort": float64(2)})
	if err != nil {
		t.Fatal(err)
	}
	if patched.Tag.RecordVersion != 2 || patched.Tag.Title != "Urgent" || patched.Event == nil || patched.Event.Sequence != 2 {
		t.Fatalf("unexpected patch result: %#v", patched)
	}
	replayedPatch, err := repository.PatchTag("command-patch-1", "tag-1", 1, map[string]any{"title": "Wrong"})
	if err != nil || replayedPatch.Tag.Title != "Urgent" || replayedPatch.Event == nil || replayedPatch.Event.EventID != patched.Event.EventID {
		t.Fatalf("patch replay changed outcome: %#v %v", replayedPatch, err)
	}

	_, err = repository.PatchTag("command-stale-1", "tag-1", 1, map[string]any{"title": "Stale"})
	if !errors.Is(err, ErrConflict) {
		t.Fatalf("expected version conflict, got %v", err)
	}
	events, err := repository.ListEvents(0, 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 2 || events[0].Operation != "created" || events[1].Operation != "updated" {
		t.Fatalf("unexpected events: %#v", events)
	}
	var operation string
	var entityVersion int64
	if err := repository.db.QueryRow(`SELECT operation,entity_version FROM sync_outbox WHERE coalesce_key='tag:tag-1'`).Scan(&operation, &entityVersion); err != nil {
		t.Fatal(err)
	}
	if operation != "upsert" || entityVersion != 2 {
		t.Fatalf("unexpected sync outbox: %s v%d", operation, entityVersion)
	}
}

func TestReadOnlyWorkspaceRejectsTagWrites(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "tags.sqlite")
	createTagFixture(t, filename)
	repository, err := OpenReadOnly(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	_, err = repository.CreateTag("command-create-1", Tag{ID: "tag-1", Title: "Tag"})
	if !errors.Is(err, ErrReadOnly) {
		t.Fatalf("expected read-only error, got %v", err)
	}
}

func TestListTagsReturnsActiveHierarchyInStableOrder(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "tag-list.sqlite")
	createTagFixture(t, filename)
	repository, err := OpenReadWrite(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	parent := "parent"
	deletedAt := "2026-10-07T00:00:00Z"
	for _, tag := range []Tag{
		{ID: parent, Title: "Parent", Sort: 1},
		{ID: "child", Title: "Child", ParentID: &parent, Sort: 2},
		{ID: "deleted", Title: "Deleted", Sort: 0, DeletedAt: &deletedAt},
	} {
		if _, err := repository.CreateTag("create-"+tag.ID, tag); err != nil {
			t.Fatal(err)
		}
	}
	tags, err := repository.ListTags()
	if err != nil {
		t.Fatal(err)
	}
	if len(tags) != 2 || tags[0].ID != parent || tags[1].ID != "child" || tags[1].ParentID == nil || *tags[1].ParentID != parent {
		t.Fatalf("unexpected active tags: %#v", tags)
	}
}

func createTagFixture(t *testing.T, filename string) {
	t.Helper()
	createFixture(t, filename)
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, err = db.Exec(`CREATE TABLE tags (
		id TEXT PRIMARY KEY, title TEXT NOT NULL, title_auto_generated INTEGER NOT NULL DEFAULT 0,
		parent_id TEXT, sort REAL NOT NULL DEFAULT 0, record_version INTEGER NOT NULL DEFAULT 1,
		sync_revision INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
		CREATE TABLE sync_outbox (operation_id TEXT PRIMARY KEY,entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,
		operation TEXT NOT NULL,payload_json TEXT NOT NULL,created_at TEXT NOT NULL,synced_at TEXT,coalesce_key TEXT,
		base_revision INTEGER NOT NULL DEFAULT 0,entity_version INTEGER NOT NULL DEFAULT 1,device_id TEXT,
		retry_count INTEGER NOT NULL DEFAULT 0,next_attempt_at TEXT,last_error TEXT);
		CREATE UNIQUE INDEX idx_sync_outbox_pending_entity ON sync_outbox(coalesce_key) WHERE synced_at IS NULL AND coalesce_key IS NOT NULL;`)
	if err != nil {
		t.Fatal(err)
	}
}

func TestTagTreeWriteGuards(t *testing.T) {
	path := filepath.Join(t.TempDir(), "tree.sqlite")
	createTagFixture(t, path)
	r, err := OpenReadWrite(path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	a, b, c := "A", "B", "C"
	for _, tag := range []Tag{{ID: a, Title: a}, {ID: b, Title: b, ParentID: &a}, {ID: c, Title: c, ParentID: &b}} {
		if _, e := r.CreateTag("tree-add-"+tag.ID, tag); e != nil {
			t.Fatal(e)
		}
	}
	for _, id := range []string{a, b, c, "missing"} {
		if _, e := r.PatchTag("tree-link-"+id, a, 1, map[string]any{"parentId": id}); !errors.Is(e, ErrInvalidTag) {
			t.Fatalf("accepted parent %s: %v", id, e)
		}
	}
	if _, e := r.CreateTag("tree-fourth", Tag{ID: "D", Title: "D", ParentID: &c}); !errors.Is(e, ErrInvalidTag) {
		t.Fatal(e)
	}
	sibling, e := r.CreateTag("tree-sibling", Tag{ID: "E", Title: "E", ParentID: &a})
	if e != nil || sibling.Tag.Sort != 1 {
		t.Fatal(sibling, e)
	}
	if _, e := r.PatchTag("tree-delete", a, 1, map[string]any{"deletedAt": "2026-12-27T01:00:00Z"}); e != nil {
		t.Fatal(e)
	}
	if _, e := r.CreateTag("tree-hidden", Tag{ID: "F", Title: "F", ParentID: &a}); !errors.Is(e, ErrInvalidTag) {
		t.Fatal(e)
	}
	if _, e := r.PatchTag("tree-restore", a, 2, map[string]any{"deletedAt": nil}); e != nil {
		t.Fatal(e)
	}
	child, e := readTag(r.db, b)
	if e != nil || child.ParentID == nil || *child.ParentID != a {
		t.Fatal(child, e)
	}
}

func TestTagDropPositionsAndSubtree(t *testing.T) {
	path := filepath.Join(t.TempDir(), "drop.sqlite")
	createTagFixture(t, path)
	r, err := OpenReadWrite(path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	a, b := "A", "B"
	for _, tag := range []Tag{{ID: a, Title: a}, {ID: b, Title: b, ParentID: &a}, {ID: "C", Title: "C", ParentID: &b}, {ID: "D", Title: "D"}, {ID: "E", Title: "E"}} {
		if _, e := r.CreateTag("drop-add-"+tag.ID, tag); e != nil {
			t.Fatal(e)
		}
	}
	move := func(cmd, id, target, place string, v int64) (Tag, error) {
		result, e := r.PatchTag(cmd, id, v, map[string]any{"moveTargetId": target, "movePlacement": place})
		return result.Tag, e
	}
	for _, target := range []string{"C", "D"} {
		if _, e := move("drop-invalid-"+target, a, target, "inside", 1); !errors.Is(e, ErrInvalidTag) {
			t.Fatal(target, e)
		}
	}
	before, e := move("drop-before", "E", "A", "before", 1)
	if e != nil || before.Sort >= 0 {
		t.Fatal(before, e)
	}
	after, e := move("drop-after", "E", "A", "after", 2)
	if e != nil || after.Sort <= 0 || after.Sort >= 1 {
		t.Fatal(after, e)
	}
	inside, e := move("drop-inside", b, "D", "inside", 1)
	if e != nil || inside.ParentID == nil || *inside.ParentID != "D" {
		t.Fatal(inside, e)
	}
	if _, e := move("drop-stale", b, a, "after", 1); !errors.Is(e, ErrConflict) {
		t.Fatal(e)
	}
	up, e := move("drop-promote", b, "D", "after", 2)
	if e != nil || up.ParentID != nil || up.Sort <= 1 {
		t.Fatal(up, e)
	}
	child, e := readTag(r.db, "C")
	if e != nil || child.ParentID == nil || *child.ParentID != b || child.RecordVersion != 1 {
		t.Fatal(child, e)
	}
}

func TestDuplicateTagSiblingRollback(t *testing.T) {
	file := filepath.Join(t.TempDir(), "siblings.sqlite")
	createTagFixture(t, file)
	repo, err := OpenReadWrite(file)
	if err != nil {
		t.Fatal(err)
	}
	defer repo.Close()
	root := "root"
	for _, tag := range []Tag{{ID: root, Title: "Home"}, {ID: "other", Title: "Work"}, {ID: "child", Title: "Work", ParentID: &root}} {
		if _, err = repo.CreateTag("create-sibling-"+tag.ID, tag); err != nil {
			t.Fatal(err)
		}
	}
	if _, err = repo.CreateTag("create-duplicate", Tag{ID: "dup", Title: " work "}); !errors.Is(err, ErrInvalidTag) {
		t.Fatal(err)
	}
	if _, err = repo.PatchTag("rename-duplicate", root, 1, map[string]any{"title": "Work"}); !errors.Is(err, ErrInvalidTag) {
		t.Fatal(err)
	}
	if _, err = repo.PatchTag("move-duplicate", "child", 1, map[string]any{"parentId": nil}); !errors.Is(err, ErrInvalidTag) {
		t.Fatal(err)
	}
	child, err := readTag(repo.db, "child")
	if err != nil || child.RecordVersion != 1 || child.ParentID == nil || *child.ParentID != root {
		t.Fatalf("failed move changed child %v %v", child, err)
	}
}

func TestTagMergeAndBranchGuard(t *testing.T) {
	r := openSlotFixture(t, "tagmerge")
	_, e := r.db.Exec(`INSERT INTO tags(id,title,created_at,updated_at) VALUES('a','A','2020','2020'),('b','B','2020','2020'),('c','C','2020','2020'); UPDATE tags SET parent_id='b' WHERE id='c'; INSERT INTO card_tags(card_id,tag_id) VALUES('rule','a'),('rule','b')`)
	if e != nil {
		t.Fatal(e)
	}
	a, e := readTag(r.db, "a")
	if e != nil {
		t.Fatal(e)
	}
	patch := map[string]any{"mergeInto": "b", "sourceTitle": "A", "targetTitle": "B"}
	for i := 0; i < 2; i++ {
		if _, e = r.PatchTag("merge-verified", "a", a.RecordVersion, patch); e != nil {
			t.Fatal(e)
		}
	}
	var tags string
	if e = r.db.QueryRow("SELECT group_concat(tag_id) FROM card_tags WHERE card_id='rule'").Scan(&tags); e != nil || tags != "b" {
		t.Fatal(tags, e)
	}
	b, _ := readTag(r.db, "b")
	if _, e = r.PatchTag("stale-branch", "b", b.RecordVersion, map[string]any{"sourceTitle": "B", "deleteBranch": "[]"}); !errors.Is(e, ErrConflict) {
		t.Fatal(e)
	}
	if _, e = r.PatchTag("delete-branch", "b", b.RecordVersion, map[string]any{"sourceTitle": "B", "deleteBranch": `["c"]`}); e != nil {
		t.Fatal(e)
	}
	c, _ := readTag(r.db, "c")
	if c.DeletedAt == nil {
		t.Fatal("child not deleted")
	}
}

func TestTagMergeWithDeletedNotes(t *testing.T) {
	for _, pair := range [][2]string{{"开发中", "测试中"}, {"测试中", "开发中"}} {
		t.Run(pair[0], func(t *testing.T) {
			r := openSlotFixture(t, "tagnotes")
			_, err := r.db.Exec(`INSERT INTO tags(id,title,created_at,updated_at) VALUES('p','进度','2020','2020'),('a',?,'2020','2020'),('b',?,'2020','2020');
 UPDATE tags SET parent_id='p' WHERE id IN ('a','b');
 INSERT INTO cards(id,board_id,title,card_type,kind,status,lifecycle_status,deleted_at,created_at,updated_at) VALUES('trash','board','保留','note','note','deleted','deleted','2021','2020','2021');
 INSERT INTO card_tags(card_id,tag_id) VALUES('rule','a'),('trash','a'),('trash','p')`, pair[0], pair[1])
			if err != nil {
				t.Fatal(err)
			}
			a, err := readTag(r.db, "a")
			if err != nil {
				t.Fatal(err)
			}
			if _, err = r.PatchTag("merge-notes", "a", a.RecordVersion, map[string]any{"mergeInto": "b", "sourceTitle": pair[0], "targetTitle": pair[1]}); err != nil {
				t.Fatal(err)
			}
			var n int
			err = r.db.QueryRow(`SELECT count(*) FROM cards c JOIN card_tags ct ON ct.card_id=c.id WHERE (c.id='trash' AND c.title='保留' AND c.lifecycle_status='deleted' AND c.deleted_at='2021' AND ct.tag_id IN ('b','p')) OR (c.id='rule' AND ct.tag_id='b')`).Scan(&n)
			if err != nil || n != 3 {
				t.Fatal(n, err)
			}
		})
	}
}

func TestTagMergeSingleChoiceApproval(t *testing.T) {
	r := openSlotFixture(t, "tags-release")
	_, err := r.db.Exec(`INSERT INTO tags(id,title,created_at,updated_at) VALUES('p','进度','2020','2020'),('a','待处理','2020','2020'),('b','测试中','2020','2020'),('c','开发中','2020','2020');UPDATE tags SET parent_id='p' WHERE id IN ('b','c');INSERT INTO cards(id,board_id,title,card_type,kind,created_at,updated_at) VALUES('t','board','Test','task','task','2020','2020');INSERT INTO card_tags(card_id,tag_id) VALUES('t','a'),('t','c'),('t','p')`)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = r.PatchAppState("tag_preferences", map[string]any{"p": "#168578|1"}); err != nil {
		t.Fatal(err)
	}
	a, err := readTag(r.db, "a")
	if err != nil {
		t.Fatal(err)
	}
	patch := map[string]any{"sourceTitle": "待处理", "targetTitle": "测试中", "mergeInto": "b"}
	preview, err := r.TagMergeImpact("a", "b")
	if err != nil || preview.MergeConflictCount != 1 || preview.MergeApproval == "" {
		t.Fatal(preview, err)
	}
	if _, err = r.PatchTag("release-merge", "a", a.RecordVersion, patch); !errors.Is(err, ErrConflict) {
		t.Fatal(err)
	}
	patch["mergeApproval"] = preview.MergeApproval
	if _, err = r.db.Exec("DELETE FROM card_tags WHERE card_id='t' AND tag_id='p'"); err != nil {
		t.Fatal(err)
	}
	if _, err = r.PatchTag("release-merge", "a", a.RecordVersion, patch); !errors.Is(err, ErrConflict) {
		t.Fatal("same count changed membership", err)
	}
	next, err := r.TagMergeImpact("a", "b")
	if err != nil || next.MergeConflictCount != 1 || next.MergeApproval == preview.MergeApproval {
		t.Fatal(next, err)
	}
	patch["mergeApproval"] = next.MergeApproval
	for i := 0; i < 2; i++ {
		if _, err = r.PatchTag("release-merge", "a", a.RecordVersion, patch); err != nil {
			t.Fatal(err)
		}
	}
	var values string
	if err = r.db.QueryRow("SELECT group_concat(title) FROM card_tags JOIN tags ON tags.id=tag_id WHERE card_id='t' AND tags.deleted_at IS NULL").Scan(&values); err != nil {
		t.Fatal(err)
	}
	t.Log(values)
	if values != "测试中" {
		t.Fatal("single choice conflict")
	}
}
