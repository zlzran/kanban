package workspace

import (
	"database/sql"
	"os"
	"path/filepath"
	"testing"
)

func TestGeneratedTodoRoundTrip(t *testing.T) {
	t.Run("inline", func(t *testing.T) { checkGeneratedTodo(t, false, false) })
	t.Run("tiptap", func(t *testing.T) { checkGeneratedTodo(t, true, false) })
}

func TestDetachKeepsGeneratedTask(t *testing.T) { checkGeneratedTodo(t, true, true) }

func checkGeneratedTodo(t *testing.T, nested, detach bool) {
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	path := filepath.Join(t.TempDir(), "todo.sqlite")
	raw, e := os.ReadFile("empty_workspace.sql")
	check(e)
	db, e := sql.Open("sqlite", path)
	check(e)
	_, e = db.Exec(string(raw) + `
 INSERT INTO metadata(key,value) VALUES('replica_id','todo-test');
 INSERT INTO projects(id,title,created_at,updated_at) VALUES('p','P','now','now');
 INSERT INTO boards(id,project_id,title,created_at,updated_at) VALUES('b','p','B','now','now');`)
	check(e)
	check(db.Close())
	r, e := OpenReadWrite(path)
	check(e)
	defer r.Close()
	dir := "dir"
	_, e = r.CreateTaskCards("create-todo-note", []Card{{ID: dir, BoardID: "b", Kind: "task", CardType: "directory", IsDirectory: true, Title: "Folder"}, {ID: "note", BoardID: "b", Kind: "note", CardType: "note", ParentID: &dir, Title: "Note"}})
	check(e)
	d, e := r.LoadNoteDocument("note")
	check(e)
	block := map[string]any{"type": "task_list_item", "id": "todo-item", "content": []any{map[string]any{"type": "text", "text": "准备｜开会"}}}
	if nested {
		block["children"] = []any{map[string]any{"id": "label", "type": "paragraph", "content": block["content"]}}
		delete(block, "content")
	}
	d.Document["blocks"] = []any{block}
	saved, e := r.SaveNoteDocument("create-todo", "note", d.Revision, d.Document, NoteChanges{ReconcileTodos: true})
	check(e)
	history, e := r.NoteHistory(NoteHistoryRequest{NoteID: "note", Action: "list"})
	check(e)
	if len(history.Items) != 1 {
		t.Fatal(history)
	}
	_, e = r.NoteHistory(NoteHistoryRequest{NoteID: "note", Action: "capture", ID: "manual", Name: "first"})
	check(e)
	_, e = r.NoteHistory(NoteHistoryRequest{NoteID: "note", Action: "rename", ID: "manual", Name: " revised "})
	check(e)
	versions, e := r.NoteHistory(NoteHistoryRequest{NoteID: "note", Action: "list"})
	check(e)
	if len(versions.Items) != 2 || versions.Items[0].Name == nil || *versions.Items[0].Name != "revised" || !versions.Items[0].Pinned {
		t.Fatal(versions)
	}
	if _, e = r.SaveNoteDocument("restore-before-todo", "note", saved.Document.Revision, nil, NoteChanges{Restore: history.Items[0].ID}); e != ErrConflict {
		t.Fatalf("should protect task binding: %v", e)
	}
	b := todoBlocks(saved.Document.Document)["todo-item"]
	id := b.target()
	verify := func(title, body, status string) int64 {
		t.Helper()
		var version int64
		check(r.db.QueryRow("SELECT record_version FROM cards WHERE id=? AND parent_id='dir' AND title=? AND content=? AND status=? AND source_note_id='note' AND source_note_block_id='todo-item'", id, title, body, status).Scan(&version))
		return version
	}
	verify("准备", "开会", "in_progress")
	// Check physical routing as well as the mixed view. Body projection must
	// never turn a note save into an independent metadata mutation.
	var projection string
	var metadataVersion int
	check(r.db.QueryRow(`SELECT n.markdown_projection,i.record_version
 FROM notes n JOIN workspace_items i ON n.id=i.id
 JOIN directories d ON d.id=i.parent_id
 JOIN workspace_items task ON task.parent_id=d.id AND task.source_note_id=i.id
 JOIN task_cards t ON t.id=task.id
 WHERE n.id='note' AND d.title='Folder' AND t.id=? AND t.title='准备' AND t.content='开会'`, id).Scan(&projection, &metadataVersion))
	if projection != saved.Document.MarkdownProjection || metadataVersion != 1 {
		t.Fatalf("unexpected note cache or metadata revision %s %d", projection, metadataVersion)
	}

	b.props()["checked"] = true
	b.primary()["content"].([]any)[0].(map[string]any)["text"] = "😀一二三四五六七八九十"
	_, e = r.SaveNoteDocument("check-todo", "note", saved.Document.Revision, saved.Document.Document, NoteChanges{ReconcileTodos: true})
	check(e)
	version := verify("😀一二三四五六七八九", "😀一二三四五六七八九十", "done")
	_, e = r.PatchTaskCard("reopen-todo", id, version, map[string]any{"title": "follow", "content": "call", "status": "staged", "executionStatus": "staged", "lifecycleStatus": "normal"})
	check(e)
	d, e = r.LoadNoteDocument("note")
	check(e)
	b = todoBlocks(d.Document)["todo-item"]
	if b.checked() || b.target() != id || noteBlockText(b.primary()) != "follow | call" {
		t.Fatal(b)
	}
	if detach {
		delete(b.props(), "boundTaskId")
		delete(b.props(), "boundTaskTitle")
		b.props()["bindingState"] = "detached"
		result, err := r.SaveNoteDocument("detach-keep-todo", "note", d.Revision, d.Document, NoteChanges{ReconcileTodos: true})
		check(err)
		version = verify("follow", "call", "staged")
		_, err = r.PatchTaskCard("independent", id, version, map[string]any{"title": "separate"})
		check(err)
		d, err = r.LoadNoteDocument("note")
		check(err)
		b = todoBlocks(d.Document)["todo-item"]
		if d.Revision != result.Document.Revision || b.target() != "" || noteBlockText(b.primary()) != "follow | call" {
			t.Fatal(b)
		}
		b.primary()["content"].([]any)[0].(map[string]any)["text"] = "edited"
		result, err = r.SaveNoteDocument("edit-detached", "note", d.Revision, d.Document, NoteChanges{ReconcileTodos: true})
		check(err)
		if todoBlocks(result.Document.Document)["todo-item"].target() != "" {
			t.Fatal("rebound")
		}
		d = result.Document
		b = todoBlocks(d.Document)["todo-item"]
		b.props()["bindingState"] = "manual"
		b.props()["boundTaskId"] = id
		result, err = r.SaveNoteDocument("manual-link", "note", d.Revision, d.Document, NoteChanges{ReconcileTodos: true})
		check(err)
		d = result.Document
		d.Document["blocks"] = append(d.Document["blocks"].([]any), map[string]any{"id": "other", "type": "task_list_item", "props": map[string]any{"bindingState": "manual", "boundTaskId": id}, "content": []any{map[string]any{"type": "text", "text": "other"}}})
		if _, err = r.SaveNoteDocument("duplicate-link", "note", d.Revision, d.Document, NoteChanges{ReconcileTodos: true}); err != ErrConflict {
			t.Fatal("duplicate link accepted", err)
		}
		d, err = r.LoadNoteDocument("note")
		check(err)
		if len(todoBlocks(d.Document)) != 1 || todoBlocks(d.Document)["todo-item"].target() != id {
			t.Fatal("binding lost")
		}
		_, err = r.CreateTaskCards("other-note-create", []Card{{ID: "other-note", BoardID: "b", Kind: "note", CardType: "note", Title: "Other"}})
		check(err)
		other, err := r.LoadNoteDocument("other-note")
		check(err)
		other.Document["blocks"] = []any{map[string]any{"id": "another", "type": "task_list_item", "props": map[string]any{"bindingState": "manual", "boundTaskId": id}, "content": []any{map[string]any{"type": "text", "text": "other"}}}}
		if _, err = r.SaveNoteDocument("claim-other-task", "other-note", other.Revision, other.Document, NoteChanges{ReconcileTodos: true}); err != ErrConflict {
			t.Fatal("other note claimed task", err)
		}
		d.Document["blocks"] = []any{}
		result, err = r.SaveNoteDocument("delete-manual-todo", "note", d.Revision, d.Document, NoteChanges{ReconcileTodos: true})
		check(err)
		if len(result.DeletedBoundTasks) != 0 {
			t.Fatal("manual target deleted")
		}
		verify("separate", "call", "staged")
		return
	}
	d.Document["blocks"] = []any{}
	_, e = r.db.Exec("CREATE TRIGGER fail_todo BEFORE UPDATE ON workspace_items WHEN NEW.status='deleted' BEGIN SELECT RAISE(ABORT,'rollback'); END")
	check(e)
	if _, e = r.SaveNoteDocument("remove-todo", "note", d.Revision, d.Document, NoteChanges{ReconcileTodos: true, Removed: []RemovedTodo{{BlockID: "todo-item", TaskID: id}}}); e == nil {
		t.Fatal("expected rollback")
	}
	restored, e := r.LoadNoteDocument("note")
	check(e)
	if restored.Revision != d.Revision || todoBlocks(restored.Document)["todo-item"].target() != id {
		t.Fatal("partial removal")
	}
	verify("follow", "call", "staged")
	_, e = r.db.Exec("DROP TRIGGER fail_todo")
	check(e)
	_, e = r.SaveNoteDocument("remove-todo", "note", d.Revision, d.Document, NoteChanges{ReconcileTodos: true, Removed: []RemovedTodo{{BlockID: "todo-item", TaskID: id}}})
	check(e)
	verify("follow", "call", "deleted")
	// An ordinary task manually linked to a todo must survive block removal,
	// even when the workspace trigger sets its source columns.
	_, e = r.CreateTaskCards("manual-create", []Card{{ID: "manual", BoardID: "b", Kind: "task", CardType: "task", Title: "Manual"}})
	check(e)
	d, e = r.LoadNoteDocument("note")
	check(e)
	block["props"] = map[string]any{"boundTaskId": "manual"}
	d.Document["blocks"] = []any{block}
	manual, e := r.SaveNoteDocument("manual-link", "note", d.Revision, d.Document, NoteChanges{ReconcileTodos: true})
	check(e)
	manual.Document.Document["blocks"] = []any{}
	_, e = r.SaveNoteDocument("manual-remove", "note", manual.Document.Revision, manual.Document.Document, NoteChanges{ReconcileTodos: true})
	check(e)
	var count int
	check(r.db.QueryRow("SELECT count(*) FROM cards WHERE id='manual' AND lifecycle_status='normal'").Scan(&count))
	if count != 1 {
		t.Fatal("manual target was deleted")
	}
	d, e = r.LoadNoteDocument("note")
	check(e)
	delete(block, "props")
	block["id"] = "new-todo"
	d.Document["blocks"] = []any{block}
	again, e := r.SaveNoteDocument("another-todo", "note", d.Revision, d.Document, NoteChanges{ReconcileTodos: true})
	check(e)
	target := todoBlocks(again.Document.Document)["new-todo"].target()
	_, e = r.PatchTaskCard("delete-from-task", target, 1, map[string]any{"status": "deleted", "lifecycleStatus": "deleted", "executionStatus": "in_progress", "statusBeforeDelete": "in_progress"})
	check(e)
	d, e = r.LoadNoteDocument("note")
	check(e)
	detached := todoBlocks(d.Document)["new-todo"]
	if detached.target() != "" || detached.props()["bindingState"] != "deleted" || noteBlockText(detached.primary()) != "准备｜开会" {
		t.Fatal(detached)
	}

}

func TestTodoFieldsShortTitle(t *testing.T) {
	for _, tc := range []struct{ input, title, body string }{
		{"  买牛奶  ", "买牛奶", ""},
		{"😀一二三四五六七八九", "😀一二三四五六七八九", ""},
		{"😀一二三四五六七八九十", "😀一二三四五六七八九", "😀一二三四五六七八九十"},
		{"标题｜标题", "标题", "标题"},
		{"标题|内容", "标题", "内容"},
	} {
		if title, body := todoFields(tc.input); title != tc.title || body != tc.body {
			t.Errorf("%q produced %q, %q", tc.input, title, body)
		}
	}
}
