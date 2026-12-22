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
		rows, err = repository.db.Query(`SELECT f.block_id,f.note_id,b.text_preview,COALESCE(NULLIF(b.block_name,''),c.title) FROM note_blocks_fts f JOIN note_blocks b ON b.block_id=f.block_id JOIN cards c ON c.id=f.note_id WHERE note_blocks_fts MATCH ? AND c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL ORDER BY rank LIMIT ?`, `"`+strings.ReplaceAll(query, `"`, `""`)+`"`, blockLimit)
	} else {
		pattern := "%" + escapeSearchLike(query) + "%"
		rows, err = repository.db.Query(`SELECT b.block_id,b.note_id,b.text_preview,COALESCE(NULLIF(b.block_name,''),c.title)
			FROM note_blocks b JOIN cards c ON c.id=b.note_id
			WHERE (b.text_preview LIKE ? ESCAPE '\' OR b.block_name LIKE ? ESCAPE '\'
			 OR b.aliases_json LIKE ? ESCAPE '\' OR b.memo LIKE ? ESCAPE '\')
			AND c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL
			ORDER BY c.updated_at DESC,b.note_id,b.sort LIMIT ?`, pattern, pattern, pattern, pattern, blockLimit)
	}
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var id, note, preview, title string
		if err = rows.Scan(&id, &note, &preview, &title); err != nil {
			rows.Close()
			return nil, err
		}
		n := note
		items = append(items, ReferenceTarget{TargetType: "note_block", TargetID: id, NoteID: &n, Title: title, Preview: preview})
	}
	if err = rows.Close(); err != nil {
		return nil, err
	}
	if len(items) < limit {
		rows, err = repository.db.Query(`SELECT c.id,c.title,c.content,c.card_type FROM cards_fts f JOIN cards c ON c.rowid=f.rowid WHERE cards_fts MATCH ? AND c.deleted_at IS NULL AND c.lifecycle_status='normal' AND c.note_archived_at IS NULL AND c.status<>'deleted' ORDER BY c.updated_at DESC LIMIT ?`, `"`+strings.ReplaceAll(query, `"`, `""`)+`"`, limit-len(items))
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		for rows.Next() {
			var id, title, content, cardType string
			if err = rows.Scan(&id, &title, &content, &cardType); err != nil {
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
			items = append(items, ReferenceTarget{TargetType: kind, TargetID: id, NoteID: noteID, Title: title, Preview: content})
		}
	}
	return items, nil
}

func (repository *Repository) LoadBacklinks(targetType, targetID string) ([]EntityBacklink, error) {
	if !validReferenceTarget(targetType) || targetID == "" {
		return nil, ErrInvalidReference
	}
	rows, err := repository.db.Query(`SELECT r.source_type,r.source_id,r.source_note_id,r.reference_kind,COALESCE(note.title,source.title,''),COALESCE(block.text_preview,source.content,'') FROM entity_references r LEFT JOIN note_blocks block ON r.source_type='note_block' AND block.block_id=r.source_id LEFT JOIN cards note ON note.id=r.source_note_id LEFT JOIN cards source ON r.source_type='card' AND source.id=r.source_id WHERE (r.target_type=? AND r.target_id=?) OR (?='note' AND r.target_type='note_block' AND r.target_id IN (SELECT block_id FROM note_blocks WHERE note_id=?)) ORDER BY r.created_at DESC LIMIT 200`, targetType, targetID, targetType, targetID)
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
	err := repository.db.QueryRow(`SELECT c.id,c.title,c.content,c.card_type,c.lifecycle_status,c.deleted_at,c.note_archived_at,b.id,COALESCE(b.project_id,''),b.status,p.archived_at,p.deleted_at,nb.block_id,nb.text_preview FROM cards c JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id LEFT JOIN note_blocks nb ON ?='note_block' AND nb.note_id=c.id AND nb.block_id=? WHERE c.id=CASE WHEN ?='note_block' THEN nb.note_id ELSE ? END AND (?<>'note_block' OR nb.block_id IS NOT NULL) LIMIT 1`, targetType, targetID, targetType, targetID, targetType).Scan(&id, &title, &content, &cardType, &lifecycle, &deleted, &noteArchived, &kanbanID, &projectID, &kanbanStatus, &projectArchived, &projectDeleted, &blockID, &blockPreview)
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
	if !repository.writable || cardID == "" || targetID == "" || !validReferenceTarget(targetType) {
		return false, ErrInvalidReference
	}
	tx, err := repository.db.Begin()
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback() }()
	var cardType string
	if err = tx.QueryRow(`SELECT card_type FROM cards WHERE id=? AND deleted_at IS NULL AND lifecycle_status='normal'`, cardID).Scan(&cardType); err != nil || cardType != "task" {
		return false, ErrInvalidReference
	}
	if add {
		var exists bool
		if targetType == "note_block" {
			err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM note_blocks WHERE block_id=?)`, targetID).Scan(&exists)
		} else {
			err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM cards WHERE id=? AND deleted_at IS NULL AND lifecycle_status='normal' AND (?='card' OR card_type='note'))`, targetID, targetType).Scan(&exists)
		}
		if err != nil || !exists {
			return false, ErrInvalidReference
		}
		_, err = tx.Exec(`INSERT OR IGNORE INTO entity_references(source_type,source_id,source_note_id,target_type,target_id,reference_kind,created_at) VALUES('card',?,NULL,?,?,'inline',?)`, cardID, targetType, targetID, time.Now().UTC().Format(time.RFC3339Nano))
	} else {
		_, err = tx.Exec(`DELETE FROM entity_references WHERE source_type='card' AND source_id=? AND target_type=? AND target_id=?`, cardID, targetType, targetID)
	}
	if err != nil {
		return false, fmt.Errorf("set reference: %w", err)
	}
	if _, err = tx.Exec(`UPDATE cards SET reference_count=(SELECT COUNT(*) FROM entity_references WHERE source_type='card' AND source_id=?) WHERE id=?`, cardID, cardID); err != nil {
		return false, err
	}
	if err = tx.Commit(); err != nil {
		return false, err
	}
	return true, nil
}
