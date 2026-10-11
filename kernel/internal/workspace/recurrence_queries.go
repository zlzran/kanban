package workspace

type DueRecurrenceRule struct {
	ID            string `json:"id"`
	RecordVersion int64  `json:"recordVersion"`
}

func (repository *Repository) ListDueRecurrenceRules(atValue, afterID string, limit int) ([]DueRecurrenceRule, error) {
	if _, ok := parseScheduleTimestamp(&atValue); !ok || limit < 1 || limit > 500 {
		return nil, ErrInvalidTaskCard
	}
	rows, err := repository.db.Query(`SELECT rule.id,rule.record_version FROM cards rule
		JOIN boards board ON board.id=rule.board_id LEFT JOIN projects project ON project.id=board.project_id
		WHERE rule.repeat_enabled=1 AND rule.repeat_paused=0 AND rule.status='in_progress'
		AND rule.deleted_at IS NULL AND rule.lifecycle_status='normal' AND rule.note_archived_at IS NULL
		AND board.status='active' AND board.deleted_at IS NULL
		AND (board.project_id='' OR (project.id IS NOT NULL AND project.deleted_at IS NULL AND project.archived_at IS NULL))
		AND rule.id>?
		AND (rule.repeat_start IS NULL OR rule.repeat_auto_abandon_enabled=1
			OR (SELECT COUNT(*) FROM cards child WHERE child.generated_by_rule_id=rule.id AND child.deleted_at IS NULL
				AND child.lifecycle_status='normal' AND child.status NOT IN ('done','staged','abandoned','deleted'))<2
			OR NOT EXISTS (SELECT 1 FROM cards future WHERE future.generated_by_rule_id=rule.id AND future.deleted_at IS NULL
				AND future.lifecycle_status='normal' AND future.status NOT IN ('done','staged','abandoned','deleted')
				AND COALESCE(future.trigger_at,future.due_at)>?)) ORDER BY rule.id LIMIT ?`, afterID, atValue, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []DueRecurrenceRule{}
	for rows.Next() {
		var item DueRecurrenceRule
		if err := rows.Scan(&item.ID, &item.RecordVersion); err != nil {
			return nil, err
		}
		result = append(result, item)
	}
	return result, rows.Err()
}
