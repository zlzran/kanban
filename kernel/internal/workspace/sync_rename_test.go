package workspace

import (
	"path/filepath"
	"strconv"
	"testing"
)

func TestSyncRenameBeforeAcknowledgement(t *testing.T) {
	for _, split := range []bool{false, true} {
		t.Run("split="+strconv.FormatBool(split), func(t *testing.T) {
			check := func(err error) {
				t.Helper()
				if err != nil {
					t.Fatal(err)
				}
			}
			replica := func() *Repository {
				path := filepath.Join(t.TempDir(), "replica.sqlite")
				if !CreateLocalWorkspace(path, "74c42c2f-2695-4c8f-8d66-296cdb9d8c86", "test") {
					t.Fatal("create workspace")
				}
				r, err := OpenReadWrite(path)
				check(err)
				t.Cleanup(func() { r.Close() })
				_, err = r.db.Exec(`INSERT INTO projects(id,title,created_at,updated_at) VALUES('p','P','2026','2026');
 INSERT INTO boards(id,project_id,title,created_at,updated_at) VALUES('b','p','B','2026','2026');
 INSERT INTO cards(id,board_id,title,created_at,updated_at,record_version) VALUES('t','b','T','2026','2026',1)`)
				check(err)
				return r
			}
			sender, receiver := replica(), replica()
			rename := func(version int64) {
				n := strconv.FormatInt(version, 10)
				_, err := sender.PatchProject("rename-project-"+n, "p", version, map[string]any{"title": "P" + n})
				check(err)
				_, err = sender.PatchKanban("rename-kanban-"+n, "b", version, map[string]any{"title": "B" + n})
				check(err)
				_, err = sender.PatchTaskCard("rename-card-"+n, "t", version, map[string]any{"title": "T" + n})
				check(err)
			}
			rename(1)
			var batch SyncPullBatch
			var revision int64
			for turn := 1; turn <= 2; turn++ {
				ops, err := sender.ClaimSyncOperations(10)
				check(err)
				if len(ops) != 3 {
					t.Fatal(ops)
				}
				if turn == 1 {
					rename(2)
				}
				for _, op := range ops {
					revision++
					batch.Changes = append(batch.Changes, RemoteSyncChange{ChangeID: op.OperationID, Revision: revision, DeviceID: op.DeviceID,
						EntityID: op.EntityID, EntityType: op.EntityType, Operation: op.Operation, Payload: op.Payload,
						BaseRevision: op.BaseRevision, EntityVersion: op.EntityVersion, ChangedAt: "2026-01-01T00:00:00Z"})
					check(sender.AcknowledgeSyncOperation(op.OperationID, revision))
				}
				if split || turn == 2 {
					check(receiver.StageRemoteSyncBatch(batch))
					result, err := receiver.ApplyStagedCoreSync(10)
					check(err)
					if result.Conflicts != 0 {
						t.Fatal(result)
					}
					batch.Changes = nil
				}
			}
			for _, r := range []*Repository{sender, receiver} {
				var names string
				check(r.db.QueryRow(`SELECT (SELECT title FROM projects WHERE id='p')||
 (SELECT title FROM boards WHERE id='b')||(SELECT title FROM cards WHERE id='t')`).Scan(&names))
				if names != "P2B2T2" {
					t.Fatal(names)
				}
			}
		})
	}
}
