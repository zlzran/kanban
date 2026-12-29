package workspace

import (
	"slices"
	"strings"
)

// Ancestors and home documents are never compact leaves. Use the scoped
// metadata table for them and only project compact rows for candidates.
func itemMetadataTable(db kanbanReader) (string, error) {
	var table string
	err := db.QueryRow("SELECT name FROM sqlite_schema WHERE (type='table' AND name IN ('workspace_items','cards')) OR (type='view' AND name='ys_owned_items') ORDER BY name DESC LIMIT 1").Scan(&table)
	return table, err
}

func (repository *Repository) planningSources() (string, string, error) {
	items, err := itemMetadataTable(repository.db)
	if err != nil {
		return "", "", err
	}
	var slots, inherit bool
	if err = repository.db.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ys_slots'),EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ys_instance')").Scan(&slots, &inherit); err != nil {
		return "", "", err
	}
	if slots {
		return planningProjection(inherit, items), items, nil
	}
	return items, items, nil
}

// Project just the fields used by eligibility and scoring. The cards view
// also resolves note documents and task text, which only detail pages need.
func planningFields(inherited bool) (string, string, string) {
	flag, slotFlag, slotJoins := "i.flagged", "0", ""
	if inherited {
		// Only promoted occurrences can override or inherit their flag.
		// Keep the common path free of owner joins, including count-only reads.
		flag = `CASE WHEN i.id IN (SELECT id FROM ys_instance) THEN
            (SELECT COALESCE(ov.flagged,owner.flagged,i.flagged) FROM ys_instance ov
             LEFT JOIN workspace_items owner ON owner.id=ov.rule WHERE ov.id=i.id)
            ELSE i.flagged END`
		slotFlag = "CASE WHEN b.inherits THEN owner.flagged ELSE 0 END"
		slotJoins = " JOIN task_cards parent ON parent.id=b.rule JOIN workspace_items owner ON owner.id=b.rule"
	}
	return flag, slotFlag, slotJoins
}
func planningProjection(inherited bool, items string) string {
	return planningProjectionFromRuns(inherited, "ys_runs", items)
}

// Compact IDs encode the UTC or floating trigger as YYYYMMDD... directly
// after occ_<rule>_. Bounds cover whole batches, including holes left by
// edits. A due time can move a previous batch into the requested window.
// Keep the exact endpoint and local-time checks on the surviving rows.
const calendarRuns = `(SELECT * FROM ys_runs WHERE
 substr(lo,length(rule)+6,8)<(SELECT high FROM scan_days)
 AND substr(hi,length(rule)+6,8)>=coalesce(strftime('%Y%m%d',(SELECT low FROM scan_days),'-'||max(0,due_seconds)||' seconds'),'00000000'))`

func planningProjectionFromRuns(inherited bool, runs, items string) string {
	return planningProjectionParts(inherited, items, runs, "", "", "")
}
func planningProjectionParts(inherited bool, items, runs, itemPart, slotPart, itemFilter string) string {
	flag, slotFlag, slotJoins := planningFields(inherited)
	from := runs + " b" + slotJoins + " CROSS JOIN ys_slots s ON b.seq=+s.batch AND s.id BETWEEN b.lo AND b.hi"
	if runs == "" {
		// A bounded lookup should seek each selected slot once, not iterate
		// the complete IN list anew for each run.
		from = "ys_slots s JOIN ys_runs b ON b.seq=s.batch AND s.id BETWEEN b.lo AND b.hi" + slotJoins
	}
	return `(SELECT i.id,i.board_id,i.parent_id,i.status,` + flag + ` AS flagged,i.due_at,i.trigger_at,i.available_at,
		i.sort,i.created_at,i.updated_at,i.status_changed_at,i.generated_by_rule_id,i.repeat_instance,
		i.card_type,i.is_directory,i.deleted_at,i.lifecycle_status,i.note_archived_at,i.repeat_enabled,i.repeat_start,i.repeat_paused` + itemPart + ` FROM ` + items + ` i` + itemFilter + `
		UNION ALL SELECT s.id,b.board,b.rule,'in_progress',` + slotFlag + `,` + slotDueSQL + `,s.stamp,NULL,
		b.first_sort+s.pos,b.created,b.created,NULL,b.rule,1,'task',0,NULL,'normal',NULL,0,NULL,0` + slotPart + `
		FROM ` + from + `)`
}

func overdueBounds(q *OverdueCardQuery, column string) (string, []any) {
	if q == nil {
		return "", nil
	}
	predicate := " AND " + column + "<?"
	args := []any{q.Now}
	if q.DueFrom != "" {
		predicate += " AND " + column + ">=?"
		args = append(args, q.DueFrom)
	}
	if q.DueThrough != "" {
		predicate += " AND " + column + "<date(?, '+1 day')"
		args = append(args, q.DueThrough)
	}
	return predicate, args
}

// Device-local access paths. The family expression and ordering must match
// the ranking below, including old occurrences with only a parent ID.
const timelineIndexes = `
CREATE INDEX IF NOT EXISTS local_timeline_family ON workspace_items(
 COALESCE(generated_by_rule_id,parent_id,id),updated_at DESC,id) WHERE repeat_instance=1;
CREATE INDEX IF NOT EXISTS local_timeline_ordinary ON workspace_items(id)
 WHERE repeat_instance=0 AND (available_at IS NOT NULL OR due_at IS NOT NULL);`

// Schedule uses trigger time for occurrences. Overdue supplies a nonempty
// date predicate and uses due time. A run shares its owner, creation time,
// board and status, so evaluate these before expanding its slots. A filter
// distinguishing waiting from running needs the individual execution path.
func (r *Repository) timelineCandidates(projects, statuses []string, now string, merge, flagged bool, overdue *OverdueCardQuery, firstLimit int, midnight string) (string, []any, error) {
	status, parameters, err := r.derivedStatusPredicate(statuses, now, "c", "b")
	if err != nil {
		return "", nil, err
	}
	table, items, err := r.planningSources()
	if err != nil {
		return "", nil, err
	}
	args := stringsToAny(projects)
	project := ""
	if len(projects) > 0 {
		project = " AND b.project_id IN (" + sqlPlaceholders(len(projects)) + ")"
	}
	base := `WITH hidden_parents AS MATERIALIZED (` + hiddenFamilies(table, items) + `), active_boards AS (SELECT b.id,b.execution_mode FROM boards b LEFT JOIN projects p ON p.id=b.project_id
 WHERE b.status='active' AND (b.project_id='' OR (p.archived_at IS NULL AND p.deleted_at IS NULL))` + project + `)`
	// Both stored rows and runs use the same visibility snapshot.
	visible := " AND (c.parent_id IS NULL OR c.parent_id NOT IN (SELECT parent_id FROM hidden_parents))"
	effective := "CASE WHEN c.repeat_instance=1 THEN COALESCE(c.trigger_at,c.available_at,c.due_at) ELSE COALESCE(c.available_at,c.due_at) END"
	stamp := "s.stamp"
	if overdue != nil {
		effective = "c.due_at"
		stamp = slotDueSQL
	}
	flag, slotFlag, slotJoins := "c.flagged", "0", ""
	split := table != items && len(parameters) == 0
	if split {
		var inherited bool
		if err = r.db.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ys_instance')").Scan(&inherited); err != nil {
			return "", nil, err
		}
		f, sf, sj := planningFields(inherited)
		table = items
		if flagged {
			table = "(SELECT i.*," + f + " AS effective_flag FROM " + items + " i" + ")"
			flag = "c.effective_flag"
		}
		slotFlag, slotJoins = sf, sj
	}
	scope := " JOIN active_boards b ON b.id=c.board_id WHERE "
	if !merge && len(parameters) == 0 {
		// No waiting classification needs the board mode. Keep the time
		// index available for global pages and scope project pages by board.
		scope = " WHERE c.board_id IN (SELECT id FROM active_boards) AND "
		if len(projects) == 0 {
			scope = " WHERE +c.board_id IN (SELECT id FROM active_boards) AND "
		}
	}
	stored := `SELECT c.id,` + effective + ` AS t,c.updated_at,CASE WHEN c.repeat_instance=1 THEN COALESCE(c.generated_by_rule_id,c.parent_id,c.id) ELSE c.id END AS family
FROM ` + table + " c" + scope + `c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL AND c.status<>'deleted' AND c.card_type='task' AND c.is_directory=0` + visible + " AND (" + status + ")"
	args = append(args, parameters...)
	if flagged {
		stored += " AND " + flag + "=1"
	}
	// With both waiting and running included, no per-instance execution
	// classification or inherited flag is needed. Seek the first eligible
	// stored occurrence per family before combining with compact runs.
	var indexed bool
	if merge && !flagged && len(parameters) == 0 && table == items {
		if err = r.db.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='local_timeline_family')").Scan(&indexed); err != nil {
			return "", nil, err
		}
	}
	bounded := split && !merge && firstLimit > 0
	if !bounded {
		base += ", omitted(n) AS (SELECT 0), candidates AS ("
	}
	if indexed {
		bounds, times := overdueBounds(overdue, effective)
		base += stored + ` AND c.repeat_instance=0 AND (c.available_at IS NOT NULL OR c.due_at IS NOT NULL)
 UNION ALL SELECT c.id,` + effective + `,c.updated_at,COALESCE(c.generated_by_rule_id,c.parent_id,c.id)
 FROM ` + items + ` c WHERE c.id IN (
 SELECT (SELECT c.id FROM ` + items + ` c
 WHERE c.repeat_instance=1 AND COALESCE(c.generated_by_rule_id,c.parent_id,c.id)=f.family
 AND c.board_id IN (SELECT id FROM active_boards)
 AND c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL AND c.status<>'deleted' AND c.card_type='task' AND c.is_directory=0` + visible + " AND (" + status + ") AND " + effective + " IS NOT NULL" + bounds + `
 ORDER BY c.updated_at DESC,c.id LIMIT 1)
 FROM (SELECT DISTINCT COALESCE(generated_by_rule_id,parent_id,id) AS family FROM ` + items + ` WHERE repeat_instance=1) f)`
		args = append(args, times...)
	} else {
		if bounded {
			base += ", stored AS NOT MATERIALIZED (" + stored
		} else {
			base += stored
		}
		if overdue != nil && split && !merge {
			// The compact UNION has an OFFSET barrier. Push the stored
			// deadline range below it so SQLite can seek the partial index.
			bounds, times := overdueBounds(overdue, "c.due_at")
			base += " AND c.due_at IS NOT NULL" + bounds
			args = append(args, times...)
		}
	}
	// Only the first limit+1 stored rows in each direction can survive
	// a merge with slots. Count excluded rows in the same SQLite snapshot.
	// Leave stored inline so each ordered seek can use its own time index.
	if bounded {
		if overdue == nil {
			base += " AND " + effective + " IS NOT NULL"
		}
		base += "), shortlist AS MATERIALIZED ("
		if overdue != nil {
			base += "SELECT * FROM stored ORDER BY t,id LIMIT ?"
			args = append(args, firstLimit)
		} else {
			base += `SELECT * FROM (SELECT * FROM stored WHERE t>=? ORDER BY t,id LIMIT ?)
 UNION ALL SELECT * FROM (SELECT * FROM stored WHERE t<? ORDER BY t DESC,id LIMIT ?)`
			args = append(args, midnight, firstLimit, midnight, firstLimit)
		}
		base += `), omitted(n) AS (SELECT (SELECT COUNT(*) FROM stored)-(SELECT COUNT(*) FROM shortlist)),
 candidates AS (SELECT * FROM shortlist`
	}
	if split && slices.Contains(statuses, "in_progress") {
		runs := "SELECT b.*,b.rule AS parent_id," + slotFlag + " AS flagged FROM ys_runs b" + slotJoins
		runs = "SELECT c.* FROM (" + runs + ") c JOIN active_boards ab ON ab.id=c.board WHERE 1=1" + visible
		if flagged {
			runs += " AND c.flagged=1"
		}
		if overdue != nil {
			// No positive deadline offset can move a future trigger to an earlier day.
			runs += " AND c.due_seconds>0 AND substr(c.lo,length(c.rule)+6,8)<=?"
			args = append(args, strings.ReplaceAll(now[:10], "-", ""))
		}
		// Unary + keeps batch as a residual check. Otherwise SQLite builds a
		// transient million-row batch index instead of seeking the primary key.
		seek := "s.id BETWEEN b.lo AND b.hi AND +s.batch=b.seq"
		if merge {
			// All slots of a run tie on updated_at. Only its lowest matching ID
			// can win. Still rank across runs and materialized overrides below.
			slotBounds, times := overdueBounds(overdue, stamp)
			seek = "s.id=(SELECT s.id FROM ys_slots s WHERE " + seek + slotBounds + " ORDER BY s.id LIMIT 1)"
			args = append(args, times...)
		}
		base += " UNION ALL SELECT s.id," + stamp + ",b.created,b.rule FROM (" + runs + ") b CROSS JOIN ys_slots s ON " + seek
		if overdue != nil && !merge {
			// Keep computed slot deadlines in a coroutine register.
			base += " LIMIT -1 OFFSET 0"
		}
	}
	rank := "1"
	if merge {
		rank = "ROW_NUMBER() OVER (PARTITION BY family ORDER BY updated_at DESC,id)"
	}
	bounds, times := overdueBounds(overdue, "t")
	base += "), ranked AS (SELECT id,t," + rank + " AS repeat_rank FROM candidates WHERE t IS NOT NULL" + bounds + ")"
	return base, append(args, times...), nil
}
