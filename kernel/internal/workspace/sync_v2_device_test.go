//go:build s5probe

package workspace

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
	"yishankanban/kernel/internal/syncv2"
)

func TestMain(m *testing.M) {
	flag.Set("test.run", "^TestSyncV2Device$")
	flag.Set("test.v", "true")
	if runtime.GOOS == "ios" {
		f, err := os.Create(filepath.Join(os.Getenv("HOME"), "Documents", "probe.log"))
		if err != nil {
			panic(err)
		}
		os.Stdout = f
		os.Stderr = f
	}
	os.Exit(m.Run())
}
func TestSyncV2Device(t *testing.T) {
	dir := os.Getenv("S5_PROBE_DIR")
	if runtime.GOOS == "ios" {
		dir = filepath.Join(os.Getenv("HOME"), "Documents")
	}
	if dir == "" {
		t.Fatal("missing probe dir")
	}
	path := func(k string) string { return filepath.Join(dir, k) }
	var urls map[string]string
	if runtime.GOOS == "ios" {
		raw, err := os.ReadFile(path("links.json"))
		if err != nil || json.Unmarshal(raw, &urls) != nil {
			t.Fatal("missing signed fixture URLs")
		}
		defer os.Remove(path("links.json"))
	}
	transfer := func(method string, body []byte) []byte {
		client := http.Client{Timeout: 12 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
		link := urls[method]
		if method == "SEED" {
			method = "GET"
		}
		req, e := http.NewRequest(method, link, bytes.NewReader(body))
		if e != nil || req.URL.Scheme != "https" {
			t.Fatal("invalid URL")
		}
		res, e := client.Do(req)
		if e != nil {
			if u, ok := e.(*url.Error); ok {
				t.Fatal(method, u.Err)
			}
			t.Fatal("fixture network failure", method)
		}
		defer res.Body.Close()
		if res.StatusCode != 200 {
			t.Fatal("fixture HTTP", method, res.StatusCode)
		}
		data, e := io.ReadAll(io.LimitReader(res.Body, 4<<20))
		if e != nil {
			t.Fatal(e)
		}
		t.Log("Qiniu", method, res.StatusCode)
		return data
	}
	if runtime.GOOS == "ios" {
		seed := transfer("SEED", nil)
		sum := sha256.Sum256(seed)
		if fmt.Sprintf("%x", sum) != urls["HASH"] {
			t.Fatal("seed digest")
		}
		temp := filepath.Join(t.TempDir(), "data.sqlite")
		if err := os.WriteFile(temp, seed, 0600); err != nil {
			t.Fatal(err)
		}
		checkSeed(t, temp)
		if e := os.WriteFile(path("mac.json"), transfer("GET", nil), 0600); e != nil {
			t.Fatal(e)
		}
	}
	export := func(name string, s *SyncStage) {
		data, e := json.Marshal(pendingV2(t, s))
		if e != nil {
			t.Fatal(e)
		}
		if runtime.GOOS == "ios" {
			transfer("PUT", data)
		}
		if e = os.WriteFile(path(name), data, 0600); e != nil {
			t.Fatal(e)
		}
	}
	receive := func(s *SyncStage, name string) {
		data, e := os.ReadFile(path(name))
		if e != nil {
			t.Fatal(e)
		}
		var ops []syncv2.Operation
		if e = json.Unmarshal(data, &ops); e != nil || len(ops) == 0 {
			t.Fatal(name, e)
		}
		for _, op := range ops {
			if _, e = s.Receive(op); e != nil {
				t.Fatal(name, op.ID, e)
			}
		}
	}
	fixture := func(device string) *SyncStage {
		s := newStage(t, device)
		if _, e := s.db.Exec(`INSERT INTO metadata VALUES('sync_v2_generation','slots2-probe');
 INSERT INTO boards(id,project_id,title,created_at,updated_at) VALUES('series','','Demo','2020','2020');
 INSERT INTO cards(id,board_id,title,content,card_type,repeat_enabled,is_directory,repeat_unit,repeat_start,created_at,updated_at)
 VALUES('rule','series','Rule','shared','recurrence_rule',1,1,'minute','2020-01-01T00:00:00Z','2020','2020')`); e != nil {
			t.Fatal(e)
		}
		return s
	}
	instance := occurrenceID("rule", "2020-01-01T00:00:00Z")
	init := func(s *SyncStage) {
		change(t, s, "board", "board", "b", `{"title":"Board"}`, 0)
		change(t, s, "task", "card", "c", `{"title":"Task","content":"original","position":{"board":"b","parent":"","order":1}}`, 0)
		change(t, s, "note", "card", "n", `{"title":"Note","type":{"kind":"note"},"position":{"board":"b","parent":"","order":2}}`, 0)
		change(t, s, "doc", "note_document", "n", `{"format":"blocks_v1"}`, 0)
		for _, id := range []string{"x", "y"} {
			change(t, s, "init"+id, "note_block", id, `{"noteId":"n","block":{"type":"paragraph","content":[]},"placement":{"parent":"","order":1}}`, 0)
		}
	}
	check := func(s *SyncStage) {
		var text string
		if err := s.db.QueryRow("SELECT content FROM cards WHERE id='c'").Scan(&text); err != nil || text != "newest" {
			t.Fatal(text, err)
		}
		assertV2(t, s, "SELECT count(*) FROM note_block_sync WHERE block_id='x' AND sort=7", 1)
		assertV2(t, s, "SELECT count(*) FROM note_block_sync WHERE block_id='y' AND deleted_at IS NOT NULL", 1)
		assertV2(t, s, "SELECT count(*) FROM sync_conflicts WHERE resolved_at IS NULL", 0)
		if _, err := s.Write("focus", syncv2.Entity{Kind: "app_state", Key: pageKey}, syncv2.Fields{"pref:pageFocusTargets": json.RawMessage("{}")}, 0); err == nil {
			t.Fatal("local focus leaked")
		}
		t.Log(runtime.GOOS, "verified content, order, deletion, focus, conflicts")
	}
	if runtime.GOOS != "ios" && os.Getenv("S5_PHASE") == "seed" {
		seedFixture(t, path("seed.sqlite"))
		s := fixture("mac")
		init(s)
		change(t, s, "older", "card", "c", `{"content":"older"}`, 1)
		r := &Repository{db: s.db, writable: true}
		if e := r.ensureKernelSchema(""); e != nil {
			t.Fatal(e)
		}
		if _, e := s.db.Exec("UPDATE metadata SET value='2.1' WHERE key='sync_protocol'"); e != nil {
			t.Fatal(e)
		}
		result, e := r.ExpandRecurrenceRule("slots-fixture", "rule", 1, "2020-01-01T00:02:00Z", 3)
		if e != nil || len(result.Cards) != 3 || result.Cards[0].ID != instance {
			t.Fatal("seed", e)
		}
		change(t, s, "tag-dev", "tag", "dev", `{"title":"开发中"}`, 0)
		change(t, s, "tag-qa", "tag", "qa", `{"title":"测试中"}`, 0)
		change(t, s, "mac-tag", "card", "c", `{"tag:dev":true}`, 2)
		assertV2(t, s, "SELECT count(*) FROM card_tags WHERE card_id='c' AND tag_id='dev'", 1)
		export("mac.json", s)
		return
	}
	s := fixture(runtime.GOOS)
	receive(s, "mac.json")
	receive(s, "mac.json")
	if runtime.GOOS == "ios" || os.Getenv("S5_PHASE") == "phone" {
		if len(pendingV2(t, s)) != 0 {
			t.Fatal("echo")
		}
		r := &Repository{db: s.db, writable: true}
		if err := r.ensureKernelSchema(""); err != nil {
			t.Fatal(err)
		}
		var version int64
		if err := s.db.QueryRow("SELECT record_version FROM cards WHERE id='c'").Scan(&version); err != nil {
			t.Fatal(err)
		}
		assertV2(t, s, "SELECT count(*) FROM card_tags WHERE card_id='c' AND tag_id='dev'", 1)
		t.Log("Mac tag received on phone")
		if _, err := r.PatchTaskCard("edit-on-iphone", "c", version, map[string]any{"content": "newest", "addTagIds": []any{"qa"}, "removeTagIds": []any{"dev"}}); err != nil {
			t.Fatal(err)
		}
		if _, e := r.PatchTaskCard("override-iphone", instance, 1, map[string]any{"content": "", "flagged": true}); e != nil {
			t.Fatal(e)
		}
		change(t, s, "move", "note_block", "x", `{"placement":{"parent":"","order":7}}`, 1)
		change(t, s, "delete", "note_block", "y", `{"deleted":true}`, 1)
		export("phone.json", s)
	}
	receive(s, "phone.json")
	receive(s, "mac.json")
	receive(s, "phone.json")
	check(s)
	assertV2(t, s, "SELECT count(*) FROM card_tags WHERE card_id='c' AND tag_id='dev'", 0)
	assertV2(t, s, "SELECT count(*) FROM card_tags WHERE card_id='c' AND tag_id='qa'", 1)
	t.Log("phone tag replacement verified after replay")
	assertV2(t, s, "SELECT count(*) FROM cards WHERE generated_by_rule_id='rule' AND content='shared'", 2)
	assertV2(t, s, "SELECT count(*) FROM ys_instance WHERE content='' AND flagged=1", 1)
	t.Log("verified inherited content and independent override")
}
