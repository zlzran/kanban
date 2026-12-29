package mobilebridge

import (
	"encoding/json"
	"github.com/google/uuid"
	"path/filepath"
	"testing"
	"yishankanban/kernel/internal/workspace"
)

func TestTagPlanOnReadOnlyWorkspace(t *testing.T) {
	path := filepath.Join(t.TempDir(), "tags.sqlite")
	if !CreateLocalWorkspace(path, uuid.NewString(), "tags") {
		t.Fatal("create")
	}
	s := CreateService()
	assertOK(t, s.Open(path, false))
	defer s.Close()
	for _, tc := range []struct {
		current, status string
		changes         int
	}{
		{`["outside","old"]`, "done", 2}, {`["outside","new"]`, "", 0},
	} {
		raw := s.Call("tags.move.plan", `{"categories":["a","b"],"targets":["new",null],"tags":[{"id":"new","parentId":"a"},{"id":"old","parentId":"b"}],"mappings":{"new|unassigned":"done"},"current":`+tc.current+`}`)
		assertOK(t, raw)
		var result struct {
			Data workspace.TagChange `json:"data"`
		}
		if json.Unmarshal([]byte(raw), &result) != nil || result.Data.Status != tc.status || len(result.Data.Add)+len(result.Data.Remove) != tc.changes {
			t.Fatal(raw)
		}
	}
}
