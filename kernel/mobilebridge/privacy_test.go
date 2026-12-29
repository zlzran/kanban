package mobilebridge

import (
	"database/sql"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/uuid"
	"yishankanban/kernel/internal/workspace"
)

func TestPrivacyPasswordTransfer(t *testing.T) {
	root := t.TempDir()
	id := uuid.NewString()
	mac := filepath.Join(root, "mac.sqlite")
	ios := filepath.Join(root, "ios.sqlite")
	if !CreateLocalWorkspace(mac, id, "source") || !CreateLocalWorkspace(ios, id, "peer") {
		t.Fatal("create")
	}
	db, err := sql.Open("sqlite", mac)
	if err != nil {
		t.Fatal(err)
	}
	// Node crypto.scryptSync('test-only-旧密码', Buffer.alloc(16, 1), 32).
	_, err = db.Exec(`INSERT INTO app_state(key,value_json,updated_at) VALUES('project_privacy','{"version":2,"privateProjectIds":["p"],"passwordSalt":"AQEBAQEBAQEBAQEBAQEBAQ==","passwordHash":"W2xq3umOKHC35zLCZzGDwWwYGGIMXvoMet0us7ORYN4=","securityQuestions":[{"answerHash":"local-only"}]}','today')`)
	db.Close()
	if err != nil {
		t.Fatal(err)
	}
	source, err := workspace.OpenReadWrite(mac)
	if err != nil {
		t.Fatal(err)
	}
	defer source.Close()
	operations, err := source.PendingSyncOperations(10)
	if err != nil || len(operations) != 1 {
		t.Fatal(err, len(operations))
	}
	op := operations[0]
	payload, _ := json.Marshal(op.Payload)
	if strings.Contains(string(payload), "local-only") || strings.Contains(string(payload), "旧密码") || op.EntityID != "project_privacy_access" {
		t.Fatal("unexpected privacy payload")
	}
	peer, err := workspace.OpenReadWrite(ios)
	if err != nil {
		t.Fatal(err)
	}
	defer peer.Close()
	change := workspace.RemoteSyncChange{ChangeID: "policy-1", EntityType: "app_state", EntityID: op.EntityID, Operation: op.Operation, Payload: op.Payload, DeviceID: "mac", Revision: 1, EntityVersion: 1, ChangedAt: "2026-01-01T00:00:00Z"}
	if err = peer.StageRemoteSyncBatch(workspace.SyncPullBatch{Changes: []workspace.RemoteSyncChange{change}}); err != nil {
		t.Fatal(err)
	}
	applied, err := peer.ApplyStagedCoreSync(10)
	if err != nil || applied.Applied != 1 {
		t.Fatal(err, applied)
	}
	copyPath := filepath.Join(root, "bootstrap.sqlite")
	if err = source.ExportBootstrap(copyPath); err != nil {
		t.Fatal(err)
	}
	service := CreateService()
	defer service.Close()
	for _, path := range []string{ios, copyPath, mac} {
		assertOK(t, service.Open(path, true))
		state := service.Call("privacy.access", `{"action":"state"}`)
		if !strings.Contains(state, `"unlocked":false`) || !strings.Contains(state, `"privateProjectIds":["p"]`) {
			t.Fatal(state)
		}
		if strings.Contains(service.Call("privacy.access", `{"action":"unlock","password":"wrong"}`), `"ok":true`) {
			t.Fatal("accepted wrong password")
		}
		assertOK(t, service.Call("privacy.access", `{"action":"unlock","password":"test-only-旧密码"}`))
	}
}
