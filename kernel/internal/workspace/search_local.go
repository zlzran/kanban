package workspace

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"
)

// Postings live only in this process. A bounded local journal detects external
// writers, including sync apply, without touching business versions or outboxes.
type localSearch struct {
	db, readers     *sql.DB
	ctx             context.Context
	cancel          context.CancelFunc
	mu              sync.RWMutex
	running, closed bool
	wg, familyWG    sync.WaitGroup
	data            *searchPostings
}
type searchPostings struct {
	seq, snapshotFloor int64
	noteHeavy          bool
	docs               map[string][]uint32
	ids                map[uint32]map[string]struct{}
	skip               map[string]struct{}
	count              int
	common             map[uint32]bool
}

func newLocalSearch(db, readers *sql.DB) *localSearch {
	ctx, cancel := context.WithCancel(context.Background())
	return &localSearch{db: db, readers: readers, ctx: ctx, cancel: cancel}
}

func (s *localSearch) close() {
	s.mu.Lock()
	s.closed = true
	s.cancel()
	s.mu.Unlock()
	s.wg.Wait()
	s.familyWG.Wait()
}

func (s *localSearch) wake() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.running || s.closed {
		return
	}
	s.running = true
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		defer func() { s.mu.Lock(); s.running = false; s.mu.Unlock() }()
		if s.install() != nil {
			return
		}
		for {
			select {
			case <-s.ctx.Done():
				return
			case <-time.After(10 * time.Millisecond):
			}
			more, err := s.step()
			if err != nil || !more {
				return
			}
		}
	}()
}

const journalReady = `SELECT count(*)=19 FROM sqlite_schema WHERE (type='trigger' AND name GLOB 'local_search_v1_*') OR (type='table' AND name='local_search_changes')`

func (s *localSearch) install() error {
	var ready bool
	if err := s.db.QueryRowContext(s.ctx, journalReady).Scan(&ready); err != nil || ready {
		return err
	}
	tx, err := s.db.BeginTx(s.ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = tx.QueryRow(journalReady).Scan(&ready); err != nil || ready {
		return err
	}
	if err = dropStatsTriggers(tx, "local_search_v1_*"); err != nil {
		return err
	}
	if _, err = tx.Exec(`DROP TABLE IF EXISTS local_search_changes;
 CREATE TABLE local_search_changes(seq INTEGER PRIMARY KEY,id TEXT NOT NULL);
 INSERT INTO local_search_changes VALUES(1,'');`); err != nil {
		return err
	}
	for _, spec := range []struct{ table, key, cols string }{
		{"workspace_items", "id", "id,repeat_instance"},
		{"task_cards", "id", "id,title,content"},
		{"directories", "id", "id,title,content"},
		{"notes", "id", "id,title,markdown_projection"},
		{"note_documents", "note_id", "note_id,document_json"},
		{"note_blocks", "note_id", "note_id,text_preview,block_name,aliases_json,memo"},
	} {
		for _, op := range []string{"INSERT", "DELETE", "UPDATE"} {
			action, row := op, "NEW"
			rowCondition, oldOwner := "", ""
			if op == "DELETE" {
				row = "OLD"
			}
			if op == "UPDATE" {
				action += " OF " + spec.cols
				oldOwner = fmt.Sprintf("INSERT INTO local_search_changes(id) SELECT OLD.%[1]s WHERE OLD.%[1]s IS NOT NEW.%[1]s;", spec.key)
				var changed []string
				for _, col := range strings.Split(spec.cols, ",") {
					changed = append(changed, "NEW."+col+" IS NOT OLD."+col)
				}
				rowCondition = " WHEN " + strings.Join(changed, " OR ")
			}
			stmt := fmt.Sprintf(`CREATE TRIGGER local_search_v1_%s_%s AFTER %s ON %s%s BEGIN %s
 INSERT INTO local_search_changes(id) VALUES(%s.%s);
 DELETE FROM local_search_changes WHERE seq<=last_insert_rowid()-4096;
 END`, spec.table, op, action, spec.table, rowCondition, oldOwner, row, spec.key)
			if _, err = tx.Exec(stmt); err != nil {
				return err
			}
		}
	}
	s.mu.Lock()
	s.data = nil
	s.mu.Unlock()
	return tx.Commit()
}

// Hash collisions only add candidates. SQL verifies each hit against the same
// visibility-scoped snapshot used to read the journal.
func grams(text string, add func(uint32)) {
	var prev uint32
	for _, r := range text {
		if r >= 'A' && r <= 'Z' {
			r += 'a' - 'A'
		}
		k := uint32(r) + 1
		add(k)
		if prev != 0 {
			add(prev*16777619 ^ k)
		}
		prev = k
	}
}

// Stop recording very common grams. They are never considered when
// selecting the rarest posting list. Oversized documents always pass through.
const postingBudget = 350000

func (p *searchPostings) put(id string, fields []string) {
	for _, k := range p.docs[id] {
		delete(p.ids[k], id)
		if len(p.ids[k]) == 0 {
			delete(p.ids, k)
		}
		p.count--
	}
	delete(p.docs, id)
	delete(p.skip, id)
	if fields == nil {
		return
	}
	set := map[uint32]struct{}{}
	for _, f := range fields {
		if len(f) > 32768 {
			p.skip[id] = struct{}{}
			return
		}
		grams(f, func(k uint32) { set[k] = struct{}{} })
	}
	if len(set) > 2048 || p.count+len(set) > postingBudget {
		p.skip[id] = struct{}{}
		return
	}
	for k := range set {
		if p.common[k] {
			continue
		}
		if len(p.ids[k]) >= 512 {
			p.common[k] = true
			continue
		}
		if p.ids[k] == nil {
			p.ids[k] = map[string]struct{}{}
		}
		p.ids[k][id] = struct{}{}
		p.docs[id] = append(p.docs[id], k)
		p.count++
	}
}

const localProjection = `SELECT i.id,coalesce(t.title,n.title,d.title,''),coalesce(t.content,n.markdown_projection,d.content,''),
 coalesce((SELECT group_concat(value,' ') FROM main.note_documents j,json_tree(j.document_json,'$.blocks[0].props.noteFields') WHERE j.note_id=i.id AND type='text'),''),
 coalesce((SELECT group_concat(block_name||' '||aliases_json||' '||memo||' '||text_preview,' ') FROM main.note_blocks WHERE note_id=i.id),'')
 FROM main.workspace_items i LEFT JOIN main.task_cards t ON t.id=i.id LEFT JOIN main.notes n ON n.id=i.id LEFT JOIN main.directories d ON d.id=i.id WHERE `

func (s *localSearch) load(p *searchPostings, where string, arg any) (string, error) {
	rows, e := s.readers.QueryContext(s.ctx, localProjection+where, arg)
	if e != nil {
		return "", e
	}
	defer rows.Close()
	last := ""
	for rows.Next() {
		var id, title, body, props, blocks string
		if e = rows.Scan(&id, &title, &body, &props, &blocks); e != nil {
			return "", e
		}
		p.put(id, []string{title, body, props, blocks, phoneticTitle(title)})
		last = id
	}
	return last, rows.Err()
}

func changes(ctx context.Context, db *sql.DB, seq int64) ([]string, int64, error) {
	rows, e := db.QueryContext(ctx, "SELECT seq,id FROM local_search_changes WHERE seq>? ORDER BY seq LIMIT 64", seq)
	if e != nil {
		return nil, seq, e
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		var n int64
		if e = rows.Scan(&n, &id); e != nil {
			return nil, seq, e
		}
		if n != seq+1 {
			return nil, -1, nil
		}
		seq = n
		ids = append(ids, id)
	}
	return ids, seq, rows.Err()
}

func newPostings() *searchPostings {
	return &searchPostings{common: map[uint32]bool{}, docs: map[string][]uint32{}, ids: map[uint32]map[string]struct{}{}, skip: map[string]struct{}{}}
}

func (s *localSearch) step() (bool, error) {
	s.mu.RLock()
	p := s.data
	s.mu.RUnlock()
	if p == nil {
		p = newPostings()
		if e := s.readers.QueryRowContext(s.ctx, "SELECT max(seq), EXISTS(SELECT 1 FROM main.note_documents LIMIT 1 OFFSET 127) FROM local_search_changes").Scan(&p.seq, &p.noteHeavy); e != nil {
			return false, e
		}
		after := ""
		for {
			last, e := s.load(p, "i.id>? ORDER BY i.id LIMIT 64", after)
			if e != nil {
				return false, e
			}
			if last == "" {
				break
			}
			after = last
			select {
			case <-s.ctx.Done():
				return false, s.ctx.Err()
			case <-time.After(8 * time.Millisecond):
			}
		}
		// A page started before the last chunk may still be reading older titles.
		if e := s.readers.QueryRowContext(s.ctx, "SELECT max(seq) FROM local_search_changes").Scan(&p.snapshotFloor); e != nil {
			return false, e
		}
		s.mu.Lock()
		s.data = p
		s.mu.Unlock()
		return true, nil
	}
	ids, seq, e := changes(s.ctx, s.readers, p.seq)
	if e != nil || seq == p.seq {
		return false, e
	}
	if seq < 0 {
		s.mu.Lock()
		s.data = nil
		s.mu.Unlock()
		return true, nil
	}
	b, _ := json.Marshal(ids)
	delta := newPostings()
	if _, e = s.load(delta, "i.id IN (SELECT value FROM json_each(?))", string(b)); e != nil {
		return false, e
	}
	var floor int64
	if e = s.readers.QueryRowContext(s.ctx, "SELECT max(seq) FROM local_search_changes").Scan(&floor); e != nil {
		return false, e
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	p.snapshotFloor = floor
	for _, id := range ids {
		p.put(id, nil)
	}
	for id := range delta.skip {
		p.skip[id] = struct{}{}
	}
	for id, keys := range delta.docs {
		if p.count+len(keys) > postingBudget {
			p.skip[id] = struct{}{}
			continue
		}
		for _, k := range keys {
			if p.common[k] {
				continue
			}
			if len(p.ids[k]) >= 512 {
				p.common[k] = true
				continue
			}
			p.docs[id] = append(p.docs[id], k)
			p.count++
			if p.ids[k] == nil {
				p.ids[k] = map[string]struct{}{}
			}
			p.ids[k][id] = struct{}{}
		}
	}
	p.seq = seq
	return true, nil
}

func (r *Repository) localCandidates(term string) (string, bool) {
	s := r.search
	if s == nil || strings.ContainsRune(term, 0) {
		return "", false
	}
	if _, ok := r.db.(snapshot); !ok {
		return "", false
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	p := s.data
	if p == nil {
		return "", false
	}
	// The native trigram query wins for long literals in task-heavy workspaces.
	if !p.noteHeavy && len([]rune(term)) >= 3 && !phoneticTerm(term) {
		return "", false
	}
	if len(p.skip) > 1024 {
		return "", false
	}
	var min, max int64
	var ready bool
	if e := r.db.QueryRow("SELECT (SELECT min(seq) FROM local_search_changes),max(seq),("+journalReady+") FROM local_search_changes").Scan(&min, &max, &ready); e != nil || !ready || p.seq < min-1 || p.snapshotFloor > max {
		return "", false
	}
	hits := map[string]struct{}{}
	if max > p.seq {
		rows, e := r.db.Query("SELECT id FROM local_search_changes WHERE seq>?", p.seq)
		if e != nil {
			return "", false
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			if rows.Scan(&id) != nil {
				return "", false
			}
			hits[id] = struct{}{}
		}
		if rows.Err() != nil {
			return "", false
		}
	}
	for id := range p.skip {
		hits[id] = struct{}{}
	}
	var rare map[string]struct{}
	first := true
	grams(term, func(k uint32) {
		if p.common[k] {
			return
		}
		if first || len(p.ids[k]) < len(rare) {
			rare = p.ids[k]
			first = false
		}
	})
	if first {
		return "", false
	}
	for id := range rare {
		hits[id] = struct{}{}
	}
	if len(hits) > 1024 {
		return "", false
	}
	a := make([]string, 0, len(hits))
	for id := range hits {
		a = append(a, id)
	}
	b, _ := json.Marshal(a)
	return string(b), true
}

const localFields = `EXISTS(SELECT 1 FROM note_documents d,json_tree(d.document_json,'$.blocks[0].props.noteFields') f WHERE d.note_id=c.id AND f.type='text' AND instr(lower(f.value),lower(?))>0)`
const localBlocks = `EXISTS(SELECT 1 FROM note_blocks nb WHERE nb.note_id=c.id AND instr(lower(trim(nb.block_name||' '||nb.aliases_json||' '||nb.memo||' '||nb.text_preview)),lower(?))>0)`
const localMetadata = `(EXISTS(SELECT 1 FROM card_tags ct JOIN tags t ON ct.tag_id=t.id WHERE ct.card_id=c.id AND t.deleted_at IS NULL AND instr(lower(t.title),lower(?))>0) OR ` + localFields + `)`

const localTagIDs = `SELECT card_id FROM card_tags JOIN tags ON tag_id=tags.id WHERE deleted_at IS NULL AND instr(lower(title),lower(?))>0`
