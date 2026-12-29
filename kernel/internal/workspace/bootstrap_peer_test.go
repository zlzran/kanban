package workspace

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func seedFixture(t *testing.T, destination string) {
	t.Helper()
	root := t.TempDir()
	path := filepath.Join(root, "data.sqlite")
	if !CreateLocalWorkspace(path, stageWorkspace, "fixture") {
		t.Fatal("create")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	fingerprint := fmt.Sprintf("%x", sha256.Sum256(data))
	proof, _ := json.Marshal(map[string]string{"data.sqlite": fingerprint})
	if err = os.WriteFile(filepath.Join(root, "verified.json"), proof, 0600); err != nil {
		t.Fatal(err)
	}
	stage := filepath.Join(root, "stage")
	s, err := BuildV2Candidate(root, stage, "mac")
	if err != nil {
		t.Fatal(err)
	}
	if err = s.FinalizeCandidate(stageWorkspace, "mac", "seed-test", fingerprint); err != nil {
		t.Fatal(err)
	}
	if _, err = s.db.Exec(`INSERT INTO v2_receipts VALUES('legacy',x'01',x'02',1,0,1,1)`); err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	r, err := OpenReadOnly(filepath.Join(stage, "data.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	if err = r.ExportBootstrap(destination); err != nil {
		t.Fatal(err)
	}
}
func checkSeed(t *testing.T, path string) {
	t.Helper()
	r, err := OpenReadOnly(path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	before, err := r.SyncIdentity()
	if err != nil || before.WorkspaceID != stageWorkspace || before.V2Generation != "seed-test" {
		t.Fatal("invalid seed", err)
	}
	ids := map[string]bool{before.ReplicaID: true}
	for i := 0; i < 2; i++ {
		target := filepath.Join(t.TempDir(), "peer.sqlite")
		if i == 0 {
			err = r.ExportBootstrap(target)
		} else {
			err = r.RestoreBootstrap(target, nil)
		}
		if err != nil {
			t.Fatal(err)
		}
		peer, err := OpenReadWrite(target)
		if err != nil {
			t.Fatal(err)
		}
		id, err := peer.SyncIdentity()
		if err != nil || id.WorkspaceID != before.WorkspaceID || id.V2Generation != before.V2Generation || id.ReplicaID == "" || ids[id.ReplicaID] {
			t.Fatal("peer identity", err)
		}
		ids[id.ReplicaID] = true
		var safe bool
		if err = peer.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM v2_receipts WHERE id='legacy' AND local=0 AND digest=x'02' AND wire=x'02')
 AND NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='v2_prior_note_rows')`).Scan(&safe); err != nil || !safe {
			t.Fatal("unsafe export", err)
		}
		if err = peer.Close(); err != nil {
			t.Fatal(err)
		}
	}
	t.Log("verified V2 generation and independent replicas")
}
func TestBootstrapIndependentV2Peers(t *testing.T) {
	path := filepath.Join(t.TempDir(), "seed.sqlite")
	seedFixture(t, path)
	checkSeed(t, path)
}
