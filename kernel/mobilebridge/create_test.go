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
	if err = db.QueryRow(`SELECT count(*) FROM sqlite_schema WHERE
 (type='table' AND name IN ('workspace_items','task_cards','notes','directories')) OR (type='view' AND name='cards')`).Scan(&n); err != nil || n != 5 {
		t.Fatalf("invalid item layout: %d %v", n, err)
	}
	if err = db.QueryRow(`SELECT user_version FROM pragma_user_version WHERE user_version=(SELECT value+0 FROM metadata WHERE key='schema_version') AND user_version=(SELECT max(version) FROM schema_migrations)`).Scan(&n); err != nil || n != 6 {
		t.Fatalf("invalid version markers: %d %v", n, err)
	}

	if err = db.QueryRow("SELECT count(*) FROM boards WHERE id='__yishankanban_inbox__' AND (SELECT value FROM metadata WHERE key='workspace_sync_id')=?", id).Scan(&n); err != nil || n != 1 {
		t.Fatal(err, n)
	}
}
