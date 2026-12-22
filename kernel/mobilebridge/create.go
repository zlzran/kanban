package mobilebridge

import (
	"database/sql"
	_ "embed"
	"github.com/google/uuid"
	"net/url"
	"os"
	"strings"
	"yishankanban/kernel/internal/workspace"
)

//go:embed empty_workspace.sql
var initialSchema string

// CreateLocalWorkspace initializes a new file in an unpublished app-owned folder.
// An existing path is never opened or replaced.
func CreateLocalWorkspace(path, id, name string) bool {
	if _, err := uuid.Parse(id); err != nil || strings.TrimSpace(name) == "" {
		return false
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return false
	}
	success := false
	defer func() {
		if !success {
			os.Remove(path)
		}
	}()
	if f.Close() != nil {
		return false
	}
	u := url.URL{Scheme: "file", Path: path, RawQuery: "mode=rw&_pragma=foreign_keys(1)"}
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		return false
	}
	defer db.Close()
	tx, err := db.Begin()
	if err != nil {
		return false
	}
	defer tx.Rollback()
	if _, err = tx.Exec(initialSchema); err != nil {
		return false
	}
	if _, err = tx.Exec("INSERT INTO metadata(key,value) VALUES('workspace_sync_id',?),('replica_id',?),('workspace_name',?)", id, uuid.NewString(), name); err != nil {
		return false
	}
	if tx.Commit() != nil || db.Close() != nil {
		return false
	}
	repo, err := workspace.OpenReadWrite(path)
	if err != nil {
		return false
	}
	defer repo.Close()
	identity, err := repo.SyncIdentity()
	success = err == nil && identity.WorkspaceID == id
	return success
}
