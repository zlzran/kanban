package workspace

import (
	"database/sql"
	"testing"
)

func TestSyncReconnectSameSenderAndPendingEdits(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err = tx.Exec("CREATE TABLE sync_field_revisions(entity_type,entity_id,field_path,revision INTEGER,device_id); INSERT INTO sync_field_revisions VALUES('note_block','p','block',20,'sender')"); err != nil {
		t.Fatal(err)
	}
	for _, kind := range []string{"note_block", "project", "board", "card"} {
		key := "title"
		if kind == "note_block" {
			key = "block"
		} else if _, err = tx.Exec("INSERT INTO sync_field_revisions VALUES(?,'p','title',20,'sender')", kind); err != nil {
			t.Fatal(err)
		}
		block := map[string]any{key: "second"}
		for _, tc := range []struct {
			name, device string
			revision     int64
			pending      map[string]any
			conflict     bool
		}{
			{"retry", "sender", 21, nil, false},
			{"older", "sender", 19, nil, true},
			{"same-clock", "sender", 20, nil, true},
			{"local-edit", "sender", 21, block, true},
			{"another-device", "other", 21, nil, true},
			{"unknown", "", 21, nil, true},
		} {
			t.Run(kind+"/"+tc.name, func(t *testing.T) {
				fields, err := syncFieldConflictsWithChoices(tx, kind, "p", "patch", 10, tc.pending, block, nil, tc.device, tc.revision)
				if err != nil || (len(fields) > 0) != tc.conflict {
					t.Fatal(fields, err)
				}
			})
		}
		if fields, err := syncFieldConflictsWithChoices(tx, kind, "p", "delete", 10, nil, nil, nil, "sender", 21); err != nil || len(fields) == 0 {
			t.Fatal(kind, fields, err)
		}
	}
}
