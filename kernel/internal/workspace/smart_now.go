package workspace

import (
	"database/sql"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"slices"
	"time"
)

const nowDay = 24 * time.Hour

// Keep unusual imported dates in the normal parser. Only plain canonical
// deadlines can be skipped once a newer quota is proven. Guard date functions
// against relative inputs such as "now" in the persistent index.
const nowCanonicalDate = `coalesce(CASE WHEN due_at GLOB '[0-9][0-9][0-9][0-9]-*' THEN CASE length(due_at)
 WHEN 16 THEN strftime('%Y-%m-%dT%H:%M',due_at,'+0 seconds')=due_at
 WHEN 24 THEN strftime('%Y-%m-%dT%H:%M:%fZ',due_at,'+0 seconds')=due_at END END,0)`
const nowExceptions = `card_type='task' AND status IN ('staged','in_progress')
 AND (flagged<>0 OR is_directory<>0 OR NOT ` + nowCanonicalDate + `)`
const nowExceptionIndex = `CREATE INDEX IF NOT EXISTS local_now_exceptions ON workspace_items(id) WHERE ` + nowExceptions + `;`

type NowAction struct {
	Kind   string `json:"kind"`
	CardID string `json:"cardId"`
}
type deferredPick struct {
	ID       string `json:"id"`
	Position int    `json:"position"`
}
type undoPick struct {
	ID       string         `json:"id"`
	IDs      []string       `json:"ids"`
	Deferred []deferredPick `json:"deferred"`
}
type nowBatch struct {
	Date     string         `json:"date"`
	IDs      []string       `json:"ids"`
	Seen     []string       `json:"seen"`
	Accepted []string       `json:"accepted"`
	Urgent   []string       `json:"urgent"`
	Deferred []deferredPick `json:"deferred"`
	Undo     *undoPick      `json:"undo,omitempty"`
}

func (b *nowBatch) act(a *NowAction) {
	if a == nil {
		return
	}
	if a.Kind == "reset" {
		b.Deferred = []deferredPick{}
		b.Undo = nil
		return
	}
	if a.Kind == "undo" && b.Undo != nil && b.Undo.ID == a.CardID {
		b.IDs, b.Deferred, b.Undo = b.Undo.IDs, b.Undo.Deferred, nil
	}
	if a.Kind != "skip" || !slices.Contains(b.IDs, a.CardID) {
		return
	}
	taken := map[int]bool{}
	for _, p := range b.Deferred {
		taken[p.Position] = true
	}
	var free []int
	for i := 6; i <= 30; i++ {
		if !taken[i] {
			free = append(free, i)
		}
	}
	if len(free) == 0 {
		return
	}
	b.Undo = &undoPick{a.CardID, b.IDs, b.Deferred}
	b.Deferred = append(slices.Clone(b.Deferred), deferredPick{a.CardID, free[rand.IntN(len(free))]})
}

type choice struct {
	rankedNow
	project      string
	parent, rule *string
	score        float64
	urgent       bool
}

func nowJSON(v any) string { raw, _ := json.Marshal(v); return string(raw) }

func (r *Repository) smartNow(q NowCardQuery, page NowCardPage, projects, today, excluded []string, predicate string) (NowCardPage, error) {
	now, ok := parseGlobalTime(q.Now)
	if !ok {
		return page, ErrInvalidGlobalCardQuery
	}
	date := q.Now[:10]
	day, _ := time.Parse(time.DateOnly, date)
	var raw string
	err := r.db.QueryRow("SELECT value_json FROM app_state WHERE key='local_now_batches'").Scan(&raw)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return page, err
	}
	var history []nowBatch
	if json.Unmarshal([]byte(raw), &history) != nil {
		history = nil
	}
	prior := nowBatch{Date: date, Seen: []string{}, Accepted: []string{}, IDs: []string{}, Urgent: []string{}, Deferred: []deferredPick{}}
	previous := []nowBatch{}
	existed := false
	for _, b := range history {
		d, e := time.Parse(time.DateOnly, b.Date)
		if e != nil || d.After(day) || day.Sub(d) >= 14*nowDay || b.IDs == nil || b.Seen == nil || b.Accepted == nil || b.Urgent == nil {
			continue
		}
		if b.Date == date {
			prior = b
			existed = true
		} else if len(previous) < 13 {
			previous = append(previous, b)
		}
	}
	if !existed && len(previous) > 0 {
		prior.Deferred = previous[0].Deferred
	}
	rotate := *q.SmartVisible && q.Rotate
	if *q.SmartVisible && !rotate {
		prior.act(q.BatchAction)
	}
	pool, eligible, err := r.nowPool(q, now, prior, rotate, projects, today, excluded, predicate)
	if err != nil {
		return page, err
	}
	if err = r.scoreHistory(pool, previous, day); err != nil {
		return page, err
	}
	ranked, smart, urgent, remaining := rankNow(pool, prior, rotate)
	limit := boundedGlobalLimit(q.Limit, 24, 36)
	page.SmartIDs = smart[:min(limit, len(smart))]
	page.HasBatchSkips = len(remaining) > 0
	picks := map[string]bool{}
	for _, id := range page.SmartIDs {
		picks[id] = true
	}
	counts := map[string]int{}
	for _, c := range ranked {
		if c.queue != "smart" && counts[c.queue] < 6 && len(picks) < limit {
			picks[c.row.id] = true
			counts[c.queue]++
		}
	}
	selected := []rankedNow{}
	for _, c := range ranked {
		if picks[c.row.id] {
			selected = append(selected, c.rankedNow)
		}
	}
	page.Total = int64(len(selected))
	page, err = r.finishNow(page, selected, eligible, today, projects, predicate, q.activeFocus(), now)
	if err != nil || (!*q.SmartVisible && !existed) {
		return page, err
	}
	if *q.SmartVisible {
		prior.IDs, prior.Urgent, prior.Deferred = page.SmartIDs, urgent, remaining
	}
	if rotate {
		prior.Undo = nil
	}
	for _, id := range prior.IDs {
		if !slices.Contains(prior.Seen, id) {
			prior.Seen = append(prior.Seen, id)
		}
	}
	prior.Seen = prior.Seen[max(0, len(prior.Seen)-120):]
	for _, id := range today {
		if slices.Contains(prior.Seen, id) && !slices.Contains(prior.Accepted, id) {
			prior.Accepted = append(prior.Accepted, id)
		}
	}
	prior.Accepted = prior.Accepted[max(0, len(prior.Accepted)-100):]
	next := nowJSON(append([]nowBatch{prior}, previous...))
	if raw == next {
		return page, nil
	}
	// Never overwrite a newer batch if a second client acted during ranking.
	result, err := r.db.Exec(`INSERT INTO app_state(key,value_json,updated_at) VALUES('local_now_batches',?,?)
 ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at,record_version=record_version+1 WHERE app_state.value_json=?`, next, time.Now().UTC().Format(time.RFC3339Nano), raw)
	if err == nil {
		var n int64
		n, err = result.RowsAffected()
		if n == 0 && err == nil {
			err = errors.New("recommendations changed")
		}
	}
	if rotate || q.BatchAction != nil {
		return page, err
	}
	return page, nil
}

// Keep the same partitions and tie breaks as the Mac reader. Only the best
// 24 in each partition and the explicitly retained IDs need full card data.
const nowPoolLimit = 24

type nowKey struct {
	id, updated, recent            string
	due                            int64
	rotated, focused, oldImportant bool
}

func (a nowKey) before(b nowKey, queue string) bool {
	if a.rotated != b.rotated {
		return !a.rotated
	}
	if a.focused != b.focused {
		return a.focused
	}
	if a.due != b.due {
		return a.due < b.due
	}
	if a.oldImportant != b.oldImportant {
		return a.oldImportant
	}
	if a.recent != b.recent {
		return a.recent > b.recent
	}
	if a.updated != b.updated {
		if queue == "backlog" {
			return a.updated < b.updated
		}
		return a.updated > b.updated
	}
	return a.id < b.id
}

type nowPartition struct {
	queue   string
	overdue bool
}

// Stream metadata instead of sorting and materializing the entire workspace
// twice. Keep separate overdue/upcoming quotas even for very large recurrences.
func (r *Repository) nowShortlist(q NowCardQuery, now time.Time, b nowBatch, rotate bool, projects, excluded []string, predicate string) ([]string, error) {
	focus := q.activeFocus()
	table, items, err := r.planningSources()
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	if rotate {
		for _, id := range b.Seen {
			seen[id] = true
		}
	}
	const layout = "2006-01-02T15:04:05.000Z"
	recentSince := now.Add(-7 * nowDay).UTC().Format(layout)
	scopeArgs := []any{q.Now, nowJSON(append([]string{}, excluded...))}
	scope := ` c
 LEFT JOIN recent ON recent.target_id=c.id
 WHERE c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL
   AND c.status IN ('staged','in_progress') AND c.card_type='task' AND +c.board_id IN (SELECT id FROM visible_boards)
   AND (c.available_at IS NULL OR c.available_at<=?)
   AND c.id NOT IN (SELECT value FROM json_each(?))`
	prefix := `WITH recent AS MATERIALIZED (SELECT target_id,MAX(completed_at) last_focus FROM focus_records
   WHERE target_type='card' AND completed_at>=? GROUP BY target_id),
 visible_boards AS MATERIALIZED (SELECT b.id FROM boards b LEFT JOIN projects p ON p.id=b.project_id
 WHERE b.status='active' AND (b.project_id='' OR (p.archived_at IS NULL AND p.deleted_at IS NULL)) ` + predicate + `) `
	args := append([]any{recentSince}, stringsToAny(projects)...)
	compact := table != items
	stored := ""
	if items != "cards" {
		// The ordinary overdue queue orders unrotated tasks by newest deadline.
		// Prove that it already contains a full quota from a recent date window
		// before dropping any older candidates. A two-day margin on both sides
		// keeps floating dates strictly ordered across DST and zone changes.
		protect := slices.Clone(b.IDs)
		for _, d := range b.Deferred {
			protect = append(protect, d.ID)
		}
		for id := range focus {
			protect = append(protect, id)
		}
		if rotate {
			protect = append(protect, b.Seen...)
		}
		protected := nowJSON(append([]string{}, protect...))
		const plain = ` AND c.flagged=0 AND c.id NOT IN (SELECT id FROM protected)
 AND c.id NOT IN (SELECT target_id FROM recent WHERE target_id IS NOT NULL)`
		const canonical = " AND " + nowCanonicalDate
		override := ""
		var inherited, indexed bool
		if err = r.db.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ys_instance'), EXISTS(SELECT 1 FROM sqlite_schema WHERE name='local_now_exceptions')").Scan(&inherited, &indexed); err != nil {
			return nil, err
		}
		if inherited {
			override = " AND c.id NOT IN (SELECT id FROM ys_instance)"
		}
		// Keep the proof and the shortlist on the same SQLite snapshot.
		prefix += `, protected(id) AS MATERIALIZED (SELECT value FROM json_each(?)),
 recent_overdue AS MATERIALIZED (SELECT c.id FROM ` + items + scope + plain + override + canonical + `
 AND c.status<>'deleted' AND c.is_directory=0 AND c.due_at IS NOT NULL
 AND c.due_at>=? AND c.due_at<? LIMIT ?),
 quota AS MATERIALIZED (SELECT COUNT(*)=? AS full FROM recent_overdue) `
		args = append(args, protected)
		args = append(args, scopeArgs...)
		args = append(args, now.UTC().AddDate(0, 0, -4).Format(time.DateOnly), now.UTC().AddDate(0, 0, -1).Format(time.DateOnly), nowPoolLimit, nowPoolLimit)
		stored = "SELECT * FROM " + items + ` c WHERE NOT ((SELECT full FROM quota) AND c.due_at IS NOT NULL AND c.due_at<?` + plain + override + canonical + ")"
		if indexed {
			// A short quota must fall back to all eligible rows. Otherwise
			// seek only the recent range and the small exception sets by ID.
			// Keep the two branches mutually exclusive. OFFSET 0 prevents
			// outer filters from triggering a temporary full-table index.
			special := ""
			if inherited {
				special = " UNION SELECT id FROM ys_instance"
			}
			stored = `SELECT c.* FROM quota CROSS JOIN ` + items + ` c WHERE NOT quota.full
        UNION ALL SELECT c.* FROM quota CROSS JOIN (
          SELECT id FROM ` + items + ` WHERE deleted_at IS NULL AND lifecycle_status='normal' AND note_archived_at IS NULL
          AND status<>'deleted' AND card_type='task' AND is_directory=0 AND due_at IS NOT NULL AND due_at>=?
          UNION SELECT id FROM ` + items + ` WHERE ` + nowExceptions + `
          UNION SELECT id FROM protected UNION SELECT target_id FROM recent` + special + ") matches CROSS JOIN " + items + " c ON c.id=matches.id WHERE quota.full LIMIT -1 OFFSET 0"
		}
		f, sf, sj := planningFields(inherited)
		slots := ""
		if table != items {
			// Beyond the urgency window siblings tie on all ranking fields
			// except ID. Keep the first quota of live slots. Never trim a
			// batch intersecting recent focus, exclusions or retained choices.
			// Within an entirely overdue UTC run the newest deadline wins.
			// Floating deadlines can cross DST, so retain their exact ranking.
			const unprotected = ` AND NOT EXISTS (SELECT 1 FROM protected WHERE id BETWEEN b.lo AND b.hi)
			 AND NOT EXISTS (SELECT 1 FROM recent WHERE target_id BETWEEN b.lo AND b.hi)
			 AND NOT EXISTS (SELECT 1 FROM json_each(?) WHERE value BETWEEN b.lo AND b.hi)`
			slots = " UNION ALL SELECT s.id,b.board,b.created," + slotDueSQL + "," + sf + ",NULL,NULL,'normal',NULL,'in_progress','task' FROM ys_runs b" + sj + `
			CROSS JOIN ys_slots s ON +s.batch=b.seq AND s.id BETWEEN
			CASE WHEN b.due_seconds>0 AND substr(b.hi,-1)='Z'
			 AND substr(b.hi,length(b.rule)+6,8)<strftime('%Y%m%d',?,'-'||b.due_seconds||' seconds')` + unprotected + `
			THEN COALESCE((SELECT x.id FROM ys_slots x WHERE x.id BETWEEN b.lo AND b.hi AND +x.batch=b.seq
			 ORDER BY x.id DESC LIMIT 1 OFFSET ?),b.lo) ELSE b.lo END AND
			CASE WHEN (b.due_seconds=0 OR substr(b.lo,length(b.rule)+6,8)>?)` + unprotected + `
			THEN COALESCE((SELECT x.id FROM ys_slots x WHERE x.id BETWEEN b.lo AND b.hi AND +x.batch=b.seq
			 ORDER BY x.id LIMIT 1 OFFSET ?),b.hi) ELSE b.hi END`
		}
		table = "(SELECT i.id,i.board_id,i.updated_at,i.due_at," + f + " AS flagged,i.available_at,i.deleted_at,i.lifecycle_status,i.note_archived_at,i.status,i.card_type FROM (" + stored + ") i" + slots + ")"
	}
	args = append(args, now.UTC().Format(layout))
	if stored != "" {

		args = append(args, now.UTC().AddDate(0, 0, -6).Format(time.DateOnly))
		if compact {
			skip := nowJSON(append([]string{}, excluded...))
			args = append(args, now.UTC().Format(time.DateOnly), skip, nowPoolLimit-1, now.UTC().AddDate(0, 0, 5).Format("20060102"), skip, nowPoolLimit-1)
		}
	}
	args = append(args, scopeArgs...)
	rows, err := r.db.Query(prefix+`SELECT c.id,c.updated_at,c.due_at,c.flagged,recent.last_focus,
   COALESCE(julianday(?) - julianday(c.updated_at) >= 7,0) FROM `+table+scope, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	buckets := map[nowPartition][]nowKey{}
	retained := map[string]bool{}
	for _, id := range b.IDs {
		retained[id] = true
	}
	for _, item := range b.Deferred {
		retained[item.ID] = true
	}
	ids := []string{}
	var id, updated string
	var due, recent sql.NullString
	var flagged, old bool
	for rows.Next() {
		if err := rows.Scan(&id, &updated, &due, &flagged, &recent, &old); err != nil {
			return nil, err
		}
		if retained[id] {
			ids = append(ids, id)
		}
		key := nowKey{id: id, updated: updated, rotated: seen[id], focused: focus[id]}
		var deadline time.Time
		if due.Valid {
			var ok bool
			if len(due.String) == 16 {
				deadline, err = time.ParseInLocation("2006-01-02T15:04", due.String, time.Local)
				ok = err == nil
			} else {
				deadline, ok = parseGlobalTime(due.String)
			}
			// Let SQLite handle imported timestamps outside the normal app formats.
			if !ok {
				ids = append(ids, id)
				continue
			}
		}
		urgent := due.Valid && deadline.Sub(now) <= 3*nowDay
		part := nowPartition{}
		switch {
		case flagged && urgent:
			part.queue = "quadrant_1"
		case key.focused || recent.Valid:
			part.queue = "focused_unfinished"
			key.recent = recent.String
		case flagged:
			part.queue = "quadrant_2"
			key.oldImportant = old
		case urgent:
			part.queue = "quadrant_3"
		case old:
			part.queue = "backlog"
		default:
			part.queue = "smart"
		}
		if part.queue == "quadrant_1" || part.queue == "quadrant_3" {
			key.due = deadline.UnixMilli()
			part.overdue = deadline.Before(now)
			if part.overdue {
				key.due = -key.due
			}
		}
		top := buckets[part]
		if len(top) == nowPoolLimit && !key.before(top[len(top)-1], part.queue) {
			continue
		}
		if len(top) < nowPoolLimit {
			top = append(top, nowKey{})
		}
		i := len(top) - 1
		for i > 0 && key.before(top[i-1], part.queue) {
			top[i] = top[i-1]
			i--
		}
		top[i] = key
		buckets[part] = top
	}
	for _, top := range buckets {
		for _, key := range top {
			if !retained[key.id] {
				ids = append(ids, key.id)
			}
		}
	}
	return ids, rows.Err()
}

// Bound recursive checks to the ranked pool plus explicitly retained cards.
func (r *Repository) nowPool(q NowCardQuery, now time.Time, b nowBatch, rotate bool, projects, today, excluded []string, predicate string) ([]*choice, map[string]nowRow, error) {
	shortlist, err := r.nowShortlist(q, now, b, rotate, projects, excluded, predicate)
	if err != nil {
		return nil, nil, err
	}
	seen := []string{}
	if rotate {
		seen = b.Seen
	}
	keep := slices.Clone(b.IDs)
	for _, p := range b.Deferred {
		keep = append(keep, p.ID)
	}
	const layout = "2006-01-02T15:04:05.000Z"
	stamp := now.UTC().Format(layout)
	args := []any{nowJSON(seen), nowJSON(q.activeFocus()), stamp, stamp, now.Add(-7 * nowDay).UTC().Format(layout)}
	args = append(args, nowJSON(shortlist))
	args = append(args, stamp, stamp, nowPoolLimit, nowJSON(keep))
	source, metadata, err := r.planningSources()
	if err != nil {
		return nil, nil, err
	}
	rows, err := r.db.Query(`WITH candidate_base AS MATERIALIZED (
      SELECT c.id, b.project_id, c.parent_id, c.generated_by_rule_id, c.due_at, c.flagged, c.updated_at, recent_focus.recently_focused_at,
        CASE WHEN c.id IN (SELECT value FROM json_each(?)) THEN 1 ELSE 0 END AS rotated,
        CASE WHEN c.id IN (SELECT key FROM json_each(?)) THEN 1 ELSE 0 END AS current_focus,
        CASE WHEN c.due_at IS NOT NULL AND julianday(c.due_at, 'utc') - julianday(?) <= 3 THEN 1 ELSE 0 END AS urgent,
        julianday(?) - julianday(c.updated_at) AS idle_days
      FROM cards c JOIN boards b ON b.id = c.board_id LEFT JOIN projects p ON p.id = b.project_id
      LEFT JOIN (
        SELECT target_id, MAX(completed_at) AS recently_focused_at
        FROM focus_records WHERE target_type = 'card' AND completed_at >= ? GROUP BY target_id
      ) recent_focus ON recent_focus.target_id = c.id
      WHERE c.id IN (SELECT value FROM json_each(?))
    ), categorized AS (
      SELECT *, CASE
        WHEN flagged = 1 AND urgent = 1 THEN 'quadrant_1'
        WHEN current_focus = 1 OR recently_focused_at IS NOT NULL THEN 'focused_unfinished'
        WHEN flagged = 1 THEN 'quadrant_2'
        WHEN urgent = 1 THEN 'quadrant_3'
        WHEN idle_days >= 7 THEN 'backlog'
        ELSE 'smart'
      END AS queue FROM candidate_base
    ), ranked_candidates AS MATERIALIZED (
      SELECT *,
        ROW_NUMBER() OVER (PARTITION BY queue, CASE
          WHEN queue IN ('quadrant_1','quadrant_3') AND julianday(due_at, 'utc') < julianday(?) THEN 'overdue'
          ELSE queue END ORDER BY
          rotated, current_focus DESC,
          CASE WHEN queue IN ('quadrant_1','quadrant_3') AND julianday(due_at, 'utc') < julianday(?) THEN julianday(due_at, 'utc') END DESC,
          CASE WHEN queue = 'quadrant_2' AND idle_days >= 7 THEN 0 ELSE 1 END,
          CASE WHEN queue = 'focused_unfinished' THEN recently_focused_at END DESC,
          CASE WHEN queue IN ('quadrant_1', 'quadrant_3') THEN julianday(due_at, 'utc') END,
          CASE WHEN queue = 'backlog' THEN updated_at END,
          updated_at DESC, id) AS queue_rank
      FROM categorized WHERE queue IS NOT NULL
    )
    SELECT *, (SELECT COUNT(*) FROM card_dependencies d CROSS JOIN `+metadata+` dep ON dep.id=d.card_id
      WHERE d.prerequisite_card_id=ranked_candidates.id AND dep.status IN ('staged','in_progress')
      AND dep.lifecycle_status='normal' AND dep.deleted_at IS NULL) AS dependents
    FROM ranked_candidates WHERE queue_rank <= ? OR id IN (SELECT value FROM json_each(?))
    ORDER BY CASE queue
      WHEN 'focused_unfinished' THEN 1 WHEN 'quadrant_1' THEN 2 WHEN 'quadrant_2' THEN 3
      WHEN 'quadrant_3' THEN 4 WHEN 'backlog' THEN 5 ELSE 6 END, queue_rank`, args...)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	ids := slices.Clone(today)
	pool := []*choice{}
	for rows.Next() {
		c := &choice{}
		v := &c.row
		var idle sql.NullFloat64
		var rotated, focus, urgent, rank, deps int
		if err = rows.Scan(&v.id, &c.project, &c.parent, &c.rule, &v.dueAt, &v.flagged, &v.updatedAt, &v.recentlyFocusedAt, &rotated, &focus, &urgent, &idle, &c.queue, &rank, &deps); err != nil {
			return nil, nil, err
		}
		v.stale = v.flagged && idle.Float64 >= 7 && focus == 0 && v.recentlyFocusedAt == nil
		c.score = float64(min(20, deps*5))
		if v.flagged {
			c.score += 30
		}
		if v.stale {
			c.score += 15
		}
		if due, ok := parseGlobalTime(stringValue(v.dueAt)); ok {
			d := due.Sub(now)
			c.urgent = v.flagged && d >= 0 && d <= nowDay
			switch {
			case d < -7*nowDay:
				c.score += 15
			case d < -3*nowDay:
				c.score += 25
			case d < 0:
				c.score += 35
			case d <= nowDay:
				c.score += 40
			case d <= 3*nowDay:
				c.score += 20
			}
		}
		if focus != 0 {
			c.score += 35
		} else if t, ok := parseGlobalTime(stringValue(v.recentlyFocusedAt)); ok {
			if now.Sub(t) <= nowDay {
				c.score += 20
			} else if now.Sub(t) <= 3*nowDay {
				c.score += 10
			}
		}
		pool = append(pool, c)
		ids = append(ids, v.id)
	}
	if err = rows.Err(); err != nil {
		return nil, nil, err
	}
	args = append([]any{nowJSON(ids), q.Now, q.Now}, stringsToAny(projects)...)

	valid, err := r.db.Query(`SELECT c.id FROM cards c JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
 WHERE c.id IN (SELECT value FROM json_each(?)) AND c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL
 AND c.status IN ('staged','in_progress') AND c.card_type='task' AND b.status='active'`+visibleAncestryFrom("c", metadata)+` AND NOT `+waitingPredicate("c", "b", metadata, source != metadata, globalWaiting, true)+`
 AND (b.project_id='' OR (p.archived_at IS NULL AND p.deleted_at IS NULL))`+predicate, args...)
	if err != nil {
		return nil, nil, err
	}
	defer valid.Close()
	eligible := map[string]nowRow{}
	for valid.Next() {
		var id string
		if err = valid.Scan(&id); err != nil {
			return nil, nil, err
		}
		eligible[id] = nowRow{id: id}
	}
	return slices.DeleteFunc(pool, func(c *choice) bool { _, ok := eligible[c.row.id]; return !ok }), eligible, valid.Err()
}

func (r *Repository) scoreHistory(pool []*choice, history []nowBatch, day time.Time) error {
	var past []string
	accepted := map[string]bool{}
	streak := map[string]int{}
	for i, b := range history {
		past = append(past, b.Seen...)
		for _, id := range b.Accepted {
			accepted[id] = true
		}
		if i < 4 && day.AddDate(0, 0, -1-i).Format(time.DateOnly) == b.Date {
			for _, id := range b.Seen {
				if streak[id] == i && !slices.Contains(b.Accepted, id) {
					streak[id]++
				}
			}
		}
	}
	if len(past) == 0 {
		return nil
	}
	rows, err := r.db.Query(`SELECT c.id,b.project_id,c.status FROM cards c JOIN boards b ON b.id=c.board_id WHERE c.id IN (SELECT value FROM json_each(?))`, nowJSON(past))
	if err != nil {
		return err
	}
	defer rows.Close()
	total, value := map[string]float64{}, map[string]float64{}
	for rows.Next() {
		var id, p, status string
		if err = rows.Scan(&id, &p, &status); err != nil {
			return err
		}
		total[p]++
		if accepted[id] {
			value[p] += 2
		}
		if status == "done" {
			value[p] += 3
		}
	}
	for _, c := range pool {
		c.score += value[c.project]/max(1, total[c.project]) - float64(5*streak[c.row.id])
	}
	return rows.Err()
}

func rankNow(pool []*choice, b nowBatch, rotate bool) ([]*choice, []string, []string, []deferredPick) {
	byID := map[string]*choice{}
	waiting := map[string]bool{}
	for _, p := range b.Deferred {
		waiting[p.ID] = true
	}
	ranked := []*choice{}
	for _, c := range pool {
		byID[c.row.id] = c
		if !waiting[c.row.id] {
			ranked = append(ranked, c)
		}
	}
	slices.SortStableFunc(ranked, func(a, b *choice) int {
		if a.score > b.score {
			return -1
		}
		if a.score < b.score {
			return 1
		}
		return 0
	})
	slots := make([]*choice, 6)
	if !rotate {
		for i, id := range b.IDs {
			if i < len(slots) && !waiting[id] {
				slots[i] = byID[id]
			}
		}
	}
	fits := func(c *choice) bool {
		projects, parents := 0, 0
		for _, s := range slots {
			if s == nil {
				continue
			}
			if s.project == c.project {
				projects++
			}
			if c.parent != nil && stringValue(s.parent) == *c.parent {
				parents++
			}
			if c.rule != nil && stringValue(s.rule) == *c.rule {
				return false
			}
		}
		return projects < 2 && parents < 2
	}
	urgent := []string{}
	var fresh *choice
	for _, c := range ranked {
		if !c.urgent {
			continue
		}
		urgent = append(urgent, c.row.id)
		if fresh == nil && !slices.Contains(b.Urgent, c.row.id) && !slices.Contains(slots, c) {
			fresh = c
		}
	}
	if !rotate {
		if fresh != nil {
			i := slices.Index(slots, nil)
			if i < 0 {
				for j, s := range slots {
					if !s.urgent && !s.row.stale {
						i = j
					}
				}
			}
			if i >= 0 {
				slots[i] = fresh
			}
		}
		hole := -1
		for i, s := range slots {
			if s == nil {
				hole = i
			} else if s.row.stale {
				hole = -1
				break
			}
		}
		if hole >= 0 {
			for _, c := range ranked {
				if c.row.stale && fits(c) {
					slots[hole] = c
					break
				}
			}
		}
	}
	priority := func(id string) int {
		if !rotate {
			return 0
		}
		if slices.Contains(b.IDs, id) {
			return 2
		}
		if slices.Contains(b.Seen, id) {
			return 1
		}
		return 0
	}
	for group := 0; group <= 2; group++ {
		for _, strict := range []bool{true, false} {
			for _, c := range ranked {
				i := slices.Index(slots, nil)
				if i < 0 {
					break
				}
				if priority(c.row.id) == group && !slices.Contains(slots, c) && (!strict || fits(c)) {
					slots[i] = c
				}
			}
		}
		if !rotate {
			break
		}
	}
	// Only new offers advance the deferred queue.
	var positions []int
	var offers []*choice
	for i, c := range slots {
		if c == nil || rotate || !slices.Contains(b.IDs, c.row.id) {
			positions = append(positions, i)
			if c != nil {
				offers = append(offers, c)
			}
		}
	}
	pending := slices.Clone(b.Deferred)
	slices.SortFunc(pending, func(a, b deferredPick) int { return a.Position - b.Position })
	for _, p := range pending {
		if c := byID[p.ID]; c != nil && p.Position > 0 && p.Position <= len(positions) && p.Position <= len(offers)+1 {
			offers = slices.Insert(offers, p.Position-1, c)
			ranked = append(ranked, c)
		}
	}
	consumed := min(len(offers), len(positions))
	for i := 0; i < consumed; i++ {
		slots[positions[i]] = offers[i]
	}
	remaining := []deferredPick{}
	for _, p := range b.Deferred {
		p.Position -= consumed
		if p.Position > 0 {
			remaining = append(remaining, p)
		}
	}
	ids := []string{}
	for _, s := range slots {
		if s != nil {
			ids = append(ids, s.row.id)
		}
	}
	return ranked, ids, urgent, remaining
}
