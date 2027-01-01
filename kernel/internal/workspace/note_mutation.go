package workspace

import (
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
)

type NoteChanges struct {
	updated        []Card
	ReconcileTodos bool              `json:"reconcileTodos,omitempty"`
	NewTodos       map[string]string `json:"newTodos,omitempty"`
	Created        []json.RawMessage `json:"createdBoundTasks,omitempty"`
	Removed        []RemovedTodo     `json:"removedBoundTasks,omitempty"`
	Restore        string            `json:"restoreVersionId,omitempty"`
}
type RemovedTodo struct {
	BlockID  string `json:"blockId"`
	TaskID   string `json:"taskId"`
	Expected *int64 `json:"expectedVersion,omitempty"`
}

func ensureNoteHome(tx *sql.Tx, command, id string, revision int64) (bool, error) {
	if !strings.HasPrefix(id, "ys-home-v1:") {
		return false, nil
	}
	c, _, err := noteHomeOwner(tx, id)
	if err != nil {
		return false, err
	}
	var board string
	var parent *string
	err = tx.QueryRow("SELECT board_id,parent_id FROM cards WHERE id=?", id).Scan(&board, &parent)
	if err == nil {
		if board != c.BoardID || !stringPointerEqual(parent, c.ParentID) {
			return false, ErrConflict
		}
		return false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return false, err
	}
	if revision != 0 {
		return false, ErrConflict
	}
	return true, insertCardsTx(tx, command, []Card{c}, &CardBatchMutationResult{}, true)
}

// Capture ownership before replacing the reference index. A manual reference
// alone never authorizes deletion of its target.
func prepareNoteTasks(tx *sql.Tx, command, note, board string, rows []syncedNoteBlockRow, q NoteChanges) ([]Card, error) {
	if len(q.Created)+len(q.Removed) == 0 {
		return nil, nil
	}
	if len(q.Created) > 100 {
		return nil, ErrInvalidTaskCard
	}
	blocks := map[string]bool{}
	bindings := map[string]string{}
	parents := map[string]string{}
	taskByBlock := map[string]string{}
	duplicate := map[string]bool{}
	for _, row := range rows {
		blocks[row.ID] = true
		parents[row.ID] = valueOrEmpty(row.ParentID)
		for _, ref := range noteBlockReferences(row.Block) {
			if ref[2] == "task_binding" {
				duplicate[ref[1]] = bindings[ref[1]] != ""
				bindings[ref[1]] = row.ID
				taskByBlock[row.ID] = ref[1]
			}
		}
	}
	created := map[string]string{}
	cards := []Card{}
	for _, raw := range q.Created {
		var c Card
		if json.Unmarshal(raw, &c) != nil || c.ID == "" || c.ID == note || c.Kind != "task" || c.CardType != "" && c.CardType != "task" || c.IsDirectory || c.RepeatEnabled || c.RepeatInstance || c.GeneratedByRuleID != nil || c.BoardID != board || valueOrEmpty(c.SourceNoteID) != note || valueOrEmpty(c.SourceNoteBlockID) == "" || c.Status == "deleted" {
			return nil, ErrInvalidTaskCard
		}
		block := *c.SourceNoteBlockID
		if duplicate[c.ID] {
			return nil, ErrInvalidTaskCard
		}
		if bindings[c.ID] != block {
			removed := false
			for _, item := range q.Removed {
				if item.TaskID == c.ID && item.BlockID == block && !blocks[block] && bindings[c.ID] == "" {
					removed = true
				}
			}
			if !removed {
				return nil, ErrInvalidTaskCard
			}
		}
		created[c.ID] = block
		cards = append(cards, c)
	}
	if len(cards) > 0 {
		var parent *string
		err := tx.QueryRow(`WITH RECURSIVE chain(id,parent_id,card_type) AS (SELECT id,parent_id,card_type FROM cards WHERE id=? UNION SELECT p.id,p.parent_id,p.card_type FROM cards p JOIN chain c ON p.id=c.parent_id WHERE c.card_type!='directory') SELECT id FROM chain WHERE card_type='directory' LIMIT 1`, note).Scan(&parent)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		for i, c := range cards {
			expected := parent
			for ancestor, depth := parents[*c.SourceNoteBlockID], 0; ancestor != "" && depth < len(rows); ancestor, depth = parents[ancestor], depth+1 {
				if task := taskByBlock[ancestor]; task != "" {
					expected = &task
					break
				}
			}
			if !(q.NewTodos[*c.SourceNoteBlockID] == c.ID && q.ReconcileTodos && c.ParentID == nil) && !stringPointerEqual(expected, c.ParentID) && !stringPointerEqual(parent, c.ParentID) {
				return nil, ErrInvalidTaskCard
			}
			cards[i].ParentID = expected
		}
		if err = insertCardsTx(tx, command, cards, &CardBatchMutationResult{}, true); err != nil {
			return nil, err
		}
	}
	var removals []Card
	seen := map[string]bool{}
	for _, item := range q.Removed {
		id, block := item.TaskID, item.BlockID
		if id == "" || block == "" || item.Expected != nil && *item.Expected < 1 {
			return nil, ErrInvalidTaskCard
		}
		if blocks[block] || bindings[id] != "" || id == note {
			continue
		}
		var owned bool
		err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM cards c WHERE c.id=? AND card_type='task' AND lifecycle_status='normal' AND status!='deleted' AND deleted_at IS NULL AND kind='task' AND source_note_missing=0 AND source_note_id=? AND source_note_block_id=? AND ( ? OR EXISTS(SELECT 1 FROM entity_references r WHERE r.source_note_id=? AND r.source_id=? AND r.target_type='card' AND r.target_id=c.id AND r.reference_kind='task_binding' AND NOT EXISTS (SELECT 1 FROM note_documents d, json_tree(d.document_json) j WHERE d.note_id=r.source_note_id AND j.type='object' AND json_extract(j.value,'$.id')=r.source_id AND json_extract(j.value,'$.props.bindingState')='manual'))))`, id, note, block, created[id] == block, note, block).Scan(&owned)
		if err != nil {
			return nil, err
		}
		if !owned {
			continue
		}
		c, err := readTaskCardTx(tx, id)
		if err != nil {
			return nil, err
		}
		if item.Expected != nil && *item.Expected != c.RecordVersion {
			return nil, ErrConflict
		}
		if !seen[id] {
			removals = append(removals, c)
			seen[id] = true
		}
	}
	return removals, nil
}

// A task edit must never replace an adjacent image, link or unknown inline.
// Keep existing inline nodes and distribute text over the existing runs.
func mirrorBoundTask(tx *sql.Tx, command string, c Card, patch map[string]any) (*int64, error) {
	if c.SourceNoteID == nil || c.SourceNoteBlockID == nil || c.SourceNoteMissing || c.ID == *c.SourceNoteID {
		return nil, nil
	}
	_, title := patch["title"]
	_, content := patch["content"]
	_, status := patch["status"]
	if !title && !content && !status {
		return nil, nil
	}
	note := *c.SourceNoteID
	doc, err := readNoteDocumentTx(tx, note)
	if err != nil {
		return nil, err
	}
	var find func([]any, int) map[string]any
	find = func(items []any, depth int) map[string]any {
		if depth > 128 {
			return nil
		}
		for _, raw := range items {
			b, _ := raw.(map[string]any)
			if b["id"] == *c.SourceNoteBlockID {
				return b
			}
			children, _ := b["children"].([]any)
			if child := find(children, depth+1); child != nil {
				return child
			}
		}
		return nil
	}
	blocks, _ := doc.Document["blocks"].([]any)
	block := find(blocks, 0)
	props, _ := block["props"].(map[string]any)
	if block["type"] != "task_list_item" || props["boundTaskId"] != c.ID {
		return nil, ErrConflict
	}
	before, _ := json.Marshal(block)
	if c.Status == "deleted" || c.LifecycleStatus == "deleted" {
		props["boundTaskId"], props["bindingState"] = nil, "deleted"
	} else {
		if title || content {
			if err = mirrorTodoText(block, c); err != nil {
				return nil, err
			}
		}
		props["checked"] = c.Status == "done"
		if props["bindingState"] != "manual" {
			props["bindingState"] = "active"
		}
		if c.Status != "done" {
			props["reopenStatus"] = c.Status
		}
	}
	props["boundTaskTitle"] = c.Title
	after, _ := json.Marshal(block)
	if string(before) == string(after) {
		return nil, nil
	}
	result, err := saveNoteTx(tx, command, note, doc.Revision, doc.Document, NoteChanges{})
	if err != nil {
		return nil, err
	}
	return &result.Document.Revision, nil
}

func mirrorTodoText(block map[string]any, c Card) error {
	items, _ := block["content"].([]any)
	for depth := 0; len(items) == 0; depth++ {
		children, _ := block["children"].([]any)
		if len(children) == 0 {
			break
		}
		if depth >= 128 {
			return ErrInvalidTaskCard
		}
		block, _ = children[0].(map[string]any)
		if block == nil {
			return ErrInvalidTaskCard
		}
		items, _ = block["content"].([]any)
	}
	var runs []map[string]any
	var previous strings.Builder
	for _, item := range items {
		node, _ := item.(map[string]any)
		if node["type"] == "text" {
			text, ok := node["text"].(string)
			if !ok {
				return ErrInvalidTaskCard
			}
			previous.WriteString(text)
			runs = append(runs, node)
		}
	}
	raw := strings.TrimSpace(previous.String())
	separator := strings.IndexAny(raw, "|｜")
	title, body := todoFields(raw)
	if c.Title == title && c.Content == body {
		return nil
	}
	next := strings.TrimSpace(c.Content)
	if separator >= 0 || c.Title != truncateRunes(next, 10) && c.Title != truncateRunes(next, 6) {
		if next != "" {
			next = c.Title + " | " + next
		} else {
			next = c.Title
		}
	}
	if len(runs) == 0 {
		if next != "" {
			block["content"] = append(items, map[string]any{"type": "text", "text": next})
		}
		return nil
	}
	rest := []rune(next)
	for i, run := range runs {
		n := len(rest)
		if i < len(runs)-1 {
			n = min(n, len([]rune(run["text"].(string))))
		}
		run["text"] = string(rest[:n])
		rest = rest[n:]
	}
	return nil
}

func noteHomeOwner(q interface{ QueryRow(string, ...any) *sql.Row }, id string) (Card, string, error) {
	parts := strings.SplitN(id, ":", 3)
	if len(parts) != 3 || parts[2] == "" {
		return Card{}, "", ErrInvalidTaskCard
	}
	c := Card{ID: id, Kind: "note", CardType: "note", Status: "in_progress", ChildMode: "parallel", RepeatUnit: "day"}
	var err error
	var updated string
	switch parts[1] {
	case "directory":
		c.ParentID = &parts[2]
		err = q.QueryRow(`SELECT c.board_id,c.title,c.updated_at FROM cards c JOIN boards b ON b.id=c.board_id
  LEFT JOIN projects p ON p.id=b.project_id
  WHERE c.id=? AND c.card_type='directory' AND c.lifecycle_status='normal'
    AND c.deleted_at IS NULL AND c.note_archived_at IS NULL AND c.status<>'deleted'
    AND b.status='active' AND b.deleted_at IS NULL
    AND (COALESCE(b.project_id,'')='' OR (p.id IS NOT NULL AND p.archived_at IS NULL AND p.deleted_at IS NULL))
    AND (c.parent_id IS NULL OR EXISTS (
      WITH RECURSIVE ancestors(id,parent_id) AS (
        SELECT a.id,a.parent_id FROM cards a WHERE a.id=c.parent_id AND a.board_id=c.board_id
          AND a.lifecycle_status='normal' AND a.deleted_at IS NULL AND a.note_archived_at IS NULL AND a.status<>'deleted'
        UNION
        SELECT a.id,a.parent_id FROM cards a JOIN ancestors prev ON a.id=prev.parent_id
          WHERE a.board_id=c.board_id AND a.lifecycle_status='normal' AND a.deleted_at IS NULL
            AND a.note_archived_at IS NULL AND a.status<>'deleted'
      ) SELECT 1 FROM ancestors WHERE parent_id IS NULL))`, parts[2]).Scan(&c.BoardID, &c.Title, &updated)
	case "kanban":
		err = q.QueryRow(`SELECT b.id AS board_id,b.title,b.updated_at FROM boards b LEFT JOIN projects p ON p.id=b.project_id
  WHERE b.id=? AND b.status='active' AND b.deleted_at IS NULL AND b.project_id IS NOT NULL
    AND (b.project_id='' OR (p.id IS NOT NULL AND p.archived_at IS NULL AND p.deleted_at IS NULL))`, parts[2]).Scan(&c.BoardID, &c.Title, &updated)
	default:
		return Card{}, "", ErrInvalidTaskCard
	}
	if errors.Is(err, sql.ErrNoRows) {
		return Card{}, "", ErrNotFound
	}
	if err != nil {
		return Card{}, "", err
	}
	return c, updated, nil
}
