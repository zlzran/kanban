package mobilebridge

import (
	"database/sql"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func TestProvisionParity(t *testing.T) {
	root := t.TempDir()
	bin := filepath.Join(root, "kernel")
	if out, err := exec.Command("go", "build", "-o", bin, "../cmd/yishankanban-kernel").CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
	for _, mobile := range []bool{false, true} {
		path := filepath.Join(t.TempDir(), "新建 #1.sqlite")
		id := uuid.NewString()
		create := func() bool {
			if mobile {
				return CreateLocalWorkspace(path, id, "测试")
			}
			return exec.Command(bin, "--workspace", path, "--allow-writes", "--create-local", "测试", "--sync-id", id).Run() == nil
		}
		if !create() || create() {
			t.Fatal("exclusive creation", mobile)
		}
		db, err := sql.Open("sqlite", path)
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		if _, err = db.Exec("DELETE FROM schema_migrations WHERE version>=5; ALTER TABLE habit_checkins DROP COLUMN target_at_checkin; UPDATE metadata SET value='4' WHERE key='schema_version'; PRAGMA user_version=4; CREATE TRIGGER interrupt_upgrade BEFORE INSERT ON schema_migrations BEGIN SELECT RAISE(ABORT,'interrupt'); END"); err != nil {
			t.Fatal(err)
		}
		upgrade := func() bool {
			if mobile {
				s := CreateService()
				defer s.Close()
				return strings.Contains(s.Open(path, true), `"workspaceOpen":true`)
			}
			return exec.Command(bin, "--workspace", path, "--allow-writes", "--upgrade-local").Run() == nil
		}
		if upgrade() {
			t.Fatal("expected interruption")
		}
		verify := func(v int) {
			var count int
			if err := db.QueryRow("SELECT count(*) FROM pragma_user_version WHERE user_version=? AND user_version=(SELECT max(version) FROM schema_migrations) AND user_version=(SELECT value+0 FROM metadata WHERE key='schema_version') AND (SELECT value FROM metadata WHERE key='workspace_sync_id')=? AND NOT EXISTS(SELECT 1 FROM cards) AND EXISTS(SELECT 1 FROM boards WHERE id='__yishankanban_inbox__')", v, id).Scan(&count); err != nil || count != 1 {
				t.Fatal(mobile, v, err, count)
			}
		}
		verify(4)
		if _, err = db.Exec("DROP TRIGGER interrupt_upgrade"); err != nil {
			t.Fatal(err)
		}
		if !upgrade() || !upgrade() {
			t.Fatal("reopen", mobile)
		}
		verify(6)
	}
}
