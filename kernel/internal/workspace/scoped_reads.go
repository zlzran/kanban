package workspace

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
)

var ErrInvalidScopedRead = errors.New("invalid scoped read")

type HierarchySummary struct {
	DirectChildCount           int64 `json:"directChildCount"`
	UnfinishedDirectChildCount int64 `json:"unfinishedDirectChildCount"`
	DescendantCount            int64 `json:"descendantCount"`
	UnfinishedDescendantCount  int64 `json:"unfinishedDescendantCount"`
}

type HierarchyStatistics struct {
	DirectChildCount         int64 `json:"directChildCount"`
	DescendantCount          int64 `json:"descendantCount"`
	CompletedDescendantCount int64 `json:"completedDescendantCount"`
	OverdueDescendantCount   int64 `json:"overdueDescendantCount"`
}

type KanbanStatistics struct {
	CardCount         int64   `json:"cardCount"`
	NoteCardCount     int64   `json:"noteCardCount"`
	CardFocusMinutes  float64 `json:"cardFocusMinutes"`
	CardPomodoroCount float64 `json:"cardPomodoroCount"`
}

type WorkspaceSummary struct {
	ProjectCount int64 `json:"projectCount"`
	KanbanCount  int64 `json:"boardCount"`
	CardCount    int64 `json:"cardCount"`
}

type DeletionImpact struct {
	MergeConflictCount int64    `json:"mergeConflictCount,omitempty"`
	MergeApproval      string   `json:"mergeApproval,omitempty"`
	KanbanCount        int64    `json:"boardCount"`
	KanbanNames        []string `json:"boardNames"`
	TotalCardCount     int64    `json:"totalCardCount"`
	UniqueCardCount    int64    `json:"uniqueCardCount"`
}

func (repository *Repository) ListChildCards(parentID string, cursor *CardCursor, limit int, query *CardPageQuery) (CardPage, error) {
	if repository.readers != nil {
		r, end, err := repository.ReadSnapshot(context.Background())
		if err != nil {
			return CardPage{}, err
		}
		defer end()
		return r.ListChildCards(parentID, cursor, limit, query)
	}
	if parentID == "" || cursor != nil && cursor.ID == "" {
		return CardPage{}, ErrInvalidCardPage
	}
	if limit < 1 {
		limit = 40
	}
	if limit > 100 {
		limit = 100
	}
	var kanbanID, childMode string
	var repeatEnabled bool
	if err := repository.db.QueryRow(`SELECT board_id,repeat_enabled,child_mode FROM cards WHERE id=?`, parentID).
		Scan(&kanbanID, &repeatEnabled, &childMode); err != nil {
		return CardPage{}, ErrInvalidCardPage
	}
	// Parallel recurrence instances are independent work. Put the newest
	// occurrence first so a long-running daily rule does not bury today's task
	// behind months of unfinished history. Serial recurrence keeps oldest-first
	// ordering because the earliest unfinished instance is its executable one.
	descending := repeatEnabled && childMode != "serial"
	qualification, parameters, err := repository.cardQualification(query, "c", "b")
	if err != nil {
		return CardPage{}, err
	}
	predicate := fmt.Sprintf(activeCardPredicate, "c", "c", "c", "c")
	source, metadata, err := repository.planningSources()
	if err != nil {
		return CardPage{}, err
	}
	base := ` FROM ` + source + ` c JOIN boards b ON b.id=c.board_id WHERE c.parent_id=? AND ` + predicate + qualification
	args := []any{parentID}
	args = append(args, parameters...)
	countSQL := "SELECT COUNT(*)" + base
	countArgs := args
	var extra int64
	var filter slotSelection
	if source != metadata {
		filter, err = repository.selectChildSlots(parentID, query, childMode == "serial")
		if err != nil {
			return CardPage{}, err
		}
	}
	if source != metadata && !filter.fallback {
		// Compact rows are active by construction. Count actual remaining slots,
		// not the run length: any edited or removed instance leaves a hole.
		ordinary := " FROM " + metadata + " c JOIN boards b ON b.id=c.board_id WHERE c.parent_id=? AND " + predicate + qualification
		slots := ` FROM ys_runs r JOIN boards visible ON visible.id=r.board CROSS JOIN ys_slots s
 ON s.id BETWEEN r.lo AND r.hi AND +s.batch=r.seq WHERE r.rule=?`
		countSQL = "SELECT COUNT(*)" + ordinary
		countArgs = append([]any{parentID}, parameters...)
		args = append([]any{parentID}, parameters...)
		base = ordinary
		if filter.all {
			leaves, e := repository.scopedLeafCounts("", "b.rule=?", parentID)
			if e != nil {
				return CardPage{}, e
			}
			extra = leaves[parentID].count - int64(len(filter.exceptions))
			args = append(args, parentID)
			if len(filter.exceptions) > 0 {
				// The excluded frontier occupies the first serial positions.
				slots += " AND s.id NOT IN (SELECT value FROM json_each(?))"
				data, _ := json.Marshal(filter.exceptions)
				args = append(args, string(data))
			}
			if cursor != nil {
				if descending {
					slots += " AND r.first_sort<=?"
				} else {
					slots += " AND r.last_sort>=?"
				}
				args = append(args, cursor.Sort)
			}
			if bound, ok := leaves[parentID].bound(cursor, descending, int64(limit+1+len(filter.exceptions))); ok {
				if descending {
					slots += " AND r.last_sort>=?"
				} else {
					slots += " AND r.first_sort<=?"
				}
				args = append(args, bound)
			}
			base = " FROM (SELECT c.id,c.sort" + ordinary + " UNION ALL SELECT s.id,r.first_sort+s.pos" + slots + ") c WHERE 1=1"
		} else if len(filter.exceptions) > 0 {
			extra = int64(len(filter.exceptions))
			data, _ := json.Marshal(filter.exceptions)
			base = " FROM (SELECT c.id,c.sort" + ordinary + " UNION ALL SELECT id,sort FROM cards WHERE id IN (SELECT value FROM json_each(?))) c WHERE 1=1"
			args = append(args, string(data))
		}
	}
	pageQuery := `SELECT c.id,c.sort` + base
	if cursor != nil {
		if descending {
			pageQuery += ` AND (c.sort<? OR (c.sort=? AND c.id<?))`
		} else {
			pageQuery += ` AND (c.sort>? OR (c.sort=? AND c.id>?))`
		}
		args = append(args, cursor.Sort, cursor.Sort, cursor.ID)
	}
	order := ` ORDER BY c.sort,c.id LIMIT ?`
	if descending {
		order = ` ORDER BY c.sort DESC,c.id DESC LIMIT ?`
	}
	rows, err := repository.db.Query(pageQuery+order, append(args, limit+1)...)
	if err != nil {
		return CardPage{}, fmt.Errorf("list child cards: %w", err)
	}
	type item struct {
		id   string
		sort float64
	}
	items := []item{}
	for rows.Next() {
		var value item
		if err = rows.Scan(&value.id, &value.sort); err != nil {
			rows.Close()
			return CardPage{}, err
		}
		items = append(items, value)
	}
	if err = rows.Err(); err != nil {
		return CardPage{}, err
	}
	var total int64
	if err = repository.db.QueryRow(countSQL, countArgs...).Scan(&total); err != nil {
		return CardPage{}, err
	}
	page := CardPage{KanbanID: kanbanID, Cards: []Card{}, RootCount: total + extra}
	more := len(items) > limit
	if more {
		items = items[:limit]
	}
	if len(items) == 0 {
		return page, nil
	}
	ids := make([]string, len(items))
	for index := range items {
		ids[index] = items[index].id
	}
	page.Cards, err = repository.loadCards(ids, query)
	if err != nil {
		return CardPage{}, err
	}
	if more {
		last := items[len(items)-1]
		page.NextCursor = &CardCursor{Sort: last.sort, ID: last.id}
	}
	return page, nil
}

func (repository *Repository) LoadHierarchySummary(cardID string) (HierarchySummary, error) {
	if repository.readers != nil {
		r, end, err := repository.ReadSnapshot(context.Background())
		if err != nil {
			return HierarchySummary{}, err
		}
		defer end()
		return r.LoadHierarchySummary(cardID)
	}
	if cardID == "" {
		return HierarchySummary{}, ErrInvalidScopedRead
	}
	var exists int
	if err := repository.db.QueryRow(`SELECT 1 FROM cards WHERE id=?`, cardID).Scan(&exists); err != nil {
		return HierarchySummary{}, ErrInvalidScopedRead
	}
	totals, err := repository.hierarchyTotals([]string{cardID}, "")
	v := totals[cardID]
	return HierarchySummary{DescendantCount: v.DescendantCount, DirectChildCount: v.DirectChildCount,
		UnfinishedDescendantCount: v.DescendantCount - v.CompletedDescendantCount, UnfinishedDirectChildCount: v.DirectChildCount - v.directDone}, err
}

type hierarchyTotal struct {
	HierarchyStatistics
	directDone int64
}

func (repository *Repository) hierarchyTotals(ids []string, now string) (map[string]hierarchyTotal, error) {
	source, table, err := repository.planningSources()
	if err != nil {
		return nil, err
	}
	args := append(stringsToAny(ids), now)
	rows, err := repository.db.Query(`WITH RECURSIVE tree(root_id,id,parent_id,status,due_at,card_type,path) AS (
		SELECT id,id,parent_id,status,due_at,card_type,','||id||',' FROM `+table+` WHERE id IN (`+sqlPlaceholders(len(ids))+`)
		UNION ALL SELECT d.root_id,c.id,c.parent_id,c.status,c.due_at,c.card_type,d.path||c.id||',' FROM tree d CROSS JOIN `+table+` c ON c.parent_id=d.id
		WHERE c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.status<>'deleted' AND c.note_archived_at IS NULL AND instr(d.path,','||c.id||',')=0)
	SELECT root_id,COUNT(*) FILTER(WHERE id<>root_id),COUNT(*) FILTER(WHERE id<>root_id AND parent_id=root_id),
	COUNT(*) FILTER(WHERE id<>root_id AND status='done'),COUNT(*) FILTER(WHERE id<>root_id AND parent_id=root_id AND status='done'),
	COUNT(*) FILTER(WHERE id<>root_id AND status NOT IN ('done','abandoned','deleted') AND due_at<?),
	json_group_array(id) FILTER(WHERE card_type='recurrence_rule') FROM tree GROUP BY root_id`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := map[string]hierarchyTotal{}
	owners := map[string][]string{}
	var rules []string
	for rows.Next() {
		var id, raw string
		var v hierarchyTotal
		if err = rows.Scan(&id, &v.DescendantCount, &v.DirectChildCount, &v.CompletedDescendantCount, &v.directDone, &v.OverdueDescendantCount, &raw); err != nil {
			return nil, err
		}
		result[id] = v
		if source != table {
			var refs []string
			if err = json.Unmarshal([]byte(raw), &refs); err != nil {
				return nil, err
			}
			for _, rule := range refs {
				if owners[rule] == nil {
					rules = append(rules, rule)
				}
				owners[rule] = append(owners[rule], id)
			}
		}
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	leaves, err := repository.leafCounts(rules, now)
	if err != nil {
		return nil, err
	}
	for rule, t := range leaves {
		for _, id := range owners[rule] {
			v := result[id]
			v.DescendantCount += t.count
			v.OverdueDescendantCount += t.late
			if rule == id {
				v.DirectChildCount += t.count
			}
			result[id] = v
		}
	}
	return result, nil
}

func (repository *Repository) LoadHierarchyStatistics(cardIDs []string, now string) (map[string]HierarchyStatistics, error) {
	if repository.readers != nil {
		r, end, err := repository.ReadSnapshot(context.Background())
		if err != nil {
			return nil, err
		}
		defer end()
		return r.LoadHierarchyStatistics(cardIDs, now)
	}
	ids := uniqueNonEmpty(cardIDs, 500)
	result := map[string]HierarchyStatistics{}
	if len(ids) == 0 {
		return result, nil
	}
	if !validTimestamp(now) {
		return nil, ErrInvalidScopedRead
	}
	totals, err := repository.hierarchyTotals(ids, now)
	if err != nil {
		return nil, err
	}
	for _, id := range ids {
		result[id] = totals[id].HierarchyStatistics
	}
	return result, nil
}

// board_card_metrics already counts ordinary tasks. Only these rows can
// change one of the remaining sums. Keep the index and query predicates identical.
const statisticsContributor = `deleted_at IS NULL AND lifecycle_status='normal'
 AND status<>'deleted' AND note_archived_at IS NULL
 AND (id GLOB 'ys-home-v1:*' OR card_type='note' OR kind='note' OR focus_minutes<>0 OR pomodoro_count>0)`

const kanbanStatisticsIndexes = `CREATE INDEX IF NOT EXISTS local_stats_by_board
 ON workspace_items(board_id) WHERE ` + statisticsContributor + `;
 CREATE INDEX IF NOT EXISTS local_stats_by_rule ON workspace_items(generated_by_rule_id)
 WHERE repeat_instance=1 AND parent_id=generated_by_rule_id AND ` + statisticsContributor

func kanbanStatisticsQuery(items string, count int) string {
	const fields = `, focus_minutes, pomodoro_count, id GLOB 'ys-home-v1:*' AS is_home,
 (card_type='note' OR kind='note') AS is_note `
	metrics := "SELECT board_id" + fields + "FROM " + items +
		" WHERE board_id IN (SELECT id FROM selected) AND " + statisticsContributor
	if items == "ys_owned_items" {
		// A rule move does not rewrite its instances. Split the effective
		// board lookup so both branches can seek into sparse indexes.
		metrics = "SELECT board_id" + fields + `FROM workspace_items w
 WHERE board_id IN (SELECT id FROM selected) AND ` + statisticsContributor + `
 AND NOT EXISTS (SELECT 1 FROM ys_locations l WHERE w.repeat_instance=1
    AND w.parent_id=w.generated_by_rule_id AND l.rule=w.generated_by_rule_id AND l.board<>w.board_id)
 UNION ALL SELECT l.board` + fields + `FROM ys_locations l CROSS JOIN workspace_items w
 WHERE l.board IN (SELECT id FROM selected) AND w.generated_by_rule_id=l.rule
 AND repeat_instance=1 AND parent_id=generated_by_rule_id AND w.board_id<>l.board AND ` + statisticsContributor
	}
	return `WITH selected AS MATERIALIZED (
 SELECT id FROM boards WHERE id IN (` + sqlPlaceholders(count) + `)
 ), metrics AS (` + metrics + `), totals AS (
 SELECT board_id, SUM(is_home) homes, SUM(is_note AND NOT is_home) notes, SUM(focus_minutes) minutes,
 SUM(CASE WHEN pomodoro_count>0 THEN pomodoro_count ELSE focus_minutes/50.0 END) pomodoros
 FROM metrics GROUP BY board_id
 )
 SELECT b.id,COALESCE(m.active_card_count,0)-COALESCE(t.homes,0),COALESCE(t.notes,0),COALESCE(t.minutes,0),COALESCE(t.pomodoros,0)
 FROM selected b LEFT JOIN board_card_metrics m ON m.board_id=b.id
 LEFT JOIN totals t ON t.board_id=b.id`
}

func (repository *Repository) LoadKanbanStatistics(kanbanIDs []string) (map[string]KanbanStatistics, error) {
	ids := uniqueNonEmpty(kanbanIDs, 500)
	if len(ids) == 0 {
		return map[string]KanbanStatistics{}, nil
	}
	// Joining the mixed cards view on the nullable side materializes payloads
	// for the entire workspace. Restrict the aggregate before the outer join.
	// Compact leaves contribute neither notes, homes nor focus credits.
	// Their card count is already included in board_card_metrics.
	items, err := itemMetadataTable(repository.db)
	if err != nil {
		return nil, err
	}
	rows, err := repository.db.Query(kanbanStatisticsQuery(items, len(ids)), stringsToAny(ids)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := map[string]KanbanStatistics{}
	for rows.Next() {
		var id string
		var value KanbanStatistics
		if err = rows.Scan(&id, &value.CardCount, &value.NoteCardCount, &value.CardFocusMinutes, &value.CardPomodoroCount); err != nil {
			return nil, err
		}
		result[id] = value
	}
	return result, rows.Err()
}

func (repository *Repository) HasActiveProjectNotes(projectID string) (bool, error) {
	if projectID == "" {
		return false, ErrInvalidScopedRead
	}
	var value bool
	items, err := itemMetadataTable(repository.db)
	if err != nil {
		return false, err
	}
	err = repository.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM `+items+` c JOIN boards b ON b.id=c.board_id JOIN projects p ON p.id=b.project_id
		WHERE b.project_id=? AND b.status='active' AND p.archived_at IS NULL AND p.deleted_at IS NULL AND c.deleted_at IS NULL
		AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL AND c.status<>'deleted' AND (c.card_type='note' OR c.kind='note'))`, projectID).Scan(&value)
	return value, err
}

func (repository *Repository) LoadWorkspaceSummary() (WorkspaceSummary, error) {
	if repository.readers != nil {
		r, end, err := repository.ReadSnapshot(context.Background())
		if err != nil {
			return WorkspaceSummary{}, err
		}
		defer end()
		return r.LoadWorkspaceSummary()
	}
	var value WorkspaceSummary
	source, items, err := repository.planningSources()
	if err != nil {
		return value, err
	}
	var extra int64
	if source != items {
		leaves, e := repository.scopedLeafCounts("", `visible.status='active' AND (visible.project_id='' OR NOT EXISTS(
		SELECT 1 FROM projects p WHERE p.id=visible.project_id AND (p.archived_at IS NOT NULL OR p.deleted_at IS NOT NULL)))`)
		if e != nil {
			return value, e
		}
		for _, v := range leaves {
			extra += v.count
		}
	}
	err = repository.db.QueryRow(`SELECT (SELECT COUNT(*) FROM projects WHERE archived_at IS NULL AND deleted_at IS NULL),
		(SELECT COUNT(*) FROM boards b JOIN projects p ON p.id=b.project_id WHERE b.status='active' AND p.archived_at IS NULL AND p.deleted_at IS NULL AND b.id<>'__yishankanban_inbox__' AND b.id NOT GLOB '__yishankanban_project_inbox__:*'),
		(SELECT COUNT(*) FROM `+items+` c WHERE c.id NOT GLOB 'ys-home-v1:*' AND c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL AND c.status<>'deleted'
        AND c.board_id IN (SELECT b.id FROM boards b LEFT JOIN projects p ON p.id=b.project_id WHERE b.status='active' AND (b.project_id='' OR (p.archived_at IS NULL AND p.deleted_at IS NULL))))`).Scan(&value.ProjectCount, &value.KanbanCount, &value.CardCount)
	value.CardCount += extra
	return value, err
}

func (repository *Repository) LoadDeletionImpact(entityType, id string) (DeletionImpact, error) {
	if id == "" || !globalContainsString([]string{"project", "board", "card", "habit", "tag"}, entityType) {
		return DeletionImpact{}, ErrInvalidScopedRead
	}
	result := DeletionImpact{KanbanNames: []string{}}
	unique := `CASE WHEN c.repeat_enabled=1 THEN 'repeat:'||c.id WHEN c.repeat_instance=1 THEN 'repeat:'||COALESCE(c.generated_by_rule_id,c.parent_id,c.id) ELSE 'card:'||c.id END`
	var rows interface {
		Next() bool
		Scan(...any) error
		Close() error
	}
	var err error
	switch entityType {
	case "project", "board":
		source, items, e := repository.planningSources()
		if e != nil {
			return result, e
		}
		filter := "project_id=?"
		if entityType == "board" {
			filter = "id=?"
		}
		// One family key per non-empty run, even if its rule moved.
		compact := ""
		if source != items {
			compact = ` UNION ALL SELECT 'repeat:'||r.rule,(SELECT COUNT(*) FROM ys_slots s WHERE s.id BETWEEN r.lo AND r.hi AND +s.batch=r.seq)
			FROM ys_runs r WHERE r.board IN selected`
		}
		err = repository.db.QueryRow(`WITH selected AS MATERIALIZED (SELECT id FROM boards WHERE `+filter+`),
		affected(k,n) AS (SELECT `+unique+`,1 FROM `+items+` c WHERE c.board_id IN selected`+compact+`)
		SELECT (SELECT COUNT(*) FROM selected),COALESCE(SUM(n),0),COUNT(DISTINCT CASE WHEN n>0 THEN k END) FROM affected`, id).Scan(&result.KanbanCount, &result.TotalCardCount, &result.UniqueCardCount)
		if err == nil {
			rows, err = repository.db.Query("SELECT title FROM boards WHERE "+filter+" ORDER BY sort,id LIMIT 12", id)
		}
	case "tag":
		err = repository.db.QueryRow(`SELECT COUNT(DISTINCT c.board_id),COUNT(c.id),COUNT(DISTINCT `+unique+`) FROM card_tags ct JOIN cards c ON c.id=ct.card_id WHERE ct.tag_id=?`, id).Scan(&result.KanbanCount, &result.TotalCardCount, &result.UniqueCardCount)
		if err == nil {
			rows, err = repository.db.Query(`SELECT DISTINCT b.title FROM card_tags ct JOIN cards c ON c.id=ct.card_id JOIN boards b ON b.id=c.board_id WHERE ct.tag_id=? ORDER BY b.sort,b.id LIMIT 12`, id)
		}
	case "card":
		err = repository.db.QueryRow(`WITH RECURSIVE branch(id,board_id,repeat_enabled,repeat_instance,generated_by_rule_id,parent_id,path) AS (SELECT id,board_id,repeat_enabled,repeat_instance,generated_by_rule_id,parent_id,','||id||',' FROM cards WHERE id=? UNION ALL SELECT c.id,c.board_id,c.repeat_enabled,c.repeat_instance,c.generated_by_rule_id,c.parent_id,b.path||c.id||',' FROM cards c JOIN branch b ON c.parent_id=b.id WHERE instr(b.path,','||c.id||',')=0) SELECT COUNT(DISTINCT board_id),COUNT(*),COUNT(DISTINCT CASE WHEN repeat_enabled=1 THEN 'repeat:'||id WHEN repeat_instance=1 THEN 'repeat:'||COALESCE(generated_by_rule_id,parent_id,id) ELSE 'card:'||id END) FROM branch`, id).Scan(&result.KanbanCount, &result.TotalCardCount, &result.UniqueCardCount)
		if err == nil {
			rows, err = repository.db.Query(`WITH RECURSIVE branch(id,board_id,path) AS (SELECT id,board_id,','||id||',' FROM cards WHERE id=? UNION ALL SELECT c.id,c.board_id,b.path||c.id||',' FROM cards c JOIN branch b ON c.parent_id=b.id WHERE instr(b.path,','||c.id||',')=0) SELECT DISTINCT k.title FROM branch JOIN boards k ON k.id=branch.board_id ORDER BY k.sort,k.id LIMIT 12`, id)
		}
	case "habit":
		return result, nil
	}
	if err != nil {
		return DeletionImpact{}, err
	}
	if rows != nil {
		defer rows.Close()
		for rows.Next() {
			var title string
			if err = rows.Scan(&title); err != nil {
				return DeletionImpact{}, err
			}
			result.KanbanNames = append(result.KanbanNames, title)
		}
	}
	return result, nil
}

// With no per-instance dependencies, compact siblings share ancestor waits.
// In a serial rule only ties at the lowest (sort,created_at) can be ready.
// The ordinary waiting predicate still checks materialized predecessors.
type slotSelection struct {
	all, fallback bool
	exceptions    []string
}

func (r *Repository) selectChildSlots(parent string, q *CardPageQuery, serial bool) (slotSelection, error) {
	if q == nil {
		return slotSelection{all: true}, nil
	}
	progress, waiting := slices.Contains(q.Statuses, "in_progress"), slices.Contains(q.Statuses, "waiting")
	if !slices.Contains(q.CardTypes, "task") || !progress && !waiting {
		return slotSelection{}, nil
	}
	if progress && waiting {
		return slotSelection{all: true}, nil
	}
	var deps bool
	if err := r.db.QueryRow("SELECT EXISTS(SELECT 1 FROM card_dependencies d CROSS JOIN ys_slots s ON s.id=d.card_id JOIN ys_runs r ON r.seq=s.batch WHERE r.rule=?)", parent).Scan(&deps); err != nil {
		return slotSelection{}, err
	}
	if deps {
		return slotSelection{fallback: true}, nil
	}
	// No lower compact tuple can exist at the frontier.
	qualification, params, err := r.qualifyPage(q, "c", "b", false)
	if err != nil {
		return slotSelection{}, err
	}
	query := `WITH firsts AS MATERIALIZED (SELECT s.id,r.first_sort+s.pos AS pos,r.created FROM ys_runs r
	JOIN boards visible ON visible.id=r.board CROSS JOIN ys_slots s ON s.id=(SELECT x.id FROM ys_slots x
	WHERE x.id BETWEEN r.lo AND r.hi AND +x.batch=r.seq ORDER BY x.id LIMIT 1) WHERE r.rule=?),
	frontier AS (SELECT id FROM firsts WHERE (pos,created)=(SELECT pos,created FROM firsts ORDER BY pos,created LIMIT 1))
	SELECT c.id,CASE WHEN 1=1` + qualification + ` THEN 1 ELSE 0 END FROM cards c JOIN boards b ON b.id=c.board_id WHERE c.id IN (SELECT id FROM frontier)`
	rows, err := r.db.Query(query, append([]any{parent}, params...)...)
	if err != nil {
		return slotSelection{}, err
	}
	defer rows.Close()
	f := slotSelection{all: serial && waiting}
	for rows.Next() {
		var id string
		var match bool
		if err = rows.Scan(&id, &match); err != nil {
			return slotSelection{}, err
		}
		if !serial {
			f.all = match
			continue
		}
		if match != waiting {
			f.exceptions = append(f.exceptions, id)
		}
	}
	return f, rows.Err()
}
