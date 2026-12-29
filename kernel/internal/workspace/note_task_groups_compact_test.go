package workspace

import "testing"

func TestNoteTaskGroupCompactDescendants(t *testing.T) {
	r, add := querySlotFixture(t)
	_, err := r.db.Exec(`
		INSERT INTO cards(id,board_id,title,card_type,kind,created_at,updated_at)
		VALUES('note','board','Source','note','note','2020','2020');
		UPDATE workspace_items SET source_note_id='note', source_note_block_id='block' WHERE id='rule'`)
	if err != nil {
		t.Fatal(err)
	}
	add(0, 1)
	groups, err := r.NoteTaskGroups("board", "2024-01-01T00:05:00Z")
	if err != nil || len(groups) != 1 || groups[0].Title != "Source" || groups[0].DirectChildCount != 1 ||
		groups[0].DescendantCount != 501 || groups[0].OverdueDescendantCount != 4 {
		t.Fatal(groups, err)
	}
}
