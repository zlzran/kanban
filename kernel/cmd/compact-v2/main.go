package main

import (
	"log"
	"os"
	"yishankanban/kernel/internal/workspace"
)

func main() {
	if len(os.Args) != 4 {
		log.Fatal("expected path, workspace, generation")
	}
	r, e := workspace.OpenReadWrite(os.Args[1])
	if e != nil {
		log.Fatal(e)
	}
	defer r.Close()
	id, e := r.SyncIdentity()
	if e != nil || id.WorkspaceID != os.Args[2] || id.V2Generation != os.Args[3] {
		log.Fatal("identity mismatch")
	}
	if e = r.RetireV1Revisions(); e != nil {
		log.Fatal(e)
	}
	if e = r.CompactV2Cards(); e != nil {
		log.Fatal(e)
	}
}
