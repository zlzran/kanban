package workspace

type DueRecurrenceRule struct {
	ID            string `json:"id"`
	RecordVersion int64  `json:"recordVersion"`
}

func (repository *Repository) ListDueRecurrenceRules(atValue, afterID string, limit int) ([]DueRecurrenceRule, error) {
	if _, ok := parseScheduleTimestamp(&atValue); !ok || limit < 1 || limit > 500 {
		return nil, ErrInvalidTaskCard
	}
	rows, err := repository.db.Query(`WITH RECURSIVE rule_ancestors(rule_id,id,parent_id,path) AS (
		SELECT id,id,parent_id,','||id||',' FROM cards WHERE repeat_enabled=1
		UNION ALL
		SELECT chain.rule_id,parent.id,parent.parent_id,chain.path||parent.id||','
		FROM rule_ancestors chain JOIN cards parent ON parent.id=chain.parent_id
		WHERE instr(chain.path,','||parent.id||',')=0
	), blocked_rules AS (
		SELECT DISTINCT chain.rule_id FROM rule_ancestors chain JOIN cards ancestor ON ancestor.id=chain.id
		WHERE chain.id<>chain.rule_id AND (ancestor.status='done' OR ancestor.deleted_at IS NOT NULL
			OR ancestor.lifecycle_status<>'normal' OR ancestor.note_archived_at IS NOT NULL)
	)
		SELECT rule.id,rule.record_version FROM cards rule
		JOIN boards board ON board.id=rule.board_id LEFT JOIN projects project ON project.id=board.project_id
		WHERE rule.repeat_enabled=1 AND rule.repeat_paused=0 AND rule.status='in_progress'
		AND rule.deleted_at IS NULL AND rule.lifecycle_status='normal' AND rule.note_archived_at IS NULL
		AND board.status='active' AND board.deleted_at IS NULL
		AND (board.project_id='' OR (project.id IS NOT NULL AND project.deleted_at IS NULL AND project.archived_at IS NULL))
		AND NOT EXISTS (SELECT 1 FROM blocked_rules blocked WHERE blocked.rule_id=rule.id)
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
