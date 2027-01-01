package workspace

// Global views break serial ties by id and order recurring siblings by
// deadline. Kanban filters use insertion order and offset-aware timestamps.
// The two time parameters stay in the same order for both policies.
type waitingPolicy int

const (
	kanbanWaiting waitingPolicy = iota
	globalWaiting
)

// All SQL identifiers here are internal constants. Keep metadata unqualified
// so a locked workspace still resolves the transaction's scoped views.
func waitingSQL(card, board, items string, compact bool, policy waitingPolicy) string {
	return waitingPredicate(card, board, items, compact, policy, false)
}

// Directories order their direct tasks but never act as executable predecessors.
// Apply the optional point lookup to both payload tables for bounded shortlists.
func serialParentIDs(split bool, key string) string {
	if !split {
		return "SELECT id FROM cards WHERE card_type IN ('task','recurrence_rule','directory') AND child_mode='serial'"
	}
	tasks := "SELECT t.id FROM task_cards t JOIN workspace_items i ON i.id=t.id WHERE t.child_mode='serial' AND i.card_type IN ('task','recurrence_rule')"
	folders := "SELECT d.id FROM directories d JOIN workspace_items i ON i.id=d.id WHERE d.child_mode='serial' AND i.card_type='directory'"
	if key != "" {
		tasks += " AND t.id=" + key
		folders += " AND d.id=" + key
	}
	return tasks + " UNION ALL " + folders
}

func waitingPredicate(card, board, items string, compact bool, policy waitingPolicy, shortlist bool) string {
	key := ""
	repeatParents := "SELECT id FROM " + items + " WHERE repeat_enabled=1"
	if shortlist && items != "cards" {
		key = card + ".parent_id"
		repeatParents += " AND id=" + key
	}
	serialParents := serialParentIDs(items != "cards", key)
	afterNow := func(column string) string {
		if policy == kanbanWaiting {
			return scheduleInstant(column) + " > julianday(?)"
		}
		return column + ">?"
	}
	earlier := func(byDue bool) string {
		keys := func(alias string) string {
			order := alias + ".sort," + alias + ".created_at"
			if policy == globalWaiting {
				order += "," + alias + ".id"
			}
			if byDue {
				order = "COALESCE(" + alias + ".due_at,'9999-12-31T23:59:59.999Z')," + order
			}
			return "(" + order + ")"
		}
		return keys("preceding") + "<" + keys(card)
	}
	childOrder := earlier(false)
	if policy == globalWaiting {
		childOrder = "CASE WHEN " + card + ".repeat_instance=1 OR " + card + ".parent_id IN (" + repeatParents + ") THEN " + earlier(true) + " ELSE " + childOrder + " END"
	}
	// Each family contributes one key to this set. UNION also terminates on
	// cyclic data. Only task and rule ancestors propagate waiting.
	parents := `WITH RECURSIVE blocked(id) AS (
		SELECT id FROM ` + items + ` WHERE card_type IN ('task','recurrence_rule')
		AND (status IN ('staged','done','abandoned','deleted') OR (available_at IS NOT NULL AND ` + afterNow("available_at") + `))
		UNION SELECT c.id FROM blocked p JOIN ` + items + ` c ON c.parent_id=p.id WHERE c.card_type IN ('task','recurrence_rule')
	) SELECT id FROM blocked`
	if shortlist {
		// With a bounded input, walk up the candidate's own task ancestors.
		// Enumerating every descendant of a paused rule can visit the entire workspace.
		parents = `WITH RECURSIVE chain(id,parent_id,status,available_at) AS (
 SELECT id,parent_id,status,available_at FROM ` + items + ` WHERE id=` + card + `.parent_id AND card_type IN ('task','recurrence_rule')
 UNION SELECT p.id,p.parent_id,p.status,p.available_at FROM chain CROSS JOIN ` + items + ` p ON p.id=chain.parent_id WHERE p.card_type IN ('task','recurrence_rule')
 ) SELECT ` + card + `.parent_id FROM chain WHERE status IN ('staged','done','abandoned','deleted') OR (available_at IS NOT NULL AND ` + afterNow("available_at") + `) LIMIT 1`
	}
	const active = activeSibling
	// Seek a persisted sibling first. A serial queue containing ordinary and
	// compact children has a predecessor if either branch has one. Keep the
	// compact check behind CASE so it never runs after a successful seek.
	predecessor := "EXISTS (SELECT 1 FROM " + items + " preceding WHERE preceding.parent_id=" + card + ".parent_id AND " + active + " AND " + childOrder + ")"
	if compact {
		predecessor = "CASE WHEN " + predecessor + " THEN 1 ELSE EXISTS (" +
			"SELECT 1 FROM (SELECT s.id,b.rule AS parent_id,b.first_sort+s.pos AS sort,b.created AS created_at," + slotDueSQL + ` AS due_at
			FROM ys_runs b CROSS JOIN ys_slots s ON s.id BETWEEN b.lo AND b.hi AND +s.batch=b.seq) preceding
			WHERE preceding.parent_id=` + card + ".parent_id AND " + childOrder + ") END"
	}
	serialBoard := board + ".execution_mode='serial'"
	if board == "" {
		// Project membership already checked the board. Only roots need
		// its execution mode, so avoid a join per generated child.
		serialBoard = card + ".board_id IN (SELECT id FROM boards WHERE execution_mode='serial')"
	}
	return "(" + card + `.card_type='task' AND (
		(` + card + `.available_at IS NOT NULL AND ` + afterNow(card+".available_at") + `)
		OR (` + card + `.parent_id IS NOT NULL AND ` + card + `.parent_id IN (` + parents + `))
		OR CASE WHEN ` + card + `.parent_id IS NULL AND ` + serialBoard + ` THEN EXISTS (
			SELECT 1 FROM ` + items + ` preceding WHERE preceding.board_id=` + card + `.board_id
			AND preceding.parent_id IS NULL AND ` + active + " AND " + earlier(false) + `)
			WHEN ` + card + `.parent_id IN (` + serialParents + `) THEN ` + predecessor + ` ELSE 0 END
		OR ` + card + `.id IN (SELECT d.card_id FROM card_dependencies d
			CROSS JOIN ` + items + ` prerequisite ON prerequisite.id=d.prerequisite_card_id
			WHERE prerequisite.card_type='task' AND prerequisite.lifecycle_status='normal' AND prerequisite.deleted_at IS NULL
			AND prerequisite.note_archived_at IS NULL AND prerequisite.status NOT IN ('done','deleted'))))`
}

const activeSibling = `preceding.card_type='task' AND preceding.deleted_at IS NULL AND preceding.lifecycle_status='normal'
		AND preceding.note_archived_at IS NULL AND preceding.status NOT IN ('staged','done','abandoned','deleted')`
