package mobilebridge

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestMobileBatchNoteDocuments(t *testing.T) {
	path := filepath.Join(t.TempDir(), "workspace.sqlite")
	if !CreateLocalWorkspace(path, "abc02969-5ed5-4df6-bcc9-20d9ae9b19b4", "Test") {
		t.Fatal("create")
	}
	s := CreateService()
	assertOK(t, s.Open(path, true))
	defer s.Close()
	assertOK(t, s.Call("workspace.mutate", `{"commandId":"fixture-new","payload":{"projectCreates":[{"id":"p","title":"Project"}],"boardCreates":[{"id":"b","projectId":"p","title":"Kanban"}],"cards":{"patches":[],"creates":[]}}}`))
	const batch = `{"commandId":"note-batch-create","payload":{"outline":{"boardId":"b","entries":[{"id":"batch-0","title":"First","text":"正文甲"},{"id":"batch-1","title":"Second","text":"第二篇"}]},"cards":{"patches":[],"creates":[]}}}`
	for i := 0; i < 2; i++ {
		assertOK(t, s.Call("workspace.mutate", batch))
	}
	for id, text := range map[string]string{"batch-0": "正文甲", "batch-1": "第二篇"} {
		raw := s.Call("notes.document.get", `{"noteId":"`+id+`"}`)
		assertOK(t, raw)
		if !strings.Contains(raw, text) {
			t.Fatal("missing draft", id)
		}
	}
}
