package mobilebridge

import (
	"encoding/json"
	"fmt"
	"github.com/google/uuid"
	"path/filepath"
	"strings"
	"testing"
)

func TestPrivateProjectsAndSmartToday(t *testing.T) {
	path := filepath.Join(t.TempDir(), "private.sqlite")
	if !CreateLocalWorkspace(path, uuid.NewString(), "test") {
		t.Fatal("create")
	}
	s := CreateService()
	assertOK(t, s.Open(path, true))
	defer s.Close()
	call := func(op, request string) string { t.Helper(); v := s.Call(op, request); assertOK(t, v); return v }
	for _, id := range []string{"public", "private"} {
		call("workspace.mutate", fmt.Sprintf(`{"commandId":"create-%[1]s","payload":{"projectCreates":[{"id":"%[1]s","title":"%[1]s"}],"boardCreates":[{"id":"__yishankanban_project_inbox__:%[1]s","projectId":"%[1]s","title":"Inbox"}],"cards":{"patches":[],"creates":[]}}}`, id))
		for n := 0; n < 12; n++ {
			call("cards.create", fmt.Sprintf(`{"commandId":"create-%[1]s-%[2]d","payload":[{"id":"%[1]s-%[2]d","title":"%[1]s task","boardId":"__yishankanban_project_inbox__:%[1]s","kind":"task","cardType":"task","flagged":true}]}`, id, n))
		}
	}
	setup := `{"action":"setup","password":"testing123"}`
	unlock := `{"action":"unlock","password":"testing123"}`
	call("privacy.access", setup)
	call("privacy.access", `{"action":"set","projectId":"private","isPrivate":true}`)
	list := func(visible bool) {
		t.Helper()
		for _, q := range [][2]string{{"focus.choices", `{"kind":"project","parent":"","offset":0}`}, {"projects.list", `{"limit":100}`}, {"cards.entities.list", `{"cardIds":["public-1","private-1"]}`}} {
			raw := call(q[0], q[1])
			if !strings.Contains(raw, "public") || strings.Contains(raw, "private") != visible {
				t.Fatalf("visibility %v: %.250s", visible, raw)
			}
		}
	}
	list(true)
	call("privacy.access", `{"action":"lock"}`)
	list(false)
	if strings.Contains(s.Call("privacy.access", `{"action":"unlock","password":"incorrect"}`), `"ok":true`) {
		t.Fatal("invalid unlock")
	}
	list(false)
	today := func(extra string) []string {
		raw := call("now.cards.list", `{"smartVisible":true,"now":"2026-01-15T12:00:00+08:00","limit":36,"projectIds":[],"todayCardIds":["public-0","private-1"],"skippedCardIds":["public-2"]`+extra+`}`)
		var result struct {
			Data struct {
				IDs []string `json:"smartIds"`
			} `json:"data"`
		}
		if err := json.Unmarshal([]byte(raw), &result); err != nil || len(result.Data.IDs) != 6 || strings.Contains(raw, "private") {
			t.Fatalf("bad now response %.300s", raw)
		}
		for _, id := range result.Data.IDs {
			if id == "public-0" || id == "public-2" {
				t.Fatal(id)
			}
		}
		return result.Data.IDs
	}
	original := today("")
	skipped := today(fmt.Sprintf(`,"batchAction":{"kind":"skip","cardId":%q}`, original[1]))
	if skipped[1] == original[1] || fmt.Sprint(skipped) != fmt.Sprint(today("")) {
		t.Fatal(original, skipped)
	}
	undone := today(fmt.Sprintf(`,"batchAction":{"kind":"undo","cardId":%q}`, original[1]))
	if fmt.Sprint(undone) != fmt.Sprint(original) {
		t.Fatal(original, undone)
	}
	if fmt.Sprint(today(`,"rotate":true`)) == fmt.Sprint(original) {
		t.Fatal("rotation unchanged")
	}
	call("privacy.access", unlock)
	list(true)
	assertOK(t, s.Close())
	assertOK(t, s.Open(path, true))
	list(false)
	if strings.Contains(call("sync.outbox", `{"limit":100}`), "local_now_batches") {
		t.Fatal("local history leaked")
	}
}
