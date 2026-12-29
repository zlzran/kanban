package workspace

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"yishankanban/kernel/internal/syncv2"
)

func TestSyncV2MigrationSnapshot(t *testing.T) {
	source := os.Getenv("YISHAN_V2_VERIFIED_BACKUP")
	if source == "" {
		t.Skip("requires an immutable verified backup")
	}
	dest := filepath.Join(t.TempDir(), "candidate")
	candidate, err := BuildV2Candidate(source, dest, "rehearsal")
	if err != nil {
		t.Fatal(err)
	}
	defer candidate.Close()
	var count, fields, blocks, credits, conflicts int
	if err = candidate.db.QueryRow(`SELECT (SELECT count(*) FROM workspace_items),(SELECT count(*) FROM v2_fields),(SELECT count(*) FROM note_block_sync),(SELECT count(*) FROM v2_focus_base),(SELECT count(*) FROM sync_conflicts WHERE resolved_at IS NULL)`).Scan(&count, &fields, &blocks, &credits, &conflicts); err != nil {
		t.Fatal(err)
	}
	t.Log(count, fields, blocks, credits, conflicts)
	if missing, err := candidate.MissingImages(); err != nil || len(missing) > 0 {
		t.Fatal(len(missing), err)
	}
	assertV2(t, candidate, "SELECT count(*) FROM note_block_sync WHERE deleted_at IS NULL AND block_id NOT IN (SELECT block_id FROM note_blocks)", 0)
	// Inline images are indexed independently, but travel inside their parent block.
	assertV2(t, candidate, `SELECT count(*) FROM note_blocks b WHERE NOT EXISTS
 (SELECT 1 FROM note_block_sync s WHERE s.block_id=b.block_id AND s.note_id=b.note_id AND s.deleted_at IS NULL)
 AND NOT (b.block_type='image' AND EXISTS(
 SELECT 1 FROM note_block_sync s,json_each(s.block_json,'$.content') item
 WHERE s.note_id=b.note_id AND s.block_id=b.parent_block_id AND s.deleted_at IS NULL
 AND json_extract(item.value,'$.type')='image' AND json_extract(item.value,'$.id')=b.block_id))`, 0)
	assertV2(t, candidate, "PRAGMA quick_check", "ok")
	assertV2(t, candidate, "SELECT count(*) FROM v2_versions WHERE kind='card'", count)
	assertV2(t, candidate, "SELECT count(*) FROM v2_versions WHERE kind='note_block'", blocks)
	assertV2(t, candidate, `SELECT count(*) FROM workspace_items i JOIN v2_fields f ON f.entity=i.id AND f.kind='card' AND f.field='position' WHERE json_extract(cast(f.value AS TEXT),'$.order')<>i.sort`, 0)
	if os.Getenv("YISHAN_V2_FINALIZE_COPY") == "1" {
		var id, digest string
		if err = candidate.db.QueryRow("SELECT workspace,(SELECT value FROM metadata WHERE key='v2_baseline_sha256') FROM v2_identity").Scan(&id, &digest); err != nil {
			t.Fatal(err)
		}
		if candidate.FinalizeCandidate("wrong", "rehearsal", "test", digest) == nil {
			t.Fatal("wrong workspace accepted")
		}
		if err = candidate.FinalizeCandidate(id, "rehearsal", "test", digest); err != nil {
			t.Fatal(err)
		}
		if err = candidate.Close(); err != nil {
			t.Fatal(err)
		}
		repo, e := OpenReadWrite(filepath.Join(dest, "data.sqlite"))
		if e != nil {
			t.Fatal(e)
		}
		defer repo.Close()
		identity, e := repo.SyncIdentity()
		if e != nil || identity.V2Generation != "test" {
			t.Fatal(e)
		}
		if _, e = repo.SyncV2Step(t.Context(), "test", id, nil); e != nil {
			t.Fatal(e)
		}
		t.Log("production reopen and first turn verified")
	}

}
func TestSyncV2MigrationCopy(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "data.sqlite")
	if !CreateLocalWorkspace(path, stageWorkspace, "fixture") {
		t.Fatal("create")
	}
	bytes, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	manifest, _ := json.Marshal(map[string]string{"data.sqlite": fmt.Sprintf("%x", sha256.Sum256(bytes))})
	if err = os.WriteFile(filepath.Join(dir, "verified.json"), manifest, 0600); err != nil {
		t.Fatal(err)
	}
	dst := filepath.Join(dir, "stage")
	s, err := BuildV2Candidate(dir, dst, "mac")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = BuildV2Candidate(dir, dst, "mac"); err == nil {
		t.Fatal("overwritten")
	}
	change(t, s, "create", "board", "b", `{"title":"new"}`, 0)
	change(t, s, "card", "card", "c", `{"title":"new","position":{"board":"b","order":0.125,"parent":""}}`, 0)
	if _, v, err := s.Read(syncv2.Entity{Kind: "card", Key: "c"}); err != nil || v != 1 {
		t.Fatal(err)
	}
	s.Close()
	after, err := os.ReadFile(path)
	if err != nil || sha256.Sum256(bytes) != sha256.Sum256(after) {
		t.Fatal("source changed")
	}
}

func TestSyncV2FinalizeRejectsLateChanges(t *testing.T) {
	root := t.TempDir()
	source := filepath.Join(root, "data.sqlite")
	if !CreateLocalWorkspace(source, stageWorkspace, "test") {
		t.Fatal("fixture")
	}
	data, err := os.ReadFile(source)
	if err != nil {
		t.Fatal(err)
	}
	digest := fmt.Sprintf("%x", sha256.Sum256(data))
	manifest, _ := json.Marshal(map[string]string{"data.sqlite": digest})
	if err = os.WriteFile(filepath.Join(root, "verified.json"), manifest, 0600); err != nil {
		t.Fatal(err)
	}
	s, err := BuildV2Candidate(root, filepath.Join(root, "stage"), "mac")
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if err = s.FinalizeCandidate(stageWorkspace, "mac", "gen", "bad"); err == nil {
		t.Fatal("wrong digest")
	}
	if _, err = s.db.Exec("INSERT INTO sync_outbox(operation_id,entity_type,entity_id,operation,payload_json,created_at) VALUES('late','card','x','patch','{}','2026-01-01')"); err != nil {
		t.Fatal(err)
	}
	if err = s.FinalizeCandidate(stageWorkspace, "mac", "gen", digest); err == nil {
		t.Fatal("late change lost")
	}
	if _, err = s.db.Exec("DELETE FROM sync_outbox WHERE operation_id='late'"); err != nil {
		t.Fatal(err)
	}
	if err = s.FinalizeCandidate(stageWorkspace, "mac", "gen", digest); err != nil {
		t.Fatal(err)
	}
	if _, err = s.db.Exec("INSERT INTO sync_outbox(operation_id,entity_type,entity_id,operation,payload_json,created_at) VALUES('late','card','x','patch','{}','2026-01-01')"); err == nil {
		t.Fatal("v1 writer not fenced")
	}
}
