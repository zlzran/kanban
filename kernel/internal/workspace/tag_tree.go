package workspace

import (
	"database/sql"
	"errors"
)

// Only changes to a parent edge are constrained. Renaming an old, deeper tag
// must remain possible. Deleted ancestors still count because they may return.
func validateTagParent(tx *sql.Tx, id string, parent *string, remote bool) error {
	if parent == nil {
		return nil
	}
	seen := map[string]bool{id: true}
	next := *parent
	depth := 1
	for {
		if next == "" || seen[next] {
			return ErrInvalidTag
		}
		seen[next] = true
		var up sql.NullString
		var deleted bool
		err := tx.QueryRow("SELECT parent_id,deleted_at IS NOT NULL FROM tags WHERE id=?", next).Scan(&up, &deleted)
		if errors.Is(err, sql.ErrNoRows) {
			if remote {
				return errSyncDependency
			}
			return ErrInvalidTag
		}
		if err != nil {
			return err
		}
		if deleted && !remote {
			return ErrInvalidTag
		}
		depth++
		if depth > 3 {
			return ErrInvalidTag
		}
		if !up.Valid {
			break
		}
		next = up.String
	}
	var overflow bool
	err := tx.QueryRow(`WITH RECURSIVE branch(id,level) AS (
 SELECT ?,? UNION ALL SELECT t.id,b.level+1 FROM tags t JOIN branch b ON t.parent_id=b.id WHERE b.level<=3
 ) SELECT EXISTS(SELECT 1 FROM branch WHERE level>3)`, id, depth).Scan(&overflow)
	if err != nil {
		return err
	}
	if overflow {
		return ErrInvalidTag
	}
	return nil
}

// Resolve positional intent in the same transaction as the versioned patch.
// Only the resulting parentId and sort are persisted, replayed and synced.
func tagMovePatch(tx *sql.Tx, source Tag, patch map[string]any) (map[string]any, error) {
	targetID, ok := patch["moveTargetId"].(string)
	place, _ := patch["movePlacement"].(string)
	if !ok || targetID == "" || source.ID == targetID || source.DeletedAt != nil || len(patch) != 2 {
		return nil, ErrInvalidTag
	}
	target, err := readTag(tx, targetID)
	if err != nil || target.DeletedAt != nil {
		return nil, ErrInvalidTag
	}
	parent := target.ParentID
	switch place {
	case "inside":
		parent = &target.ID
	case "before", "after":
	default:
		return nil, ErrInvalidTag
	}
	if err = validateTagParent(tx, source.ID, parent, false); err != nil {
		return nil, err
	}
	rows, err := tx.Query("SELECT id,sort FROM tags WHERE parent_id IS ? AND deleted_at IS NULL ORDER BY sort,id", parent)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ranks []float64
	from, at := -1, -1
	for rows.Next() {
		var id string
		var rank float64
		if err = rows.Scan(&id, &rank); err != nil {
			return nil, err
		}
		if id == source.ID {
			from = len(ranks)
			continue
		}
		if id == targetID {
			at = len(ranks)
		}
		ranks = append(ranks, rank)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	if place == "inside" {
		at = len(ranks)
	} else if at < 0 {
		return nil, ErrConflict
	} else if place == "after" {
		at++
	}
	if from == at {
		return map[string]any{}, nil
	}
	rank := 0.0
	switch {
	case len(ranks) == 0:
	case at == 0:
		rank = ranks[0] - 1
	case at == len(ranks):
		rank = ranks[at-1] + 1
	default:
		rank = ranks[at-1]/2 + ranks[at]/2
	}
	if (at > 0 && rank <= ranks[at-1]) || (at < len(ranks) && rank >= ranks[at]) {
		return nil, ErrConflict
	}
	var value any
	if parent != nil {
		value = *parent
	}
	return map[string]any{"parentId": value, "sort": rank}, nil
}
