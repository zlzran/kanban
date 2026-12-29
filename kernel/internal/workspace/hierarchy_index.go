package workspace

import (
	"database/sql"
	"encoding/json"
	"sort"
	"sync"
)

// Only compact leaves are cached. Ordinary items (including promoted slots)
// and the visible ancestor chain are always queried from the current snapshot.
type hierarchyIndex struct {
	mu   sync.Mutex
	runs map[int64]runSummary
}
type runSummary struct {
	revision, schema, count int64
	first, last             string
}
type runSpan struct {
	first, last float64
	count       int64
}
type leafTotals struct {
	count, late int64
	spans       []runSpan
}

// Only credit runs wholly beyond the cursor. Once those alone contain
// enough rows, no run past their farthest endpoint can affect this page.
// Include straddling runs and ties for exact (sort,id) filtering in SQL.
func (t leafTotals) bound(cursor *CardCursor, desc bool, need int64) (float64, bool) {
	sort.Slice(t.spans, func(i, j int) bool {
		if desc {
			return t.spans[i].first > t.spans[j].first
		}
		return t.spans[i].last < t.spans[j].last
	})
	for _, span := range t.spans {
		if cursor != nil && ((desc && span.last >= cursor.Sort) || (!desc && span.first <= cursor.Sort)) {
			continue
		}
		need -= span.count
		if need <= 0 {
			if desc {
				return span.first, true
			}
			return span.last, true
		}
	}
	return 0, false
}

// The existing statistics observers version groups of 16 runs. Cache entries
// are immutable values, so a late reader of an older snapshot can only cause
// a cache miss on the next request, never a mixed-version answer.
func (r *Repository) leafCounts(ids []string, now string) (map[string]leafTotals, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	raw, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	return r.scopedLeafCounts(now, "b.rule IN (SELECT value FROM json_each(?))", string(raw))
}

func (r *Repository) scopedLeafCounts(now, scope string, args ...any) (map[string]leafTotals, error) {
	out := map[string]leafTotals{}
	var cache *hierarchyIndex
	if _, ok := r.db.(snapshot); ok && r.stats != nil {
		var ready bool
		if err := r.db.QueryRow(statsObserversReady).Scan(&ready); err != nil {
			return nil, err
		}
		if ready {
			cache = &r.stats.hierarchy
		}
	}
	versions, join := "0,0", ""
	if cache != nil {
		versions = "v.rev,(SELECT schema_version FROM pragma_schema_version)"
		join = " LEFT JOIN local_stats_chunks v ON v.board=b.board AND v.part=b.seq/16+1"
	}
	rows, err := r.db.Query("SELECT b.seq,b.rule,b.due_seconds,b.first_sort,b.last_sort,"+versions+" FROM ys_runs b JOIN boards visible ON visible.id=b.board"+join+" WHERE "+scope, args...)
	if err != nil {
		return nil, err
	}
	type entry struct {
		rule       string
		due, valid bool
		summary    runSummary
		span       runSpan
	}
	runs := map[int64]entry{}
	for rows.Next() {
		var seq, seconds int64
		var rule string
		var rev sql.NullInt64
		var v runSummary
		var span runSpan
		if err = rows.Scan(&seq, &rule, &seconds, &span.first, &span.last, &rev, &v.schema); err != nil {
			rows.Close()
			return nil, err
		}
		v.revision = rev.Int64
		runs[seq] = entry{rule, seconds > 0, cache != nil && rev.Valid, v, span}
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	if len(runs) == 0 {
		return out, nil
	}
	var dirty, partial []int64
	if cache != nil {
		cache.mu.Lock()
	}
	for seq, x := range runs {
		if x.valid {
			old, ok := cache.runs[seq]
			if ok && old.schema == x.summary.schema && old.revision == x.summary.revision {
				x.summary = old
				runs[seq] = x
				continue
			}
		}
		dirty = append(dirty, seq)
	}
	if cache != nil {
		cache.mu.Unlock()
	}
	if len(dirty) > 0 {
		// A run has a fixed format, interval and due offset. ID order is
		// chronological within the run. Seek actual endpoints around any holes.
		const live = " FROM ys_slots s WHERE s.id BETWEEN b.lo AND b.hi AND +s.batch=b.seq"
		data, _ := json.Marshal(dirty)
		// applyRun seeds actual insert counts. A promotion, removal or
		// reassignment evicts the affected entries in the same transaction.
		// Only trust them while every invalidation trigger is present.
		var ready bool
		if err = r.db.QueryRow(runCountsReadySQL).Scan(&ready); err != nil {
			return nil, err
		}
		count := "(SELECT COUNT(*)" + live + ")"
		if ready {
			count = "coalesce((SELECT live FROM local_run_counts WHERE seq=b.seq)," + count + ")"
		}
		rows, err = r.db.Query("SELECT b.seq,"+count+",(SELECT "+slotDueSQL+live+" ORDER BY s.id LIMIT 1),(SELECT "+slotDueSQL+live+" ORDER BY s.id DESC LIMIT 1) FROM ys_runs b WHERE b.seq IN (SELECT value FROM json_each(?))", string(data))
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var seq, n int64
			var first, last sql.NullString
			if err = rows.Scan(&seq, &n, &first, &last); err != nil {
				rows.Close()
				return nil, err
			}
			x := runs[seq]
			x.summary.count = n
			x.summary.first = first.String
			x.summary.last = last.String
			runs[seq] = x
		}
		if err = rows.Err(); err != nil {
			return nil, err
		}
		if cache != nil {
			cache.mu.Lock()
			if cache.runs == nil || len(cache.runs)+len(dirty) > 32768 {
				cache.runs = make(map[int64]runSummary)
			}
			for _, seq := range dirty {
				if x := runs[seq]; x.valid && len(cache.runs) < 32768 {
					cache.runs[seq] = x.summary
				}
			}
			cache.mu.Unlock()
		}
	}
	for seq, x := range runs {
		v := x.summary
		t := out[x.rule]
		t.count += v.count
		if v.count > 0 && scope == "b.rule=?" {
			x.span.count = v.count
			t.spans = append(t.spans, x.span)
		}
		if now != "" && x.due && v.count > 0 && v.first < now {
			if v.last != "" && v.last < now {
				t.late += v.count
			} else {
				partial = append(partial, seq)
			}
		}
		out[x.rule] = t
	}
	if len(partial) > 0 {
		data, _ := json.Marshal(partial)
		rows, err = r.db.Query(`SELECT b.rule,(SELECT COUNT(*) FROM ys_slots s WHERE s.id BETWEEN b.lo AND b.hi AND +s.batch=b.seq AND `+slotDueSQL+`<?) FROM ys_runs b WHERE b.seq IN (SELECT value FROM json_each(?))`, now, string(data))
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var rule string
			var n int64
			if err = rows.Scan(&rule, &n); err != nil {
				rows.Close()
				return nil, err
			}
			t := out[rule]
			t.late += n
			out[rule] = t
		}
		if err = rows.Err(); err != nil {
			return nil, err
		}
	}
	return out, nil
}
