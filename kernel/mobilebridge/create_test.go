package mobilebridge

import (
	"database/sql"
	"github.com/google/uuid"
	"path/filepath"
	"testing"
)

func TestLocalWorkspace(t *testing.T) {
	path := filepath.Join(t.TempDir(), "移山 #1.sqlite")
	id := uuid.NewString()
	if !CreateLocalWorkspace(path, id, "个人") {
		t.Fatal("create")
	}
	if CreateLocalWorkspace(path, uuid.NewString(), "overwrite") {
		t.Fatal("overwrote existing workspace")
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var n int
	if err = db.QueryRow("SELECT count(*) FROM boards WHERE id='__yishankanban_inbox__' AND (SELECT value FROM metadata WHERE key='workspace_sync_id')=?", id).Scan(&n); err != nil || n != 1 {
		t.Fatal(err, n)
	}
}
