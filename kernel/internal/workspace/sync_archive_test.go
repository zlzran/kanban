package workspace

import (
	"path/filepath"
	"testing"
)

func TestArchiveSuperseded(t *testing.T) {
	file := filepath.Join(t.TempDir(), "fixture.sqlite")
	if !CreateLocalWorkspace(file, stageWorkspace, "fixture") {
		t.Fatal("create")
	}
	r, err := OpenReadWrite(file)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	_, err = r.db.Exec(`INSERT INTO sync_inbox(change_id,entity_type,entity_id,operation,revision,payload_json,changed_at,applied_at) VALUES('change','card','x','patch',2,'{}','now','now');
 INSERT INTO sync_conflicts(id,change_id,entity_type,entity_id,local_payload_json,remote_payload_json,created_at,conflicting_fields_json)
 VALUES('old','change','card','x','{}','{}','now','["title","content"]');
 INSERT INTO sync_field_revisions(entity_type,entity_id,field_path,revision) VALUES('card','x','title',3),('card','x','content',2)`)
	if err != nil {
		t.Fatal(err)
	}
	if n, err := r.ArchiveSupersededConflicts(stageWorkspace); err != nil || n != 0 {
		t.Fatal(n, err)
	}
	if _, err = r.db.Exec("UPDATE sync_field_revisions SET revision=3 WHERE field_path='content'"); err != nil {
		t.Fatal(err)
	}
	if _, err = r.ArchiveSupersededConflicts("other"); err == nil {
		t.Fatal("wrong workspace")
	}
	for _, want := range []int64{1, 0} {
		if n, err := r.ArchiveSupersededConflicts(stageWorkspace); err != nil || n != want {
			t.Fatal(n, err)
		}
	}
	var ok bool
	if err = r.db.QueryRow("SELECT resolved_at IS NOT NULL AND remote_payload_json='{}' AND NOT EXISTS(SELECT 1 FROM sync_outbox) FROM sync_conflicts WHERE id='old'").Scan(&ok); err != nil || !ok {
		t.Fatal(err)
	}
}
