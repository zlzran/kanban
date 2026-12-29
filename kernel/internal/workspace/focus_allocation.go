package workspace

import (
	"database/sql"
	"encoding/json"
)

// Allocation is a command option. Only the resolved focus record is synchronized.
type FocusAllocation struct {
	Type string `json:"type"`
	ID   string `json:"id"`
}
type FocusChoice struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

// Match searchFocusAllocationTargets on Mac, including recurrence ordering.
const allocationProjects = ` FROM projects WHERE deleted_at IS NULL AND archived_at IS NULL `
const allocationBoards = ` FROM boards b JOIN projects p ON p.id=b.project_id
    WHERE b.deleted_at IS NULL AND b.status NOT IN ('archived','deleted')
    AND p.deleted_at IS NULL AND p.archived_at IS NULL `
const allocationTasks = ` FROM cards c JOIN boards b ON b.id = c.board_id LEFT JOIN projects p ON p.id = b.project_id
    WHERE c.deleted_at IS NULL AND c.lifecycle_status = 'normal' AND c.status <> 'deleted'
      AND (
        (c.generated_by_rule_id IS NULL AND c.repeat_instance = 0)
        OR (
          (c.generated_by_rule_id IS NOT NULL OR c.repeat_instance = 1)
          AND c.status = 'in_progress'
          AND NOT EXISTS (
            SELECT 1 FROM cards earlier
            WHERE COALESCE(earlier.generated_by_rule_id,
                    CASE WHEN earlier.repeat_instance = 1 THEN earlier.parent_id END)
                = COALESCE(c.generated_by_rule_id,
                    CASE WHEN c.repeat_instance = 1 THEN c.parent_id END)
              AND earlier.id <> c.id
              AND earlier.deleted_at IS NULL AND earlier.lifecycle_status = 'normal'
              AND earlier.note_archived_at IS NULL AND earlier.status = 'in_progress'
              AND (
                COALESCE(earlier.trigger_at, earlier.due_at, earlier.created_at)
                  < COALESCE(c.trigger_at, c.due_at, c.created_at)
                OR (
                  COALESCE(earlier.trigger_at, earlier.due_at, earlier.created_at)
                    = COALESCE(c.trigger_at, c.due_at, c.created_at)
                  AND earlier.id < c.id
                )
              )
          )
        )
      )
 AND c.card_type='task'
    AND b.deleted_at IS NULL AND b.status NOT IN ('archived','deleted')
    AND (b.project_id='' OR (p.id IS NOT NULL AND p.deleted_at IS NULL AND p.archived_at IS NULL)) `

func (r *Repository) hiddenAllocationProjects(tx privacyReader) (string, error) {
	if !r.hasSettings {
		return "[]", nil
	}
	p, err := readPolicy(tx)
	if err != nil {
		return "", err
	}
	if len(p.IDs) == 0 || r.allows(p) {
		return "[]", nil
	}
	hidden, err := json.Marshal(p.IDs)
	return string(hidden), err
}

func (r *Repository) validateAllocation(tx *sql.Tx, a FocusAllocation) error {
	var query string
	switch a.Type {
	case "project":
		query = allocationProjects + " AND id=?"
	case "board":
		query = allocationBoards + " AND b.id=?"
	case "card":
		query = allocationTasks + " AND c.id=?"
	case "global":
		if a.ID == "__global_focus__" {
			return nil
		}
		return ErrInvalidTaskCard
	default:
		return ErrInvalidTaskCard
	}
	hidden, err := r.hiddenAllocationProjects(tx)
	if err != nil {
		return err
	}
	if a.Type == "project" {
		query += " AND id NOT IN (SELECT value FROM json_each(?))"
	} else {
		query += " AND b.project_id NOT IN (SELECT value FROM json_each(?))"
	}
	var ok bool
	if err := tx.QueryRow("SELECT EXISTS(SELECT 1 "+query+")", a.ID, hidden).Scan(&ok); err != nil {
		return err
	}
	if !ok {
		return ErrNotFound
	}
	return nil
}

func (repository *Repository) FocusChoices(kind, parent string, offset int) ([]FocusChoice, error) {
	var query string
	args := []any{}
	if offset < 0 {
		return nil, ErrInvalidTaskCard
	}
	switch kind {
	case "project":
		query = "SELECT id,title" + allocationProjects
	case "board":
		query = "SELECT b.id,b.title" + allocationBoards + " AND b.project_id=?"
		args = append(args, parent)
	case "card":
		source, items, err := repository.planningSources()
		if err != nil {
			return nil, err
		}
		query = "SELECT c.id,c.title" + allocationTasks + " AND c.board_id=?"
		if source != items {
			// Only the first live occurrence per run can win the family
			// comparison. Keep the global comparison across kanban moves.
			query = `WITH families AS MATERIALIZED (
                SELECT COALESCE(generated_by_rule_id,parent_id) AS family FROM ` + items + ` WHERE board_id=?1 AND (generated_by_rule_id IS NOT NULL OR repeat_instance=1)
                UNION SELECT rule FROM ys_runs WHERE board=?1
            ), candidates(id,family,stamp) AS (
				SELECT id,COALESCE(generated_by_rule_id,CASE WHEN repeat_instance=1 THEN parent_id END),
					COALESCE(trigger_at,due_at,created_at) FROM ` + items + `
				WHERE deleted_at IS NULL AND lifecycle_status='normal' AND note_archived_at IS NULL AND status='in_progress'
				AND (generated_by_rule_id IS NOT NULL OR repeat_instance=1) AND COALESCE(generated_by_rule_id,parent_id) IN (SELECT family FROM families)
				UNION ALL SELECT s.id,r.rule,s.stamp FROM ys_runs r JOIN boards visible ON visible.id=r.board
				CROSS JOIN ys_slots s ON s.id=(SELECT x.id FROM ys_slots x WHERE x.id BETWEEN r.lo AND r.hi AND +x.batch=r.seq ORDER BY x.id LIMIT 1) WHERE r.rule IN (SELECT family FROM families)
			), ranked AS (SELECT id,row_number() OVER(PARTITION BY family ORDER BY stamp,id) AS pos FROM candidates WHERE family IS NOT NULL),
			choices AS MATERIALIZED (
				SELECT id FROM ` + items + ` WHERE board_id=?1 AND (generated_by_rule_id IS NULL AND repeat_instance=0
					OR repeat_instance=1 AND generated_by_rule_id IS NULL AND parent_id IS NULL AND status='in_progress')
				UNION ALL SELECT id FROM ranked WHERE pos=1)
			SELECT c.id,c.title FROM cards c JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
			WHERE c.id IN (SELECT id FROM choices) AND c.board_id=?1 AND c.card_type='task' AND c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.status<>'deleted'
			AND b.deleted_at IS NULL AND b.status NOT IN ('archived','deleted')
			AND (b.project_id='' OR (p.id IS NOT NULL AND p.deleted_at IS NULL AND p.archived_at IS NULL)) `
		}
		args = append(args, parent)
	default:
		return nil, ErrInvalidTaskCard
	}
	var reader interface {
		privacyReader
		Query(string, ...any) (*sql.Rows, error)
	} = repository.db
	if _, scoped := repository.db.(snapshot); !scoped {
		tx, err := repository.db.Begin()
		if err != nil {
			return nil, err
		}
		defer tx.Rollback()
		reader = tx
	}
	hidden, err := repository.hiddenAllocationProjects(reader)
	if err != nil {
		return nil, err
	}
	if kind == "project" {
		query += " AND id NOT IN (SELECT value FROM json_each(?)) ORDER BY updated_at DESC,id"
	} else {
		query += " AND b.project_id NOT IN (SELECT value FROM json_each(?))"
		if kind == "board" {
			query += " ORDER BY b.updated_at DESC,b.id"
		} else {
			query += " ORDER BY c.updated_at DESC,c.id"
		}
	}
	rows, err := reader.Query(query+" LIMIT 50 OFFSET ?", append(args, hidden, offset)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	choices := []FocusChoice{}
	for rows.Next() {
		var choice FocusChoice
		if err = rows.Scan(&choice.ID, &choice.Title); err != nil {
			return nil, err
		}
		choices = append(choices, choice)
	}
	return choices, rows.Err()
}
