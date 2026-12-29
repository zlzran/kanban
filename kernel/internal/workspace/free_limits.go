package workspace

import (
	"database/sql"
	"errors"
	"time"
)

var ErrKanbanLimit = errors.New("free edition kanban limit")
var ErrHabitLimit = errors.New("free edition habit limit")

// Compare the final transaction with its initial state. Existing overages are
// legal after a downgrade or import, but may not grow in any individual project.
func quotaGuard(tx *sql.Tx, enabled bool, limit int, failure error, query string, args ...any) (func() error, error) {
	if !enabled {
		return func() error { return nil }, nil
	}
	read := func() (map[string]int, error) {
		rows, err := tx.Query(query, args...)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		result := make(map[string]int)
		for rows.Next() {
			var key string
			var n int
			if err = rows.Scan(&key, &n); err != nil {
				return nil, err
			}
			result[key] = n
		}
		return result, rows.Err()
	}
	before, err := read()
	if err != nil {
		return nil, err
	}
	return func() error {
		after, err := read()
		if err != nil {
			return err
		}
		for key, n := range after {
			if n > limit && n > before[key] {
				return failure
			}
		}
		return nil
	}, nil
}

func kanbanCountGuard(tx *sql.Tx, enabled bool) (func() error, error) {
	return quotaGuard(tx, enabled, 5, ErrKanbanLimit, `SELECT project_id, COUNT(*) FROM boards
		WHERE project_id IS NOT NULL AND status <> 'deleted' AND deleted_at IS NULL
		AND id <> ? || project_id GROUP BY project_id HAVING COUNT(*) > 5`, projectInboxPrefix)
}

func habitCountGuard(tx *sql.Tx, enabled bool) (func() error, error) {
	return quotaGuard(tx, enabled, 3, ErrHabitLimit, `SELECT 'workspace', COUNT(*) FROM habits
		WHERE deleted_at IS NULL AND archived_at IS NULL AND (end_date IS NULL OR end_date >= ?)`,
		time.Now().Format(time.DateOnly))
}
