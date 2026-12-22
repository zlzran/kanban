package workspace

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"reflect"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
)

var versionImageURL = regexp.MustCompile(`(?i)yishankanban-attachment://image/([a-f0-9]{64}\.(png|jpg|gif|webp|avif))`)

func noteVersionAssets(document, markdown string) string {
	names := []string{}
	seen := map[string]bool{}
	for _, source := range []string{document, markdown} {
		for _, match := range versionImageURL.FindAllStringSubmatch(source, -1) {
			name := strings.ToLower(match[1])
			if !seen[name] {
				seen[name] = true
				names = append(names, name)
			}
		}
	}
	sort.Strings(names)
	encoded, _ := json.Marshal(names)
	return string(encoded)
}

type NoteDocument struct {
	NoteID              string         `json:"noteId"`
	Format              string         `json:"format"`
	SchemaVersion       int64          `json:"schemaVersion"`
	Document            map[string]any `json:"document"`
	MarkdownProjection  string         `json:"markdownProjection"`
	PlainTextProjection string         `json:"plainTextProjection"`
	Revision            int64          `json:"revision"`
	UpdatedAt           string         `json:"updatedAt"`
	RecordVersion       int64          `json:"recordVersion"`
	SyncRevision        int64          `json:"syncRevision"`
}

type NoteDocumentMutationResult struct {
	Document NoteDocument `json:"document"`
	Event    *ChangeEvent `json:"event"`
}

type noteSyncBlock struct {
	ID, NoteID, Type, JSON, UpdatedAt string
	ParentID, DeletedAt               *string
	Sort                              float64
	RecordVersion, SyncRevision       int64
}

func (repository *Repository) LoadNoteDocument(noteID string) (NoteDocument, error) {
	return readNoteDocument(repository.db, noteID)
}

func (repository *Repository) SaveNoteDocument(commandID, noteID string, expectedRevision int64,
	document map[string]any) (NoteDocumentMutationResult, error) {
	if !repository.writable {
		return NoteDocumentMutationResult{}, ErrReadOnly
	}
	if !validCommandID(commandID) || noteID == "" || expectedRevision < 0 {
		return NoteDocumentMutationResult{}, ErrInvalidTaskCard
	}
	tx, err := repository.db.BeginTx(context.Background(), nil)
	if err != nil {
		return NoteDocumentMutationResult{}, err
	}
	defer tx.Rollback()
	var stored string
	if err = tx.QueryRow(`SELECT response_json FROM kernel_commands WHERE command_id=?`, commandID).Scan(&stored); err == nil {
		var result NoteDocumentMutationResult
		if json.Unmarshal([]byte(stored), &result) != nil {
			return NoteDocumentMutationResult{}, ErrConflict
		}
		return result, nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		return NoteDocumentMutationResult{}, err
	}
	rows, err := flattenSyncedNoteDocument(noteID, document)
	if err != nil {
		return NoteDocumentMutationResult{}, err
	}
	markdown, plain := projectSyncedNoteDocument(document)
	var boardID, cardType, kind, cardContent string
	var cardRecordVersion, cardSyncRevision int64
	var projectID sql.NullString
	if err = tx.QueryRow(`SELECT c.board_id,c.card_type,c.kind,c.content,c.record_version,c.sync_revision,b.project_id FROM cards c
		LEFT JOIN boards b ON b.id=c.board_id WHERE c.id=?`, noteID).Scan(&boardID, &cardType, &kind, &cardContent,
		&cardRecordVersion, &cardSyncRevision, &projectID); errors.Is(err, sql.ErrNoRows) {
		return NoteDocumentMutationResult{}, ErrNotFound
	} else if err != nil {
		return NoteDocumentMutationResult{}, err
	}
	if cardType != "note" && kind != "note" {
		return NoteDocumentMutationResult{}, ErrInvalidTaskCard
	}
	current, currentErr := readNoteDocumentTx(tx, noteID)
	if errors.Is(currentErr, sql.ErrNoRows) {
		return NoteDocumentMutationResult{}, ErrNotFound
	}
	if currentErr != nil {
		return NoteDocumentMutationResult{}, currentErr
	}
	currentRevision := current.Revision
	if currentRevision != expectedRevision {
		return NoteDocumentMutationResult{}, ErrConflict
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	var lastAutomatic sql.NullString
	if queryErr := tx.QueryRow(`SELECT created_at FROM note_versions WHERE note_id=? AND kind='automatic'
		ORDER BY created_at DESC,id DESC LIMIT 1`, noteID).Scan(&lastAutomatic); queryErr != nil && !errors.Is(queryErr, sql.ErrNoRows) {
		return NoteDocumentMutationResult{}, queryErr
	}
	shouldCapture := !lastAutomatic.Valid
	if lastAutomatic.Valid {
		if parsed, parseErr := time.Parse(time.RFC3339Nano, lastAutomatic.String); parseErr != nil || time.Since(parsed) >= 10*time.Minute {
			shouldCapture = true
		}
	}
	if shouldCapture && len(current.Document) > 0 {
		format, schemaVersion, previousJSON, previousMarkdown, previousPlain, previousRevision := current.Format, current.SchemaVersion,
			nullableDocumentJSON(current.Document), current.MarkdownProjection, current.PlainTextProjection, current.Revision
		raw, _ := previousJSON.(string)
		contentHash := format + ":" + raw + ":" + previousMarkdown
		if _, err = tx.Exec(`INSERT INTO note_versions(id,note_id,format,schema_version,document_json,markdown,plain_text,
			source_revision,kind,name,pinned,content_hash,asset_manifest_json,created_at) VALUES(?,?,?,?,?,?,?,?, 'automatic',NULL,0,?,?,?)`,
			uuid.NewString(), noteID, format, schemaVersion, previousJSON, previousMarkdown, previousPlain, previousRevision, contentHash, noteVersionAssets(raw, previousMarkdown), now); err != nil {
			return NoteDocumentMutationResult{}, err
		}
		if _, err = tx.Exec(`DELETE FROM note_versions WHERE pinned=0 AND created_at<?`, time.Now().UTC().Add(-30*24*time.Hour).Format(time.RFC3339Nano)); err != nil {
			return NoteDocumentMutationResult{}, err
		}
	}
	documentJSON, _ := json.Marshal(document)
	if _, err = tx.Exec(`INSERT INTO note_documents(note_id,format,schema_version,document_json,markdown_projection,
		plain_text_projection,revision,updated_at,record_version,sync_revision)
		VALUES(?,'blocks_v1',1,?,?,?,?, ?,1,0)
		ON CONFLICT(note_id) DO UPDATE SET format='blocks_v1',schema_version=1,document_json=excluded.document_json,
		markdown_projection=excluded.markdown_projection,plain_text_projection=excluded.plain_text_projection,
		revision=excluded.revision,updated_at=excluded.updated_at,record_version=note_documents.record_version+1`,
		noteID, string(documentJSON), markdown, plain, currentRevision+1, now); err != nil {
		return NoteDocumentMutationResult{}, err
	}
	existing, err := readNoteSyncBlocks(tx, noteID)
	if err != nil {
		return NoteDocumentMutationResult{}, err
	}
	live := map[string]bool{}
	var replica sql.NullString
	_ = tx.QueryRow(`SELECT value FROM metadata WHERE key='replica_id'`).Scan(&replica)
	for _, row := range rows {
		live[row.ID] = true
		encoded, _ := json.Marshal(row.Block)
		previous, found := existing[row.ID]
		sameContent := found && previous.JSON == string(encoded)
		if found && !sameContent {
			var prior map[string]any
			sameContent = json.Unmarshal([]byte(previous.JSON), &prior) == nil && reflect.DeepEqual(prior, row.Block)
		}
		if found && stringPointerEqual(previous.ParentID, row.ParentID) && previous.Type == row.Block["type"] &&
			previous.Sort == row.Sort && sameContent && previous.DeletedAt == nil {
			continue
		}
		if _, err = tx.Exec(`INSERT INTO note_block_sync(block_id,note_id,parent_block_id,block_type,sort,block_json,deleted_at,
			updated_at,record_version,sync_revision,last_modified_device_id) VALUES(?,?,?,?,?,?,NULL,?,1,0,?)
			ON CONFLICT(block_id) DO UPDATE SET note_id=excluded.note_id,parent_block_id=excluded.parent_block_id,
			block_type=excluded.block_type,sort=excluded.sort,block_json=excluded.block_json,deleted_at=NULL,
			updated_at=excluded.updated_at,record_version=note_block_sync.record_version+1,
			last_modified_device_id=excluded.last_modified_device_id`, row.ID, noteID, nullableStringValue(row.ParentID),
			row.Block["type"], row.Sort, string(encoded), now, nullableArgument(replica)); err != nil {
			return NoteDocumentMutationResult{}, err
		}
		payload := map[string]any{"updatedAt": now}
		operation, revision, version := "patch", int64(0), int64(1)
		if !found {
			operation = "upsert"
			payload = map[string]any{"noteId": noteID, "parentBlockId": nullableStringValue(row.ParentID),
				"blockType": row.Block["type"], "sort": row.Sort, "block": row.Block, "deletedAt": nil, "updatedAt": now}
		} else {
			revision, version = previous.SyncRevision, previous.RecordVersion+1
			if !stringPointerEqual(previous.ParentID, row.ParentID) {
				payload["parentBlockId"] = nullableStringValue(row.ParentID)
			}
			if previous.Type != row.Block["type"] {
				payload["blockType"] = row.Block["type"]
			}
			if previous.Sort != row.Sort {
				payload["sort"] = row.Sort
			}
			if !sameContent {
				payload["block"] = row.Block
			}
			if previous.DeletedAt != nil {
				payload["deletedAt"] = nil
			}
		}
		if err = enqueueGenericSync(tx, "note_block", row.ID, operation, payload, revision, version); err != nil {
			return NoteDocumentMutationResult{}, err
		}
	}
	for id, previous := range existing {
		if live[id] || previous.DeletedAt != nil {
			continue
		}
		if _, err = tx.Exec(`UPDATE note_block_sync SET deleted_at=?,updated_at=?,record_version=record_version+1,
			last_modified_device_id=? WHERE block_id=? AND deleted_at IS NULL`, now, now, nullableArgument(replica), id); err != nil {
			return NoteDocumentMutationResult{}, err
		}
		if err = enqueueGenericSync(tx, "note_block", id, "patch", map[string]any{"deletedAt": now, "updatedAt": now},
			previous.SyncRevision, previous.RecordVersion+1); err != nil {
			return NoteDocumentMutationResult{}, err
		}
	}
	if err = rebuildSyncedNoteIndexes(tx, noteID, document, markdown, now); err != nil {
		return NoteDocumentMutationResult{}, err
	}
	if markdown != cardContent {
		result, updateErr := tx.Exec(`UPDATE cards SET content=?,updated_at=?,record_version=record_version+1
			WHERE id=?`, markdown, now, noteID)
		if updateErr != nil {
			return NoteDocumentMutationResult{}, updateErr
		}
		if changed, _ := result.RowsAffected(); changed != 1 {
			return NoteDocumentMutationResult{}, ErrConflict
		}
		if err = enqueueGenericSync(tx, "card", noteID, "patch",
			map[string]any{"content": markdown, "updatedAt": now}, cardSyncRevision, cardRecordVersion+1); err != nil {
			return NoteDocumentMutationResult{}, err
		}
	}
	updated, err := readNoteDocumentTx(tx, noteID)
	if err != nil {
		return NoteDocumentMutationResult{}, err
	}
	documentOperation := "patch"
	payload := map[string]any{"format": "blocks_v1", "schemaVersion": 1, "updatedAt": now}
	if currentErr != nil {
		documentOperation = "upsert"
	}
	if err = enqueueGenericSync(tx, "note_document", noteID, documentOperation, payload,
		updated.SyncRevision, updated.RecordVersion); err != nil {
		return NoteDocumentMutationResult{}, err
	}
	event, err := insertScopedEvent(tx, commandID, "note_document", noteID, "updated", []string{"document"}, projectID,
		sql.NullString{String: boardID, Valid: boardID != ""}, now)
	if err != nil {
		return NoteDocumentMutationResult{}, err
	}
	result := NoteDocumentMutationResult{Document: updated, Event: event}
	response, _ := json.Marshal(result)
	if _, err = tx.Exec(`INSERT INTO kernel_commands(command_id,response_json,created_at) VALUES(?,?,?)`, commandID, string(response), now); err != nil {
		return NoteDocumentMutationResult{}, err
	}
	if err = tx.Commit(); err != nil {
		return NoteDocumentMutationResult{}, err
	}
	return result, nil
}

func nullableDocumentJSON(document map[string]any) any {
	if len(document) == 0 {
		return nil
	}
	encoded, err := json.Marshal(document)
	if err != nil {
		return nil
	}
	return string(encoded)
}

func readNoteDocument(query interface{ QueryRow(string, ...any) *sql.Row }, noteID string) (NoteDocument, error) {
	return readNoteDocumentTx(query, noteID)
}

func readNoteDocumentTx(query interface{ QueryRow(string, ...any) *sql.Row }, noteID string) (NoteDocument, error) {
	var result NoteDocument
	var raw sql.NullString
	err := query.QueryRow(`SELECT note_id,format,schema_version,document_json,markdown_projection,plain_text_projection,
		revision,updated_at,record_version,sync_revision FROM note_documents WHERE note_id=?`, noteID).
		Scan(&result.NoteID, &result.Format, &result.SchemaVersion, &raw, &result.MarkdownProjection,
			&result.PlainTextProjection, &result.Revision, &result.UpdatedAt, &result.RecordVersion, &result.SyncRevision)
	if err != nil {
		return result, err
	}
	if raw.Valid && json.Unmarshal([]byte(raw.String), &result.Document) != nil {
		return NoteDocument{}, ErrInvalidTaskCard
	}
	if result.Format != "blocks_v1" || !raw.Valid || result.Document == nil {
		return NoteDocument{}, ErrInvalidTaskCard
	}
	return result, nil
}

func readNoteSyncBlocks(tx *sql.Tx, noteID string) (map[string]noteSyncBlock, error) {
	rows, err := tx.Query(`SELECT block_id,note_id,parent_block_id,block_type,sort,block_json,deleted_at,updated_at,
		record_version,sync_revision FROM note_block_sync WHERE note_id=?`, noteID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := map[string]noteSyncBlock{}
	for rows.Next() {
		var row noteSyncBlock
		var parent, deleted sql.NullString
		if err = rows.Scan(&row.ID, &row.NoteID, &parent, &row.Type, &row.Sort, &row.JSON, &deleted,
			&row.UpdatedAt, &row.RecordVersion, &row.SyncRevision); err != nil {
			return nil, err
		}
		row.ParentID, row.DeletedAt = nullableString(parent), nullableString(deleted)
		result[row.ID] = row
	}
	return result, rows.Err()
}

func stringPointerEqual(left, right *string) bool {
	if left == nil || right == nil {
		return left == nil && right == nil
	}
	return *left == *right
}
