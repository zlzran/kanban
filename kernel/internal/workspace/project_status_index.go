package workspace

import (
	"container/heap"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"sort"
	"sync"
	"time"
)

// A first page needs exact counts but two pages of 240 rows and one lookahead
// per status. The full query remains authoritative for deeper cursors,
// merged tag combinations, and note queries.
const statusHeadLimit = 481

var errStatusMiss = errors.New("status cursor beyond indexed prefix")

type projectStatusIndex struct {
	mu       sync.Mutex
	scope    string
	projects map[string]*projectStatusEntry
}
type projectStatusEntry struct {
	from, until string
	parts       map[statsPartition]*statusPart
}
type statusGroup struct{ kind, status string }
type statusPart struct {
	rev, order   int64
	tagged       bool
	groups       map[statusGroup]*statusHead
	plainWaiting statusHead
	repeats      map[string]globalCandidate
}
type statusHead struct {
	tags map[string]int64
	n    int64
	best statusHeap
}
type statusHeap []globalCandidate

func earlierStatus(a, b globalCandidate) bool {
	return a.time > b.time || a.time == b.time && a.id < b.id
}
func (h statusHeap) Len() int           { return len(h) }
func (h statusHeap) Less(i, j int) bool { return earlierStatus(h[j], h[i]) }
func (h statusHeap) Swap(i, j int)      { h[i], h[j] = h[j], h[i] }
func (h *statusHeap) Push(x any)        { *h = append(*h, x.(globalCandidate)) }
func (h *statusHeap) Pop() any          { a := *h; n := len(a) - 1; *h = a[:n]; return a[n] }
func (h *statusHead) add(c globalCandidate) {
	h.n++
	if len(h.best) < statusHeadLimit {
		heap.Push(&h.best, c)
	} else if earlierStatus(c, h.best[0]) {
		h.best[0] = c
		heap.Fix(&h.best, 0)
	}
}

type statusBuild struct {
	entry                 *projectStatusEntry
	dirty                 map[statsPartition]*statusPart
	boards, chunks, scope string
}

func (r *Repository) prepareStatus(q ProjectStatusCardQuery) (*statusBuild, error) {
	var ready bool
	if err := r.db.QueryRow(statsObserversReady).Scan(&ready); err != nil || !ready {
		return nil, err
	}
	var scope string
	var hidden bool
	if err := r.db.QueryRow(`SELECT json_array(rev,(SELECT schema_version FROM pragma_schema_version)),
 EXISTS(SELECT 1 FROM sqlite_temp_schema WHERE name='hidden_projects') FROM local_stats_revision WHERE board=''`).Scan(&scope, &hidden); err != nil {
		return nil, err
	}
	if hidden {
		var ids string
		if err := r.db.QueryRow("SELECT json_group_array(id) FROM hidden_projects").Scan(&ids); err != nil {
			return nil, err
		}
		scope += ids
	}
	idx := &r.stats.status
	idx.mu.Lock()
	if idx.scope != scope {
		idx.scope = scope
		idx.projects = make(map[string]*projectStatusEntry)
	}
	prev := idx.projects[q.ProjectID]
	idx.mu.Unlock()
	if prev == nil && r.stats.disk != nil {
		prev = r.stats.disk.readStatus(statusFile(q.ProjectID, scope))
		// Reuse the decoded immutable heads in memory. Every query still validates
		// the time interval, visible boards and their transaction-local revisions.
		if prev != nil {
			idx.mu.Lock()
			if idx.scope == scope && len(idx.projects) < 4 && idx.projects[q.ProjectID] == nil {
				idx.projects[q.ProjectID] = prev
			}
			idx.mu.Unlock()
		}
	}
	if prev != nil && (q.Now < prev.from || prev.until != "" && q.Now >= prev.until) {
		prev = nil
	}
	rows, err := r.db.Query(`WITH visible AS (SELECT b.id FROM boards b JOIN projects p ON p.id=b.project_id WHERE b.project_id=? AND b.status='active' AND p.archived_at IS NULL AND p.deleted_at IS NULL)
 SELECT b.id,0,coalesce(v.rev,0),coalesce(o.rev,0) FROM visible b LEFT JOIN local_stats_revision v ON v.board=b.id LEFT JOIN local_status_order o ON o.board=b.id
 UNION ALL SELECT v.board,v.part,v.rev,0 FROM local_stats_chunks v JOIN visible b ON b.id=v.board`, q.ProjectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	b := &statusBuild{entry: &projectStatusEntry{from: q.Now, parts: map[statsPartition]*statusPart{}}, dirty: map[statsPartition]*statusPart{}}
	var ids []string
	var chunks [][2]any
	for rows.Next() {
		var key statsPartition
		var rev, order int64
		if err = rows.Scan(&key.board, &key.part, &rev, &order); err != nil {
			return nil, err
		}
		if prev != nil {
			if p := prev.parts[key]; p != nil && p.rev == rev && p.order == order && (!q.IncludeTagSetCounts || p.tagged) {
				b.entry.parts[key] = p
				continue
			}
		}
		p := &statusPart{tagged: q.IncludeTagSetCounts, rev: rev, order: order, groups: map[statusGroup]*statusHead{}, repeats: map[string]globalCandidate{}}
		b.entry.parts[key] = p
		b.dirty[key] = p
		if key.part == 0 {
			ids = append(ids, key.board)
		} else {
			chunks = append(chunks, [2]any{key.board, key.part})
		}
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	if len(b.dirty) == 0 {
		return b, nil
	}
	// The global waiting predicate compares timestamps as TEXT, including
	// ancestors. Never reuse a result across a future start or clock rollback.
	if err = r.db.QueryRow("SELECT coalesce(min(available_at),'') FROM workspace_items WHERE available_at>?", q.Now).Scan(&b.entry.until); err != nil {
		return nil, err
	}
	a, _ := json.Marshal(ids)
	c, _ := json.Marshal(chunks)
	b.boards = string(a)
	b.chunks = string(c)
	b.scope = scope
	return b, nil
}

func (r *Repository) fillStatus(b *statusBuild, q ProjectStatusCardQuery, sql string, args []any, summaryRuns bool) error {
	// Resolve effective tags through the same view as the full query, including
	// inherited tags and explicit empty overrides. Store only histogram keys.
	tags := "NULL"
	if q.IncludeTagSetCounts {
		tags = "(SELECT json_group_array(tag_id) FROM (SELECT tag_id FROM card_tags WHERE card_id=e.id ORDER BY tag_id))"
	}
	// Ordinary untagged tasks dominate large workspaces. Only probe
	// the effective view for direct tags, inherited overrides or compact slots.
	if q.IncludeTagSetCounts {
		var sparse bool
		if err := r.db.QueryRow("SELECT count(*)=2 FROM sqlite_schema WHERE name IN ('ys_direct_tags','ys_instance')").Scan(&sparse); err != nil {
			return err
		}
		if sparse {
			tags = "CASE WHEN e.part=0 AND e.id NOT IN (SELECT card_id FROM ys_direct_tags) AND e.id NOT IN (SELECT id FROM ys_instance) THEN '[]' ELSE " + tags + " END"
		}
	}
	type run struct {
		key                      statsPartition
		status, seq, stamp, rule string
	}
	var runs []run
	rows, err := r.db.Query(sql+` SELECT board_id,part,id,updated_at,card_type,display_status,
 CASE WHEN display_status='waiting' AND repeat_instance=1 THEN coalesce(generated_by_rule_id,parent_id,id) END,`+tags+` FROM eligible e`, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var key statsPartition
		var c globalCandidate
		var kind, status string
		var rule, tagSet *string
		if err = rows.Scan(&key.board, &key.part, &c.id, &c.time, &kind, &status, &rule, &tagSet); err != nil {
			return err
		}
		p := b.dirty[key]
		if p == nil {
			return ErrInvalidWorkspace
		}
		if summaryRuns && key.part != 0 {
			entry := run{key: key, status: status, seq: c.id, stamp: c.time}
			if rule != nil {
				entry.rule = *rule
			}
			runs = append(runs, entry)
			continue
		}
		h := p.groups[statusGroup{kind, status}]
		if h == nil {
			h = &statusHead{}
			p.groups[statusGroup{kind, status}] = h
		}
		h.add(c)
		if tagSet != nil {
			if h.tags == nil {
				h.tags = make(map[string]int64)
			}
			h.tags[*tagSet]++
		}
		if kind != "task" {
			continue
		}
		if rule != nil {
			if old, ok := p.repeats[*rule]; !ok || earlierStatus(c, old) {
				p.repeats[*rule] = c
			}
		} else if status == "waiting" {
			p.plainWaiting.add(c)
		}
	}
	if err = rows.Err(); err != nil {
		return err
	}
	// Process newest runs first. Count real slots, including holes from
	// promotion/deletion. Keep just enough IDs to fill the cached prefix
	// and one winner per waiting family, even on tied timestamps.
	if len(runs) > 0 {
		sort.Slice(runs, func(i, j int) bool { return runs[i].stamp > runs[j].stamp })
		snap := r.db.(snapshot)
		stmt, e := snap.tx.PrepareContext(snap.ctx, `SELECT
		  (SELECT count(*) FROM ys_slots s WHERE s.id BETWEEN b.lo AND b.hi AND +s.batch=b.seq),
		  (SELECT json_group_array(id) FROM (SELECT s.id FROM ys_slots s WHERE s.id BETWEEN b.lo AND b.hi AND +s.batch=b.seq ORDER BY s.id LIMIT ?))
		  FROM ys_runs b WHERE b.seq=?`)
		if e != nil {
			return e
		}
		defer stmt.Close()
		for _, x := range runs {
			p := b.dirty[x.key]
			group := statusGroup{"task", x.status}
			h := p.groups[group]
			if h == nil {
				h = &statusHead{}
				p.groups[group] = h
			}
			limit := statusHeadLimit
			if len(h.best) == statusHeadLimit && x.stamp < h.best[0].time {
				limit = 0
				if x.rule != "" {
					limit = 1
				}
			}
			var count int64
			var encoded string
			if e = stmt.QueryRowContext(snap.ctx, limit, x.seq).Scan(&count, &encoded); e != nil {
				return e
			}
			if count == 0 {
				if h.n == 0 {
					delete(p.groups, group)
				}
				continue
			}
			var ids []string
			if e = json.Unmarshal([]byte(encoded), &ids); e != nil {
				return e
			}
			if int64(len(ids)) != min(count, int64(limit)) {
				return ErrInvalidWorkspace
			}
			h.n += count - int64(len(ids))
			for i, id := range ids {
				c := globalCandidate{id: id, time: x.stamp}
				h.add(c)
				if i == 0 && x.rule != "" {
					if old, ok := p.repeats[x.rule]; !ok || earlierStatus(c, old) {
						p.repeats[x.rule] = c
					}
				}
			}
		}
	}
	// Publish immutable partitions only after complete iteration.
	idx := &r.stats.status
	idx.mu.Lock()
	defer idx.mu.Unlock()
	if idx.scope == b.scope {
		if len(idx.projects) >= 4 && idx.projects[q.ProjectID] == nil {
			for k := range idx.projects {
				delete(idx.projects, k)
				break
			}
		}
		idx.projects[q.ProjectID] = b.entry
		if d := r.stats.disk; d != nil && len(b.entry.parts) > 0 {
			d.queue(statsWrite{file: statusFile(q.ProjectID, b.scope), status: b.entry})
		}
	}
	return nil
}

func (r *Repository) statusFirstPage(b *statusBuild, q ProjectStatusCardQuery, statuses []string, limit int) (GlobalCardPage, error) {
	page := emptyStatusPage()
	var top statusHead
	counts := map[string]int64{}
	add := func(s string, h *statusHead) {
		if q.IncludeTagSetCounts && q.Cursor == nil {
			for key, n := range h.tags {
				counts[key] += n
			}
		}
		page.Total += h.n
		page.StatusCounts[s] += h.n
		for _, c := range h.best {
			top.add(c)
		}
	}
	winners := map[string]globalCandidate{}
	for _, p := range b.entry.parts {
		for group, h := range p.groups {
			if group.kind != "task" && !globalContainsString(q.CardTypes, group.kind) {
				continue
			}
			s := group.status
			if len(statuses) > 0 && !globalContainsString(statuses, s) {
				continue
			}
			if group.kind == "task" && q.MergeWaitingRepeats && s == "waiting" {
				add(s, &p.plainWaiting)
				for k, c := range p.repeats {
					if old, ok := winners[k]; !ok || earlierStatus(c, old) {
						winners[k] = c
					}
				}
			} else {
				add(s, h)
			}
		}
	}
	for _, c := range winners {
		page.Total++
		page.StatusCounts["waiting"]++
		top.add(c)
	}
	if page.Total == 0 {
		return page, nil
	}
	sort.Slice(top.best, func(i, j int) bool { return earlierStatus(top.best[i], top.best[j]) })
	if q.Cursor != nil {
		boundary := globalCandidate{id: q.Cursor.ID, time: q.Cursor.Time}
		start := sort.Search(len(top.best), func(i int) bool { return earlierStatus(boundary, top.best[i]) })
		if page.Total > int64(len(top.best)) && len(top.best)-start <= limit {
			return GlobalCardPage{}, errStatusMiss
		}
		top.best = top.best[start:]
		if len(top.best) == 0 {
			return emptyStatusPage(), nil
		}
	}
	built, err := r.buildGlobalCardPage(top.best, page.Total, limit)
	built.StatusCounts = page.StatusCounts
	keys := make([]string, 0, len(counts))
	for k := range counts {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		var ids []string
		if e := json.Unmarshal([]byte(k), &ids); e != nil {
			return GlobalCardPage{}, e
		}
		built.TagSetCounts = append(built.TagSetCounts, TagSetCount{TagIDs: ids, Count: counts[k]})
	}
	return built, err
}

// Prepare the largest visible project on a separate read connection. The
// metrics only choose work; the actual counts always come from scoped rows.
func (r *Repository) WarmProjectStatus(ctx context.Context) error {
	if r.stats == nil || r.readers == nil {
		return nil
	}
	s, end, err := r.ReadSnapshot(ctx)
	if err != nil {
		return err
	}
	defer end()
	var project string
	err = s.db.QueryRow(`SELECT b.project_id FROM boards b JOIN projects p ON p.id=b.project_id
 JOIN board_card_metrics m ON m.board_id=b.id
 WHERE b.status='active' AND p.archived_at IS NULL AND p.deleted_at IS NULL
 GROUP BY b.project_id HAVING sum(m.active_card_count)>=1000 ORDER BY sum(m.active_card_count) DESC LIMIT 1`).Scan(&project)
	if err == sql.ErrNoRows {
		return nil
	}
	if err != nil {
		return err
	}
	if project == "" {
		return nil
	}
	_, err = s.LoadProjectStatusCards(ProjectStatusCardQuery{ProjectID: project, IncludeTagSetCounts: true, Now: time.Now().UTC().Format("2006-01-02T15:04:05.000Z"), Limit: 1})
	return err
}
