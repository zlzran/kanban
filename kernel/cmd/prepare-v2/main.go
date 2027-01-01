// prepare-v2 builds a sealed pair from an offline verified backup. This
// command cannot replace a live file or write a remote marker.
package main

import (
	"context"
	"encoding/json"
	"github.com/google/uuid"
	"os"
	"path/filepath"
	"yishankanban/kernel/internal/workspace"
)

func check(err error) {
	if err != nil {
		panic(err)
	}
}
func main() {
	slots := len(os.Args) == 5 && os.Args[4] == "--compact-occurrences"
	if len(os.Args) != 4 && !slots {
		panic("usage: prepare-v2 backup new-directory workspace-id [--compact-occurrences]")
	}
	src, out, id := os.Args[1], os.Args[2], os.Args[3]
	check(os.Mkdir(out, 0700))
	data, err := os.ReadFile(filepath.Join(src, "verified.json"))
	check(err)
	var manifest map[string]string
	check(json.Unmarshal(data, &manifest))
	generation := uuid.NewString()
	// Never change the generation of a live workspace. Provision both
	// compatible clients from the same sealed pair.
	if slots {
		generation = "slots1-" + generation
	}
	device := uuid.NewString()
	mac := filepath.Join(out, "mac")
	stage, err := workspace.BuildV2Candidate(src, mac, device)
	check(err)
	check(stage.FinalizeCandidate(id, device, generation, manifest["data.sqlite"]))
	check(stage.Close())
	db, err := workspace.OpenReadWrite(filepath.Join(mac, "data.sqlite"))
	check(err)
	identity, err := db.SyncIdentity()
	check(err)
	if identity.WorkspaceID != id || identity.V2Generation != generation {
		panic("identity")
	}
	peer := filepath.Join(out, "phone.sqlite")
	check(db.RetireV1Revisions())
	check(db.CompactV2Cards())
	check(db.RestoreBootstrap(peer, nil))
	phone, err := workspace.OpenReadWrite(peer)
	check(err)
	other, err := phone.SyncIdentity()
	check(err)
	if other.WorkspaceID != id || other.V2Generation != generation || other.ReplicaID == identity.ReplicaID {
		panic("peer identity")
	}
	for _, r := range []*workspace.Repository{db, phone} {
		step, e := r.SyncV2Step(context.Background(), generation, id, nil)
		check(e)
		if step.Action == nil || step.Action.Kind != "list" {
			panic("not ready")
		}
		status, e := r.LoadSyncStatus()
		check(e)
		if status.PendingUploadCount+status.DownloadedPendingCount+status.UnresolvedConflictCount != 0 {
			panic("not drained")
		}
		check(r.Close())
	}
	marker, err := json.Marshal(map[string]any{"version": 2, "workspaceId": id, "generation": generation})
	check(err)
	check(os.WriteFile(filepath.Join(out, "marker.json"), marker, 0600))
}
