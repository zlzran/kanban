package workspace

type DueRecurrenceRule struct {
	ID            string `json:"id"`
	RecordVersion int64  `json:"recordVersion"`
}

func (repository *Repository) ListDueRecurrenceRules(atValue, afterID string, limit int) ([]DueRecurrenceRule, error) {
	at, ok := parseScheduleTimestamp(&atValue)
	if !ok || limit < 1 || limit > 500 {
		return nil, ErrInvalidTaskCard
	}
	// A workspace without a local index must verify each rule once.
	var indexed bool
	if err := repository.db.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='local_rule_progress')").Scan(&indexed); err != nil {
		return nil, err
	}
	filter := ""
	args := []any{afterID}
	if indexed {
		filter = ` AND NOT EXISTS (SELECT 1 FROM local_rule_progress cp WHERE cp.rule=rule.id AND cp.version=rule.record_version AND cp.zone=? AND cp.wake>? AND (cp.through IS NULL OR cp.through<=?))`
		args = append(args, recurrenceZone(at), instant(at), instant(at))
	}
	args = append(args, limit)
	// Generated instances can never be a rule or its ancestor.
	table := "cards"
	var split bool
	if err := repository.db.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='workspace_items' AND type='table')").Scan(&split); err != nil {
		return nil, err
	}
	if split {
		table = "workspace_items"
	}
	rows, err := repository.db.Query(`WITH RECURSIVE candidates AS MATERIALIZED (
 SELECT id,record_version,board_id,parent_id,repeat_start,repeat_auto_abandon_enabled,repeat_unit
 FROM `+table+` WHERE repeat_enabled=1 AND repeat_paused=0 AND status='in_progress'
 AND deleted_at IS NULL AND lifecycle_status='normal' AND note_archived_at IS NULL
 ), rule_ancestors(rule_id,id,parent_id,path,blocked) AS (
		SELECT id,id,parent_id,','||id||',',0 FROM candidates
		UNION ALL
		SELECT chain.rule_id,parent.id,parent.parent_id,chain.path||parent.id||',',
        parent.status='done' OR parent.deleted_at IS NOT NULL OR parent.lifecycle_status<>'normal' OR parent.note_archived_at IS NOT NULL
		FROM rule_ancestors chain JOIN `+table+` parent ON parent.id=chain.parent_id
		WHERE NOT chain.blocked AND instr(chain.path,','||parent.id||',')=0
	), blocked_rules AS (
		SELECT DISTINCT rule_id FROM rule_ancestors WHERE blocked
	)
		SELECT rule.id,rule.record_version FROM candidates rule
		JOIN boards board ON board.id=rule.board_id LEFT JOIN projects project ON project.id=board.project_id
		WHERE board.status='active' AND board.deleted_at IS NULL
		AND (board.project_id='' OR (project.id IS NOT NULL AND project.deleted_at IS NULL AND project.archived_at IS NULL))
		AND NOT EXISTS (SELECT 1 FROM blocked_rules blocked WHERE blocked.rule_id=rule.id)
		AND rule.id>?
 `+filter+` ORDER BY rule.id LIMIT ?`, args...)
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
