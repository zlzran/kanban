package workspace

import (
	"fmt"
	"strings"
	"testing"
)

func TestNoteConcurrentDevices(t *testing.T) {
	for _, mode := range []string{"same-todo", "competing-todo", "different-blocks", "same-block", "different-todos"} {
		for _, first := range []string{"desktop-first", "phone-first"} {
			t.Run(mode+"/"+first, func(t *testing.T) {
				a, b := newStage(t, "mac"), newStage(t, "ios")
				repo := func(s *SyncStage) *Repository {
					r := &Repository{db: s.db, writable: true}
					if err := r.ensureKernelSchema(""); err != nil {
						t.Fatal(err)
					}
					return r
				}
				mac, phone := repo(a), repo(b)
				change(t, a, "board", "board", "b", `{"title":"Board"}`, 0)
				change(t, a, "note", "card", "n", `{"title":"Note","type":{"kind":"note"},"position":{"board":"b","parent":"","order":2}}`, 0)
				change(t, a, "doc", "note_document", "n", `{"format":"blocks_v1"}`, 0)
				sync := func(src, dst *SyncStage) {
					for _, op := range pendingV2(t, src) {
						for range 2 {
							if _, err := dst.Receive(op); err != nil {
								t.Fatal(op.Target, err)
							}
						}
						if err := src.Ack(op); err != nil {
							t.Fatal(err)
						}
					}
				}
				sync(a, b)
				block := func(id, kind, text string) any {
					m := map[string]any{"id": id, "type": kind, "content": []any{}}
					if text != "" {
						m["content"] = []any{map[string]any{"type": "text", "text": text}}
					}
					return m
				}
				save := func(r *Repository, cmd, x, y string) {
					d, e := r.LoadNoteDocument("n")
					if e != nil {
						t.Fatal(e)
					}
					kind := "paragraph"
					if strings.Contains(mode, "todo") {
						kind = "task_list_item"
					}
					d.Document = map[string]any{"version": float64(1), "documentId": "n"}
					d.Document["blocks"] = []any{block("x", kind, x), block("y", kind, y)}
					if _, e = r.SaveNoteDocument(cmd, "n", d.Revision, d.Document, NoteChanges{ReconcileTodos: true}); e != nil {
						t.Fatal(cmd, e)
					}
				}
				save(mac, "base-save", "", "")
				sync(a, b)
				// A note edit and the generated task must have the same
				// ordering against the peer, regardless of write duration.
				checkClock := func(s *SyncStage) {
					t.Helper()
					if !strings.Contains(mode, "todo") {
						return
					}
					clocks := map[string]bool{}
					for _, op := range pendingV2(t, s) {
						if op.Target.Kind == "card" || op.Target.Kind == "note_block" {
							clocks[fmt.Sprint(op.At)] = true
						}
					}
					if len(clocks) != 1 {
						t.Fatalf("split note save clocks %v", clocks)
					}
				}
				save(mac, "mac-edit", "MAC", "")
				switch mode {
				case "same-todo":
					save(phone, "ios-edit", "MAC", "")
				case "same-block", "competing-todo":
					save(phone, "ios-edit", "PHONE", "")
				default:
					save(phone, "ios-edit", "", "PHONE")
				}
				checkClock(a)
				checkClock(b)
				if first == "desktop-first" {
					sync(a, b)
					sync(b, a)
				} else {
					sync(b, a)
					sync(a, b)
				}
				var texts []string
				for _, s := range []*SyncStage{a, b} {
					var text string
					if err := s.db.QueryRow("SELECT plain_text_projection FROM note_documents WHERE note_id='n'").Scan(&text); err != nil {
						t.Fatal(err)
					}
					texts = append(texts, text)
					assertV2(t, s, "SELECT count(*)-count(distinct content_hash) FROM note_versions WHERE note_id='n' AND kind='protection'", 0)
					if mode == "same-block" || mode == "competing-todo" {
						own := "MAC"
						if s == b {
							own = "PHONE"
						}
						assertV2(t, s, "select exists(select 1 from note_documents where note_id='n' and document_json like '%"+own+"%' union all select 1 from note_versions where note_id='n' and kind='protection' and document_json like '%"+own+"%')", 1)
					}
					switch mode {
					case "same-todo", "different-todos", "competing-todo":
						assertV2(t, s, "select count(*) from cards where id='todo-v1-eA' and source_note_block_id='x'", 1)
						count := 1
						if mode == "different-todos" {
							count = 2
						}
						assertV2(t, s, "select count(*) from cards where source_note_id='n' and source_note_missing=0", count)
						assertV2(t, s, "select count(*) from cards c join note_documents d on d.note_id=c.source_note_id,json_each(d.document_json,'$.blocks') j where json_extract(j.value,'$.props.boundTaskId')=c.id and json_extract(j.value,'$.id')=c.source_note_block_id and json_extract(j.value,'$.content[0].text')=c.title", count)
					case "different-blocks":
						assertV2(t, s, "select count(*) from note_documents where note_id='n' and document_json like '%MAC%' and document_json like '%PHONE%'", 1)
					case "same-block":
						// V2 retains the losing block in field history, not the legacy conflict table.
						for _, term := range []string{"MAC", "PHONE"} {
							assertV2(t, s, "select exists(select 1 from note_documents where note_id='n' and document_json like '%"+term+"%' union all select 1 from v2_history where kind='note_block' and entity='x' and field='block' and cast(value as text) like '%"+term+"%')", 1)
						}
					}
				}
				if texts[0] != texts[1] {
					t.Fatal("divergent projections", texts)
				}
			})
		}
	}
}
