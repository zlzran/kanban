package workspace

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
)

func TestNoteSearchFieldProjection(t *testing.T) {
	path := filepath.Join(t.TempDir(), "notes.sqlite")
	createNoteFixture(t, path)
	r, e := OpenReadWrite(path)
	if e != nil {
		t.Fatal(e)
	}
	defer r.Close()
	var doc map[string]any
	e = json.Unmarshal([]byte(`{"version":1,"documentId":"note-1","blocks":[{"id":"a","type":"paragraph","content":[{"type":"text","text":"private content"}],"props":{"noteFields":{"tags":["tag1"],"aliases":["alias1"],"properties":[{"name":"city","type":"text","options":[],"value":["上海"]}]}},"children":[{"id":"b","type":"paragraph","metadata":{"name":"child name","aliases":["nested"]}}]}]}`), &doc)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = r.SaveNoteDocument("note-search-save", "note-1", 0, doc); e != nil {
		t.Fatal(e)
	}
	fields, e := r.NoteSearchFields([]string{"note-1"})
	if e != nil {
		t.Fatal(e)
	}
	b, e := json.Marshal(fields)
	if e != nil {
		t.Fatal(e)
	}
	for _, want := range []string{"tag1", "alias1", "上海", "nested", "child name"} {
		if !strings.Contains(string(b), want) || strings.Contains(string(b), "private content") {
			t.Fatalf("projection %s", b)
		}
	}
}
