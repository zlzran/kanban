package workspace

import (
	"database/sql"
	"encoding/json"
	"slices"
	"strings"
	"time"
)

type HistoryCursor struct {
	ID        string `json:"id"`
	CreatedAt string `json:"createdAt"`
}
type NoteHistoryRequest struct {
	NoteID string         `json:"noteId"`
	Action string         `json:"action"`
	ID     string         `json:"id,omitempty"`
	Pinned *bool          `json:"pinned,omitempty"`
	Name   string         `json:"name,omitempty"`
	Limit  int            `json:"limit,omitempty"`
	Cursor *HistoryCursor `json:"cursor,omitempty"`
}
type HistoryVersion struct {
	HistoryCursor
	NoteID   string          `json:"noteId"`
	Format   string          `json:"format"`
	Schema   int             `json:"schemaVersion"`
	Document json.RawMessage `json:"document"`
	Markdown string          `json:"markdown"`
	Plain    string          `json:"plainText"`
	Revision int64           `json:"sourceRevision"`
	Kind     string          `json:"kind"`
	Name     *string         `json:"name"`
	Pinned   bool            `json:"pinned"`
	Assets   []string        `json:"assetNames"`
}
type HistoryPage struct {
	Items   []HistoryVersion `json:"items"`
	Next    *HistoryCursor   `json:"nextCursor"`
	Changed bool             `json:"changed"`
}

func (r *Repository) NoteHistory(q NoteHistoryRequest) (HistoryPage, error) {
	page := HistoryPage{Items: []HistoryVersion{}}
	if r.hasSettings {
		p, e := readPolicy(r.db)
		if e != nil {
			return page, e
		}
		if len(p.IDs) > 0 && !r.allows(p) {
			var project string
			if r.db.QueryRow("SELECT b.project_id FROM cards c JOIN boards b ON b.id=c.board_id WHERE c.id=?", q.NoteID).Scan(&project) != nil || slices.Contains(p.IDs, project) {
				return page, ErrNotFound
			}
		}
	}
	if q.NoteID == "" {
		return page, ErrInvalidTaskCard
	}
	if q.Action != "list" && !r.writable {
		return page, ErrReadOnly
	}
	if q.Action != "list" && q.ID == "" {
		return page, ErrInvalidTaskCard
	}
	if q.Action == "pin" || q.Action == "delete" || q.Action == "rename" {
		var result sql.Result
		var err error
		if q.Action == "rename" {
			result, err = r.db.Exec("UPDATE note_versions SET name=NULLIF(?, '') WHERE id=? AND note_id=?", truncateRunes(strings.TrimSpace(q.Name), 120), q.ID, q.NoteID)
		} else if q.Action == "pin" {
			if q.Pinned == nil {
				return page, ErrInvalidTaskCard
			}
			result, err = r.db.Exec("UPDATE note_versions SET pinned=? WHERE id=? AND note_id=?", *q.Pinned, q.ID, q.NoteID)
		} else {
			result, err = r.db.Exec("DELETE FROM note_versions WHERE id=? AND note_id=? AND pinned=0", q.ID, q.NoteID)
		}
		if err != nil {
			return page, err
		}
		n, err := result.RowsAffected()
		page.Changed = n == 1
		return page, err
	}
	if q.Action != "list" && q.Action != "capture" {
		return page, ErrInvalidTaskCard
	}
	tx, err := r.db.Begin()
	if err != nil {
		return page, err
	}
	defer tx.Rollback()
	where := "note_id=?"
	args := []any{q.NoteID}
	limit := boundedGlobalLimit(q.Limit, 30, 100)
	if q.Action == "capture" {
		doc, e := readNoteDocumentTx(tx, q.NoteID)
		if e != nil {
			return page, e
		}
		data, e := json.Marshal(doc.Document)
		if e != nil {
			return page, e
		}
		name := truncateRunes(strings.TrimSpace(q.Name), 120)
		now := time.Now().UTC()
		_, err = tx.Exec(`INSERT INTO note_versions(id,note_id,format,schema_version,document_json,markdown,plain_text,source_revision,kind,name,pinned,content_hash,asset_manifest_json,created_at) VALUES(?,?,?,?,?,?,?,?,'manual',NULLIF(?,''),1,?,?,?) ON CONFLICT(id) DO NOTHING`, q.ID, q.NoteID, doc.Format, doc.SchemaVersion, string(data), doc.MarkdownProjection, doc.PlainTextProjection, doc.Revision, name, doc.Format+":"+string(data)+":"+doc.MarkdownProjection, noteVersionAssets(string(data), doc.MarkdownProjection), now.Format(time.RFC3339Nano))
		if err != nil {
			return page, err
		}
		if _, err = tx.Exec("DELETE FROM note_versions WHERE pinned=0 AND created_at<?", now.Add(-30*24*time.Hour).Format(time.RFC3339Nano)); err != nil {
			return page, err
		}
		where += " AND id=?"
		args = append(args, q.ID)
		page.Changed = true
	} else if q.Cursor != nil {
		where += " AND (created_at,id)<(?,?)"
		args = append(args, q.Cursor.CreatedAt, q.Cursor.ID)
	}
	rows, err := tx.Query(`SELECT id,created_at,format,schema_version,document_json,markdown,plain_text,source_revision,kind,name,pinned,asset_manifest_json FROM note_versions WHERE `+where+" ORDER BY created_at DESC,id DESC LIMIT ?", append(args, limit+1)...)
	if err != nil {
		return page, err
	}
	defer rows.Close()
	for rows.Next() {
		if len(page.Items) == limit {
			last := page.Items[limit-1].HistoryCursor
			page.Next = &last
			break
		}
		v := HistoryVersion{NoteID: q.NoteID}
		var data, manifest string
		if err = rows.Scan(&v.ID, &v.CreatedAt, &v.Format, &v.Schema, &data, &v.Markdown, &v.Plain, &v.Revision, &v.Kind, &v.Name, &v.Pinned, &manifest); err != nil {
			return page, err
		}
		if v.Format != "blocks_v1" || !json.Valid([]byte(data)) {
			return page, ErrInvalidTaskCard
		}
		v.Document = json.RawMessage(data)
		if json.Unmarshal([]byte(manifest), &v.Assets) != nil || v.Assets == nil {
			v.Assets = []string{}
		}
		page.Items = append(page.Items, v)
	}
	if err = rows.Err(); err != nil {
		return page, err
	}
	if err = rows.Close(); err != nil {
		return page, err
	}
	if q.Action == "capture" && len(page.Items) != 1 {
		return page, ErrConflict
	}
	return page, tx.Commit()
}
