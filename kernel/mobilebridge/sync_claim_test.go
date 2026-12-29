package mobilebridge

import (
	"encoding/json"
	"path/filepath"
	"testing"

	"github.com/google/uuid"
)

func TestClaimKeepsUploadedVersionSeparateFromLaterEdits(t *testing.T) {
	path := filepath.Join(t.TempDir(), "claim.sqlite")
	if !CreateLocalWorkspace(path, uuid.NewString(), "test") {
		t.Fatal("create")
	}
	s := CreateService()
	assertOK(t, s.Open(path, true))
	defer s.Close()
	assertOK(t, s.Call("projects.create", `{"commandId":"make-project","payload":{"id":"p","title":"before"}}`))
	for n := 0; n < 32; n++ {
		raw := s.Call("sync.baseline", `{"limit":100}`)
		assertOK(t, raw)
		var page struct {
			More bool `json:"data"`
		}
		if err := json.Unmarshal([]byte(raw), &page); err != nil {
			t.Fatal(err)
		}
		if !page.More {
			break
		}
		if n == 31 {
			t.Fatal("baseline did not finish")
		}
	}
	type op struct {
		ID      string `json:"operationId"`
		Entity  string `json:"entityId"`
		Payload struct {
			Title string `json:"title"`
		} `json:"payload"`
	}
	claim := func() map[string]string {
		raw := s.Call("sync.claim", `{"limit":100}`)
		assertOK(t, raw)
		var batch struct {
			Data []op `json:"data"`
		}
		if err := json.Unmarshal([]byte(raw), &batch); err != nil {
			t.Fatal(err)
		}
		result := map[string]string{}
		for _, item := range batch.Data {
			if item.Entity == "p" {
				result[item.ID] = item.Payload.Title
			}
		}
		return result
	}
	first := claim()
	if len(first) != 1 {
		t.Fatal(first)
	}
	assertOK(t, s.Call("projects.patch", `{"commandId":"edit-project","projectId":"p","expectedRecordVersion":1,"payload":{"title":"after"}}`))
	next := claim()
	for id, title := range first {
		if title != "before" || next[id] != title || len(next) != 2 {
			t.Fatal(first, next)
		}
		delete(next, id)
	}
	for _, v := range next {
		if v != "after" {
			t.Fatal(next)
		}
	}
}
