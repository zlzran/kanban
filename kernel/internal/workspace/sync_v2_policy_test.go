package workspace

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestSyncV2PolicyJournal(t *testing.T) {
	a, b := newStage(t, "mac"), newStage(t, "ios")
	left := &Repository{db: a.db, v2: a.Store, writable: true}
	right := &Repository{db: b.db, v2: b.Store, writable: true}
	const password = "test-only-123"
	if _, err := left.PrivacyAccess(PrivacyRequest{Action: "setup", Password: password}); err != nil {
		t.Fatal(err)
	}
	if err := left.flushLocalPolicy(t.Context()); err != nil {
		t.Fatal(err)
	}
	ops := pendingV2(t, a)
	if len(ops) != 1 {
		t.Fatal(len(ops))
	}
	raw, _ := json.Marshal(ops[0])
	if strings.Contains(string(raw), password) || strings.Contains(string(raw), "recovery") || strings.Contains(string(raw), "securityQuestions") {
		t.Fatal("local recovery leaked")
	}
	if _, err := b.db.Exec("INSERT INTO v2_inbox(id,body) VALUES(?,?)", ops[0].ID, raw); err != nil {
		t.Fatal(err)
	}
	if _, err := b.ApplySlice(t.Context()); err != nil {
		t.Fatal(err)
	}
	state, err := right.PrivacyAccess(PrivacyRequest{Action: "state"})
	if err != nil || !state.Pending || state.Configured {
		t.Fatal(state, err)
	}
	if _, err = right.PrivacyAccess(PrivacyRequest{Action: "approve", Password: "wrong"}); err == nil {
		t.Fatal("wrong password")
	}
	state, err = right.PrivacyAccess(PrivacyRequest{Action: "approve", Password: password})
	if err != nil || state.Pending || !state.Configured || !state.Unlocked {
		t.Fatal(state, err)
	}
	assertV2(t, b, "SELECT count(*) FROM sync_outbox", 0)
}
