package workspace

import (
	"errors"
	"fmt"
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
	KanbanCount     int64    `json:"boardCount"`
	KanbanNames     []string `json:"boardNames"`
	TotalCardCount  int64    `json:"totalCardCount"`
	UniqueCardCount int64    `json:"uniqueCardCount"`
}

func (repository *Repository) ListChildCards(parentID string, cursor *CardCursor, limit int, query *CardPageQuery) (CardPage, error) {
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
	qualification, parameters, err := cardQualification(query, "c", "b")
	if err != nil {
		return CardPage{}, err
	}
	predicate := fmt.Sprintf(activeCardPredicate, "c", "c", "c", "c")
	base := ` FROM cards c JOIN boards b ON b.id=c.board_id WHERE c.parent_id=? AND ` + predicate + qualification
	args := []any{parentID}
	args = append(args, parameters...)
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
	if err = rows.Close(); err != nil {
		return CardPage{}, err
	}
	var total int64
	if err = repository.db.QueryRow(`SELECT COUNT(*)`+base, append([]any{parentID}, parameters...)...).Scan(&total); err != nil {
		return CardPage{}, err
	}
	page := CardPage{KanbanID: kanbanID, Cards: []Card{}, RootCount: total}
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
	if cardID == "" {
		return HierarchySummary{}, ErrInvalidScopedRead
	}
	var exists int
	if err := repository.db.QueryRow(`SELECT 1 FROM cards WHERE id=?`, cardID).Scan(&exists); err != nil {
		return HierarchySummary{}, ErrInvalidScopedRead
	}
	var result HierarchySummary
	err := repository.db.QueryRow(`WITH RECURSIVE descendants(id,parent_id,status,path) AS (
		SELECT id,parent_id,status,','||id||',' FROM cards WHERE parent_id=? AND deleted_at IS NULL AND lifecycle_status='normal' AND status<>'deleted' AND note_archived_at IS NULL
		UNION ALL SELECT c.id,c.parent_id,c.status,d.path||c.id||',' FROM cards c JOIN descendants d ON c.parent_id=d.id
		WHERE c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.status<>'deleted' AND c.note_archived_at IS NULL AND instr(d.path,','||c.id||',')=0)
		SELECT COUNT(*),COALESCE(SUM(status<>'done'),0),COALESCE(SUM(parent_id=?),0),COALESCE(SUM(parent_id=? AND status<>'done'),0) FROM descendants`, cardID, cardID, cardID).
		Scan(&result.DescendantCount, &result.UnfinishedDescendantCount, &result.DirectChildCount, &result.UnfinishedDirectChildCount)
	return result, err
}

func (repository *Repository) LoadHierarchyStatistics(cardIDs []string, now string) (map[string]HierarchyStatistics, error) {
	ids := uniqueNonEmpty(cardIDs, 500)
	if len(ids) == 0 {
		return map[string]HierarchyStatistics{}, nil
	}
	if !validTimestamp(now) {
		return nil, ErrInvalidScopedRead
	}
	result := map[string]HierarchyStatistics{}
	for _, id := range ids {
		result[id] = HierarchyStatistics{}
	}
	rows, err := repository.db.Query(`WITH RECURSIVE descendants(root_id,id,parent_id,status,due_at,path) AS (
		SELECT p.id,c.id,c.parent_id,c.status,c.due_at,','||p.id||','||c.id||',' FROM cards p JOIN cards c ON c.parent_id=p.id
		WHERE p.id IN (`+sqlPlaceholders(len(ids))+`) AND c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.status<>'deleted' AND c.note_archived_at IS NULL
		UNION ALL SELECT d.root_id,c.id,c.parent_id,c.status,c.due_at,d.path||c.id||',' FROM descendants d JOIN cards c ON c.parent_id=d.id
		WHERE c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.status<>'deleted' AND c.note_archived_at IS NULL AND instr(d.path,','||c.id||',')=0)
		SELECT root_id,COALESCE(SUM(parent_id=root_id),0),COUNT(*),COALESCE(SUM(status='done'),0),
		COALESCE(SUM(status NOT IN ('done','abandoned','deleted') AND due_at IS NOT NULL AND due_at<?),0) FROM descendants GROUP BY root_id`, append(stringsToAny(ids), now)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var value HierarchyStatistics
		if err = rows.Scan(&id, &value.DirectChildCount, &value.DescendantCount, &value.CompletedDescendantCount, &value.OverdueDescendantCount); err != nil {
			return nil, err
		}
		result[id] = value
	}
	return result, rows.Err()
}

func (repository *Repository) LoadKanbanStatistics(kanbanIDs []string) (map[string]KanbanStatistics, error) {
	ids := uniqueNonEmpty(kanbanIDs, 500)
	if len(ids) == 0 {
		return map[string]KanbanStatistics{}, nil
	}
	rows, err := repository.db.Query(`SELECT b.id,COALESCE(m.active_card_count,0),COALESCE(SUM(CASE WHEN c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.status<>'deleted' AND c.note_archived_at IS NULL AND (c.card_type='note' OR c.kind='note') THEN 1 ELSE 0 END),0),COALESCE(SUM(CASE WHEN c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.status<>'deleted' AND c.note_archived_at IS NULL THEN c.focus_minutes ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.status<>'deleted' AND c.note_archived_at IS NULL THEN CASE WHEN c.pomodoro_count>0 THEN c.pomodoro_count ELSE c.focus_minutes/50.0 END ELSE 0 END),0)
		FROM boards b LEFT JOIN board_card_metrics m ON m.board_id=b.id LEFT JOIN cards c ON c.board_id=b.id WHERE b.id IN (`+sqlPlaceholders(len(ids))+`) GROUP BY b.id`, stringsToAny(ids)...)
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
	err := repository.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM cards c JOIN boards b ON b.id=c.board_id JOIN projects p ON p.id=b.project_id
		WHERE b.project_id=? AND b.status='active' AND p.archived_at IS NULL AND p.deleted_at IS NULL AND c.deleted_at IS NULL
		AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL AND c.status<>'deleted' AND (c.card_type='note' OR c.kind='note'))`, projectID).Scan(&value)
	return value, err
}

func (repository *Repository) LoadWorkspaceSummary() (WorkspaceSummary, error) {
	var value WorkspaceSummary
	err := repository.db.QueryRow(`SELECT (SELECT COUNT(*) FROM projects WHERE archived_at IS NULL AND deleted_at IS NULL),
		(SELECT COUNT(*) FROM boards b JOIN projects p ON p.id=b.project_id WHERE b.status='active' AND p.archived_at IS NULL AND p.deleted_at IS NULL AND b.id<>'__yishankanban_inbox__' AND b.id NOT GLOB '__yishankanban_project_inbox__:*'),
		(SELECT COUNT(*) FROM cards c JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id WHERE c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL AND c.status<>'deleted' AND b.status='active' AND (b.project_id='' OR (p.archived_at IS NULL AND p.deleted_at IS NULL)))`).Scan(&value.ProjectCount, &value.KanbanCount, &value.CardCount)
	return value, err
}

func (repository *Repository) CountProjectQuotaCards(projectID string) (int64, error) {
	if projectID == "" {
		return 0, ErrInvalidScopedRead
	}
	var count int64
	err := repository.db.QueryRow(`SELECT COUNT(*) FROM cards c JOIN boards b ON b.id=c.board_id
		JOIN projects p ON p.id=b.project_id WHERE b.project_id=? AND b.status<>'deleted'
		AND p.deleted_at IS NULL AND c.deleted_at IS NULL AND c.lifecycle_status<>'deleted'
		AND c.status<>'deleted' AND c.repeat_instance=0`, projectID).Scan(&count)
	return count, err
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
	case "project":
		err = repository.db.QueryRow(`SELECT COUNT(DISTINCT b.id),COUNT(c.id),COUNT(DISTINCT `+unique+`) FROM boards b LEFT JOIN cards c ON c.board_id=b.id WHERE b.project_id=?`, id).Scan(&result.KanbanCount, &result.TotalCardCount, &result.UniqueCardCount)
		if err == nil {
			rows, err = repository.db.Query(`SELECT title FROM boards WHERE project_id=? ORDER BY sort,id LIMIT 12`, id)
		}
	case "board":
		err = repository.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM boards WHERE id=?),COUNT(c.id),COUNT(DISTINCT `+unique+`) FROM cards c WHERE c.board_id=?`, id, id).Scan(&result.KanbanCount, &result.TotalCardCount, &result.UniqueCardCount)
		if err == nil {
			rows, err = repository.db.Query(`SELECT title FROM boards WHERE id=? LIMIT 1`, id)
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
