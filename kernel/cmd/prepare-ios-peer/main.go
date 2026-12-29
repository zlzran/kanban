// prepare-ios-peer provisions a new peer using the existing shared bootstrap
// export. It never opens the personal workspace or writes to a device.
package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"

	"yishankanban/kernel/internal/workspace"
)

func check(err error) {
	if err != nil {
		panic(err)
	}
}
func read(path string) []byte { data, err := os.ReadFile(path); check(err); return data }
func main() {
	if len(os.Args) != 3 {
		panic("expected verified backup and private staging directory")
	}
	source, root := os.Args[1], os.Args[2]
	first := read(filepath.Join(root, "start.json"))
	if !bytes.Equal(first, read(filepath.Join(root, "end.json"))) {
		panic("cursor changed")
	}
	var state struct {
		ID      string
		Through map[string]int64
	}
	check(json.Unmarshal(first, &state))
	if state.ID == "" || len(state.Through) == 0 {
		panic("missing peer identity")
	}
	var manifest map[string]string
	check(json.Unmarshal(read(filepath.Join(source, "verified.json")), &manifest))
	temp, err := os.MkdirTemp(root, "private-")
	check(err)
	defer os.RemoveAll(temp)
	src, err := os.Open(filepath.Join(source, "data.sqlite"))
	check(err)
	clone := filepath.Join(temp, "data.sqlite")
	dest, err := os.OpenFile(clone, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	check(err)
	h := sha256.New()
	_, err = io.Copy(io.MultiWriter(dest, h), src)
	check(err)
	check(src.Close())
	check(dest.Close())
	if fmt.Sprintf("%x", h.Sum(nil)) != manifest["data.sqlite"] {
		panic("backup changed")
	}
	repo, err := workspace.OpenReadWrite(clone)
	check(err)
	defer repo.Close()
	identity, err := repo.SyncIdentity()
	check(err)
	if identity.WorkspaceID != state.ID {
		panic("wrong workspace")
	}
	staged := filepath.Join(temp, "peer")
	check(os.Mkdir(staged, 0700))
	path := filepath.Join(staged, "data.sqlite")
	check(repo.RestoreBootstrap(path, state.Through))
	peer, err := workspace.OpenReadOnly(path)
	check(err)
	got, err := peer.SyncIdentity()
	check(err)
	check(peer.Close())
	if got.WorkspaceID != identity.WorkspaceID || got.ReplicaID == identity.ReplicaID {
		panic("invalid replica")
	}
	names, err := workspace.InspectBootstrapImages(path, state.ID)
	check(err)
	check(os.MkdirAll(filepath.Join(staged, "assets", "images"), 0700))
	for _, name := range names {
		data := read(filepath.Join(source, "assets", "images", name))
		if !workspace.ValidSyncImage(name, data) {
			panic("invalid attachment")
		}
		check(os.WriteFile(filepath.Join(staged, "assets", "images", name), data, 0600))
	}
	var meta struct{ Name string }
	check(json.Unmarshal(read(filepath.Join(source, "workspace.json")), &meta))
	if meta.Name == "" {
		panic("missing name")
	}
	now := time.Now().UTC().Format(time.RFC3339)
	data, err := json.Marshal(map[string]any{"id": state.ID, "name": meta.Name, "createdAt": now, "lastOpenedAt": now, "version": 1})
	check(err)
	check(os.WriteFile(filepath.Join(staged, "workspace.json"), data, 0600))
	if _, err = os.Lstat(filepath.Join(root, "peer")); !os.IsNotExist(err) {
		panic("destination exists")
	}
	check(os.Rename(staged, filepath.Join(root, "peer")))
	fmt.Printf("Verified independent peer with %d images\n", len(names))
}
