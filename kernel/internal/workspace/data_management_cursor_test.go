package workspace

import (
	"path/filepath"
	"testing"
)

func TestManagementSeekBeyondLimitAndAcrossTypes(t *testing.T) {
	path := filepath.Join(t.TempDir(), "management.sqlite")
	createCardFixture(t, path)
	r, err := OpenReadWrite(path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	_, err = r.db.Exec(`
		CREATE TABLE IF NOT EXISTS tags(id TEXT PRIMARY KEY, title TEXT, title_auto_generated INTEGER, parent_id TEXT,
			record_version INTEGER, created_at TEXT, updated_at TEXT, deleted_at TEXT);
		CREATE TABLE IF NOT EXISTS habits(id TEXT PRIMARY KEY, title TEXT, project_id TEXT, record_version INTEGER,
			created_at TEXT, updated_at TEXT, deleted_at TEXT, archived_at TEXT);
		UPDATE projects SET deleted_at='2026-04-01' WHERE id='project-a';
		UPDATE boards SET status='deleted',deleted_at='2026-04-01' WHERE id='kanban-hidden';
		INSERT INTO tags(id,title,title_auto_generated,record_version,created_at,updated_at,deleted_at)
			VALUES('project-a','Tag',0,1,'2026-01-01','2026-04-01','2026-04-01');
		INSERT INTO habits(id,title,record_version,created_at,updated_at,deleted_at)
			VALUES('project-a','Habit',1,'2026-01-01','2026-04-01','2026-04-01');
		WITH RECURSIVE series(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM series WHERE n<2011)
		INSERT INTO cards(id,board_id,title,lifecycle_status,deleted_at,created_at,updated_at)
			SELECT printf('test-%04d',n),'kanban-a','Deleted','deleted','2026-03-01','2026-02-01','2026-03-01' FROM series;
	`)
	if err != nil {
		t.Fatal(err)
	}
	var cursor *DataManagementCursor
	seen := map[string]bool{}
	var total int64
	for i := 0; i < 60; i++ {
		limit := 59
		if i < 4 {
			limit = 1
		}
		page, err := r.LoadDataManagementPage("deleted", limit, "card", "test-2011", cursor)
		if err != nil {
			t.Fatal(err)
		}
		if i == 0 {
			total = page.Total
		}
		if page.Total != total || page.Located == nil || page.Located.ID != "test-2011" || len(page.Records) > limit {
			t.Fatalf("page %d: total or located record changed", i)
		}
		if len(page.Records) == 0 {
			break
		}
		for _, row := range page.Records {
			key := row.Type + ":" + row.ID
			if seen[key] {
				t.Fatal("duplicate", key)
			}
			seen[key] = true
			cursor = &DataManagementCursor{ChangedAt: row.ChangedAt, ID: row.ID, Type: row.Type}
		}
	}
	if int64(len(seen)) != total || !seen["card:test-2011"] || !seen["project:project-a"] ||
		!seen["tag:project-a"] || !seen["habit:project-a"] || !seen["board:kanban-hidden"] {
		t.Fatalf("loaded %d of %d records", len(seen), total)
	}
	if _, err = r.LoadDataManagementPage("archived", 1, "", "", &DataManagementCursor{Type: "tag", ID: "a", ChangedAt: "today"}); err == nil {
		t.Fatal("accepted an incompatible cursor")
	}
}
