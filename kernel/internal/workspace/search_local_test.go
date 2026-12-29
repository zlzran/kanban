package workspace

import (
	"context"
	"database/sql"
	"path/filepath"
	"reflect"
	"testing"
	"time"
)

func TestLocalSearchIndex(t *testing.T) {
	r := openSlotFixture(t, "search-local")
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	exec := func(q string) { t.Helper(); _, e := r.db.Exec(q); check(e) }
	exec(`INSERT INTO cards(id,board_id,title,card_type,kind,created_at,updated_at) VALUES('doc','board','季度报告','note','note','2020','2020');
 INSERT INTO note_documents(note_id,document_json,updated_at) VALUES('doc','{"version":1,"documentId":"doc","blocks":[{"props":{"noteFields":{"aliases":["深海测绘"]}}}]}','2020');
 INSERT INTO note_blocks(block_id,note_id,block_type,memo,updated_at) VALUES('memo','doc','paragraph','备注核查','2020');
 INSERT INTO tags(id,title,created_at,updated_at) VALUES('t','标签甲','2020','2020');
 INSERT INTO card_tags VALUES('doc','t');
 WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<10000)
 INSERT INTO cards(id,board_id,title,created_at,updated_at) SELECT 'item'||i,'board','月度工作复盘'||i,'2026-01-01','2026-01-01' FROM n`)
	count := func() [3]int {
		var n [3]int
		check(r.db.QueryRow("SELECT (SELECT count(*) FROM sync_outbox),(SELECT count(*) FROM v2_outbox),(SELECT count(*) FROM kernel_events)").Scan(&n[0], &n[1], &n[2]))
		return n
	}
	before := count()
	s := r.search
	check(s.install())
	drain := func() {
		t.Helper()
		for {
			more, e := s.step()
			check(e)
			if !more {
				break
			}
		}
	}
	drain()
	// Freeze maintenance to exercise both the pending and updated paths.
	s.mu.Lock()
	s.running = true
	s.mu.Unlock()
	find := func(term string, index bool) SearchPage {
		reader, done, e := r.ReadSnapshot(context.Background())
		check(e)
		defer done()
		if !index {
			reader.search = nil
		} else if _, ok := reader.localCandidates(term); !ok {
			t.Fatalf("no index for %q", term)
		}
		page, e := reader.SearchWorkspace(SearchRequest{Now: "2026-09-09T00:00:00Z", Query: term, Filters: SearchFilters{SortBy: "relevance", ResultTypes: []string{"card"}}})
		check(e)
		return page
	}
	compare := func(q string) {
		t.Helper()
		a := time.Now()
		want := find(q, false)
		b := time.Now()
		got := find(q, true)
		t.Log(q, b.Sub(a), time.Since(b))
		if want.Total == 0 || !reflect.DeepEqual(got, want) {
			t.Fatalf("query %q got %d expected %d", q, got.Total, want.Total)
		}
	}
	for _, q := range []string{"深海", "标签", "核查", "报告", "jdbg", "jidubaogao", "ydgzfp9999", "测"} {
		compare(q)
	}
	if before != count() {
		t.Fatal("build wrote outbox")
	}
	exec(`UPDATE notes SET title='崭新标题' WHERE id='doc'; UPDATE note_blocks SET memo='调研' WHERE note_id='doc'`)
	compare("崭新")
	compare("调研")
	before = count()
	drain()
	compare("崭新")
	compare("调研")
	if find("报告", true).Total != 0 || before != count() {
		t.Fatal("stale result or sync side effect")
	}
	path := filepath.Join(t.TempDir(), "copy.sqlite")
	check(r.ExportBootstrap(path))
	db, e := sql.Open("sqlite", path)
	check(e)
	defer db.Close()
	var n int
	check(db.QueryRow("SELECT count(*) FROM sqlite_schema WHERE name GLOB 'local_search_*'").Scan(&n))
	if n != 0 {
		t.Fatal("journal exported")
	}
}

func TestLocalSearchVisibilityAndRebuild(t *testing.T) {
	r := openSlotFixture(t, "visibility-search")
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	_, e := r.db.Exec(`INSERT INTO projects(id,title,created_at,updated_at)VALUES('hidden','项目','2026','2026');
 UPDATE boards SET project_id='hidden' WHERE id='board';
 INSERT INTO cards(id,board_id,title,created_at,updated_at) VALUES('secret','board','保密任务','2026','2026');
 WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<150)
 INSERT INTO cards(id,board_id,title,kind,card_type,created_at,updated_at) SELECT 'n'||i,'board','笔记','note','note','2026','2026' FROM n;
 INSERT INTO note_documents(note_id,document_json,updated_at) SELECT id,'{"blocks":[{"props":{"noteFields":{"aliases":["属性搜索测试"]}}}]}','2026' FROM notes;`)
	check(e)
	query := func(term string, total int64, requireIndex bool) {
		reader, release, e := r.ReadSnapshot(context.Background())
		check(e)
		defer release()
		if requireIndex {
			if _, ok := reader.localCandidates(term); !ok {
				t.Fatal("index not ready", term)
			}
		}
		p, e := reader.SearchWorkspace(SearchRequest{Query: term, Now: "2026-09-09T00:00:00Z", Filters: SearchFilters{SortBy: "relevance", ResultTypes: []string{"card"}}})
		check(e)
		if p.Total != total {
			t.Fatalf("%q got %d want %d", term, p.Total, total)
		}
	}
	query("保密", 1, false)
	r.search.wg.Wait()
	query("属性搜索", 150, true)
	query("bm", 1, true)
	yes := true
	for _, a := range []PrivacyRequest{{Action: "setup", Password: "test-only"}, {Action: "set", ProjectID: "hidden", Private: &yes}, {Action: "lock"}} {
		_, e = r.PrivacyAccess(a)
		check(e)
	}
	query("保密", 0, true)
	query("属性搜索", 0, true)
	_, e = r.PrivacyAccess(PrivacyRequest{Action: "unlock", Password: "test-only"})
	check(e)
	query("保密", 1, true)
	r.search.wg.Wait()
	_, e = r.db.Exec("DROP TRIGGER local_search_v1_task_cards_UPDATE; UPDATE task_cards SET title='新名' WHERE id='secret'")
	check(e)
	query("新名", 1, false)
	r.search.wg.Wait()
	query("新名", 1, true)
}

func TestLocalSearchRemoteUpdateDoesNotEcho(t *testing.T) {
	mac, phone := newStage(t, "mac"), newStage(t, "phone")
	idx := newLocalSearch(phone.db, phone.db)
	defer idx.close()
	if e := idx.install(); e != nil {
		t.Fatal(e)
	}
	deliver := func() {
		t.Helper()
		for _, op := range pendingV2(t, mac) {
			if _, e := phone.Receive(op); e != nil {
				t.Fatal(e)
			}
			if e := mac.Ack(op); e != nil {
				t.Fatal(e)
			}
		}
	}
	verify := func(q string, want int64) {
		t.Helper()
		tx, e := phone.db.Begin()
		if e != nil {
			t.Fatal(e)
		}
		reader := Repository{db: snapshot{tx, context.Background()}, search: idx}
		if _, ok := reader.localCandidates(q); !ok {
			tx.Rollback()
			t.Fatal("missing candidate index")
		}
		page, e := reader.SearchWorkspace(SearchRequest{Query: q, Now: "2026-09-09T00:00:00Z", Filters: SearchFilters{SortBy: "relevance", ResultTypes: []string{"card"}}})
		tx.Rollback()
		if e != nil || page.Total != want {
			t.Fatalf("%s %d %v", q, page.Total, e)
		}
	}
	change(t, mac, "board", "board", "b", `{"title":"Board"}`, 0)
	change(t, mac, "init", "card", "c", `{"title":"整理材料","position":{"board":"b","parent":"","order":1}}`, 0)
	deliver()
	idx.wake()
	idx.wg.Wait()
	verify("整理", 1)
	idx.wg.Wait()
	change(t, mac, "rename", "card", "c", `{"title":"核实数据"}`, 1)
	deliver()
	verify("核实", 1)
	idx.wg.Wait()
	verify("整理", 0)
	idx.wg.Wait()
	verify("hssj", 1)
	idx.wg.Wait()
	if len(pendingV2(t, phone)) != 0 || len(pendingV2(t, mac)) != 0 {
		t.Fatal("search echoed remote change")
	}
}
