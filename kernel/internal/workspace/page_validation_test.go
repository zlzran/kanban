package workspace

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestLocalPageLimitsRejectWholePatch(t *testing.T) {
	r := appStateFixture(t)
	ids := func(count int) []string {
		a := make([]string, count)
		for i := range a {
			a[i] = "x"
		}
		return a
	}
	if !validPagePatch(map[string]any{"nowTodayCardIds": ids(100), "projectFocusIds": ids(1000), "collapsedCardIds": ids(10000), "nowBoardHeights": map[string]int{"a": 160, "b": 10000}, "nowPrimaryCardId": strings.Repeat("📌", 64), "nowSkippedUntil": map[string]string{"x": "2026-01-01T10:00:00.000Z"}}) {
		t.Fatal("valid boundary")
	}
	for key, v := range map[string]any{"nowTodayCardIds": ids(101), "collapsedCardIds": ids(10001), "projectFocusIds": ids(1001), "nowTodayDate": "2026/01/01", "nowPrimaryCardId": strings.Repeat("📌", 65), "nowBoardOrder": ids(21), "nowBoardHeights": map[string]int{"x": 159}, "projectFocusEnabled": 1, "nowSkippedUntil": map[string]string{"a": "bad"}} {
		if ok, err := r.PatchAppState(pageKey, map[string]any{key: v, "futureField": true}); err != ErrInvalidAppState || ok {
			t.Fatal(key, err)
		}
	}
	var n int
	if err := r.db.QueryRow("SELECT (SELECT count(*) FROM app_state)+(SELECT count(*) FROM sync_outbox)").Scan(&n); err != nil || n != 0 {
		t.Fatal(n, err)
	}
}

func TestPageLocalBaselineAndRemoteNoOp(t *testing.T) {
	path := filepath.Join(t.TempDir(), "page.sqlite")
	if !CreateLocalWorkspace(path, "ab50ba02-6fc2-4749-a544-83ba25e83d30", "fixture") {
		t.Fatal("create")
	}
	r, err := OpenReadWrite(path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	if _, err = r.PatchAppState(pageKey, map[string]any{"projectFocusIds": []string{"mine"}}); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 50; i++ {
		more, e := r.SeedSyncBaseline(100)
		if e != nil {
			t.Fatal(e)
		}
		if !more {
			break
		}
		if i == 49 {
			t.Fatal("baseline stuck")
		}
	}
	var n int
	if err = r.db.QueryRow("SELECT count(*) FROM sync_outbox WHERE entity_id=?", pageKey).Scan(&n); err != nil || n != 0 {
		t.Fatal(n, err)
	}
	batch := SyncPullBatch{Changes: []RemoteSyncChange{
		{ChangeID: "old", EntityType: "app_state", EntityID: pageKey, Operation: "upsert", Revision: 1, ChangedAt: "2026-12-01T00:00:00Z", Payload: map[string]any{"value": map[string]any{"projectFocusIds": []string{"other"}}}},
		{ChangeID: "height", EntityType: "board", EntityID: "absent", Operation: "patch", Revision: 2, ChangedAt: "2026-12-01T00:00:00Z", Payload: map[string]any{"height": 700}},
	}}
	if err = r.StageRemoteSyncBatch(batch); err != nil {
		t.Fatal(err)
	}
	result, err := r.ApplyStagedCoreSync(100)
	if err != nil || result.Applied != 2 || len(result.Changes) != 0 || result.Remaining || result.Conflicts != 0 {
		t.Fatal(result, err)
	}
	var id string
	if err = r.db.QueryRow("SELECT json_extract(value_json,'$.projectFocusIds[0]') FROM app_state WHERE key=?", pageKey).Scan(&id); err != nil || id != "mine" {
		t.Fatal(id, err)
	}
}
