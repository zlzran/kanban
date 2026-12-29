package workspace

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// Only VACUUM INTO a new disposable file. The source is never opened for write.
func TestSlotBackup(t *testing.T) {
	for _, env := range []string{"YS_SLOT_BACKUP", "YS_SLOT_PHONE"} {
		t.Run(env, func(t *testing.T) {
			src := os.Getenv(env)
			if src == "" {
				t.Skip("no backup")
			}
			check := func(e error) {
				t.Helper()
				if e != nil {
					t.Fatal(e)
				}
			}
			d, e := sql.Open("sqlite", (&url.URL{Scheme: "file", Path: src, RawQuery: "mode=ro"}).String())
			check(e)
			defer d.Close()
			path := filepath.Join(t.TempDir(), "copy.sqlite")
			_, e = d.Exec("VACUUM INTO ?", path)
			check(e)
			var expected int
			check(d.QueryRow("SELECT count(*) FROM cards").Scan(&expected))
			r, e := OpenReadWrite(path)
			check(e)
			defer r.Close()
			var permit slotPermit
			check(r.db.QueryRow("SELECT workspace,replica,(SELECT value FROM metadata WHERE key='sync_v2_generation') FROM v2_identity").Scan(&permit.Workspace, &permit.Replica, &permit.Generation))
			tx, e := r.db.Begin()
			check(e)
			defer tx.Rollback()
			write := func(v slotPermit, want bool) {
				raw, e := json.Marshal(v)
				check(e)
				check(os.WriteFile(path+".slots-v1", raw, 0600))
				ok, e := slotsEnabled(tx)
				check(e)
				if ok != want {
					t.Fatal("replica mismatch")
				}
			}
			wrong := permit
			wrong.Replica = "another"
			write(wrong, false)
			write(permit, true)
			check(installSlots(tx))
			var total int
			check(tx.QueryRow("SELECT count(*) FROM cards").Scan(&total))
			if total != expected {
				t.Fatal(total, expected)
			}
			check(tx.Commit())
			check(r.Close())
			r, e = OpenReadWrite(path)
			check(e)
			defer r.Close()
			_, e = r.db.Exec(`INSERT INTO boards(id,project_id,title,created_at,updated_at) VALUES('slot-test-board','','Test','2020','2020');
 INSERT INTO cards(id,board_id,title,card_type,repeat_enabled,is_directory,repeat_unit,repeat_start,created_at,updated_at)
 VALUES('slot-test-rule','slot-test-board','Test','recurrence_rule',1,1,'minute','2020-01-01T00:00:00Z','2020','2020')`)
			check(e)
			batch, e := r.ExpandRecurrenceRule(fmt.Sprintf("isolated-test-rule:yc1:%013d", time.Now().UnixMilli()), "slot-test-rule", 1, "2020-01-02T00:00:00Z", 500)
			check(e)
			if len(batch.Cards) != 500 {
				t.Fatal(len(batch.Cards))
			}
			_, e = r.PatchTaskCard(fmt.Sprintf("isolated-slot-edit:yc1:%013d", time.Now().UnixMilli()), batch.Cards[1].ID, 1, map[string]any{"title": "Edited"})
			check(e)
			check(r.db.QueryRow("SELECT count(*) FROM ys_slots WHERE batch IN (SELECT seq FROM ys_runs WHERE rule='slot-test-rule')").Scan(&total))
			if total != 499 {
				t.Fatal(total)
			}
			check(r.db.QueryRow("SELECT count(*) FROM pragma_foreign_key_check").Scan(&total))
			if total != 0 {
				t.Fatal("foreign keys")
			}
			var ok string
			check(r.db.QueryRow("PRAGMA quick_check").Scan(&ok))
			if ok != "ok" {
				t.Fatal("quick check")
			}
			t.Log("preserved", expected, "existing rows, generated 500, promoted 1")
		})
	}
}

func TestSlotNullableCreditRetry(t *testing.T) {
	folder := os.Getenv("YS_FOCUS_SNAP")
	if folder == "" {
		t.Skip("no device snapshot")
	}
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	path := filepath.Join(t.TempDir(), "copy.sqlite")
	for _, suffix := range []string{"", "-wal"} {
		src, e := os.Open(filepath.Join(folder, "data.sqlite"+suffix+".2"))
		check(e)
		out, e := os.Create(path + suffix)
		check(e)
		_, e = out.ReadFrom(src)
		check(e)
		check(out.Close())
		check(src.Close())
	}
	db, e := sql.Open("sqlite", path)
	check(e)
	var id string
	check(db.QueryRow("SELECT json_extract(CAST(body AS TEXT),'$.target.key') FROM v2_inbox WHERE reason='invalid' AND json_type(CAST(body AS TEXT),'$.fields.journal')='null'").Scan(&id))
	check(db.Close())
	for i := 0; i < 2; i++ {
		r, e := OpenReadWrite(path)
		check(e)
		slice, e := r.v2.ApplySlice(t.Context())
		check(e)
		var n, remaining int
		check(r.db.QueryRow("SELECT (SELECT count(*) FROM focus_records WHERE id=?),(SELECT count(*) FROM v2_inbox)", id).Scan(&n, &remaining))
		check(r.Close())
		if n != 1 || remaining != 0 {
			t.Fatal("failed", slice.Blocked, slice.Deferred, n, remaining)
		}
	}
}
