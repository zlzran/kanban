package workspace

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"runtime/trace"
	"strings"
	"time"

	"github.com/google/uuid"
)

var ErrInvalidTaskCard = errors.New("invalid ordinary task card")

type CardBatchMutationResult struct {
	HasMore bool          `json:"hasMore,omitempty"`
	Cards   []Card        `json:"cards"`
	Events  []ChangeEvent `json:"events"`
}

type CardMutationResult struct {
	SourceNoteRevision *int64       `json:"sourceNoteRevision,omitempty"`
	Status             string       `json:"status"`
	Card               Card         `json:"card"`
	Event              *ChangeEvent `json:"event"`
}

type CardPosition struct {
	ID       string  `json:"id"`
	BoardID  string  `json:"boardId"`
	ParentID *string `json:"parentId"`
	Sort     float64 `json:"sort"`
}

type CardPositionMutationResult struct {
	Status string        `json:"status"`
	Events []ChangeEvent `json:"events"`
}

type CardLifecycleMutationResult struct {
	Status string        `json:"status"`
	Events []ChangeEvent `json:"events"`
}

func (repository *Repository) PermanentlyDeleteTaskCard(commandID, id string, expectedVersion int64) (CardLifecycleMutationResult, error) {
	if !repository.writable {
		return CardLifecycleMutationResult{}, ErrReadOnly
	}
	if !validCommandID(commandID) || id == "" || expectedVersion < 1 {
		return CardLifecycleMutationResult{}, ErrInvalidTaskCard
	}
	tx, err := repository.db.BeginTx(context.Background(), nil)
	if err != nil {
		return CardLifecycleMutationResult{}, err
	}
	defer tx.Rollback()
	var stored string
	if err = tx.QueryRow(`SELECT response_json FROM kernel_commands WHERE command_id=?`, commandID).Scan(&stored); err == nil {
		var result CardLifecycleMutationResult
		if json.Unmarshal([]byte(stored), &result) != nil {
			return CardLifecycleMutationResult{}, ErrConflict
		}
		return result, nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		return CardLifecycleMutationResult{}, err
	}
	response, err := purgeCardTx(tx, commandID, id, expectedVersion)
	if err != nil {
		return CardLifecycleMutationResult{}, err
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	encoded, _ := json.Marshal(response)
	if _, err = tx.Exec(`INSERT INTO kernel_commands(command_id,response_json,created_at) VALUES(?,?,?)`, commandID, string(encoded), now); err != nil {
		return CardLifecycleMutationResult{}, err
	}
	if err = tx.Commit(); err != nil {
		return CardLifecycleMutationResult{}, err
	}
	return response, nil
}

func purgeCardTx(tx *sql.Tx, commandID, id string, expectedVersion int64) (CardLifecycleMutationResult, error) {
	root, err := readTaskCardTx(tx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return CardLifecycleMutationResult{}, ErrNotFound
	}
	if err != nil {
		return CardLifecycleMutationResult{}, err
	}
	if root.RecordVersion != expectedVersion || !isLifecycleManagedCard(root) ||
		(root.Status != "deleted" && root.LifecycleStatus != "deleted" && root.LifecycleStatus != "archived" && root.NoteArchivedAt == nil) {
		return CardLifecycleMutationResult{}, ErrInvalidTaskCard
	}
	rows, err := tx.Query(`WITH RECURSIVE branch(id,path,depth) AS (
		SELECT id,','||id||',',0 FROM cards WHERE id=?
		UNION ALL
		SELECT child.id,branch.path||child.id||',',branch.depth+1 FROM cards child JOIN branch
		ON child.parent_id=branch.id OR child.generated_by_rule_id=branch.id
		WHERE branch.depth<1000 AND instr(branch.path,','||child.id||',')=0
	) SELECT id FROM branch ORDER BY depth DESC,id`, id)
	if err != nil {
		return CardLifecycleMutationResult{}, err
	}
	ids := []string{}
	for rows.Next() {
		var cardID string
		if err := rows.Scan(&cardID); err != nil {
			rows.Close()
			return CardLifecycleMutationResult{}, err
		}
		ids = append(ids, cardID)
	}
	if err := rows.Close(); err != nil {
		return CardLifecycleMutationResult{}, err
	}
	cards := make([]Card, 0, len(ids))
	for _, cardID := range ids {
		card, readErr := readTaskCardTx(tx, cardID)
		if readErr != nil || !isLifecycleManagedCard(card) {
			return CardLifecycleMutationResult{}, ErrInvalidTaskCard
		}
		cards = append(cards, card)
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	response := CardLifecycleMutationResult{Status: "applied", Events: []ChangeEvent{}}
	for _, card := range cards {
		card.RecordVersion++
		if err := enqueueCardSync(tx, "delete", map[string]any{"permanentlyDeleted": true, "deletedAt": now}, card); err != nil {
			return CardLifecycleMutationResult{}, err
		}
		event, eventErr := insertCardEvent(tx, commandID, card, "deleted", []string{"*"}, now)
		if eventErr != nil {
			return CardLifecycleMutationResult{}, eventErr
		}
		response.Events = append(response.Events, *event)
		if _, err := tx.Exec(`DELETE FROM cards WHERE id=?`, card.ID); err != nil {
			return CardLifecycleMutationResult{}, err
		}
	}
	return response, nil
}

func (repository *Repository) RestoreTaskCard(commandID, id string, expectedVersion int64) (CardLifecycleMutationResult, error) {
	if !repository.writable {
		return CardLifecycleMutationResult{}, ErrReadOnly
	}
	if !validCommandID(commandID) || id == "" || expectedVersion < 1 {
		return CardLifecycleMutationResult{}, ErrInvalidTaskCard
	}
	tx, err := repository.db.BeginTx(context.Background(), nil)
	if err != nil {
		return CardLifecycleMutationResult{}, err
	}
	defer tx.Rollback()
	var stored string
	if err = tx.QueryRow(`SELECT response_json FROM kernel_commands WHERE command_id=?`, commandID).Scan(&stored); err == nil {
		var result CardLifecycleMutationResult
		if json.Unmarshal([]byte(stored), &result) != nil {
			return CardLifecycleMutationResult{}, ErrConflict
		}
		return result, nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		return CardLifecycleMutationResult{}, err
	}
	root, err := readTaskCardTx(tx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return CardLifecycleMutationResult{}, ErrNotFound
	}
	if err != nil {
		return CardLifecycleMutationResult{}, err
	}
	if !isLifecycleManagedCard(root) || root.RecordVersion != expectedVersion || (root.Status != "deleted" && root.LifecycleStatus != "deleted" && root.LifecycleStatus != "archived" && root.NoteArchivedAt == nil) {
		return CardLifecycleMutationResult{}, ErrInvalidTaskCard
	}
	rows, err := tx.Query(`WITH RECURSIVE branch(id,path) AS (SELECT id,','||id||',' FROM cards WHERE id=? UNION ALL SELECT child.id,branch.path||child.id||',' FROM cards child JOIN branch ON child.parent_id=branch.id OR child.generated_by_rule_id=branch.id WHERE instr(branch.path,','||child.id||',')=0) SELECT id FROM branch`, id)
	if err != nil {
		return CardLifecycleMutationResult{}, err
	}
	ids := []string{}
	for rows.Next() {
		var value string
		if err := rows.Scan(&value); err != nil {
			rows.Close()
			return CardLifecycleMutationResult{}, err
		}
		ids = append(ids, value)
	}
	if err := rows.Close(); err != nil {
		return CardLifecycleMutationResult{}, err
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	response := CardLifecycleMutationResult{Status: "applied", Events: []ChangeEvent{}}
	for _, cardID := range ids {
		card, readErr := readTaskCardTx(tx, cardID)
		if readErr != nil {
			return CardLifecycleMutationResult{}, readErr
		}
		sameDeletion := root.Status == "deleted" && card.Status == "deleted" && (cardID == id || root.StatusChangedAt != nil && sameNullableString(card.StatusChangedAt, root.StatusChangedAt))
		if cardID != id && !sameDeletion {
			continue
		}
		status, execution := card.Status, card.ExecutionStatus
		if sameDeletion {
			status = "in_progress"
			if card.StatusBeforeDelete != nil {
				status = *card.StatusBeforeDelete
			}
			execution = status
			if status == "abandoned" {
				execution = "paused"
			}
		}
		changed, updateErr := updateOneItem(tx, `UPDATE cards SET status=?,execution_status=?,lifecycle_status='normal',note_archived_at=NULL,deleted_at=NULL,status_before_delete=?,status_changed_at=?,updated_at=?,record_version=record_version+1 WHERE id=? AND record_version=?`, status, execution, func() any {
			if sameDeletion {
				return nil
			}
			return nullableValue(card.StatusBeforeDelete)
		}(), func() any {
			if sameDeletion {
				return nil
			}
			return nullableValue(card.StatusChangedAt)
		}(), now, cardID, card.RecordVersion)
		if updateErr != nil {
			return CardLifecycleMutationResult{}, updateErr
		}
		if !changed {
			return CardLifecycleMutationResult{}, ErrConflict
		}
		card.Status = status
		card.ExecutionStatus = execution
		card.LifecycleStatus = "normal"
		card.NoteArchivedAt = nil
		if sameDeletion {
			card.StatusBeforeDelete = nil
			card.StatusChangedAt = nil
		}
		card.UpdatedAt = now
		card.RecordVersion++
		payload := map[string]any{"status": status, "executionStatus": execution, "lifecycleStatus": "normal", "noteArchivedAt": nil, "deletedAt": nil, "updatedAt": now}
		fields := []string{"lifecycleStatus", "noteArchivedAt", "deletedAt"}
		if sameDeletion {
			payload["statusBeforeDelete"] = nil
			payload["statusChangedAt"] = nil
			fields = append(fields, "status", "executionStatus", "statusBeforeDelete", "statusChangedAt")
		}
		if err := enqueueCardSync(tx, "patch", payload, card); err != nil {
			return CardLifecycleMutationResult{}, err
		}
		event, eventErr := insertCardEvent(tx, commandID, card, "updated", fields, now)
		if eventErr != nil {
			return CardLifecycleMutationResult{}, eventErr
		}
		response.Events = append(response.Events, *event)
	}
	encoded, _ := json.Marshal(response)
	if _, err = tx.Exec(`INSERT INTO kernel_commands(command_id,response_json,created_at) VALUES(?,?,?)`, commandID, string(encoded), now); err != nil {
		return CardLifecycleMutationResult{}, err
	}
	if err = tx.Commit(); err != nil {
		return CardLifecycleMutationResult{}, err
	}
	return response, nil
}

// ReorderTaskCards handles ordering, reparenting, and recursive kanban ownership changes.
func (repository *Repository) ReorderTaskCards(commandID string, positions []CardPosition) (CardPositionMutationResult, error) {
	if !repository.writable {
		return CardPositionMutationResult{}, ErrReadOnly
	}
	if !validCommandID(commandID) || len(positions) < 1 || len(positions) > 100000 {
		return CardPositionMutationResult{}, ErrInvalidTaskCard
	}
	tx, err := repository.db.BeginTx(context.Background(), nil)
	if err != nil {
		return CardPositionMutationResult{}, err
	}
	defer tx.Rollback()
	var stored string
	if err = tx.QueryRow(`SELECT response_json FROM kernel_commands WHERE command_id=?`, commandID).Scan(&stored); err == nil {
		var result CardPositionMutationResult
		if json.Unmarshal([]byte(stored), &result) != nil {
			return CardPositionMutationResult{}, ErrConflict
		}
		return result, nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		return CardPositionMutationResult{}, err
	}
	response, err := reorderTaskCardsTx(tx, commandID, positions)
	if err != nil {
		return CardPositionMutationResult{}, err
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	encoded, _ := json.Marshal(response)
	if _, err = tx.Exec(`INSERT INTO kernel_commands(command_id,response_json,created_at) VALUES(?,?,?)`, commandID, string(encoded), now); err != nil {
		return CardPositionMutationResult{}, err
	}
	if err = tx.Commit(); err != nil {
		return CardPositionMutationResult{}, err
	}
	return response, nil
}

func reorderTaskCardsTx(tx *sql.Tx, commandID string, positions []CardPosition) (CardPositionMutationResult, error) {
	unique := make([]CardPosition, 0, len(positions))
	indexes := map[string]int{}
	for _, position := range positions {
		if position.ID == "" || position.BoardID == "" || math.IsNaN(position.Sort) || math.IsInf(position.Sort, 0) {
			return CardPositionMutationResult{}, ErrInvalidTaskCard
		}
		if index, exists := indexes[position.ID]; exists {
			unique[index] = position
		} else {
			indexes[position.ID] = len(unique)
			unique = append(unique, position)
		}
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	response := CardPositionMutationResult{Status: "applied", Events: []ChangeEvent{}}
	// Positions and events need metadata only. Counting children here would
	// project every compact instance before the move.
	cards := map[string]Card{}
	for _, position := range unique {
		card, readErr := readCardFieldsTx(tx, position.ID)
		if readErr != nil || !isMovableHierarchyCard(card) {
			return CardPositionMutationResult{}, ErrInvalidTaskCard
		}
		cards[position.ID] = card
	}
	// Only V2 derives generated positions from the rule on every replica.
	var derived bool
	if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM metadata WHERE key='sync_protocol' AND value IN ('2','2.1','2-stage'))
 AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='workspace_items')`).Scan(&derived); err != nil {
		return CardPositionMutationResult{}, err
	}
	rules := map[string]string{}
	implicitMoves, err := validateTaskPositions(tx, unique, cards, derived)
	if err != nil {
		return CardPositionMutationResult{}, err
	}
	for _, position := range unique {
		card := cards[position.ID]
		boardChanged := card.BoardID != position.BoardID
		parentChanged := !sameNullableString(card.ParentID, position.ParentID)
		sortChanged := card.Sort != position.Sort
		if !boardChanged && !parentChanged && !sortChanged {
			continue
		}
		changed, updateErr := updateOneItem(tx, `UPDATE cards SET board_id=?,parent_id=?,sort=?,updated_at=?,record_version=record_version+1 WHERE id=? AND record_version=?`, position.BoardID, nullableValue(position.ParentID), position.Sort, now, card.ID, card.RecordVersion)
		if updateErr != nil {
			return CardPositionMutationResult{}, updateErr
		}
		if !changed {
			return CardPositionMutationResult{}, ErrConflict
		}
		if boardChanged && card.CardType == "recurrence_rule" {
			rules[card.ID] = position.BoardID
			if err := moveRuleRuns(tx, card.ID, position.BoardID); err != nil {
				return CardPositionMutationResult{}, err
			}
		}
		card.Sort = position.Sort
		card.BoardID = position.BoardID
		card.ParentID = position.ParentID
		card.UpdatedAt = now
		card.RecordVersion++
		patch := map[string]any{"updatedAt": now}
		fields := []string{}
		if boardChanged {
			patch["boardId"] = position.BoardID
			fields = append(fields, "boardId")
		}
		if parentChanged {
			patch["parentId"] = nullableValue(position.ParentID)
			fields = append(fields, "parentId")
		}
		if sortChanged {
			patch["sort"] = position.Sort
			fields = append(fields, "sort")
		}
		if err := enqueueCardSync(tx, "patch", patch, card); err != nil {
			return CardPositionMutationResult{}, err
		}
		event, eventErr := insertCardEvent(tx, commandID, card, "updated", fields, now)
		if eventErr != nil {
			return CardPositionMutationResult{}, eventErr
		}
		response.Events = append(response.Events, *event)
	}
	for id, boardID := range implicitMoves {
		card, readErr := readCardFieldsTx(tx, id)
		if readErr != nil {
			return CardPositionMutationResult{}, readErr
		}
		if card.BoardID == boardID {
			continue
		}
		// Generated parents participate in validation so their own children
		// move too. The rule already owns the parent's position and version.
		if derived && card.RepeatInstance && card.GeneratedByRuleID != nil && sameNullableString(card.ParentID, card.GeneratedByRuleID) {
			continue
		}
		changed, updateErr := updateOneItem(tx, `UPDATE cards SET board_id=?,updated_at=?,record_version=record_version+1 WHERE id=? AND record_version=?`, boardID, now, id, card.RecordVersion)
		if updateErr != nil {
			return CardPositionMutationResult{}, updateErr
		}
		if !changed {
			return CardPositionMutationResult{}, ErrConflict
		}
		if card.CardType == "recurrence_rule" {
			rules[card.ID] = boardID
			if err := moveRuleRuns(tx, card.ID, boardID); err != nil {
				return CardPositionMutationResult{}, err
			}
		}
		card.BoardID = boardID
		card.UpdatedAt = now
		card.RecordVersion++
		if err := enqueueCardSync(tx, "patch", map[string]any{"boardId": boardID, "updatedAt": now}, card); err != nil {
			return CardPositionMutationResult{}, err
		}
		event, eventErr := insertCardEvent(tx, commandID, card, "updated", []string{"boardId"}, now)
		if eventErr != nil {
			return CardPositionMutationResult{}, eventErr
		}
		response.Events = append(response.Events, *event)
	}
	if derived {
		for rule, dest := range rules {
			if err := moveEditedInstances(tx, rule, dest); err != nil {
				return CardPositionMutationResult{}, err
			}
		}
	}
	return response, nil
}

type hierarchyNode struct {
	parentID                *string
	boardID, kind, cardType string
	repeatEnabled           bool
}

func validateTaskPositions(tx *sql.Tx, positions []CardPosition, currentCards map[string]Card, derived bool) (map[string]string, error) {
	boardIDs := []string{}
	seenBoards := map[string]bool{}
	for _, position := range positions {
		if !seenBoards[position.BoardID] {
			seenBoards[position.BoardID] = true
			boardIDs = append(boardIDs, position.BoardID)
		}
		if current := currentCards[position.ID]; !seenBoards[current.BoardID] {
			seenBoards[current.BoardID] = true
			boardIDs = append(boardIDs, current.BoardID)
		}
	}
	for _, boardID := range boardIDs {
		var exists int
		if err := tx.QueryRow(`SELECT 1 FROM boards WHERE id=?`, boardID).Scan(&exists); err != nil {
			return nil, ErrInvalidTaskCard
		}
	}
	placeholders := strings.TrimSuffix(strings.Repeat("?,", len(boardIDs)), ",")
	items, err := itemMetadataTable(tx)
	if err != nil {
		return nil, err
	}
	// Keep branches (including legacy generated parents) in depth and cycle checks.
	filter := ""
	args := stringsToAny(boardIDs)
	if derived {
		filter = ` AND NOT (w.repeat_instance=1 AND w.parent_id IS w.generated_by_rule_id AND w.parent_id IS NOT NULL
 AND EXISTS(SELECT 1 FROM workspace_items owner WHERE owner.id=w.parent_id AND owner.card_type='recurrence_rule')
 AND NOT EXISTS(SELECT 1 FROM workspace_items child WHERE child.parent_id=w.id)`
		// A leaf explicitly chosen as a new parent still needs validation.
		var parents []string
		for _, pos := range positions {
			if pos.ParentID != nil {
				parents = append(parents, *pos.ParentID)
			}
		}
		if len(parents) > 0 {
			ids, err := json.Marshal(parents)
			if err != nil {
				return nil, err
			}
			filter += " AND w.id NOT IN (SELECT value FROM json_each(?))"
			args = append(args, string(ids))
		}
		filter += ")"
	}
	const fields = "SELECT id,parent_id,board_id,kind,card_type,repeat_enabled FROM "
	query := fields + items + " w WHERE board_id IN (" + placeholders + ")" + filter
	if derived {
		var indexed bool
		if err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='ys_branch')").Scan(&indexed); err != nil {
			return nil, err
		}
		if indexed {
			scope := " FROM workspace_items INDEXED BY ys_branch WHERE " + branchItem + " AND board_id IN (" + placeholders + ")"
			targets := "SELECT parent_id" + scope
			params := stringsToAny(boardIDs)
			joined := append(stringsToAny(boardIDs), params...)
			if len(args) > len(params) {
				targets += " UNION ALL SELECT value FROM json_each(?)"
				joined = append(joined, args[len(params)])
			}
			args = append(joined, params...)
			// The second arm must seek parent IDs. A board index would visit
			// every edited leaf even when no generated parent is referenced.
			query = fields + "workspace_items INDEXED BY ys_branch WHERE " + branchItem + " AND board_id IN (" + placeholders + ") UNION ALL " + fields + items + " WHERE id IN (" + targets + ") AND NOT " + branchItem + " AND +board_id IN (" + placeholders + ")"
		}
	}
	rows, err := tx.Query(query, args...)
	if err != nil {
		return nil, err
	}
	nodes := map[string]hierarchyNode{}
	for rows.Next() {
		var id string
		var parent sql.NullString
		var node hierarchyNode
		var repeat int64
		if err := rows.Scan(&id, &parent, &node.boardID, &node.kind, &node.cardType, &repeat); err != nil {
			rows.Close()
			return nil, err
		}
		node.parentID = nullableString(parent)
		node.repeatEnabled = repeat != 0
		nodes[id] = node
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	originalChildren := map[string][]string{}
	for id, node := range nodes {
		if node.parentID != nil {
			originalChildren[*node.parentID] = append(originalChildren[*node.parentID], id)
		}
	}
	affected := map[string]bool{}
	explicit := map[string]CardPosition{}
	for _, position := range positions {
		node, ok := nodes[position.ID]
		if !ok {
			return nil, ErrInvalidTaskCard
		}
		explicit[position.ID] = position
		node.boardID = position.BoardID
		node.parentID = position.ParentID
		nodes[position.ID] = node
		affected[position.ID] = true
	}
	implicit := map[string]string{}
	for _, position := range positions {
		current := currentCards[position.ID]
		if current.BoardID == position.BoardID {
			continue
		}
		queue := append([]string{}, originalChildren[position.ID]...)
		visited := map[string]bool{position.ID: true}
		for len(queue) > 0 {
			id := queue[0]
			queue = queue[1:]
			if visited[id] {
				continue
			}
			visited[id] = true
			node := nodes[id]
			if target, ok := explicit[id]; ok && target.BoardID != position.BoardID {
				return nil, ErrInvalidTaskCard
			}
			if _, ok := explicit[id]; !ok && node.boardID != position.BoardID {
				node.boardID = position.BoardID
				nodes[id] = node
				implicit[id] = position.BoardID
			}
			affected[id] = true
			queue = append(queue, originalChildren[id]...)
		}
	}
	for _, position := range positions {
		if position.ParentID == nil {
			continue
		}
		parent, ok := nodes[*position.ParentID]
		child := nodes[position.ID]
		validParent := parent.cardType == "directory" ||
			(parent.cardType == "note" && child.cardType == "note") ||
			(parent.cardType == "task" && child.cardType == "task" && !parent.repeatEnabled)
		if !ok || parent.boardID != position.BoardID || !validParent {
			return nil, ErrInvalidTaskCard
		}
	}
	children := map[string][]string{}
	for id, node := range nodes {
		if node.parentID != nil {
			children[*node.parentID] = append(children[*node.parentID], id)
		}
	}
	queue := make([]string, 0, len(affected))
	for id := range affected {
		queue = append(queue, id)
	}
	for len(queue) > 0 {
		id := queue[0]
		queue = queue[1:]
		for _, child := range children[id] {
			if !affected[child] {
				affected[child] = true
				queue = append(queue, child)
			}
		}
	}
	for id := range affected {
		seen := map[string]bool{}
		current := id
		depth := 0
		for current != "" {
			if seen[current] {
				return nil, ErrInvalidTaskCard
			}
			seen[current] = true
			depth++
			if depth > 20 {
				return nil, ErrInvalidTaskCard
			}
			node, ok := nodes[current]
			if !ok || node.parentID == nil {
				break
			}
			current = *node.parentID
		}
		if depth == 20 && nodes[id].cardType == "recurrence_rule" {
			if derived {
				var physical bool
				if e := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM workspace_items WHERE parent_id=?)", id).Scan(&physical); e != nil {
					return nil, e
				}
				if physical {
					return nil, ErrInvalidTaskCard
				}
			}
			enabled, e := hasSlots(tx)
			if e != nil {
				return nil, e
			}
			if enabled {
				var children bool
				if e = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM ys_runs b JOIN ys_slots s ON s.id BETWEEN b.lo AND b.hi AND s.batch=b.seq WHERE b.rule=?)", id).Scan(&children); e != nil {
					return nil, e
				}
				if children {
					return nil, ErrInvalidTaskCard
				}
			}
		}
	}
	return implicit, nil
}

func sameNullableString(left, right *string) bool {
	if left == nil || right == nil {
		return left == nil && right == nil
	}
	return *left == *right
}

func (repository *Repository) PatchTaskCard(commandID, id string, expectedVersion int64, patch map[string]any) (CardMutationResult, error) {
	if !repository.writable {
		return CardMutationResult{}, ErrReadOnly
	}
	if !validCommandID(commandID) || id == "" || expectedVersion < 1 {
		return CardMutationResult{}, ErrInvalidTaskCard
	}
	patch = normalizedTaskDirectoryPatch(patch)
	if !validTaskStatusPatch(patch) || !validTaskDirectoryPatch(patch) {
		return CardMutationResult{}, ErrInvalidTaskCard
	}
	ctx, task := trace.NewTask(context.Background(), "cards.patch")
	defer task.End()
	wait := trace.StartRegion(ctx, "sqlite.begin")
	tx, err := repository.db.BeginTx(ctx, nil)
	wait.End()
	if err != nil {
		return CardMutationResult{}, err
	}
	defer tx.Rollback()
	var stored string
	if err = tx.QueryRow(`SELECT response_json FROM kernel_commands WHERE command_id=?`, commandID).Scan(&stored); err == nil {
		var result CardMutationResult
		if json.Unmarshal([]byte(stored), &result) != nil {
			return CardMutationResult{}, ErrConflict
		}
		return result, nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		return CardMutationResult{}, err
	}
	mutation := trace.StartRegion(ctx, "card.validate-write")
	response, err := patchTaskTxContext(ctx, tx, commandID, id, expectedVersion, patch)
	mutation.End()
	if err != nil {
		return CardMutationResult{}, err
	}
	mirror := trace.StartRegion(ctx, "note.mirror")
	response.SourceNoteRevision, err = mirrorBoundTask(tx, commandID, response.Card, patch)
	mirror.End()
	if err != nil {
		return CardMutationResult{}, err
	}
	encoded, err := json.Marshal(response)
	if err != nil {
		return CardMutationResult{}, err
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	if _, err = tx.Exec(`INSERT INTO kernel_commands(command_id,response_json,created_at) VALUES(?,?,?)`, commandID, string(encoded), now); err != nil {
		return CardMutationResult{}, err
	}
	commit := trace.StartRegion(ctx, "sqlite.commit")
	err = tx.Commit()
	commit.End()
	if err != nil {
		return CardMutationResult{}, err
	}
	return response, nil
}

func patchTaskTx(tx *sql.Tx, commandID, id string, expectedVersion int64, patch map[string]any) (CardMutationResult, error) {
	return patchTaskTxContext(context.Background(), tx, commandID, id, expectedVersion, patch)
}

func patchTaskTxContext(ctx context.Context, tx *sql.Tx, commandID, id string, expectedVersion int64, patch map[string]any) (CardMutationResult, error) {
	current, err := readTaskCardTx(tx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return CardMutationResult{}, ErrNotFound
	}
	if err != nil {
		return CardMutationResult{}, err
	}
	if !isPatchableTaskCard(current) && !validNoteMetadataPatch(current, patch) {
		return CardMutationResult{}, ErrInvalidTaskCard
	}
	return applyCardPatchTx(ctx, tx, commandID, current, expectedVersion, patch)
}

func applyCardPatchTx(ctx context.Context, tx *sql.Tx, commandID string, current Card, expectedVersion int64, patch map[string]any) (CardMutationResult, error) {
	id := current.ID
	var err error
	if convertingToRecurrence(current, patch) && !isConvertibleTaskDirectory(current) {
		return CardMutationResult{}, ErrInvalidTaskCard
	}
	if current.RecordVersion != expectedVersion {
		return CardMutationResult{}, ErrConflict
	}
	if convertingToRecurrence(current, patch) {
		var manualChildren int64
		if err := tx.QueryRow(`SELECT COUNT(*) FROM cards WHERE parent_id=?
			AND repeat_instance=0 AND generated_by_rule_id IS NULL
			AND status<>'deleted' AND lifecycle_status='normal' AND deleted_at IS NULL`, id).Scan(&manualChildren); err != nil {
			return CardMutationResult{}, err
		}
		if manualChildren > 0 {
			return CardMutationResult{}, ErrInvalidTaskCard
		}
	}
	changedAt := time.Now()
	if current.RepeatInstance && current.GeneratedByRuleID != nil && current.Status == "in_progress" &&
		(patch["status"] == "done" || patch["status"] == "staged" || patch["status"] == "abandoned") {
		if trigger, ok := parseScheduleTimestamp(current.TriggerAt); ok && trigger.After(changedAt) {
			if err = checkEarlyLimitTx(tx, *current.GeneratedByRuleID, changedAt); err != nil {
				return CardMutationResult{}, err
			}
		}
	}
	if current.CardType == "recurrence_rule" && current.RepeatEnabled {
		status, _ := patch["status"].(string)
		if status != current.Status && (status == "done" || status == "abandoned" || status == "in_progress") {
			copyPatch := make(map[string]any, len(patch)+3)
			for key, value := range patch {
				copyPatch[key] = value
			}
			patch = copyPatch
			patch["repeatPaused"] = status != "in_progress"
			patch["repeatPausedAt"] = changedAt.UTC().Format(time.RFC3339Nano)
			if status == "in_progress" {
				patch["repeatPausedAt"] = nil
				patch["startedAt"] = changedAt.UTC().Format(time.RFC3339Nano)
			}
		}
	}
	if !validTaskSchedulePatch(current, patch) || !validRecurrenceTimePatch(patch) {
		return CardMutationResult{}, ErrInvalidTaskCard
	}
	columns := map[string]string{"title": "title", "titleAutoGenerated": "title_auto_generated", "content": "content", "cardType": "card_type", "isDirectory": "is_directory", "status": "status", "executionStatus": "execution_status", "lifecycleStatus": "lifecycle_status", "statusBeforeDelete": "status_before_delete", "statusChangedAt": "status_changed_at", "flagged": "flagged", "dueAt": "due_at", "availableAt": "available_at", "triggerAt": "trigger_at", "startedAt": "started_at", "repeatEnabled": "repeat_enabled", "repeatPaused": "repeat_paused", "repeatPausedAt": "repeat_paused_at", "repeatInterval": "repeat_interval", "repeatUnit": "repeat_unit", "repeatStart": "repeat_start", "repeatPolicy": "repeat_policy", "repeatWeekdays": "repeat_weekdays", "repeatMonthDays": "repeat_month_days", "repeatAutoAbandonEnabled": "repeat_auto_abandon_enabled", "repeatAutoAbandonAfter": "repeat_auto_abandon_after", "repeatDueEnabled": "repeat_due_enabled", "repeatDueInterval": "repeat_due_interval", "repeatDueUnit": "repeat_due_unit", "childMode": "child_mode", "focusMinutes": "focus_minutes", "pomodoroCount": "pomodoro_count"}
	assignments, args, changed := []string{}, []any{}, []string{}
	effective := map[string]any{}
	inheriting := false
	if current.RepeatInstance && current.GeneratedByRuleID != nil {
		enabled, e := inheritedGeneration(tx)
		if e != nil {
			return CardMutationResult{}, e
		}
		if enabled {
			var ready bool
			if e = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ys_instance')").Scan(&ready); e != nil {
				return CardMutationResult{}, e
			}
			if ready {
				if e = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM ys_instance WHERE id=?1) OR EXISTS(SELECT 1 FROM ys_slots s JOIN ys_runs b ON b.seq=s.batch WHERE s.id=?1 AND b.inherits=1)", id).Scan(&inheriting); e != nil {
					return CardMutationResult{}, e
				}
			}
		}
	}
	if raw, ok := patch["reapplyOverride"]; ok {
		if !inheriting || len(patch) != 1 {
			return CardMutationResult{}, ErrInvalidTaskCard
		}
		field, value, e := decodeInstanceOverride(raw)
		if e != nil {
			return CardMutationResult{}, e
		}
		if current.InstanceOverrides != nil && containsString(*current.InstanceOverrides, field) {
			return CardMutationResult{}, ErrConflict
		}
		if field == "reminders" {
			now := changedAt.UTC().Format(time.RFC3339Nano)
			if e = writeReminderSpecs(tx, id, value.([]ReminderSpec), now); e != nil {
				return CardMutationResult{}, e
			}
			if e = rebuildOneReminderRows(tx, id, now); e != nil {
				return CardMutationResult{}, e
			}
		} else if field == "title" {
			pair := value.(map[string]any)
			effective["title"] = pair["title"]
			effective["titleAutoGenerated"] = pair["titleAutoGenerated"]
			changed = append(changed, "titleAutoGenerated")
		} else {
			effective[field] = value
		}
		changed = append(changed, field)
		patch = map[string]any{}
	}
	if key, ok := patch["restoreInheritance"]; ok {
		if expected, check := patch["expectedReminders"]; check && key == "reminders" && len(patch) == 2 {
			var stored string
			if err := tx.QueryRow("SELECT specs_json FROM card_reminder_settings WHERE card_id=?", id).Scan(&stored); err != nil {
				return CardMutationResult{}, ErrConflict
			}
			var actual []ReminderSpec
			raw, err := json.Marshal(expected)
			if err != nil || json.Unmarshal([]byte(stored), &actual) != nil || !sameInstanceReminders(raw, actual) {
				return CardMutationResult{}, ErrConflict
			}
			patch = map[string]any{"restoreInheritance": key}
		}
		field, valid := key.(string)
		if !inheriting || !valid || len(patch) != 1 || current.InstanceOverrides == nil || !containsString(*current.InstanceOverrides, field) {
			return CardMutationResult{}, ErrInvalidTaskCard
		}
		patch = map[string]any{field: nil}
		if field == "title" {
			patch["titleAutoGenerated"] = nil
		}
		if field == "reminders" {
			if err = resetInstanceReminder(tx, id); err != nil {
				return CardMutationResult{}, err
			}
			if err = captureReminderReset(tx, id); err != nil {
				return CardMutationResult{}, err
			}
			if err = rebuildOneReminderRows(tx, id, changedAt.UTC().Format(time.RFC3339Nano)); err != nil {
				return CardMutationResult{}, err
			}
			patch = map[string]any{}
			changed = append(changed, "reminders")
		}
	}
	for key, value := range patch {
		if inheriting && value == nil && (key == "title" || key == "titleAutoGenerated" || key == "content" || key == "flagged" || key == "tagIds") {
			changed = append(changed, key)
			effective[key] = nil
			continue
		}
		if key == "addTagIds" || key == "removeTagIds" {
			continue
		}
		column, ok := columns[key]
		if !ok {
			return CardMutationResult{}, ErrInvalidTaskCard
		}
		sqlValue, err := taskPatchValue(key, value)
		if err != nil {
			return CardMutationResult{}, err
		}
		if taskValueEqual(current, key, sqlValue) {
			continue
		}
		if inheriting && (key == "title" || key == "titleAutoGenerated" || key == "flagged" || key == "content") {
			changed = append(changed, key)
			effective[key] = value
			continue
		}
		assignments = append(assignments, column+" = ?")
		args = append(args, sqlValue)
		changed = append(changed, key)
		effective[key] = value
	}
	addIDs, err := stringSlicePatch(patch["addTagIds"])
	if err != nil {
		return CardMutationResult{}, err
	}
	removeIDs, err := stringSlicePatch(patch["removeTagIds"])
	if err != nil {
		return CardMutationResult{}, err
	}
	currentTags := map[string]bool{}
	rows, err := tx.Query(`SELECT tag_id FROM card_tags WHERE card_id=?`, id)
	if err != nil {
		return CardMutationResult{}, err
	}
	for rows.Next() {
		var tag string
		if scanErr := rows.Scan(&tag); scanErr != nil {
			rows.Close()
			return CardMutationResult{}, scanErr
		}
		currentTags[tag] = true
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return CardMutationResult{}, err
	}
	rows.Close()
	adds, removes := []string{}, []string{}
	for _, tag := range addIDs {
		if !currentTags[tag] {
			adds = append(adds, tag)
		}
	}
	for _, tag := range removeIDs {
		if currentTags[tag] && !containsString(adds, tag) {
			removes = append(removes, tag)
		}
	}
	// A catalog deletion need not change the card version. Reject stale edits
	// before touching a hidden association, including undo/redo.
	if len(adds)+len(removes) > 0 {
		raw, _ := json.Marshal(append(adds, removes...))
		var stale bool
		if err := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM json_each(?) j LEFT JOIN tags t ON t.id=j.value WHERE t.id IS NULL OR t.deleted_at IS NOT NULL)", string(raw)).Scan(&stale); err != nil {
			return CardMutationResult{}, err
		}
		if stale {
			return CardMutationResult{}, ErrConflict
		}
	}
	if len(changed) == 0 && len(adds) == 0 && len(removes) == 0 {
		return CardMutationResult{Status: "applied", Card: current}, nil
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	if _, contentChanged := effective["content"]; contentChanged && (current.CardType == "note" || current.Kind == "note") {
		return CardMutationResult{}, ErrInvalidTaskCard
	}
	args = append(args, now, id, expectedVersion)
	query := "UPDATE cards SET "
	if len(assignments) > 0 {
		query += strings.Join(assignments, ",") + ","
	}
	query += "updated_at=?,record_version=record_version+1 WHERE id=? AND record_version=?"
	matched, err := updateOneItem(tx, query, args...)
	if err != nil {
		return CardMutationResult{}, fmt.Errorf("patch task card: %w", err)
	}
	if !matched {
		return CardMutationResult{}, ErrConflict
	}
	if _, renamed := effective["title"]; renamed {
		if err := refreshHomeLabel(tx, "card", id); err != nil {
			return CardMutationResult{}, err
		}
	}
	if inheriting {
		if _, reset := effective["tagIds"]; reset && len(addIDs)+len(removeIDs) > 0 {
			return CardMutationResult{}, ErrInvalidTaskCard
		}
		fields, e := instancePatch(tx, id, effective, currentTags, adds, removes)
		if e != nil {
			return CardMutationResult{}, e
		}
		// Capture overrides and ordinary changes under one V2 operation.
		for k, v := range fields {
			effective[k] = v
		}
		if len(adds)+len(removes) > 0 {
			changed = append(changed, "tagIds")
		}
		adds, removes = nil, nil
	}
	for _, tag := range removes {
		if _, err := tx.Exec(`DELETE FROM card_tags WHERE card_id=? AND tag_id=?`, id, tag); err != nil {
			return CardMutationResult{}, err
		}
	}
	for _, tag := range adds {
		if _, err := tx.Exec(`INSERT OR IGNORE INTO card_tags(card_id,tag_id) SELECT ?,id FROM tags WHERE id=?`, id, tag); err != nil {
			return CardMutationResult{}, err
		}
	}
	if len(adds) > 0 || len(removes) > 0 {
		changes := map[string]bool{}
		for _, tag := range removes {
			changes[tag] = false
		}
		for _, tag := range adds {
			changes[tag] = true
		}
		effective["tagChanges"] = changes
		changed = append(changed, "tagIds")
	}
	effective["updatedAt"] = now
	updated, err := readTaskCardTx(tx, id)
	if err != nil {
		return CardMutationResult{}, err
	}
	// Advance the edited schedule inside the same versioned write and sync operation.
	if current.CardType == "recurrence_rule" && (current.RepeatPaused || current.Status == "done" || current.Status == "abandoned") &&
		updated.Status == "in_progress" && !updated.RepeatPaused && updated.RepeatEnabled {
		value, nextErr := resumedStart(updated, changedAt)
		if nextErr != nil {
			return CardMutationResult{}, nextErr
		}
		if _, err = tx.Exec("UPDATE cards SET repeat_start=? WHERE id=?", value, id); err != nil {
			return CardMutationResult{}, err
		}
		updated.RepeatStart = &value
		if _, exists := effective["repeatStart"]; !exists {
			changed = append(changed, "repeatStart")
		}
		effective["repeatStart"] = value
	}
	if len(effective) > 1 {
		if err = enqueueCardSync(tx, "patch", effective, updated); err != nil {
			return CardMutationResult{}, err
		}
	}
	if affectsReminderSchedule(effective) {
		if err = applyReminderDefaults(tx, updated, current.AvailableAt == nil && effective["availableAt"] != nil, current.DueAt == nil && effective["dueAt"] != nil, now); err != nil {
			return CardMutationResult{}, err
		}
		reminders := trace.StartRegion(ctx, "reminders.branch")
		err = rebuildReminderRows(tx, id, now)
		reminders.End()
		if err != nil {
			return CardMutationResult{}, err
		}
	}
	if err = tx.QueryRow("SELECT count(*) FROM reminders WHERE card_id=?", id).Scan(&updated.ReminderCount); err != nil {
		return CardMutationResult{}, err
	}
	event, err := insertCardEvent(tx, commandID, updated, "updated", changed, now)
	if err != nil {
		return CardMutationResult{}, err
	}
	// A conversion must expose its first children with the rule. Further
	// backfill stays on the bounded background scheduler.
	if !current.RepeatEnabled && updated.RepeatEnabled {
		if _, err = expandRuleTx(tx, commandID, updated, changedAt, 2); err != nil {
			return CardMutationResult{}, err
		}
	}
	response := CardMutationResult{Status: "applied", Card: updated, Event: event}
	return response, nil
}

func normalizedTaskDirectoryPatch(patch map[string]any) map[string]any {
	result := map[string]any{}
	for key, value := range patch {
		result[key] = value
	}
	cardType, _ := result["cardType"].(string)
	if cardType == "directory" || cardType == "recurrence_rule" {
		result["dueAt"] = nil
		result["availableAt"] = nil
		result["triggerAt"] = nil
		result["startedAt"] = nil
		result["flagged"] = false
		result["focusMinutes"] = float64(0)
		result["pomodoroCount"] = float64(0)
	}
	if cardType == "recurrence_rule" {
		result["repeatEnabled"] = true
		result["repeatPaused"] = false
		result["repeatPausedAt"] = nil
		result["isDirectory"] = true
		result["childMode"] = "serial"
	}
	return result
}

func validTaskDirectoryPatch(patch map[string]any) bool {
	cardTypeValue, hasType := patch["cardType"]
	directoryValue, hasDirectory := patch["isDirectory"]
	if !hasType && !hasDirectory {
		_, hasRepeatEnabled := patch["repeatEnabled"]
		return !hasRepeatEnabled
	}
	cardType, typeOK := cardTypeValue.(string)
	directory, directoryOK := directoryValue.(bool)
	repeatEnabled, hasRepeatEnabled := patch["repeatEnabled"].(bool)
	return hasType && hasDirectory && typeOK && directoryOK &&
		((cardType == "directory" && directory && !hasRepeatEnabled) ||
			(cardType == "task" && !directory && !hasRepeatEnabled) ||
			(cardType == "recurrence_rule" && directory && hasRepeatEnabled && repeatEnabled))
}

func convertingToRecurrence(current Card, patch map[string]any) bool {
	cardType, _ := patch["cardType"].(string)
	repeatEnabled, _ := patch["repeatEnabled"].(bool)
	return !current.RepeatEnabled && cardType == "recurrence_rule" && repeatEnabled
}

func validTaskStatusPatch(patch map[string]any) bool {
	statusValue, hasStatus := patch["status"]
	executionValue, hasExecution := patch["executionStatus"]
	lifecycleValue, hasLifecycle := patch["lifecycleStatus"]
	if !hasStatus && !hasExecution && !hasLifecycle {
		return true
	}
	status, statusOK := statusValue.(string)
	execution, executionOK := executionValue.(string)
	lifecycle, lifecycleOK := lifecycleValue.(string)
	if !hasStatus || !hasExecution || !hasLifecycle || !statusOK || !executionOK || !lifecycleOK {
		return false
	}
	if lifecycle == "deleted" {
		return status == "deleted"
	}
	if lifecycle != "normal" || status == "deleted" {
		return false
	}
	expected := map[string]string{"staged": "staged", "in_progress": "in_progress", "done": "done", "abandoned": "paused"}
	return expected[status] == execution
}

func (repository *Repository) CreateTaskCards(commandID string, cards []Card) (CardBatchMutationResult, error) {
	if len(cards) == 0 {
		return CardBatchMutationResult{}, ErrInvalidTaskCard
	}
	return repository.MutateTaskCards(commandID, TaskMutations{Creates: cards})
}

type TaskPatch struct {
	CardID          string         `json:"cardId"`
	ExpectedVersion int64          `json:"expectedVersion"`
	Patch           map[string]any `json:"patch"`
}
type TaskMutations struct {
	PrependInbox     bool             `json:"prependInbox,omitempty"`
	Positions        []CardPosition   `json:"positions,omitempty"`
	PositionVersions map[string]int64 `json:"positionVersions,omitempty"`
	Patches          []TaskPatch      `json:"patches"`
	Creates          []Card           `json:"creates"`
}

// Version checks, both mutation kinds, outbox, events and the replay receipt
// share one transaction. Compound note and hierarchy operations stay separate.
func (repository *Repository) MutateTaskCards(commandID string, batch TaskMutations) (CardBatchMutationResult, error) {
	cards := batch.Creates
	if !repository.writable {
		return CardBatchMutationResult{}, ErrReadOnly
	}
	if !validCommandID(commandID) || len(cards)+len(batch.Patches)+len(batch.Positions) < 1 || len(batch.Positions) > 500 || len(batch.Patches) > 500 || len(cards) > 500 {
		return CardBatchMutationResult{}, ErrInvalidTaskCard
	}
	for _, card := range cards {
		if (!isCreatableTaskDirectory(card) && !isCreatableNote(card) && !isCreatableRecurrenceRule(card) && !isCreatableGeneratedInstance(card)) || card.ID == "" || card.BoardID == "" {
			return CardBatchMutationResult{}, ErrInvalidTaskCard
		}
	}
	tx, err := repository.db.BeginTx(context.Background(), nil)
	if err != nil {
		return CardBatchMutationResult{}, err
	}
	defer tx.Rollback()
	var stored string
	if err = tx.QueryRow(`SELECT response_json FROM kernel_commands WHERE command_id=?`, commandID).Scan(&stored); err == nil {
		var result CardBatchMutationResult
		if json.Unmarshal([]byte(stored), &result) != nil {
			return CardBatchMutationResult{}, ErrConflict
		}
		return result, nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		return CardBatchMutationResult{}, err
	}
	seenBoards := map[string]bool{}
	for _, card := range cards {
		if seenBoards[card.BoardID] {
			continue
		}
		seenBoards[card.BoardID] = true
		if err := ensureSpecialInboxKanban(tx, card.BoardID); err != nil {
			return CardBatchMutationResult{}, err
		}
	}
	if batch.PrependInbox {
		if len(cards) != 1 || cards[0].BoardID != "__yishankanban_inbox__" || cards[0].ParentID != nil || cards[0].CardType != "task" || strings.TrimSpace(cards[0].Title) == "" {
			return CardBatchMutationResult{}, ErrInvalidTaskCard
		}
		if err = tx.QueryRow("SELECT COALESCE(MIN(sort),0)-1 FROM cards WHERE board_id=? AND deleted_at IS NULL", cards[0].BoardID).Scan(&cards[0].Sort); err != nil {
			return CardBatchMutationResult{}, err
		}
	}
	result := CardBatchMutationResult{Cards: make([]Card, 0, len(cards)), Events: make([]ChangeEvent, 0, len(cards))}
	// Check positions before applying this same command's patches. New rows
	// are created later in this transaction and have no prior version.
	createdIDs := map[string]bool{}
	for _, card := range cards {
		createdIDs[card.ID] = true
	}
	for _, pos := range batch.Positions {
		if createdIDs[pos.ID] {
			continue
		}
		expected := batch.PositionVersions[pos.ID]
		var current int64
		var bound bool
		if err := tx.QueryRow("SELECT record_version, source_note_block_id IS NOT NULL AND source_note_missing=0 FROM cards WHERE id=?", pos.ID).Scan(&current, &bound); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return CardBatchMutationResult{}, ErrNotFound
			}
			return CardBatchMutationResult{}, err
		}
		if bound {
			return CardBatchMutationResult{}, ErrInvalidTaskCard
		}
		if expected < 1 || current != expected {
			return CardBatchMutationResult{}, ErrConflict
		}
	}
	seen := map[string]bool{}
	// Only a related parent/child pair may replay a completion as one command.
	// Keep the ordinary batch field allowlist and bound-note exclusion intact.
	completionPair := false
	for _, item := range batch.Patches {
		if _, ok := item.Patch["status"]; ok {
			completionPair = true
		}
	}
	if completionPair {
		if len(batch.Patches) != 2 || len(batch.Creates) != 0 || len(batch.Positions) != 0 {
			return CardBatchMutationResult{}, ErrInvalidTaskCard
		}
		var pair [2]Card
		for i, item := range batch.Patches {
			if !validTaskStatusPatch(item.Patch) || item.Patch["lifecycleStatus"] != "normal" {
				return CardBatchMutationResult{}, ErrInvalidTaskCard
			}
			row, err := readTaskCardTx(tx, item.CardID)
			if err != nil {
				return CardBatchMutationResult{}, err
			}
			if row.RecordVersion != item.ExpectedVersion {
				return CardBatchMutationResult{}, ErrConflict
			}
			if row.LifecycleStatus != "normal" || (row.Status == "done") == (item.Patch["status"] == "done") {
				return CardBatchMutationResult{}, ErrInvalidTaskCard
			}
			pair[i] = row
		}
		parent, child := pair[0], pair[1]
		if batch.Patches[0].Patch["status"] == "done" {
			parent, child = child, parent
		}
		if child.ParentID == nil || *child.ParentID != parent.ID || child.BoardID != parent.BoardID ||
			(parent.Status == "done") != (child.Status == "done") {
			return CardBatchMutationResult{}, ErrInvalidTaskCard
		}
	}
	for _, item := range batch.Patches {
		if item.CardID == "" || item.ExpectedVersion < 1 || seen[item.CardID] || len(item.Patch) == 0 {
			return CardBatchMutationResult{}, ErrInvalidTaskCard
		}
		seen[item.CardID] = true
		for key := range item.Patch {
			if completionPair {
				switch key {
				case "status", "executionStatus", "lifecycleStatus", "statusChangedAt":
					continue
				default:
					return CardBatchMutationResult{}, ErrInvalidTaskCard
				}
			}
			switch key {
			case "flagged", "title", "titleAutoGenerated", "content", "dueAt", "availableAt":
			default:
				return CardBatchMutationResult{}, ErrInvalidTaskCard
			}
		}
		var bound bool
		if err := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM cards WHERE id=? AND source_note_block_id IS NOT NULL AND source_note_missing=0)", item.CardID).Scan(&bound); err != nil {
			return CardBatchMutationResult{}, err
		}
		if bound {
			return CardBatchMutationResult{}, ErrInvalidTaskCard
		}
		changed, err := patchTaskTx(tx, commandID, item.CardID, item.ExpectedVersion, item.Patch)
		if err != nil {
			return CardBatchMutationResult{}, err
		}
		if !isOrdinaryTask(changed.Card) {
			return CardBatchMutationResult{}, ErrInvalidTaskCard
		}
		result.Cards = append(result.Cards, changed.Card)
		if changed.Event != nil {
			result.Events = append(result.Events, *changed.Event)
		}
	}
	if err = insertCardsTx(tx, commandID, cards, &result, false); err != nil {
		return CardBatchMutationResult{}, err
	}
	if len(batch.Positions) > 0 {
		moved, err := reorderTaskCardsTx(tx, commandID, batch.Positions)
		if err != nil {
			return CardBatchMutationResult{}, err
		}
		result.Events = append(result.Events, moved.Events...)
		// Return final versions, including any implicitly moved descendant
		// already present in this batch, in the original input order.
		ids := make([]string, 0, len(result.Cards)+len(batch.Positions))
		for _, card := range result.Cards {
			ids = append(ids, card.ID)
		}
		for _, pos := range batch.Positions {
			ids = append(ids, pos.ID)
		}
		result.Cards = nil
		emitted := map[string]bool{}
		for _, id := range ids {
			if emitted[id] {
				continue
			}
			card, err := readTaskCardTx(tx, id)
			if err != nil {
				return CardBatchMutationResult{}, err
			}
			emitted[id] = true
			result.Cards = append(result.Cards, card)
		}
	}
	encoded, err := json.Marshal(result)
	if err != nil {
		return CardBatchMutationResult{}, err
	}
	if _, err = tx.Exec(`INSERT INTO kernel_commands(command_id,response_json,created_at) VALUES(?,?,?)`, commandID, string(encoded), time.Now().UTC().Format(time.RFC3339Nano)); err != nil {
		return CardBatchMutationResult{}, err
	}
	if err = tx.Commit(); err != nil {
		return CardBatchMutationResult{}, err
	}
	return result, nil
}

func ensureSpecialInboxKanban(tx *sql.Tx, boardID string) error {
	projectID := ""
	if boardID == "__yishankanban_inbox__" {
		// The system inbox deliberately has no project owner.
	} else if strings.HasPrefix(boardID, projectInboxPrefix) {
		projectID = strings.TrimPrefix(boardID, projectInboxPrefix)
		if projectID == "" {
			return ErrInvalidTaskCard
		}
		var exists int
		if err := tx.QueryRow(`SELECT 1 FROM projects WHERE id=? AND archived_at IS NULL AND deleted_at IS NULL`, projectID).Scan(&exists); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return ErrInvalidTaskCard
			}
			return err
		}
	} else {
		return nil
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err := tx.Exec(`INSERT OR IGNORE INTO boards
		(id,project_id,status,status_changed_at,title,title_auto_generated,color,sort,height,execution_mode,
		focus_minutes,pomodoro_count,filter_pending,filter_staged,filter_in_progress,filter_done,
		filter_abandoned,filter_deleted,record_version,sync_revision,created_at,updated_at,deleted_at)
		VALUES (?,?,'active',NULL,'__YISHANKANBAN_INBOX__',1,'#aeb1b9',-1,NULL,'parallel',0,0,1,0,1,0,0,0,1,0,?,?,NULL)`,
		boardID, projectID, now, now)
	return err
}

func isOrdinaryTask(card Card) bool {
	return card.Kind != "note" && (card.CardType == "" || card.CardType == "task") && !card.RepeatEnabled && !card.RepeatInstance && !card.IsDirectory && card.GeneratedByRuleID == nil
}

func isConvertibleTaskDirectory(card Card) bool {
	return card.Kind != "note" && (card.CardType == "task" || card.CardType == "directory" || card.CardType == "") &&
		!card.RepeatEnabled && !card.RepeatInstance && card.GeneratedByRuleID == nil
}

func isLifecycleManagedCard(card Card) bool {
	cardType := card.CardType
	if cardType == "" {
		if card.Kind == "note" {
			cardType = "note"
		} else {
			cardType = "task"
		}
	}
	return containsString([]string{"task", "note", "directory", "recurrence_rule"}, cardType)
}

// Only block document writes may change a note's generated content.
func validNoteMetadataPatch(card Card, patch map[string]any) bool {
	if card.CardType != "note" || card.Kind != "note" || card.LifecycleStatus != "normal" || strings.HasPrefix(card.ID, "ys-home-v1:") {
		return false
	}
	for key, value := range patch {
		switch key {
		case "title", "titleAutoGenerated", "flagged", "addTagIds", "removeTagIds", "status", "executionStatus", "statusChangedAt":
		case "lifecycleStatus":
			if value != "normal" {
				return false
			}
		default:
			return false
		}
	}
	return true
}

func isPatchableTaskCard(card Card) bool {
	return isConvertibleTaskDirectory(card) || card.Kind != "note" && card.CardType == "recurrence_rule" &&
		card.RepeatEnabled && !card.RepeatInstance && card.GeneratedByRuleID == nil ||
		card.Kind != "note" && card.CardType == "task" && !card.RepeatEnabled && card.RepeatInstance &&
			card.GeneratedByRuleID != nil
}

func isCreatableTaskDirectory(card Card) bool {
	if !isConvertibleTaskDirectory(card) {
		return false
	}
	directory := card.CardType == "directory" || card.IsDirectory
	return directory == card.IsDirectory && (card.CardType == "" || card.CardType == "task" || card.CardType == "directory")
}

func isCreatableNote(card Card) bool {
	return card.Kind == "note" && card.CardType == "note" && !card.RepeatEnabled && !card.RepeatInstance &&
		!card.IsDirectory && card.GeneratedByRuleID == nil && card.Status != "deleted"
}

func isCreatableRecurrenceRule(card Card) bool {
	if _, err := decodeRecurrencePolicy(card.RepeatPolicy, time.Local); err != nil {
		return false
	}
	if card.RepeatStart == nil {
		return false
	}
	if _, valid := parseScheduleTimestamp(card.RepeatStart); !valid {
		return false
	}
	if card.RepeatUnit == "week" && !validRepeatValues(card.RepeatWeekdays, 0, 6) {
		return false
	}
	if card.RepeatUnit == "month" && !validRepeatValues(card.RepeatMonthDays, 1, 31) {
		return false
	}
	return card.Kind != "note" && card.CardType == "recurrence_rule" && card.RepeatEnabled &&
		!card.RepeatInstance && card.GeneratedByRuleID == nil && card.IsDirectory &&
		card.RepeatInterval >= 1 && containsString([]string{"minute", "hour", "day", "week", "month"}, card.RepeatUnit) &&
		card.RepeatStart != nil && card.Status == "in_progress" &&
		(card.ExecutionStatus == "" || card.ExecutionStatus == "in_progress")
}

func validRepeatValues(values []int, minimum, maximum int) bool {
	if len(values) == 0 {
		return false
	}
	seen := map[int]bool{}
	for _, value := range values {
		if value < minimum || value > maximum || seen[value] {
			return false
		}
		seen[value] = true
	}
	return true
}

func isCreatableGeneratedInstance(card Card) bool {
	return card.Kind == "task" && card.CardType == "task" && !card.RepeatEnabled && card.RepeatInstance &&
		!card.IsDirectory && card.ParentID != nil && card.GeneratedByRuleID != nil &&
		*card.ParentID == *card.GeneratedByRuleID && card.TriggerAt != nil && ((card.RepeatCycleInterval == nil && card.RepeatCycleUnit == nil) || (card.RepeatCycleInterval != nil &&
		*card.RepeatCycleInterval >= 1 && card.RepeatCycleUnit != nil &&
		containsString([]string{"minute", "hour", "day", "week", "month"}, *card.RepeatCycleUnit))) &&
		card.Status == "in_progress" && card.ExecutionStatus == "in_progress"
}

func validGeneratedInstanceSchedule(card Card) bool {
	trigger, triggerOK := parseScheduleTimestamp(card.TriggerAt)
	if !triggerOK || card.TriggerAt == nil {
		return false
	}
	if card.DueAt == nil {
		return true
	}
	due, dueOK := parseScheduleTimestamp(card.DueAt)
	return dueOK && !due.Before(trigger)
}

func isMovableHierarchyCard(card Card) bool {
	return !strings.HasPrefix(card.ID, "ys-home-v1:") && isLifecycleManagedCard(card) && !card.RepeatInstance && card.GeneratedByRuleID == nil
}

func validTaskSchedulePatch(current Card, patch map[string]any) bool {
	availableAt, dueAt := current.AvailableAt, current.DueAt
	if value, exists := patch["availableAt"]; exists {
		availableAt = schedulePatchString(value)
		if value != nil && availableAt == nil {
			return false
		}
	}
	if value, exists := patch["dueAt"]; exists {
		dueAt = schedulePatchString(value)
		if value != nil && dueAt == nil {
			return false
		}
	}
	return validTaskSchedule(availableAt, dueAt)
}

func validRecurrenceTimePatch(patch map[string]any) bool {
	for _, key := range []string{"repeatStart", "repeatPausedAt"} {
		value, exists := patch[key]
		if !exists || value == nil {
			continue
		}
		text := schedulePatchString(value)
		if text == nil {
			return false
		}
		if _, ok := parseScheduleTimestamp(text); !ok {
			return false
		}
	}
	return true
}

func schedulePatchString(value any) *string {
	if value == nil {
		return nil
	}
	text, ok := value.(string)
	if !ok || text == "" {
		return nil
	}
	return &text
}

func validTaskSchedule(availableAt, dueAt *string) bool {
	start, startOK := parseScheduleTimestamp(availableAt)
	due, dueOK := parseScheduleTimestamp(dueAt)
	if !startOK || !dueOK {
		return false
	}
	return availableAt == nil || dueAt == nil || !due.Before(start)
}

func parseScheduleTimestamp(value *string) (time.Time, bool) {
	if value == nil {
		return time.Time{}, true
	}
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02T15:04:05.999999999", "2006-01-02T15:04:05", "2006-01-02T15:04"} {
		if parsed, err := time.ParseInLocation(layout, *value, time.Local); err == nil {
			return parsed, true
		}
	}
	return time.Time{}, false
}

func readCardFieldsTx(tx *sql.Tx, id string) (Card, error) {
	card, err := scanCard(tx.QueryRow(`SELECT `+cardColumns+` FROM cards WHERE id=?`, id))
	if err != nil {
		return Card{}, err
	}
	rows, err := tx.Query(`SELECT tag_id FROM card_tags WHERE card_id=? ORDER BY tag_id`, id)
	if err != nil {
		return Card{}, err
	}
	card.TagIDs = []string{}
	for rows.Next() {
		var tagID string
		if err := rows.Scan(&tagID); err != nil {
			rows.Close()
			return Card{}, err
		}
		card.TagIDs = append(card.TagIDs, tagID)
	}
	if err := rows.Close(); err != nil {
		return Card{}, err
	}
	return card, nil
}

func readTaskCardTx(tx *sql.Tx, id string) (Card, error) {
	card, err := readCardFieldsTx(tx, id)
	if err != nil {
		return Card{}, err
	}
	predicate := fmt.Sprintf(activeCardPredicate, "child", "child", "child", "child")
	table := "cards"
	if card.RepeatInstance {
		slice := []Card{card}
		if e := loadInstanceOverrides(tx, slice); e != nil {
			return Card{}, e
		}
		card = slice[0]
		if compact, e := hasSlots(tx); e != nil {
			return Card{}, e
		} else if compact {
			table = "workspace_items"
		}
	}
	if err := tx.QueryRow(`SELECT COUNT(*) FROM `+table+` child WHERE child.parent_id=? AND `+predicate, id).Scan(&card.DirectChildCount); err != nil {
		return Card{}, err
	}
	return card, nil
}

func taskPatchValue(key string, value any) (any, error) {
	if key == "repeatPolicy" {
		return syncSQLValue(key, value)
	}
	switch key {
	case "title", "content":
		text, ok := value.(string)
		if !ok {
			return nil, ErrInvalidTaskCard
		}
		return text, nil
	case "titleAutoGenerated", "flagged", "repeatEnabled", "repeatPaused", "repeatAutoAbandonEnabled", "repeatDueEnabled":
		flag, ok := value.(bool)
		if !ok {
			return nil, ErrInvalidTaskCard
		}
		return boolInt(flag), nil
	case "isDirectory":
		flag, ok := value.(bool)
		if !ok {
			return nil, ErrInvalidTaskCard
		}
		return boolInt(flag), nil
	case "cardType":
		text, ok := value.(string)
		if !ok || (text != "task" && text != "directory" && text != "recurrence_rule") {
			return nil, ErrInvalidTaskCard
		}
		return text, nil
	case "focusMinutes", "pomodoroCount", "repeatInterval", "repeatAutoAbandonAfter", "repeatDueInterval":
		number, ok := value.(float64)
		minimum := float64(0)
		if key == "repeatInterval" || key == "repeatAutoAbandonAfter" || key == "repeatDueInterval" {
			minimum = 1
		}
		if !ok || math.IsNaN(number) || math.IsInf(number, 0) || number < minimum || number != math.Trunc(number) && minimum == 1 {
			return nil, ErrInvalidTaskCard
		}
		return number, nil
	case "repeatUnit":
		text, ok := value.(string)
		if !ok || !containsString([]string{"minute", "hour", "day", "week", "month"}, text) {
			return nil, ErrInvalidTaskCard
		}
		return text, nil
	case "repeatDueUnit":
		text, ok := value.(string)
		if !ok || !containsString([]string{"second", "minute", "hour", "day", "week", "month"}, text) {
			return nil, ErrInvalidTaskCard
		}
		return text, nil
	case "repeatWeekdays":
		return recurrenceNumberArray(value, 0, 6)
	case "repeatMonthDays":
		return recurrenceNumberArray(value, 1, 31)
	case "status":
		text, ok := value.(string)
		if !ok || !containsString([]string{"staged", "in_progress", "done", "abandoned", "deleted"}, text) {
			return nil, ErrInvalidTaskCard
		}
		return text, nil
	case "executionStatus":
		text, ok := value.(string)
		if !ok || !containsString([]string{"staged", "in_progress", "done", "paused"}, text) {
			return nil, ErrInvalidTaskCard
		}
		return text, nil
	case "lifecycleStatus":
		text, ok := value.(string)
		// Cards cannot be archived directly. Archived remains readable only for legacy compatibility.
		if !ok || !containsString([]string{"normal", "deleted"}, text) {
			return nil, ErrInvalidTaskCard
		}
		return text, nil
	case "statusBeforeDelete":
		if value == nil {
			return nil, nil
		}
		text, ok := value.(string)
		if !ok || !containsString([]string{"staged", "in_progress", "done", "abandoned"}, text) {
			return nil, ErrInvalidTaskCard
		}
		return text, nil
	case "statusChangedAt", "dueAt", "availableAt", "triggerAt", "startedAt", "repeatPausedAt", "repeatStart":
		if value == nil {
			return nil, nil
		}
		text, ok := value.(string)
		if !ok {
			return nil, ErrInvalidTaskCard
		}
		return text, nil
	case "childMode":
		text, ok := value.(string)
		if !ok || !containsString([]string{"parallel", "serial"}, text) {
			return nil, ErrInvalidTaskCard
		}
		return text, nil
	default:
		return nil, ErrInvalidTaskCard
	}
}

func taskValueEqual(card Card, key string, sqlValue any) bool {
	switch key {
	case "title":
		return card.Title == sqlValue
	case "content":
		return card.Content == sqlValue
	case "titleAutoGenerated":
		return boolInt(card.TitleAutoGenerated) == sqlValue
	case "cardType":
		return card.CardType == sqlValue
	case "isDirectory":
		return boolInt(card.IsDirectory) == sqlValue
	case "status":
		return card.Status == sqlValue
	case "executionStatus":
		return card.ExecutionStatus == sqlValue
	case "lifecycleStatus":
		return card.LifecycleStatus == sqlValue
	case "statusBeforeDelete":
		return nullableValue(card.StatusBeforeDelete) == sqlValue
	case "statusChangedAt":
		return nullableValue(card.StatusChangedAt) == sqlValue
	case "flagged":
		return boolInt(card.Flagged) == sqlValue
	case "dueAt":
		return nullableValue(card.DueAt) == sqlValue
	case "availableAt":
		return nullableValue(card.AvailableAt) == sqlValue
	case "triggerAt":
		return nullableValue(card.TriggerAt) == sqlValue
	case "startedAt":
		return nullableValue(card.StartedAt) == sqlValue
	case "repeatEnabled":
		return boolInt(card.RepeatEnabled) == sqlValue
	case "childMode":
		return card.ChildMode == sqlValue
	case "focusMinutes":
		return card.FocusMinutes == sqlValue
	case "pomodoroCount":
		return card.PomodoroCount == sqlValue
	case "repeatPaused":
		return boolInt(card.RepeatPaused) == sqlValue
	case "repeatPausedAt":
		return nullableValue(card.RepeatPausedAt) == sqlValue
	case "repeatInterval":
		return float64(card.RepeatInterval) == sqlValue
	case "repeatUnit":
		return card.RepeatUnit == sqlValue
	case "repeatPolicy":
		return nullableValue(card.RepeatPolicy) == sqlValue
	case "repeatStart":
		return nullableValue(card.RepeatStart) == sqlValue
	case "repeatWeekdays":
		encoded, _ := json.Marshal(card.RepeatWeekdays)
		return string(encoded) == sqlValue
	case "repeatMonthDays":
		encoded, _ := json.Marshal(card.RepeatMonthDays)
		return string(encoded) == sqlValue
	case "repeatAutoAbandonEnabled":
		return boolInt(card.RepeatAutoAbandonEnabled) == sqlValue
	case "repeatAutoAbandonAfter":
		return float64(card.RepeatAutoAbandonAfter) == sqlValue
	case "repeatDueEnabled":
		return boolInt(card.RepeatDueEnabled) == sqlValue
	case "repeatDueInterval":
		return float64(card.RepeatDueInterval) == sqlValue
	case "repeatDueUnit":
		return card.RepeatDueUnit == sqlValue
	default:
		return false
	}
}

func recurrenceNumberArray(value any, minimum, maximum int64) (any, error) {
	items, ok := value.([]any)
	if !ok || len(items) > int(maximum-minimum+1) {
		return nil, ErrInvalidTaskCard
	}
	seen := map[int64]bool{}
	result := make([]int64, 0, len(items))
	for _, item := range items {
		number, ok := item.(float64)
		integer := int64(number)
		if !ok || number != float64(integer) || integer < minimum || integer > maximum || seen[integer] {
			return nil, ErrInvalidTaskCard
		}
		seen[integer] = true
		result = append(result, integer)
	}
	encoded, _ := json.Marshal(result)
	return string(encoded), nil
}

func stringSlicePatch(value any) ([]string, error) {
	if value == nil {
		return []string{}, nil
	}
	items, ok := value.([]any)
	if !ok || len(items) > 500 {
		return nil, ErrInvalidTaskCard
	}
	result := make([]string, 0, len(items))
	for _, item := range items {
		text, ok := item.(string)
		if !ok || strings.TrimSpace(text) == "" {
			return nil, ErrInvalidTaskCard
		}
		if !containsString(result, text) {
			result = append(result, text)
		}
	}
	return result, nil
}

func containsString(values []string, target string) bool {
	for _, value := range values {
		if value == target {
			return true
		}
	}
	return false
}
func normalizeCreatedTask(card Card, now string) Card {
	directory := card.CardType == "directory" || card.IsDirectory
	card.Kind = "task"
	if directory {
		card.CardType = "directory"
	} else {
		card.CardType = "task"
	}
	card.ContentMode = "standard"
	card.GeneratedByRuleID = nil
	card.NoteArchivedAt = nil
	card.RepeatEnabled = false
	card.RepeatPaused = false
	card.RepeatPausedAt = nil
	card.RepeatInstance = false
	card.IsDirectory = directory
	card.RepeatInterval = 1
	card.RepeatUnit = "day"
	card.RepeatWeekdays = []int{}
	card.RepeatMonthDays = []int{}
	card.RepeatAutoAbandonAfter = 1
	card.RepeatDueInterval = 1
	card.RepeatDueUnit = "hour"
	card.RecordVersion = 1
	card.SyncRevision = 0
	if directory {
		card.DueAt = nil
		card.AvailableAt = nil
		card.TriggerAt = nil
		card.StartedAt = nil
		card.Flagged = false
		card.FocusMinutes = 0
		card.PomodoroCount = 0
	}
	if card.ExecutionStatus == "" {
		if card.Status == "abandoned" {
			card.ExecutionStatus = "paused"
		} else {
			card.ExecutionStatus = card.Status
		}
	}
	if card.ExecutionStatus == "" {
		card.ExecutionStatus = "in_progress"
	}
	if card.LifecycleStatus == "" {
		card.LifecycleStatus = "normal"
	}
	if card.Status == "" {
		card.Status = "in_progress"
	}
	if card.ChildMode != "serial" {
		card.ChildMode = "parallel"
	}
	if card.CreatedAt == "" {
		card.CreatedAt = now
	}
	if card.UpdatedAt == "" {
		card.UpdatedAt = now
	}
	card.DirectChildCount = 0
	return card
}

func normalizeCreatedRecurrenceRule(card Card, now string) Card {
	card.Kind = "task"
	card.CardType = "recurrence_rule"
	card.ContentMode = "standard"
	card.ExecutionStatus = "in_progress"
	card.LifecycleStatus = "normal"
	card.GeneratedByRuleID = nil
	card.NoteArchivedAt = nil
	card.Status = "in_progress"
	card.StatusBeforeDelete = nil
	card.StatusChangedAt = nil
	card.Flagged = false
	card.DueAt = nil
	card.TriggerAt = nil
	card.AvailableAt = nil
	card.StartedAt = nil
	card.RepeatEnabled = true
	card.RepeatInstance = false
	card.IsDirectory = true
	card.ChildMode = "serial"
	card.FocusMinutes = 0
	card.PomodoroCount = 0
	card.RepeatInterval = maxInt64(1, card.RepeatInterval)
	card.RepeatAutoAbandonAfter = maxInt64(1, card.RepeatAutoAbandonAfter)
	card.RepeatDueInterval = maxInt64(1, card.RepeatDueInterval)
	if card.RepeatUnit == "minute" {
		card.RepeatDueUnit = "second"
	} else if !containsString([]string{"minute", "hour", "day", "week", "month"}, card.RepeatDueUnit) {
		card.RepeatDueUnit = "hour"
	}
	if card.RepeatWeekdays == nil {
		card.RepeatWeekdays = []int{}
	}
	if card.RepeatMonthDays == nil {
		card.RepeatMonthDays = []int{}
	}
	card.RecordVersion = 1
	card.SyncRevision = 0
	if card.CreatedAt == "" {
		card.CreatedAt = now
	}
	if card.UpdatedAt == "" {
		card.UpdatedAt = now
	}
	return card
}

func normalizeCreatedNote(card Card, now string) Card {
	card.Kind = "note"
	card.CardType = "note"
	card.ContentMode = "note"
	card.ExecutionStatus = "in_progress"
	card.LifecycleStatus = "normal"
	card.GeneratedByRuleID = nil
	card.NoteArchivedAt = nil
	card.Status = "in_progress"
	card.StatusBeforeDelete = nil
	card.StatusChangedAt = nil
	card.DueAt = nil
	card.TriggerAt = nil
	card.AvailableAt = nil
	card.StartedAt = nil
	card.RepeatEnabled = false
	card.RepeatPaused = false
	card.RepeatPausedAt = nil
	card.RepeatInstance = false
	card.IsDirectory = false
	card.RepeatInterval = 1
	card.RepeatUnit = "day"
	card.RepeatStart = nil
	card.RepeatPolicy = nil
	card.RepeatWeekdays = []int{}
	card.RepeatMonthDays = []int{}
	card.RepeatAutoAbandonEnabled = false
	card.RepeatAutoAbandonAfter = 1
	card.RepeatDueEnabled = false
	card.RepeatDueInterval = 1
	card.RepeatDueUnit = "hour"
	card.RepeatCycleInterval = nil
	card.RepeatCycleUnit = nil
	card.FocusMinutes = 0
	card.PomodoroCount = 0
	card.RecordVersion = 1
	card.SyncRevision = 0
	if card.ChildMode != "serial" {
		card.ChildMode = "parallel"
	}
	if card.CreatedAt == "" {
		card.CreatedAt = now
	}
	if card.UpdatedAt == "" {
		card.UpdatedAt = now
	}
	return card
}

func initializeNoteDocument(tx *sql.Tx, card Card, now, text string) error {
	blockID := uuid.NewString()
	block := map[string]any{"id": blockID, "type": "paragraph"}
	if text != "" {
		block["content"] = []any{map[string]any{"type": "text", "text": text}}
	}
	document := map[string]any{"version": float64(1), "documentId": card.ID, "blocks": []any{block}}
	markdown, plain := projectSyncedNoteDocument(document)
	documentJSON, _ := json.Marshal(document)
	blockJSON, _ := json.Marshal(block)
	if _, err := tx.Exec(`INSERT INTO note_documents(note_id,format,schema_version,document_json,markdown_projection,
		plain_text_projection,revision,updated_at,record_version,sync_revision)
		VALUES(?,'blocks_v1',1,?,?,?,0,?,1,0)`, card.ID, string(documentJSON), markdown, plain, now); err != nil {
		return err
	}
	if err := rebuildSyncedNoteIndexes(tx, card.ID, document, markdown, now); err != nil {
		return err
	}
	if _, err := tx.Exec(`INSERT INTO note_block_sync(block_id,note_id,parent_block_id,block_type,sort,block_json,
		deleted_at,updated_at,record_version,sync_revision) VALUES(?,?,NULL,'paragraph',0,?,NULL,?,1,0)`,
		blockID, card.ID, string(blockJSON), now); err != nil {
		return err
	}
	if err := enqueueGenericSync(tx, "note_document", card.ID, "upsert",
		map[string]any{"format": "blocks_v1", "schemaVersion": 1, "updatedAt": now}, 0, 1); err != nil {
		return err
	}
	return enqueueGenericSync(tx, "note_block", blockID, "upsert", map[string]any{
		"noteId": card.ID, "parentBlockId": nil, "blockType": "paragraph", "sort": 0,
		"block": block, "deletedAt": nil, "updatedAt": now,
	}, 0, 1)
}

func maxInt64(minimum, value int64) int64 {
	if value < minimum {
		return minimum
	}
	return value
}

func normalizeCreatedGeneratedInstance(card Card, now string) Card {
	card.Kind = "task"
	card.CardType = "task"
	card.ContentMode = "standard"
	card.NoteArchivedAt = nil
	card.Status = "in_progress"
	card.ExecutionStatus = "in_progress"
	card.LifecycleStatus = "normal"
	card.StatusBeforeDelete = nil
	card.StatusChangedAt = nil
	card.RepeatEnabled = false
	card.RepeatPaused = false
	card.RepeatPausedAt = nil
	card.RepeatInstance = true
	card.IsDirectory = false
	card.Flagged = false
	card.AvailableAt = nil
	card.StartedAt = nil
	card.RepeatInterval = 1
	card.RepeatUnit = "day"
	card.RepeatStart = nil
	card.RepeatPolicy = nil
	card.RepeatWeekdays = []int{}
	card.RepeatMonthDays = []int{}
	card.RepeatAutoAbandonEnabled = false
	card.RepeatAutoAbandonAfter = 1
	card.RepeatDueEnabled = false
	card.RepeatDueInterval = 1
	card.RepeatDueUnit = "hour"
	card.ChildMode = "parallel"
	card.FocusMinutes = 0
	card.PomodoroCount = 0
	card.RecordVersion = 1
	card.SyncRevision = 0
	if card.CreatedAt == "" {
		card.CreatedAt = now
	}
	if card.UpdatedAt == "" {
		card.UpdatedAt = now
	}
	card.DirectChildCount = 0
	return card
}
func insertCardEvent(tx *sql.Tx, commandID string, card Card, operation string, fields []string, now string) (*ChangeEvent, error) {
	var projectID sql.NullString
	_ = tx.QueryRow(`SELECT project_id FROM boards WHERE id=?`, card.BoardID).Scan(&projectID)
	event := &ChangeEvent{EventID: uuid.NewString(), CommandID: &commandID, EntityType: "card", EntityID: card.ID, Operation: operation, ProjectID: nullableString(projectID), KanbanID: &card.BoardID, ChangedFields: fields, OccurredAt: now}
	encoded, _ := json.Marshal(fields)
	row, err := tx.Exec(`INSERT INTO kernel_events(event_id,command_id,entity_type,entity_id,operation,project_id,kanban_id,changed_fields_json,occurred_at) VALUES(?,?,?,?,?,?,?,?,?)`, event.EventID, commandID, "card", card.ID, operation, nullableArgument(projectID), card.BoardID, string(encoded), now)
	if err != nil {
		return nil, err
	}
	event.Sequence, _ = row.LastInsertId()
	return event, nil
}
func enqueueCardSync(tx *sql.Tx, operation string, payload any, card Card) error {
	if handled, err := captureLocalV2(tx, "card", card.ID, operation, payload); handled {
		return err
	}
	encoded, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	var device sql.NullString
	_ = tx.QueryRow(`SELECT value FROM metadata WHERE key='replica_id'`).Scan(&device)
	now := time.Now().UTC().Format(time.RFC3339Nano)
	key := "card:" + card.ID
	_, err = tx.Exec(`INSERT INTO sync_outbox(operation_id,entity_type,entity_id,operation,payload_json,created_at,synced_at,coalesce_key,base_revision,entity_version,device_id,retry_count,next_attempt_at,last_error) VALUES (?,'card',?,?,?, ?,NULL,?,?,?, ?,0,NULL,NULL) ON CONFLICT(coalesce_key) WHERE synced_at IS NULL AND coalesce_key IS NOT NULL DO UPDATE SET operation=CASE WHEN excluded.operation='delete' THEN 'delete' WHEN excluded.operation='upsert' THEN 'upsert' WHEN sync_outbox.operation='upsert' THEN 'upsert' ELSE excluded.operation END,payload_json=CASE WHEN excluded.operation IN ('delete','upsert') THEN excluded.payload_json ELSE json_patch(sync_outbox.payload_json,excluded.payload_json) END,created_at=CASE WHEN sync_outbox.operation='upsert' AND excluded.operation!='delete' THEN sync_outbox.created_at ELSE excluded.created_at END,entity_version=excluded.entity_version,device_id=excluded.device_id,retry_count=0,next_attempt_at=NULL,last_error=NULL`, uuid.NewString(), card.ID, operation, string(encoded), now, key, card.SyncRevision, card.RecordVersion, nullableArgument(device))
	if err != nil {
		return fmt.Errorf("queue card sync: %w", err)
	}
	return nil
}

// INSTEAD OF triggers have zero RowsAffected even when a row matched.
// RETURNING preserves optimistic concurrency checks on tables and views.
func updateOneItem(tx *sql.Tx, query string, args ...any) (bool, error) {
	var matched int
	err := tx.QueryRow(query+" RETURNING 1", args...).Scan(&matched)
	if err == sql.ErrNoRows {
		return false, nil
	}
	return matched == 1, err
}

func insertCardsTx(tx *sql.Tx, commandID string, cards []Card, result *CardBatchMutationResult, documentSave bool, paragraphs ...map[string]string) error {
	var err error
	insert := `INSERT INTO cards (id,board_id,parent_id,title,title_auto_generated,content,kind,card_type,content_mode,execution_status,lifecycle_status,generated_by_rule_id,note_archived_at,status,status_before_delete,status_changed_at,flagged,due_at,trigger_at,available_at,started_at,repeat_enabled,repeat_paused,repeat_paused_at,repeat_instance,is_directory,repeat_interval,repeat_unit,repeat_start,repeat_policy,repeat_weekdays,repeat_month_days,repeat_auto_abandon_enabled,repeat_auto_abandon_after,repeat_due_enabled,repeat_due_interval,repeat_due_unit,repeat_cycle_interval,repeat_cycle_unit,child_mode,sort,focus_minutes,pomodoro_count,record_version,sync_revision,created_at,updated_at,deleted_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,0,?,?,NULL)`
	for _, input := range cards {
		if tx.QueryRow(`SELECT 1 FROM boards WHERE id=?`, input.BoardID).Scan(new(int)) != nil {
			return ErrInvalidTaskCard
		}
		generatedInstance := isCreatableGeneratedInstance(input)
		recurrenceRule := isCreatableRecurrenceRule(input)
		note := isCreatableNote(input)
		if input.ParentID != nil {
			var boardID, cardType, kind string
			var repeatEnabled, repeatInstance int64
			var generated sql.NullString
			if err := tx.QueryRow(`SELECT board_id,card_type,kind,repeat_enabled,repeat_instance,generated_by_rule_id FROM cards WHERE id=?`, *input.ParentID).Scan(&boardID, &cardType, &kind, &repeatEnabled, &repeatInstance, &generated); err != nil || boardID != input.BoardID || generated.Valid || repeatInstance != 0 ||
				(generatedInstance && (cardType != "recurrence_rule" || repeatEnabled == 0)) ||
				(recurrenceRule && (cardType != "directory" || repeatEnabled != 0)) ||
				(note && (cardType != "directory" && cardType != "note" && kind != "note" || repeatEnabled != 0)) ||
				(!generatedInstance && !recurrenceRule && !note && (cardType != "task" && cardType != "directory" || repeatEnabled != 0)) {
				return ErrInvalidTaskCard
			}
		}
		now := time.Now().UTC().Format(time.RFC3339Nano)
		card := normalizeCreatedTask(input, now)
		if recurrenceRule {
			card = normalizeCreatedRecurrenceRule(input, now)
		}
		if note {
			card = normalizeCreatedNote(input, now)
		}
		if generatedInstance {
			if input.RepeatCycleInterval == nil {
				var interval int64
				var unit string
				if err = tx.QueryRow("SELECT repeat_interval,repeat_unit FROM cards WHERE id=?", *input.ParentID).Scan(&interval, &unit); err != nil {
					return err
				}
				input.RepeatCycleInterval, input.RepeatCycleUnit = &interval, &unit
				if !isCreatableGeneratedInstance(input) {
					return ErrInvalidTaskCard
				}
			}
			card = normalizeCreatedGeneratedInstance(input, now)
			var duplicate int64
			if err := tx.QueryRow(`SELECT COUNT(*) FROM cards WHERE generated_by_rule_id=? AND trigger_at=?
				AND lifecycle_status='normal' AND deleted_at IS NULL`, *card.GeneratedByRuleID, card.TriggerAt).Scan(&duplicate); err != nil {
				return err
			}
			if duplicate > 0 {
				return ErrConflict
			}
		}
		if !validTaskSchedule(card.AvailableAt, card.DueAt) {
			return ErrInvalidTaskCard
		}
		if generatedInstance && !validGeneratedInstanceSchedule(card) {
			return ErrInvalidTaskCard
		}
		weekdaysJSON, _ := json.Marshal(card.RepeatWeekdays)
		monthDaysJSON, _ := json.Marshal(card.RepeatMonthDays)
		_, err = tx.Exec(insert, card.ID, card.BoardID, card.ParentID, card.Title, boolInt(card.TitleAutoGenerated), card.Content, card.Kind, card.CardType, card.ContentMode, card.ExecutionStatus, card.LifecycleStatus, card.GeneratedByRuleID, card.NoteArchivedAt, card.Status, card.StatusBeforeDelete, card.StatusChangedAt, boolInt(card.Flagged), card.DueAt, card.TriggerAt, card.AvailableAt, card.StartedAt, boolInt(card.RepeatEnabled), boolInt(card.RepeatPaused), card.RepeatPausedAt, boolInt(card.RepeatInstance), boolInt(card.IsDirectory), card.RepeatInterval, card.RepeatUnit, card.RepeatStart, card.RepeatPolicy, string(weekdaysJSON), string(monthDaysJSON), boolInt(card.RepeatAutoAbandonEnabled), card.RepeatAutoAbandonAfter, boolInt(card.RepeatDueEnabled), card.RepeatDueInterval, card.RepeatDueUnit, card.RepeatCycleInterval, card.RepeatCycleUnit, card.ChildMode, card.Sort, card.FocusMinutes, card.PomodoroCount, card.CreatedAt, card.UpdatedAt)
		if err != nil {
			return fmt.Errorf("create task card: %w", err)
		}
		for _, tagID := range card.TagIDs {
			if _, err = tx.Exec(`INSERT OR IGNORE INTO card_tags(card_id,tag_id) SELECT ?,id FROM tags WHERE id=?`, card.ID, tagID); err != nil {
				return err
			}
		}
		if documentSave && !note {
			if _, err = tx.Exec("UPDATE cards SET source_note_id=?,source_note_block_id=?,source_note_missing=0 WHERE id=?", input.SourceNoteID, input.SourceNoteBlockID, card.ID); err != nil {
				return err
			}
			card.SourceNoteID, card.SourceNoteBlockID, card.SourceNoteMissing = input.SourceNoteID, input.SourceNoteBlockID, false
		}
		if err := enqueueCardSync(tx, "upsert", card, card); err != nil {
			return err
		}
		if isOrdinaryTask(card) && (card.AvailableAt != nil || card.DueAt != nil) {
			if err = applyReminderDefaults(tx, card, card.AvailableAt != nil, card.DueAt != nil, now); err != nil {
				return err
			}
			if err = rebuildOneReminderRows(tx, card.ID, now); err != nil {
				return err
			}
			if err = tx.QueryRow("SELECT count(*) FROM reminders WHERE card_id=?", card.ID).Scan(&card.ReminderCount); err != nil {
				return err
			}
		}
		if !documentSave && note && strings.TrimSpace(card.Content) == "" {
			var text string
			if len(paragraphs) > 0 {
				text = paragraphs[0][card.ID]
			}
			if err := initializeNoteDocument(tx, card, now, text); err != nil {
				return err
			}
		}
		event, err := insertCardEvent(tx, commandID, card, "created", []string{"*"}, now)
		if err != nil {
			return err
		}
		result.Cards = append(result.Cards, card)
		result.Events = append(result.Events, *event)
	}
	return nil
}
