package workspace

import (
	"context"
	"database/sql"
	"encoding/json"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Each repository owns one index. Only committed read snapshots may populate it.
// Keep the original SQLite TEXT ordering (both floating and UTC stamps exist).
type statisticsIndex struct {
	calendar   calendarIndex
	status     projectStatusIndex
	hierarchy  hierarchyIndex
	disk       *statsDisk
	mu         sync.Mutex
	visibility string
	schema     int64
	epoch      int64
	boards     map[statsPartition]*boardStatistics
	reports    map[string]reportCache
}
type statsPartition struct {
	board string
	part  int
}
type boardStatistics struct {
	id           string
	projectValid bool
	review       *TaskReview
	durations    []float64
	revision     int64
	project      string
	groups       map[groupKey]*tagTimelines
}
type groupKey struct {
	shard int
	tags  string
	rule  sql.NullString
}
type tagTimelines struct {
	tags  []string
	kinds [2]taskTimeline
}

// Duplicate timestamps (notably the creation time of an entire run) share
// one entry and a cumulative count. Keep high-cardinality series flat.
type stampSeries struct {
	values []string
	prefix []int
	count  int
}

// Many series contain just one timestamp (a run's creation, or the
// empty start of immediately available tasks). Store that value once.
func (s *stampSeries) push(value string) {
	s.count++
	if len(s.values) == 1 && s.values[0] == value {
		return
	}
	s.values = append(s.values, value)
}
func (s *stampSeries) seal() {
	v := s.values
	if len(v) == 0 {
		return
	}
	// The initial run is the only one compressed before sorting.
	first, extra := v[0], s.count-len(v)
	if extra > 0 && len(v) == 1 {
		s.prefix = []int{s.count}
		return
	}
	sort.Strings(v)
	if extra == 0 && len(v) < 32 {
		return
	}
	distinct := 1
	for i := 1; i < len(v); i++ {
		if v[i] != v[i-1] {
			distinct++
		}
	}
	if extra == 0 && distinct > len(v)/2 {
		return
	}
	s.values = make([]string, 0, distinct)
	s.prefix = make([]int, 0, distinct)
	for i, stamp := range v {
		if i+1 == len(v) || v[i+1] != stamp {
			s.values = append(s.values, stamp)
			n := i + 1
			if stamp >= first {
				n += extra
			}
			s.prefix = append(s.prefix, n)
		}
	}
}
func (s *stampSeries) before(value string) int {
	i := sort.SearchStrings(s.values, value)
	if i == 0 || s.prefix == nil {
		return i
	}
	return s.prefix[i-1]
}

type taskTimeline struct {
	backlogTimeline
	created, completed, due, importantDue, available stampSeries
	important                                        int64
}

func (t *taskTimeline) record(taskID, created string, done, due, ready sql.NullString, flagged bool, blockers int, born sql.NullFloat64) {
	t.created.push(created)
	if done.Valid {
		t.completed.push(done.String)
	}
	if flagged {
		t.important++
	}
	if due.Valid {
		t.due.push(due.String)
		if flagged {
			t.importantDue.push(due.String)
		}
	}
	if ready.Valid {
		t.active++
		if blockers == 0 {
			t.available.push(ready.String)
		}
		if ready.String != "" {
			t.starts.push(ready.String)
		}
		if blockers&1 != 0 {
			t.parents++
		}
		if blockers&2 != 0 {
			t.serial++
		}
		if blockers&4 != 0 {
			t.dependencies++
		}
		if born.Valid {
			t.births = append(t.births, born.Float64)
			if t.byID == nil {
				t.byID = map[string]float64{}
			}
			t.byID[taskID] = born.Float64
			if flagged {
				if t.flags == nil {
					t.flags = map[string]float64{}
				}
				t.flags[taskID] = born.Float64
				t.flagBirths = append(t.flagBirths, born.Float64)
			}
		}
	}
}

func (t *taskTimeline) seal() {
	sort.Float64s(t.births)
	sort.Float64s(t.flagBirths)
	for _, v := range []*stampSeries{&t.created, &t.completed, &t.due, &t.importantDue, &t.available, &t.starts} {
		v.seal()
	}
}
func (t *taskTimeline) add(out *TaskStatisticsSummary, q TaskStatisticsRequest, generated bool, days []TaskTrendDay) {
	out.Started += int64(t.available.before(q.Now + "\x00"))
	out.Important += t.important
	out.Overdue += int64(t.due.before(q.Now))
	out.ImportantOverdue += int64(t.importantDue.before(q.Now))
	out.TotalCompletedCards += int64(t.completed.count)
	since := func(at string) int64 { return int64(t.completed.count - t.completed.before(at)) }
	out.TodayCompletedCards += since(q.TodayStart)
	out.WeekCompletedCards += since(q.WeekStart)
	out.MonthCompletedCards += since(q.MonthStart)
	out.YearCompletedCards += since(q.YearStart)
	if len(days) == 0 {
		return
	}
	bounds := q.Trend.Bounds
	a, b := t.created.before(bounds[0]), t.completed.before(bounds[0])
	for i, end := range bounds[1:] {
		c, d := t.created.before(end), t.completed.before(end)
		days[i].Created += c - a
		days[i].Completed += d - b
		if generated {
			days[i].Generated += c - a
		}
		a, b = c, d
	}
}

// For flat workspaces no task can inherit visibility or wait for a sibling.
// These probes use the parent and rule indexes, never a count of all tasks.
// The caller has already restricted board IDs by project, locks and revision.
func (r *Repository) flatStatistics(ids string, inherited bool) (bool, error) {
	probe := `SELECT NOT EXISTS (SELECT 1 FROM workspace_items WHERE parent_id IS NOT NULL)
 AND NOT EXISTS (SELECT 1 FROM workspace_items WHERE generated_by_rule_id IS NOT NULL)
 AND NOT EXISTS (SELECT 1 FROM card_dependencies)
 AND NOT EXISTS (SELECT 1 FROM boards WHERE execution_mode='serial' AND id IN (SELECT value FROM json_each(?)))`
	if inherited {
		probe += " AND NOT EXISTS (SELECT 1 FROM ys_instance)"
	}
	var flat bool
	err := r.db.QueryRow(probe, ids).Scan(&flat)
	return flat, err
}

const flatStatisticsSQL = `WITH scored AS (
 SELECT i.*,0 AS stats_part,i.id AS tag_owner,NULL AS stats_batch,NULL AS parent_start,
 0 AS ancestor_blocked,0 AS serial_wait,0 AS dependency_wait
 FROM workspace_items i WHERE `
const flatStatisticsFilter = `i.board_id IN (
 SELECT b.id FROM boards b LEFT JOIN projects p ON p.id=b.project_id
 WHERE b.id IN (SELECT value FROM json_each(?)) AND b.status='active'
 AND (b.project_id='' OR (p.archived_at IS NULL AND p.deleted_at IS NULL)))
 AND i.card_type='task' AND i.is_directory=0 AND i.deleted_at IS NULL
 AND i.lifecycle_status='normal' AND i.note_archived_at IS NULL AND i.status<>'deleted')`

// Untagged flat tasks have no blocker, rule, tag or batch payload.
// Their scan omits rule, tag, partition and dependency columns.
func (r *Repository) readFlatStatistics(source string, groups map[string]*tagTimelines, args ...any) error {
	rows, err := r.db.Query(source+` SELECT board_id, CASE WHEN status='in_progress' THEN id ELSE '' END, created_at,
 (repeat_instance=1) + CASE WHEN status='in_progress' AND flagged=1 THEN 2 ELSE 0 END,
 CASE WHEN status='done' THEN coalesce(status_changed_at,updated_at) END,
 CASE WHEN status='in_progress' THEN due_at END,
 CASE WHEN status='in_progress' THEN coalesce(available_at,'') END,
 CASE WHEN status='in_progress' THEN julianday(created_at) END FROM scored`, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	var board, id, created string
	var done, due, ready sql.NullString
	var born sql.NullFloat64
	// Low bit selects the ordinary/recurring timeline. Bit 1 marks an active important task.
	var bits int
	var current string
	var group *tagTimelines

	for rows.Next() {
		if err := rows.Scan(&board, &id, &created, &bits, &done, &due, &ready, &born); err != nil {
			return err
		}
		if group == nil || current != board {
			current = board
			group = groups[board]
			if group == nil {
				group = &tagTimelines{tags: []string{""}}
				groups[board] = group
			}
		}
		group.kinds[bits&1].record(id, created, done, due, ready, bits&2 != 0, 0, born)
	}
	return rows.Err()
}

func (r *Repository) indexedStatistics(q TaskStatisticsRequest, buildSQL func(string) string, args []any, slots, inherited bool) (TaskStatisticsSummary, error) {
	idx := r.stats
	idx.mu.Lock()
	defer idx.mu.Unlock()
	var out TaskStatisticsSummary
	var epoch, schema int64
	var hidden bool
	if err := r.db.QueryRow("SELECT rev,(SELECT schema_version FROM pragma_schema_version),EXISTS(SELECT 1 FROM sqlite_temp_schema WHERE name='hidden_projects') FROM local_stats_revision WHERE board=''").Scan(&epoch, &schema, &hidden); err != nil {
		return out, err
	}
	var visibility string
	if hidden {
		if err := r.db.QueryRow("SELECT json_group_array(id) FROM hidden_projects").Scan(&visibility); err != nil {
			return out, err
		}
	}
	reset := idx.schema != schema || idx.epoch != epoch || idx.visibility != visibility || idx.boards == nil
	if reset {
		idx.boards = make(map[statsPartition]*boardStatistics)
		idx.epoch, idx.visibility, idx.schema = epoch, visibility, schema
		idx.reports = make(map[string]reportCache)
	}
	cache := idx.boards
	metric := ""
	if q.Trend != nil {
		metric = q.Trend.Metric
	}
	if metric == "review" {
		key, _ := json.Marshal([]any{q.Now, q.Trend.Scope, q.Trend.Bounds, time.Local.String()})
		saved := idx.reports[metric]
		if saved.key != string(key) {
			saved = reportCache{string(key), make(map[statsPartition]*boardStatistics)}
			idx.reports[metric] = saved
		}
		cache = saved.parts
	}
	projects, locked := map[string]bool{}, map[string]bool{}
	for _, id := range q.ProjectIDs {
		projects[id] = true
	}
	for _, id := range q.LockedProjectIDs {
		locked[id] = true
	}
	rows, err := r.db.Query(`SELECT b.id,b.project_id,0,coalesce(v.rev,0) FROM boards b
 LEFT JOIN local_stats_revision v ON v.board=b.id WHERE b.status='active' UNION ALL SELECT b.id,b.project_id,v.part,v.rev FROM local_stats_chunks v JOIN boards b ON b.id=v.board WHERE b.status='active'`)
	if err != nil {
		return out, err
	}
	disk := idx.disk
	if metric == "review" {
		disk = nil
	}
	var live map[string]bool
	if disk != nil && reset && !hidden {
		live = map[string]bool{}
	}
	var selected []*boardStatistics
	dirty := map[statsPartition]*boardStatistics{}
	var ids []string
	var chunks [][2]any
	for rows.Next() {
		var id statsPartition
		var project sql.NullString
		var rev int64
		if err = rows.Scan(&id.board, &project, &id.part, &rev); err != nil {
			rows.Close()
			return out, err
		}
		if live != nil {
			live[idx.file(id, &boardStatistics{}).name] = true
		}
		if locked[project.String] || len(projects) > 0 && (!project.Valid || !projects[project.String]) {
			continue
		}
		board := cache[id]
		if board == nil || board.revision != rev {
			board = &boardStatistics{revision: rev, id: id.board, projectValid: project.Valid, project: project.String, groups: map[groupKey]*tagTimelines{}}
			if disk != nil && disk.load(idx.file(id, board), board) {
				cache[id] = board
				selected = append(selected, board)
				continue
			}
			dirty[id] = board
			if id.part == 0 {
				ids = append(ids, id.board)
			} else {
				chunks = append(chunks, [2]any{id.board, id.part})
			}
		}
		selected = append(selected, board)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return out, err
	}
	if live != nil {
		disk.prune(live)
	}
	if len(dirty) > 0 {
		raw, _ := json.Marshal(ids)
		boardIDs := string(raw)
		filters := []any{boardIDs}
		if slots {
			raw, _ = json.Marshal(chunks)
			filters = append(filters, string(raw))
		}
		args = append(filters, args...)
		// Unary + prevents SQLite from seeking each row through the kanban
		// sort index. Only use it for a complete rebuild, retaining visibility filters.
		hint := ""
		if reset && len(cache) == 0 && len(projects) == 0 && len(locked) == 0 && !hidden {
			hint = "+"
		}
		switch metric {
		case "review":
			err = r.refreshReview(buildSQL(""), args, q, dirty)
		default:
			var scored string
			if len(chunks) == 0 && !hidden {
				flat, e := r.flatStatistics(boardIDs, inherited)
				if e != nil {
					return out, e
				}
				if flat {
					scored = flatStatisticsSQL + hint + flatStatisticsFilter
					tagsTable := "card_tags"
					if inherited {
						tagsTable = "ys_direct_tags"
					}
					var tagged bool
					if err := r.db.QueryRow("SELECT EXISTS(SELECT 1 FROM " + tagsTable + ")").Scan(&tagged); err != nil {
						return out, err
					}
					if !tagged {
						err = r.buildFlatStatistics(scored, boardIDs, dirty)
						break
					}
					args = filters[:1]
					slots = false
				}
			}
			if scored == "" {
				scored = buildSQL(hint)
			}
			// The query shares eligibility, dependency and serial-order rules with
			// detail pages. Future starts are counted by binary search at read time.
			// Partition by the full live tag set so multi-tag tasks count once
			// in overview and once in each applicable tag comparison.
			assignments := "card_tags"
			if inherited {
				// The inherited view expands one row per slot per tag. Compact
				// slots already point to the rule, so resolve its tags just once.
				assignments = `(SELECT card_id,tag_id FROM ys_direct_tags
 UNION ALL SELECT x.id,t.tag_id FROM ys_instance x JOIN ys_direct_tags t ON t.card_id=x.rule WHERE x.tags IS NULL
 UNION ALL SELECT x.id,j.value FROM ys_instance x JOIN json_each(x.tags) j)`
			}
			batch := "NULL"
			if slots && inherited {
				batch = `CASE WHEN c.stats_batch IS NOT NULL THEN (
					SELECT b.due_seconds || '|' || group_concat(s.stamp)
					FROM ys_runs b CROSS JOIN ys_slots s ON s.id BETWEEN b.lo AND b.hi AND +s.batch=b.seq
					WHERE b.seq=c.stats_batch) END`
			}
			rows, err = r.db.Query(scored+` SELECT c.id,board_id,stats_part,generated_by_rule_id IS NOT NULL OR repeat_instance=1,
 created_at,CASE WHEN status='done' THEN coalesce(status_changed_at,updated_at) END,
 CASE WHEN status='in_progress' THEN due_at END,
 CASE WHEN status='in_progress' AND flagged=1 THEN 1 ELSE 0 END,
 CASE WHEN status='in_progress' THEN max(coalesce(available_at,''),coalesce(parent_start,'')) END,
 CASE WHEN status='in_progress' THEN ancestor_blocked+2*serial_wait+4*dependency_wait ELSE 0 END,
 CASE WHEN status='in_progress' THEN julianday(created_at) END,
 coalesce(generated_by_rule_id,CASE WHEN repeat_instance=1 THEN parent_id END),a.ids,`+batch+` FROM scored c LEFT JOIN
 (SELECT ct.card_id,json_group_array(t.id) ids FROM `+assignments+` ct JOIN tags t ON t.id=ct.tag_id AND t.deleted_at IS NULL GROUP BY ct.card_id) a ON a.card_id=c.tag_owner`, args...)
			if err != nil {
				return out, err
			}
			var board statsPartition
			var taskID, created string
			var key groupKey
			var kind int
			var done, due, ready sql.NullString
			var flagged bool
			var blockers int
			var born sql.NullFloat64
			var packed, tags sql.NullString
			for rows.Next() {
				if err = rows.Scan(&taskID, &board.board, &board.part, &kind, &created, &done, &due, &flagged, &ready, &blockers, &born, &key.rule, &tags, &packed); err != nil {
					rows.Close()
					return out, err
				}
				key.tags = tags.String
				if !tags.Valid {
					key.tags = "[]"
				}
				b := dirty[board]
				g := b.groups[key]
				if g == nil {
					g = &tagTimelines{}
					if err = json.Unmarshal([]byte(key.tags), &g.tags); err != nil {
						rows.Close()
						return out, err
					}
					if len(g.tags) == 0 {
						g.tags = []string{""}
					}
					b.groups[key] = g
				}
				t := &g.kinds[kind]
				if !packed.Valid {
					t.record(taskID, created, done, due, ready, flagged, blockers, born)
					continue
				}
				// A compact run stores canonical UTC seconds or floating minutes.
				// Read only surviving stamps (promoted/deleted slots leave holes).
				// IDs use the same constructor as slotRun.rows, avoiding per-slot
				// SQLite strftime and nested JSON allocation on the cold path.
				offset, stamps, ok := strings.Cut(packed.String, "|")
				seconds, parseErr := strconv.Atoi(offset)
				if !ok || parseErr != nil || !key.rule.Valid || seconds < 0 || seconds > 315360000 {
					rows.Close()
					return out, ErrInvalidWorkspace
				}
				for stamp := range strings.SplitSeq(stamps, ",") {
					due = sql.NullString{}
					if seconds > 0 {
						layout := time.RFC3339
						if len(stamp) == 16 {
							layout = "2006-01-02T15:04"
						}
						instant, parseErr := time.Parse(layout, stamp)
						if parseErr != nil {
							rows.Close()
							return out, ErrInvalidWorkspace
						}
						due = sql.NullString{String: instant.Add(time.Duration(seconds) * time.Second).Format(layout), Valid: true}
					}
					t.record(occurrenceID(key.rule.String, stamp), created, done, due, ready, flagged, blockers, born)
				}
			}
			rows.Close()
			if err = rows.Err(); err != nil {
				return out, err
			}
		}
		if err != nil {
			return out, err
		}
		for id, b := range dirty {
			for _, g := range b.groups {
				g.kinds[0].seal()
				g.kinds[1].seal()
			}
			cache[id] = b
			if disk != nil {
				disk.queue(statsWrite{file: idx.file(id, b), board: b})
			}
		}
	}
	if metric == "backlog" {
		out.Trend, err = r.mergeBacklog(selected, q)
		return out, err
	}
	if metric == "review" {
		out.Trend = mergeReview(selected)
		return out, nil
	}
	if q.Trend != nil && q.Trend.Dimension != "" {
		return r.compareIndexed(q, selected)
	}
	var days []TaskTrendDay
	scope := ""
	if q.Trend != nil {
		scope = q.Trend.Scope
		days = make([]TaskTrendDay, len(q.Trend.Bounds)-1)
		out.Trend = &TaskTrendResult{SupportsDetails: true, Days: []TaskTrendDay{}}
	}
	for _, b := range selected {
		for _, g := range b.groups {
			if scope != "recurring" {
				g.kinds[0].add(&out, q, false, days)
			}
			if scope != "ordinary" {
				g.kinds[1].add(&out, q, true, days)
			}
		}
	}
	for i, v := range days {
		if v.Created+v.Completed > 0 {
			v.Index = i
			out.Trend.Days = append(out.Trend.Days, v)
		}
	}
	return out, nil
}

func (r *Repository) compareIndexed(q TaskStatisticsRequest, selected []*boardStatistics) (TaskStatisticsSummary, error) {
	result := TaskStatisticsSummary{Trend: &TaskTrendResult{SupportsDetails: true}}
	tags := q.Trend.Dimension == "tag"
	query := "SELECT id,title FROM projects"
	if q.Trend.Dimension == "board" {
		query = boardLabels
	}
	if tags {
		query = "SELECT t.id,COALESCE(p.title||' / ','')||t.title FROM tags t LEFT JOIN tags p ON p.id=t.parent_id AND p.deleted_at IS NULL WHERE t.deleted_at IS NULL"
	}
	rows, err := r.db.Query(query)
	if err != nil {
		return result, err
	}
	defer rows.Close()
	labels := map[string]string{}
	for rows.Next() {
		var id, title string
		if err = rows.Scan(&id, &title); err != nil {
			return result, err
		}
		labels[id] = title
	}
	if err = rows.Err(); err != nil {
		return result, err
	}
	totals := map[string]*TaskComparison{}
	for _, b := range selected {
		for _, g := range b.groups {
			var part TaskStatisticsSummary
			days := []TaskTrendDay{{}}
			if q.Trend.Scope != "recurring" {
				g.kinds[0].add(&part, q, false, days)
			}
			if q.Trend.Scope != "ordinary" {
				g.kinds[1].add(&part, q, true, days)
			}
			ids := []string{b.project}
			if q.Trend.Dimension == "board" {
				ids = []string{b.id}
			}
			if tags {
				ids = g.tags
			}
			for _, id := range ids {
				v := totals[id]
				if v == nil {
					v = &TaskComparison{ID: id, Title: labels[id]}
					totals[id] = v
				}
				v.Created += days[0].Created
				v.Completed += days[0].Completed
				v.Started += int(part.Started)
				v.Important += int(part.Important)
				v.Overdue += int(part.Overdue)
			}
		}
	}
	for _, v := range totals {
		if v.Created+v.Completed+v.Started+v.Important+v.Overdue > 0 {
			result.Trend.Groups = append(result.Trend.Groups, *v)
		}
	}
	groups := result.Trend.Groups
	sort.Slice(groups, func(i, j int) bool {
		a, b := groups[i], groups[j]
		if a.Completed != b.Completed {
			return a.Completed > b.Completed
		}
		if a.Title != b.Title {
			return a.Title < b.Title
		}
		return a.ID < b.ID
	})
	return result, nil
}

// WarmStatistics is called once by the desktop host after launch. It uses
// the ordinary privacy-scoped reader, never the serialized write connection.
func (r *Repository) WarmStatistics(ctx context.Context) error {
	if r.stats == nil {
		return nil
	}
	reader, release, err := r.ReadSnapshot(ctx)
	if err != nil {
		return err
	}
	defer release()
	now := time.Now().Format("2006-01-02T15:04")
	_, err = reader.LoadTaskStatistics(TaskStatisticsRequest{Now: now, TodayStart: now, WeekStart: now, MonthStart: now, YearStart: now})
	return err
}
