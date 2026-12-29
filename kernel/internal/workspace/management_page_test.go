package workspace

import "testing"

func TestManagementPageResolvesDeletedParentAfterSeek(t *testing.T) {
	r, add := querySlotFixture(t)
	add(0, 1)
	_, err := r.db.Exec(`INSERT INTO cards(id,board_id,parent_id,title,created_at,updated_at,status,lifecycle_status,deleted_at)
 VALUES ('a','board',NULL,'Parent','2024','2024','deleted','deleted','2024'),
 ('b','board','a','Child','2024','2024','deleted','deleted','2024')`)
	if err != nil {
		t.Fatal(err)
	}
	rows, total, err := r.loadManagementType("deleted", "card", 1, "", &DataManagementCursor{Type: "card", ID: "a", ChangedAt: "2024"})
	if err != nil {
		t.Fatal(err)
	}
	if total != 2 || len(rows) != 1 || rows[0].Title != "Child" || !rows[0].ParentDeleted || rows[0].ParentTitle != "Parent" {
		t.Fatalf("total=%d, rows=%+v", total, rows)
	}
}
