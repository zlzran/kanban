package workspace

import (
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestNoteGroupHistory(t *testing.T) {
	for _, imported := range []bool{false, true} {
		name := "plain"
		if imported {
			name = "markdown"
		}
		t.Run(name, func(t *testing.T) {
			check := func(err error) {
				t.Helper()
				if err != nil {
					t.Fatal(err)
				}
			}
			path := filepath.Join(t.TempDir(), "history.sqlite")
			schema, err := os.ReadFile("empty_workspace.sql")
			check(err)
			db, err := sql.Open("sqlite", path)
			check(err)
			_, err = db.Exec(string(schema) + "INSERT INTO metadata(key,value) VALUES('replica_id','history-test'); INSERT INTO projects(id,title,created_at,updated_at) VALUES('p','P','now','now'); INSERT INTO boards(id,project_id,title,created_at,updated_at) VALUES('b','p','B','now','now');")
			check(err)
			check(db.Close())
			r, err := OpenReadWrite(path)
			check(err)
			defer r.Close()
			deleted := map[string]any{"deletedAt": "2026-01-01T00:00:00Z"}
			if _, err := r.PatchProjectChecked("history-project-used", "p", 1, deleted, true); err != ErrConflict {
				t.Fatalf("project has a kanban: %v", err)
			}
			_, err = r.db.Exec("INSERT INTO tags(id,title,parent_id,created_at,updated_at) VALUES('parent','Parent',NULL,'now','now'),('child','Child','parent','now','now')")
			check(err)
			if _, err := r.PatchTagChecked("history-tag-used", "parent", 1, deleted, true); err != ErrConflict {
				t.Fatalf("tag has a child: %v", err)
			}
			removed, err := r.PatchTagChecked("history-tag-unused", "child", 1, deleted, true)
			check(err)
			if removed.Tag.DeletedAt == nil {
				t.Fatal("leaf tag not removed")
			}
			restored, err := r.PatchTag("history-tag-redo", "child", removed.Tag.RecordVersion, map[string]any{"deletedAt": nil})
			check(err)
			if restored.Tag.DeletedAt != nil {
				t.Fatal("leaf tag not restored")
			}
			var b WorkspaceMutations
			decode := func(s string) { b = WorkspaceMutations{}; check(json.Unmarshal([]byte(s), &b)) }
			decode(`{"cards":{"creates":[],"patches":[]},"outline":{"boardId":"b","entries":[{"id":"n1","title":"one","text":"first"},{"id":"n2","title":"two","text":"second"}]}}`)
			rev := int64(0)
			if imported {
				rev = 1
				b.Outline.Documents = map[string]map[string]any{}
				for _, id := range []string{"n1", "n2"} {
					b.Outline.Documents[id] = map[string]any{"version": float64(1), "documentId": id, "blocks": []any{map[string]any{"type": "paragraph", "id": "block-" + id, "content": []any{map[string]any{"type": "text", "text": "body-" + id}}}}}
				}
				todo := b.Outline.Documents["n1"]["blocks"].([]any)[0].(map[string]any)
				todo["type"] = "task_list_item"
				todo["children"] = []any{map[string]any{"type": "task_list", "id": "list", "children": []any{map[string]any{"id": "nested", "type": "task_list_item", "content": []any{map[string]any{"type": "text", "text": "nested"}}}}}}
				b.Outline.Documents["n2"]["documentId"] = "invalid"
				if _, err = r.MutateWorkspace("history-invalid", b); err == nil {
					t.Fatal("accepted malformed batch")
				}
				b.Outline.Documents["n2"]["documentId"] = "n2"
			}
			result, err := r.MutateWorkspace("history-create", b)
			check(err)
			if result.Status != "applied" {
				t.Fatal(result.Status)
			}
			decode(`{"cards":{"creates":[],"patches":[{"cardId":"n1","expectedVersion":1,"patch":{"status":"deleted"}},{"cardId":"n2","expectedVersion":1,"patch":{"status":"deleted"}}]}}`)
			if imported && len(result.BoundVersions) != 2 {
				t.Fatal("missing imported task", result.BoundVersions)
			}
			if _, err := r.PatchKanban("used-board", "b", 1, map[string]any{"status": "deleted", "requireUnused": true}); err != ErrConflict {
				t.Fatal(err)
			}
			b.Cards.BoundVersions = result.BoundVersions
			b.Cards.CreatedNoteRevision = &rev
			for i := range b.Cards.Patches {
				one := int64(1)
				b.Cards.Patches[i].ExpectedVersion = &one
			}
			if imported {
				b.Cards.BoundVersions = nil
				if _, e := r.MutateWorkspace("history-missing-binding", b); e != ErrConflict {
					t.Fatalf("missing receipt: %v", e)
				}
				b.Cards.BoundVersions = result.BoundVersions
				for id, v := range result.BoundVersions {
					b.Cards.BoundVersions[id] = v + 1
					if _, e := r.MutateWorkspace("history-stale-binding", b); e != ErrConflict {
						t.Fatalf("stale receipt: %v", e)
					}
					b.Cards.BoundVersions[id] = v
				}
			}
			result, err = r.MutateWorkspace("history-undo", b)
			check(err)
			if len(result.Cards) != 2 || result.Cards[1].Status != "deleted" {
				t.Fatal(result)
			}
			for i, c := range result.Cards {
				v := c.RecordVersion
				b.Cards.Patches[i].ExpectedVersion = &v
				b.Cards.Patches[i].Patch = map[string]any{"lifecycleStatus": "normal"}
			}
			b.Cards.BoundVersions = result.BoundVersions
			for id, ver := range result.BoundVersions {
				var count int
				check(r.db.QueryRow("SELECT count(*) FROM workspace_items WHERE id=? AND record_version=? AND lifecycle_status='deleted' AND source_note_missing=0", id, ver).Scan(&count))
				if count != 1 {
					t.Fatal("lost task binding")
				}
			}
			result, err = r.MutateWorkspace("history-redo", b)
			check(err)
			b.Cards.BoundVersions = result.BoundVersions
			if len(result.Cards) != 2 || result.Cards[0].LifecycleStatus != "normal" {
				t.Fatal(result)
			}
			for i, c := range result.Cards {
				v := c.RecordVersion
				b.Cards.Patches[i].ExpectedVersion = &v
				b.Cards.Patches[i].Patch = map[string]any{"status": "deleted"}
			}
			_, err = r.db.Exec("UPDATE note_documents SET revision=revision+1 WHERE note_id='n2'")
			check(err)
			if _, err = r.MutateWorkspace("history-blocked", b); err == nil {
				t.Fatal("overwrote changed document")
			}
			for id, version := range result.BoundVersions {
				var count int
				check(r.db.QueryRow("SELECT count(*) FROM workspace_items WHERE id=? AND record_version=? AND lifecycle_status='normal' AND source_note_missing=0", id, version).Scan(&count))
				if count != 1 {
					t.Fatal("partial undo of bound task")
				}
			}
			var state string
			check(r.db.QueryRow("SELECT lifecycle_status FROM cards WHERE id='n1'").Scan(&state))
			if state != "normal" {
				t.Fatal("partial undo")
			}
		})
	}
}
