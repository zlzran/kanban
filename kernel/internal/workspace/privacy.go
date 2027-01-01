package workspace

import (
	"crypto/rand"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"
	"unicode/utf16"

	"golang.org/x/crypto/scrypt"
)

const privacyKey = "project_privacy_access"

type PrivacyRequest struct {
	Action      string           `json:"action"`
	Password    string           `json:"password,omitempty"`
	ProjectID   string           `json:"projectId,omitempty"`
	Private     *bool            `json:"isPrivate,omitempty"`
	Answers     []SecurityAnswer `json:"answers,omitempty"`
	NewPassword string           `json:"newPassword,omitempty"`
}
type PrivacyState struct {
	Pending     bool     `json:"pending"`
	Configured  bool     `json:"configured"`
	Unlocked    bool     `json:"unlocked"`
	IDs         []string `json:"privateProjectIds"`
	QuestionIDs []string `json:"securityQuestionIds"`
}
type privacyPolicy struct {
	Version   int                `json:"version"`
	Salt      string             `json:"passwordSalt"`
	Hash      string             `json:"passwordHash"`
	IDs       []string           `json:"privateProjectIds"`
	Questions []securityQuestion `json:"securityQuestions,omitempty"`
}

func decodePolicy(b []byte) (privacyPolicy, error) {
	var p privacyPolicy
	d := json.NewDecoder(strings.NewReader(string(b)))
	d.DisallowUnknownFields()
	if !json.Valid(b) || d.Decode(&p) != nil || p.IDs == nil ||
		!(p.Version == 1 && p.Questions == nil || p.Version == 2 && validQuestions(p.Questions)) {
		return p, ErrInvalidAppState
	}
	salt, e := base64.StdEncoding.DecodeString(p.Salt)
	if e != nil || len(salt) != 16 {
		return p, ErrInvalidAppState
	}
	hash, e := base64.StdEncoding.DecodeString(p.Hash)
	if e != nil || len(hash) != 32 {
		return p, ErrInvalidAppState
	}
	for _, id := range p.IDs {
		if id == "" {
			return p, ErrInvalidAppState
		}
	}
	return p, nil
}

type privacyReader interface{ QueryRow(string, ...any) *sql.Row }

func readPolicy(q privacyReader) (privacyPolicy, error) {
	var b []byte
	err := q.QueryRow("SELECT value_json FROM app_state WHERE key=?", privacyKey).Scan(&b)
	if errors.Is(err, sql.ErrNoRows) {
		return privacyPolicy{IDs: []string{}}, nil
	}
	if err != nil {
		return privacyPolicy{}, err
	}
	return decodePolicy(b)
}
func writePolicy(tx *sql.Tx, p privacyPolicy) error {
	now := time.Now().UTC().Format(time.RFC3339Nano)
	b, err := json.Marshal(p)
	if err != nil {
		return err
	}
	if _, err = decodePolicy(b); err != nil {
		return err
	}
	var version, revision int64
	if err = tx.QueryRow(`INSERT INTO app_state(key,value_json,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET
 value_json=excluded.value_json,updated_at=excluded.updated_at,record_version=app_state.record_version+1 RETURNING record_version,sync_revision`, privacyKey, string(b), now).Scan(&version, &revision); err != nil {
		return err
	}
	var v2 bool
	if err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM metadata WHERE key='sync_protocol' AND value IN ('2','2.1','2-stage'))").Scan(&v2); err != nil {
		return err
	}
	if v2 {
		_, err = tx.Exec(queuePolicy, time.Now().UnixMilli())
		return err
	}
	return enqueueGenericSync(tx, "app_state", privacyKey, "upsert", map[string]any{"value": p, "updatedAt": now}, revision, version)
}

// Import only the legacy password and project list here. Promote matching
// recovery verifiers after successful authentication, never on a remote apply.
func (r *Repository) preparePrivacy() error {
	var exists bool
	if err := r.db.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='app_state')").Scan(&exists); err != nil || !exists {
		return err
	}
	r.hasSettings = true
	if !r.writable {
		return nil
	}
	var needed bool
	if err := r.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM app_state WHERE key='project_privacy') AND NOT EXISTS(SELECT 1 FROM app_state WHERE key=?)`, privacyKey).Scan(&needed); err != nil || !needed {
		return err
	}
	tx, err := r.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	current, err := readPolicy(tx)
	if err != nil || current.Version != 0 {
		return err
	}
	var legacy privacyPolicy
	var b []byte
	if err = tx.QueryRow("SELECT value_json FROM app_state WHERE key='project_privacy'").Scan(&b); err != nil {
		return err
	}
	if json.Unmarshal(b, &legacy) != nil {
		return ErrInvalidAppState
	}
	legacy.Version = 1
	legacy.Questions = nil
	if err = writePolicy(tx, legacy); err != nil {
		return err
	}
	return tx.Commit()
}

func (r *Repository) allows(p privacyPolicy) bool {
	return p.Hash != "" && r.unlockedPolicy.Load() == p.Hash
}
func (r *Repository) PrivacyAccess(q PrivacyRequest) (PrivacyState, error) {
	r.privacyMu.Lock()
	defer r.privacyMu.Unlock()
	var result PrivacyState
	if q.Action == "lock" {
		r.unlockedPolicy.Store("")
	}
	p, err := readPolicy(r.db)
	if err != nil {
		return result, err
	}
	var pending bool
	if r.v2 != nil {
		if err = r.db.QueryRow("SELECT EXISTS(SELECT 1 FROM v2_inbox WHERE reason='privacy' AND due<0)").Scan(&pending); err != nil {
			return result, err
		}
	}
	switch q.Action {
	case "approve":
		if !pending || p.Version != 0 && !r.allows(p) {
			return result, ErrInvalidAppState
		}
		if err = r.approveNextPolicy(q.Password); err != nil {
			return result, err
		}
		p, err = readPolicy(r.db)
		if err != nil {
			return result, err
		}
		if err = r.db.QueryRow("SELECT EXISTS(SELECT 1 FROM v2_inbox WHERE reason='privacy' AND due<0)").Scan(&pending); err != nil {
			return result, err
		}
		r.unlockedPolicy.Store(p.Hash)

	case "state", "lock":
	case "recover", "questions", "changePassword":
		if pending || !r.writable {
			return result, ErrInvalidAppState
		}
		p, err = r.updateCredentials(p, q)
		if err != nil {
			return result, err
		}
		r.unlockedPolicy.Store(p.Hash)
	case "unlock", "setup":
		if pending && q.Action == "setup" || q.Password == "" || (q.Action == "setup") != (p.Version == 0) {
			return result, ErrInvalidAppState
		}
		var questions []securityQuestion
		salt, _ := base64.StdEncoding.DecodeString(p.Salt)
		if q.Action == "setup" {
			if !r.writable || len(utf16.Encode([]rune(q.Password))) < 8 {
				return result, ErrInvalidAppState
			}
			questions, err = makeQuestions(q.Answers)
			if err != nil {
				return result, err
			}
			salt = make([]byte, 16)
			if _, err = rand.Read(salt); err != nil {
				return result, err
			}
		}
		// Match Node crypto.scrypt defaults used by existing Mac workspaces.
		key, e := scrypt.Key([]byte(q.Password), salt, 16384, 8, 1, 32)
		if e != nil {
			return result, e
		}
		tx, e := r.db.Begin()
		if e != nil {
			return result, e
		}
		defer tx.Rollback()
		latest, e := readPolicy(tx)
		if e != nil || latest.Hash != p.Hash || latest.Salt != p.Salt {
			return result, ErrConflict
		}
		p = latest
		if q.Action == "setup" {
			p.Version, p.Salt, p.Hash = 2, base64.StdEncoding.EncodeToString(salt), base64.StdEncoding.EncodeToString(key)
			p.Questions = questions
			if err = writePolicy(tx, p); err != nil {
				return result, err
			}
		} else {
			expected, _ := base64.StdEncoding.DecodeString(p.Hash)
			if subtle.ConstantTimeCompare(key, expected) != 1 {
				return result, ErrInvalidAppState
			}
			if r.writable && p.Version == 1 && !pending {
				if existing := localQuestions(tx, p); existing != nil {
					p.Version, p.Questions = 2, existing
					if err = writePolicy(tx, p); err != nil {
						return result, err
					}
				}
			}
		}
		if err = tx.Commit(); err != nil {
			return result, err
		}
		r.unlockedPolicy.Store(p.Hash)
	case "set":
		if pending || !r.writable || q.Private == nil || q.ProjectID == "" {
			return result, ErrInvalidAppState
		}
		tx, e := r.db.Begin()
		if e != nil {
			return result, e
		}
		defer tx.Rollback()
		p, e = readPolicy(tx)
		if e != nil || !r.allows(p) {
			return result, ErrConflict
		}
		if e = tx.QueryRow("SELECT 1 FROM projects WHERE id=?", q.ProjectID).Scan(new(int)); e != nil {
			return result, ErrInvalidAppState
		}
		if *q.Private != slices.Contains(p.IDs, q.ProjectID) {
			if *q.Private {
				p.IDs = append(p.IDs, q.ProjectID)
			} else {
				p.IDs = slices.DeleteFunc(p.IDs, func(id string) bool { return id == q.ProjectID })
			}
			if err = writePolicy(tx, p); err != nil {
				return result, err
			}
		}
		if err = tx.Commit(); err != nil {
			return result, err
		}
	default:
		return result, ErrInvalidAppState
	}
	ids := []string{}
	for _, question := range p.Questions {
		ids = append(ids, question.ID)
	}
	return PrivacyState{pending, p.Version != 0, r.allows(p), p.IDs, ids}, nil
}

// All visibility joins belong to the same snapshot as the data. Main is
// mode=ro. Temporary objects are rolled back before returning the connection.
func (r *Repository) scopeSnapshot(tx *sql.Tx) error {
	if !r.hasSettings {
		return nil
	}
	p, err := readPolicy(tx)
	if err != nil {
		return err
	}
	if len(p.IDs) == 0 || r.allows(p) {
		return nil
	}
	ids, _ := json.Marshal(p.IDs)
	if _, err = tx.Exec("PRAGMA query_only=OFF"); err != nil {
		return err
	}
	defer tx.Exec("PRAGMA query_only=ON")
	if _, err = tx.Exec("CREATE TEMP TABLE hidden_projects(id TEXT PRIMARY KEY) WITHOUT ROWID"); err != nil {
		return err
	}
	if _, err = tx.Exec("INSERT OR IGNORE INTO hidden_projects SELECT value FROM json_each(?)", string(ids)); err != nil {
		return err
	}
	items, err := itemMetadataTable(tx)
	if err != nil {
		return err
	}
	owned := ""
	if items == "ys_owned_items" {
		owned = "CREATE TEMP VIEW ys_owned_items AS SELECT * FROM main.ys_owned_items WHERE +board_id IN (SELECT id FROM boards);"
	}
	_, err = tx.Exec(`
 CREATE TEMP VIEW projects AS SELECT * FROM main.projects WHERE id NOT IN hidden_projects;
 CREATE TEMP VIEW boards AS SELECT * FROM main.boards WHERE project_id IS NULL OR project_id NOT IN hidden_projects;
 CREATE TEMP VIEW board_card_metrics AS SELECT * FROM main.board_card_metrics WHERE board_id IN (SELECT id FROM boards);
 CREATE TEMP VIEW cards AS SELECT * FROM main.cards WHERE board_id IN (SELECT id FROM boards);
 -- Visibility is a filter, not a lookup key. Avoid probing every visible
 -- board for each leaf of a recursive parent lookup. Both IDs are TEXT.
 ` + owned + `
 CREATE TEMP VIEW workspace_items AS SELECT rowid,* FROM main.` + items + ` WHERE +board_id IN (SELECT id FROM boards);
 CREATE TEMP VIEW note_documents AS SELECT * FROM main.note_documents item WHERE EXISTS (SELECT 1 FROM workspace_items visible WHERE visible.id=item.note_id);
 CREATE TEMP VIEW note_blocks AS SELECT * FROM main.note_blocks item WHERE EXISTS (SELECT 1 FROM workspace_items visible WHERE visible.id=item.note_id);
 CREATE TEMP VIEW notes AS SELECT * FROM main.notes item WHERE EXISTS (SELECT 1 FROM workspace_items visible WHERE visible.id=item.id);
 CREATE TEMP VIEW focus_records AS SELECT * FROM main.focus_records WHERE (project_id IS NULL OR project_id NOT IN hidden_projects)
 AND (target_type!='card' OR NOT EXISTS (SELECT 1 FROM main.` + items + ` c JOIN main.boards b ON b.id=c.board_id WHERE c.id=target_id AND b.project_id IN hidden_projects))
 AND (target_type!='board' OR NOT EXISTS (SELECT 1 FROM main.boards b WHERE b.id=target_id AND b.project_id IN hidden_projects))
 AND (target_type!='project' OR target_id NOT IN hidden_projects);
 CREATE TEMP VIEW reminders AS SELECT * FROM main.reminders item WHERE EXISTS (SELECT 1 FROM workspace_items visible WHERE visible.id=item.card_id);
 CREATE TEMP VIEW card_reminder_settings AS SELECT * FROM main.card_reminder_settings item WHERE EXISTS (SELECT 1 FROM workspace_items visible WHERE visible.id=item.card_id);
 CREATE TEMP VIEW reminder_activity AS SELECT * FROM main.reminder_activity item WHERE (project_id IS NULL OR project_id NOT IN hidden_projects) AND EXISTS (SELECT 1 FROM workspace_items visible WHERE visible.id=item.card_id);
 CREATE TEMP VIEW note_versions AS SELECT * FROM main.note_versions WHERE note_id IN (SELECT id FROM workspace_items);
 CREATE TEMP VIEW note_block_sync AS SELECT * FROM main.note_block_sync WHERE note_id IN (SELECT id FROM workspace_items);
 CREATE TEMP VIEW sync_conflicts AS SELECT * FROM main.sync_conflicts WHERE CASE entity_type
 WHEN 'project' THEN entity_id NOT IN hidden_projects
 WHEN 'board' THEN entity_id IN (SELECT id FROM boards)
 WHEN 'note_block' THEN entity_id IN (SELECT block_id FROM note_block_sync)
 WHEN 'card_relation' THEN entity_id IN (SELECT id FROM main.card_relations WHERE source_card_id IN (SELECT id FROM workspace_items))
 WHEN 'focus_record' THEN entity_id IN (SELECT id FROM focus_records)
 ELSE entity_type NOT IN ('card','note_document','reminder_settings') OR entity_id IN (SELECT id FROM workspace_items) END;
 CREATE TEMP VIEW entity_references AS SELECT * FROM main.entity_references item WHERE EXISTS (SELECT 1 FROM workspace_items visible WHERE visible.id=COALESCE(item.source_note_id,item.source_id));
 `)
	return err
}

// Today persists local recommendations, so it cannot use a read-only snapshot.
func (r *Repository) visibleNowProjects(requested []string) ([]string, error) {
	if !r.hasSettings {
		return requested, nil
	}
	p, err := readPolicy(r.db)
	if err != nil {
		return nil, err
	}
	if len(p.IDs) == 0 || r.allows(p) {
		return requested, nil
	}
	hidden, _ := json.Marshal(p.IDs)
	selected, _ := json.Marshal(requested)
	rows, err := r.db.Query(`SELECT id FROM projects WHERE id NOT IN (SELECT value FROM json_each(?)) AND (?=0 OR id IN (SELECT value FROM json_each(?)))`, string(hidden), len(requested), string(selected))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	if len(ids) == 0 {
		ids = append(ids, "__no_visible_projects__")
	}
	return ids, rows.Err()
}
