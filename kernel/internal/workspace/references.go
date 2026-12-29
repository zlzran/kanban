package workspace

import (
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
)

var ErrInvalidReference = errors.New("invalid reference")

type ReferenceTarget struct {
	Path       string  `json:"path,omitempty"`
	TargetType string  `json:"targetType"`
	TargetID   string  `json:"targetId"`
	NoteID     *string `json:"noteId"`
	Title      string  `json:"title"`
	Preview    string  `json:"preview"`
}
type CardReference struct {
	ReferenceTarget
	CardID string `json:"cardId"`
	Kind   string `json:"kind"`
}
type EntityBacklink struct {
	SourceType    string  `json:"sourceType"`
	SourceID      string  `json:"sourceId"`
	SourceNoteID  *string `json:"sourceNoteId"`
	TargetType    string  `json:"targetType"`
	TargetID      string  `json:"targetId"`
	Kind          string  `json:"kind"`
	SourceTitle   string  `json:"sourceTitle"`
	SourcePreview string  `json:"sourcePreview"`
}
type ReferenceLocation struct {
	TargetType string  `json:"targetType"`
	TargetID   string  `json:"targetId"`
	CardID     string  `json:"cardId"`
	NoteID     *string `json:"noteId"`
	BlockID    *string `json:"blockId"`
	Title      string  `json:"title"`
	Content    string  `json:"content"`
	ProjectID  *string `json:"projectId"`
	KanbanID   string  `json:"boardId"`
	CardKind   string  `json:"cardKind"`
	Lifecycle  string  `json:"lifecycle"`
	Navigable  bool    `json:"navigable"`
}

func validReferenceTarget(value string) bool {
	return value == "note" || value == "note_block" || value == "card"
}

func (repository *Repository) SearchReferenceTargets(query string, limit int) ([]ReferenceTarget, error) {
	query = strings.TrimSpace(query)
	if query == "" {
		return []ReferenceTarget{}, nil
	}
	if limit < 1 {
		limit = 12
	}
	if limit > 30 {
		limit = 30
	}
	blockLimit := (limit + 1) / 2
	items := []ReferenceTarget{}
	var rows *sql.Rows
	var err error
	if len([]rune(query)) >= 3 {
		rows, err = repository.db.Query(`SELECT f.block_id,f.note_id,b.text_preview,COALESCE(NULLIF(b.block_name,''),c.title),trim(COALESCE(p.title || ' / ', '') || kb.title || ' / ' || c.title) FROM note_blocks_fts f JOIN note_blocks b ON b.block_id=f.block_id JOIN cards c ON c.id=f.note_id JOIN boards kb ON kb.id=c.board_id LEFT JOIN projects p ON p.id=kb.project_id WHERE note_blocks_fts MATCH ? AND c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL ORDER BY rank LIMIT ?`, `"`+strings.ReplaceAll(query, `"`, `""`)+`"`, blockLimit)
	} else {
		pattern := "%" + escapeSearchLike(query) + "%"
		rows, err = repository.db.Query(`SELECT b.block_id,b.note_id,b.text_preview,COALESCE(NULLIF(b.block_name,''),c.title),trim(COALESCE(p.title || ' / ', '') || kb.title || ' / ' || c.title)
			FROM note_blocks b JOIN cards c ON c.id=b.note_id JOIN boards kb ON kb.id=c.board_id LEFT JOIN projects p ON p.id=kb.project_id
			WHERE (b.text_preview LIKE ? ESCAPE '\' OR b.block_name LIKE ? ESCAPE '\'
			 OR b.aliases_json LIKE ? ESCAPE '\' OR b.memo LIKE ? ESCAPE '\')
			AND c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL
			ORDER BY c.updated_at DESC,b.note_id,b.sort LIMIT ?`, pattern, pattern, pattern, pattern, blockLimit)
	}
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var id, note, preview, title, path string
		if err = rows.Scan(&id, &note, &preview, &title, &path); err != nil {
			rows.Close()
			return nil, err
		}
		n := note
		items = append(items, ReferenceTarget{Path: path, TargetType: "note_block", TargetID: id, NoteID: &n, Title: title, Preview: preview})
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	if err = rows.Close(); err != nil {
		return nil, err
	}
	if len(items) < limit {
		var compact, linked bool
		if err = repository.db.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ys_slots'),EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ys_instance')").Scan(&compact, &linked); err != nil {
			return nil, err
		}
		q := `SELECT c.id,c.title,c.content,c.card_type,trim(COALESCE(p.title || ' / ', '') || kb.title || ' / ' || c.title),c.updated_at FROM cards_fts f JOIN cards c ON c.rowid=f.rowid JOIN boards kb ON kb.id=c.board_id LEFT JOIN projects p ON p.id=kb.project_id WHERE cards_fts MATCH ? AND c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL AND c.status<>'deleted'`
		args := []any{`"` + strings.ReplaceAll(query, `"`, `""`) + `"`}
		if linked {
			q = `SELECT c.id,c.title,c.content,c.card_type,trim(COALESCE(p.title || ' / ', '') || kb.title || ' / ' || c.title),c.updated_at
 FROM cards c JOIN boards kb ON kb.id=c.board_id LEFT JOIN projects p ON p.id=kb.project_id
 WHERE c.lifecycle_status='normal' AND c.deleted_at IS NULL AND c.status<>'deleted' AND c.note_archived_at IS NULL` + inheritedSearchFilter
			args = append(args, query, query, query, query)
		} else if compact {
			q += ` UNION ALL SELECT s.id,b.title,'','task',trim(COALESCE(p.title || ' / ', '') || kb.title || ' / ' || b.title),b.created
 FROM ys_runs b JOIN ys_slots s ON s.id BETWEEN b.lo AND b.hi AND s.batch=b.seq
 JOIN boards kb ON kb.id=b.board LEFT JOIN projects p ON p.id=kb.project_id
 WHERE instr(lower(b.title),lower(?))>0`
			args = append(args, query)
		}
		rows, err = repository.db.Query(q+" ORDER BY 6 DESC,1 LIMIT ?", append(args, limit-len(items))...)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		for rows.Next() {
			var id, title, content, cardType, path, updated string
			if err = rows.Scan(&id, &title, &content, &cardType, &path, &updated); err != nil {
				return nil, err
			}
			kind := "card"
			var noteID *string
			if cardType == "note" {
				kind = "note"
				n := id
				noteID = &n
			}
			runes := []rune(content)
			if len(runes) > 180 {
				content = string(runes[:180])
			}
			items = append(items, ReferenceTarget{Path: path, TargetType: kind, TargetID: id, NoteID: noteID, Title: title, Preview: content})
		}
	}
	return items, rows.Err()
}

func (repository *Repository) LoadBacklinks(targetType, targetID string) ([]EntityBacklink, error) {
	if !validReferenceTarget(targetType) || targetID == "" {
		return nil, ErrInvalidReference
	}
	// Limit the source IDs before joining the mixed cards view. Joining it
	// directly twice materializes the entire workspace even for one binding.
	rows, err := repository.db.Query(`WITH refs AS MATERIALIZED (
    SELECT source_type,source_id,source_note_id,reference_kind,created_at
    FROM entity_references
    WHERE (target_type=? AND target_id=?) OR (?='note' AND target_type='note_block' AND target_id IN (SELECT block_id FROM note_blocks WHERE note_id=?))
    ORDER BY created_at DESC LIMIT 200
  ), sources AS MATERIALIZED (
    SELECT id,title,content FROM cards WHERE id IN (SELECT source_id FROM refs WHERE source_type='card')
  )
  SELECT r.source_type,r.source_id,r.source_note_id,r.reference_kind,COALESCE(note.title,source.title,''),
    COALESCE(CASE WHEN r.reference_kind='task_binding' AND block.text_preview='' THEN
      (SELECT text_preview FROM note_blocks WHERE note_id=r.source_note_id AND parent_block_id=r.source_id ORDER BY sort,block_id LIMIT 1)
    END,block.text_preview,source.content,'')
  FROM refs r
  LEFT JOIN note_blocks block ON r.source_type='note_block' AND block.block_id=r.source_id
  LEFT JOIN notes note ON note.id=r.source_note_id
  LEFT JOIN sources source ON r.source_type='card' AND source.id=r.source_id
  ORDER BY r.created_at DESC`, targetType, targetID, targetType, targetID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []EntityBacklink{}
	for rows.Next() {
		var sourceType, sourceID, kind, title, preview string
		var sourceNote sql.NullString
		if err = rows.Scan(&sourceType, &sourceID, &sourceNote, &kind, &title, &preview); err != nil {
			return nil, err
		}
		items = append(items, EntityBacklink{SourceType: sourceType, SourceID: sourceID, SourceNoteID: nullableString(sourceNote), TargetType: targetType, TargetID: targetID, Kind: kind, SourceTitle: title, SourcePreview: preview})
	}
	return items, rows.Err()
}

func (repository *Repository) LoadCardReferences(cardID string) ([]CardReference, error) {
	if cardID == "" {
		return nil, ErrInvalidReference
	}
	rows, err := repository.db.Query(`SELECT r.target_type,r.target_id,r.reference_kind,target.title,target.content,block.note_id,block.text_preview,note.title FROM entity_references r LEFT JOIN note_blocks block ON r.target_type='note_block' AND block.block_id=r.target_id LEFT JOIN cards note ON note.id=block.note_id LEFT JOIN cards target ON r.target_type IN ('note','card') AND target.id=r.target_id WHERE r.source_type='card' AND r.source_id=? ORDER BY r.created_at,r.target_id LIMIT 200`, cardID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []CardReference{}
	for rows.Next() {
		var targetType, targetID, kind string
		var title, content, noteID, blockPreview, noteTitle sql.NullString
		if err = rows.Scan(&targetType, &targetID, &kind, &title, &content, &noteID, &blockPreview, &noteTitle); err != nil {
			return nil, err
		}
		preview := content.String
		if len([]rune(preview)) > 180 {
			preview = string([]rune(preview)[:180])
		}
		target := ReferenceTarget{TargetType: targetType, TargetID: targetID, Title: title.String, Preview: preview}
		if targetType == "note_block" {
			target.NoteID = nullableString(noteID)
			target.Title = noteTitle.String
			target.Preview = blockPreview.String
		} else if targetType == "note" {
			n := targetID
			target.NoteID = &n
		}
		if kind != "embed" && kind != "task_binding" && kind != "supporting_note" && kind != "outcome_note" && kind != "related" {
			kind = "inline"
		}
		items = append(items, CardReference{ReferenceTarget: target, CardID: cardID, Kind: kind})
	}
	return items, rows.Err()
}

func (repository *Repository) ResolveReferenceTarget(targetType, targetID string) (*ReferenceLocation, error) {
	if !validReferenceTarget(targetType) || targetID == "" {
		return nil, ErrInvalidReference
	}
	var id, title, content, cardType, lifecycle, kanbanID, kanbanStatus string
	var deleted, noteArchived, projectID, projectArchived, projectDeleted, blockID, blockPreview sql.NullString
	// Resolve the ID independently of the outer join so SQLite can seek
	// directly into both branches of the cards view.
	err := repository.db.QueryRow(`SELECT c.id,c.title,c.content,c.card_type,c.lifecycle_status,c.deleted_at,c.note_archived_at,b.id,COALESCE(b.project_id,''),b.status,p.archived_at,p.deleted_at,nb.block_id,nb.text_preview FROM cards c JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id LEFT JOIN note_blocks nb ON ?='note_block' AND nb.note_id=c.id AND nb.block_id=?
		WHERE c.id=CASE WHEN ?='note_block' THEN (SELECT note_id FROM note_blocks WHERE block_id=?) ELSE ? END
		AND (?<>'note_block' OR nb.block_id IS NOT NULL) LIMIT 1`, targetType, targetID, targetType, targetID, targetID, targetType).Scan(&id, &title, &content, &cardType, &lifecycle, &deleted, &noteArchived, &kanbanID, &projectID, &kanbanStatus, &projectArchived, &projectDeleted, &blockID, &blockPreview)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	isDeleted := deleted.Valid || projectDeleted.Valid || lifecycle == "deleted" || kanbanStatus == "deleted"
	isArchived := !isDeleted && (noteArchived.Valid || projectArchived.Valid || lifecycle == "archived" || kanbanStatus == "archived")
	kind := "task"
	var noteID *string
	if cardType == "note" {
		kind = "note"
		n := id
		noteID = &n
	}
	location := &ReferenceLocation{TargetType: targetType, TargetID: targetID, CardID: id, NoteID: noteID, Title: title, Content: content, KanbanID: kanbanID, CardKind: kind, Lifecycle: "active", Navigable: true}
	if projectID.Valid && projectID.String != "" {
		location.ProjectID = &projectID.String
	}
	if targetType == "note_block" {
		location.BlockID = &targetID
		location.Content = blockPreview.String
	}
	if isDeleted {
		location.Lifecycle = "deleted"
		location.Navigable = false
	} else if isArchived {
		location.Lifecycle = "archived"
		location.Navigable = false
	}
	return location, nil
}

func (repository *Repository) SetCardReference(cardID, targetType, targetID string, add bool) (bool, error) {
	return repository.SetCardReferenceCommand("", cardID, targetType, targetID, add, "")
}

func (repository *Repository) SetCardReferenceCommand(commandID string, cardID, targetType, targetID string, add bool, kind string) (bool, error) {
	switch kind {
	case "", "inline", "embed", "supporting_note", "outcome_note", "related":
	default:
		return false, ErrInvalidReference
	}
	if add && (kind == "supporting_note" || kind == "outcome_note") && targetType == "card" {
		return false, ErrInvalidReference
	}
	if !repository.writable || cardID == "" || targetID == "" || !validReferenceTarget(targetType) {
		return false, ErrInvalidReference
	}
	tx, err := repository.db.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	receipt, err := beginReceipt(tx, commandID, "SetCardReference", cardID, targetType, targetID, add, kind)
	if err != nil || receipt.replay {
		return receipt.replay, err
	}
	var cardType string
	if err = tx.QueryRow(`SELECT card_type FROM cards WHERE id=? AND deleted_at IS NULL AND lifecycle_status='normal'`, cardID).Scan(&cardType); err != nil || cardType != "task" {
		return false, ErrInvalidReference
	}
	if add {
		if kind == "" {
			kind = "inline"
		}
		var exists bool
		if targetType == "note_block" {
			err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM note_blocks WHERE block_id=?)`, targetID).Scan(&exists)
		} else {
			err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM cards WHERE id=? AND deleted_at IS NULL AND lifecycle_status='normal' AND (?='card' OR card_type='note'))`, targetID, targetType).Scan(&exists)
		}
		if err != nil || !exists {
			return false, ErrInvalidReference
		}
		_, err = tx.Exec(`INSERT OR IGNORE INTO entity_references(source_type,source_id,source_note_id,target_type,target_id,reference_kind,created_at) VALUES('card',?,NULL,?,?,?,?)`, cardID, targetType, targetID, kind, time.Now().UTC().Format(time.RFC3339Nano))
	} else {
		_, err = tx.Exec(`DELETE FROM entity_references WHERE source_type='card' AND source_id=? AND target_type=? AND target_id=? AND (?='' OR reference_kind=?)`, cardID, targetType, targetID, kind, kind)
	}
	if err != nil {
		return false, fmt.Errorf("set reference: %w", err)
	}
	for _, relation := range []string{"supporting_note", "outcome_note", "related"} {
		if relation == kind || (!add && kind == "") {
			if err = syncCardRelationTx(tx, cardID, targetType, targetID, relation, add); err != nil {
				return false, err
			}
		}
	}
	if _, err = tx.Exec(`UPDATE cards SET reference_count=(SELECT COUNT(*) FROM entity_references WHERE source_type='card' AND source_id=?) WHERE id=?`, cardID, cardID); err != nil {
		return false, err
	}
	return receipt.commit(tx)
}

// Semantic relations are shared entities. Keep a peer's existing identity
// when reviving a tombstone, even if it predates the deterministic ID.
func syncCardRelationTx(tx *sql.Tx, source, targetType, target, kind string, add bool) error {
	var id, created string
	var revision, version int64
	var deleted sql.NullString
	err := tx.QueryRow(`SELECT id,created_at,sync_revision,record_version,deleted_at FROM card_relations
 WHERE source_card_id=? AND target_type=? AND target_id=? AND relation_kind=?`, source, targetType, target, kind).Scan(&id, &created, &revision, &version, &deleted)
	now := time.Now().UTC().Format(time.RFC3339Nano)
	op := "patch"
	var tombstone any
	if !add {
		tombstone = now
	}
	switch {
	case errors.Is(err, sql.ErrNoRows):
		if !add {
			return nil
		}
		op = "upsert"
		id = "relation-v1:" + source + ":" + targetType + ":" + target + ":" + kind
		created = now
		_, err = tx.Exec(`INSERT INTO card_relations(id,source_card_id,target_type,target_id,relation_kind,created_at,updated_at)
 VALUES(?,?,?,?,?,?,?)`, id, source, targetType, target, kind, created, now)
	case err != nil:
		return err
	case add != deleted.Valid:
		return nil
	default:
		_, err = tx.Exec(`UPDATE card_relations SET deleted_at=?,updated_at=?,record_version=record_version+1 WHERE id=?`, tombstone, now, id)
	}
	if err != nil {
		return err
	}
	return enqueueGenericSync(tx, "card_relation", id, op, map[string]any{"sourceCardId": source, "targetType": targetType, "targetId": target,
		"relationKind": kind, "deletedAt": tombstone, "createdAt": created, "updatedAt": now}, revision, version+1)
}
