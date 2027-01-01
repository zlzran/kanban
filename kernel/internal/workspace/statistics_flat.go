package workspace

import (
	"database/sql"
	"runtime"
	"sync"
)

// Split one large scan into rowid ranges only after flatStatistics has ruled out
// parents, generated children, serial execution and dependencies. Keep
// small incremental reads and narrow selections on the caller's transaction.
func (r *Repository) buildFlatStatistics(source, encoded string, dirty map[statsPartition]*boardStatistics) error {
	serial := func() error {
		groups := make(map[string]*tagTimelines)
		if err := r.readFlatStatistics(source, groups, encoded); err != nil {
			return err
		}
		return attachFlatGroups(dirty, groups, 0)
	}
	owner := r.snapshotOwner
	workers := min(6, runtime.GOMAXPROCS(0))
	if workers < 2 || owner == nil || owner.readerDSN == "" {
		return serial()
	}
	// Only use a range scan when the selected boards dominate the table.
	// Sparse rowids and narrow filters keep the board-indexed query.
	var count, lo, hi int64
	if err := r.db.QueryRow(`SELECT coalesce(sum(active_card_count),0),
 (SELECT min(rowid) FROM workspace_items),(SELECT max(rowid) FROM workspace_items)
 FROM board_card_metrics WHERE board_id IN (SELECT value FROM json_each(?))`, encoded).Scan(&count, &lo, &hi); err != nil || count < 100_000 || lo < 0 || hi-lo > 2*count {
		return serial()
	}
	workers = min(workers, int(count/50_000))
	if runtime.GOOS == "ios" {
		workers = min(workers, 3)
	}
	// Do not pool-hop through the foreground reader pool: other callers can
	// hold its connections while waiting for the statistics mutex.
	pool, err := sql.Open("sqlite", owner.readerDSN)
	if err != nil {
		return serial()
	}
	defer pool.Close()
	ctx := r.db.(snapshot).ctx
	readers := []*Repository{r}
	for len(readers) < workers {
		peer, release, err := owner.readSnapshotFrom(ctx, pool)
		if err != nil {
			return serial()
		}
		defer release()
		if !peer.matchesFlatRevision(encoded, dirty) {
			return serial()
		}
		readers = append(readers, peer)
	}
	// Keep each partial timeline independent, including on disk. This avoids
	// copying a million ID entries to merge a single large board.
	const query = flatStatisticsSQL + "i.rowid BETWEEN ? AND ? AND +" + flatStatisticsFilter
	var wg sync.WaitGroup
	partial := make([]map[string]*tagTimelines, workers)
	errs := make([]error, workers)
	step := (hi - lo) / int64(workers)
	for i, reader := range readers {
		start := lo + int64(i)*step
		end := start + step - 1
		if i == workers-1 {
			end = hi
		}
		wg.Go(func() {
			part := make(map[string]*tagTimelines)
			partial[i] = part
			errs[i] = reader.readFlatStatistics(query, part, start, end, encoded)
		})
	}
	wg.Wait()
	for _, err := range errs {
		if err != nil {
			return err
		}
	}
	for i, part := range partial {
		if err := attachFlatGroups(dirty, part, i); err != nil {
			return err
		}
	}
	return nil
}

func attachFlatGroups(dirty map[statsPartition]*boardStatistics, groups map[string]*tagTimelines, shard int) error {
	key := groupKey{tags: "[]", shard: shard}
	for id, g := range groups {
		b := dirty[statsPartition{board: id}]
		if b == nil {
			return ErrInvalidWorkspace
		}
		b.groups[key] = g
	}
	return nil
}

// Pin the same privacy scope and compare the exact invalidation keys used
// by indexedStatistics. A concurrent commit that changed the selected data
// forces the entire build back onto the original snapshot before scanning.
func (r *Repository) matchesFlatRevision(ids string, dirty map[statsPartition]*boardStatistics) bool {
	n := len(dirty)
	var ok bool
	if err := r.db.QueryRow(`SELECT rev=? AND (SELECT schema_version FROM pragma_schema_version)=?
 AND NOT EXISTS(SELECT 1 FROM sqlite_temp_schema WHERE name='hidden_projects')
 FROM local_stats_revision WHERE board=''`, r.stats.epoch, r.stats.schema).Scan(&ok); err != nil || !ok {
		return false
	}
	rows, err := r.db.Query(`SELECT b.id,coalesce(v.rev,0) FROM boards b LEFT JOIN local_stats_revision v ON v.board=b.id
 WHERE b.status='active' AND b.id IN (SELECT value FROM json_each(?))`, ids)
	if err != nil {
		return false
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var rev int64
		if rows.Scan(&id, &rev) != nil {
			return false
		}
		board := dirty[statsPartition{board: id}]
		if board == nil || board.revision != rev {
			return false
		}
		n--
	}
	return n == 0 && rows.Err() == nil
}
