package workspace

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// BuildV2Candidate only accepts a standalone, verified backup and creates
// a private, new candidate. No live file, cloud object or v1 queue is edited.
func BuildV2Candidate(backup, destination, device string) (*SyncStage, error) {
	var manifest map[string]string
	raw, err := os.ReadFile(filepath.Join(backup, "verified.json"))
	if err != nil {
		return nil, err
	}
	if json.Unmarshal(raw, &manifest) != nil || manifest["data.sqlite"] == "" {
		return nil, ErrInvalidWorkspace
	}
	source := filepath.Join(backup, "data.sqlite")
	if _, err = os.Lstat(source + "-wal"); !errors.Is(err, os.ErrNotExist) {
		return nil, ErrInvalidWorkspace
	}
	in, err := os.Open(source)
	if err != nil {
		return nil, err
	}
	defer in.Close()
	if err = os.Mkdir(destination, 0700); err != nil {
		return nil, err
	}
	ready := false
	defer func() {
		if !ready {
			os.RemoveAll(destination)
		}
	}()
	path := filepath.Join(destination, "data.sqlite")
	out, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return nil, err
	}
	hash := sha256.New()
	_, err = io.Copy(io.MultiWriter(out, hash), in)
	if err == nil {
		err = out.Sync()
	}
	if closeErr := out.Close(); err != nil {
		return nil, err
	} else if closeErr != nil {
		return nil, closeErr
	}
	if hex.EncodeToString(hash.Sum(nil)) != manifest["data.sqlite"] {
		return nil, ErrInvalidWorkspace
	}
	s, err := openSyncStage(path, device, true)
	if err != nil {
		return nil, err
	}
	if err = s.seedV2(manifest["data.sqlite"]); err != nil {
		s.Close()
		return nil, err
	}
	if err = s.seedAssets(backup, destination, manifest); err != nil {
		s.Close()
		return nil, err
	}
	ready = true
	return s, nil
}

// The snapshot is a common ancestor. Its zero watermark is strictly below
// every valid post-cutover clock. Never assign historical upload timestamps.
func (s *SyncStage) seedV2(fingerprint string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var unsafe bool
	if err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM v2_fields) OR EXISTS(SELECT 1 FROM sync_inbox WHERE applied_at IS NULL) OR EXISTS(SELECT 1 FROM pragma_foreign_key_check)`).Scan(&unsafe); err != nil {
		return err
	}
	if unsafe {
		return ErrInvalidWorkspace
	}
	if err = seedDocumentBlocks(tx); err != nil {
		return err
	}
	for _, p := range seedQueries {
		// json_each returns SQL numbers for booleans, so recover the original
		// JSON type before writing the canonical field bytes.
		query := `INSERT INTO v2_fields(kind,entity,field,value,wall,logical,replica,op)
 SELECT ?,src.entity,j.key,CAST(CASE j.type WHEN 'true' THEN 'true' WHEN 'false' THEN 'false'
 WHEN 'object' THEN j.value WHEN 'array' THEN j.value ELSE json_quote(j.value) END AS BLOB),
 0,0,'baseline','baseline' FROM (` + p.query + `) src,json_each(src.fields) j`
		if _, err = tx.Exec(query, p.kind); err != nil {
			return fmt.Errorf("seed %s: %w", p.kind, err)
		}
	}
	if err = seedPreferences(tx); err != nil {
		return err
	}
	if _, err = tx.Exec(`INSERT INTO v2_versions SELECT kind,entity,1 FROM v2_fields GROUP BY kind,entity;
 INSERT INTO v2_moves SELECT id,parent_id FROM workspace_items WHERE parent_id<>'';
 INSERT INTO v2_legacy_slots SELECT generated_by_rule_id,CASE WHEN length(trigger_at)=16 THEN trigger_at||':00' ELSE trigger_at END,id FROM workspace_items WHERE repeat_instance=1;`); err != nil {
		return err
	}
	for kind, table := range map[string]string{"card": "workspace_items", "board": "boards", "project": "projects"} {
		_, err = tx.Exec(`INSERT INTO v2_focus_base SELECT ?,id,dm,dp FROM (
 SELECT t.id,t.focus_minutes-coalesce(f.minutes,0) dm,t.pomodoro_count-coalesce(f.pomodoros,0) dp
 FROM `+table+` t LEFT JOIN (SELECT target_id,sum(minutes) minutes,sum(pomodoros) pomodoros FROM focus_records WHERE target_type=? GROUP BY target_id) f ON f.target_id=t.id
 ) WHERE dm<>0 OR dp<>0`, kind, kind)
		if err != nil {
			return err
		}
	}
	if err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM workspace_items i WHERE NOT EXISTS (SELECT 1 FROM v2_fields f WHERE f.kind='card' AND f.entity=i.id AND f.field='position'))
 OR EXISTS(SELECT 1 FROM v2_outbox) OR EXISTS(SELECT 1 FROM v2_fields WHERE NOT json_valid(CAST(value AS TEXT)))`).Scan(&unsafe); err != nil {
		return err
	}
	if unsafe {
		return ErrInvalidWorkspace
	}
	if err = packLegacySlots(tx); err != nil {
		return err
	}
	if _, err = tx.Exec("INSERT INTO metadata(key,value) VALUES('v2_baseline_sha256',?)", fingerprint); err != nil {
		return err
	}
	return tx.Commit()
}
func seedPreferences(tx *sql.Tx) error {
	for _, key := range sharedKeys {
		var raw []byte
		err := tx.QueryRow("SELECT value_json FROM app_state WHERE key=?", key).Scan(&raw)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		var fields map[string]json.RawMessage
		if key == "focus" {
			fields = map[string]json.RawMessage{"session": raw}
		} else if err = json.Unmarshal(raw, &fields); err != nil {
			return err
		}
		kind := "app_state"
		if key == privacyKey {
			if _, err = decodePolicy(raw); err != nil {
				return err
			}
			kind = "privacy"
			fields = map[string]json.RawMessage{"policy": json.RawMessage(`{"previous":"","value":` + string(raw) + "}")}
		}
		for k, v := range fields {
			if key == pageKey && containsString(pageLocal, k) {
				continue
			}
			if kind == "app_state" {
				k = "pref:" + k
			}
			if _, err = tx.Exec("INSERT INTO v2_fields VALUES(?,?,?,?,0,0,'baseline','baseline')", kind, key, k, []byte(v)); err != nil {
				return err
			}
		}
	}
	return nil
}

const lifeSQL = `CASE WHEN deleted_at IS NOT NULL THEN 'deleted' WHEN archived_at IS NOT NULL THEN 'archived' ELSE 'normal' END`

var seedQueries = []struct{ kind, query string }{
	{"project", `SELECT id entity,json_object('title',title,'color',color,'sort',sort,'titleAutoGenerated',json(iif(title_auto_generated,'true','false')),'lifecycle',` + lifeSQL + `) fields FROM projects`},
	{"board", `SELECT id entity,json_object('title',title,'color',color,'titleAutoGenerated',json(iif(title_auto_generated,'true','false')),'executionMode',execution_mode,'placement',json_object('project',coalesce(project_id,''),'order',sort),'lifecycle',CASE WHEN deleted_at IS NOT NULL THEN 'deleted' WHEN status='archived' THEN 'archived' ELSE 'normal' END) fields FROM boards`},
	{"tag", `SELECT id entity,json_object('title',title,'placement',json_object('parent',coalesce(parent_id,''),'order',sort),'deleted',json(iif(deleted_at IS NOT NULL,'true','false'))) fields FROM tags`},
	{"card", `SELECT id entity,json_object('title',title,'titleAutoGenerated',json(iif(title_auto_generated,'true','false')),
 'position',json_object('board',board_id,'parent',coalesce(parent_id,''),'order',sort),
 'flagged',json(iif(flagged,'true','false')),'execution',execution_status,'lifecycle',lifecycle_status,'childMode',child_mode,
 'schedule',json_object('start',available_at,'due',due_at)) fields FROM cards`},
	{"card", `SELECT id entity,json_object('content',content) fields FROM cards WHERE card_type<>'note'`},
	{"card", `SELECT id entity,json_object('type',json_object('kind',card_type)) fields FROM workspace_items WHERE card_type<>'recurrence_rule'`},
	{"card", `SELECT id entity,json_object('type',json_object('kind',card_type,'repeatInterval',repeat_interval,'repeatUnit',repeat_unit,
 'repeatStart',repeat_start,'repeatPolicy',repeat_policy,'repeatWeekdays',json(repeat_weekdays),'repeatMonthDays',json(repeat_month_days),
 'repeatPaused',json(iif(repeat_paused,'true','false')),'repeatPausedAt',repeat_paused_at,'repeatDueEnabled',json(iif(repeat_due_enabled,'true','false')),
 'repeatDueInterval',repeat_due_interval,'repeatDueUnit',repeat_due_unit,'repeatAutoAbandonEnabled',json(iif(repeat_auto_abandon_enabled,'true','false')),
 'repeatAutoAbandonAfter',repeat_auto_abandon_after)) fields FROM workspace_items WHERE card_type='recurrence_rule'`},
	{"card", `SELECT id entity,json_object('occurrence',json_object('rule',generated_by_rule_id,'trigger',trigger_at)) fields FROM workspace_items WHERE repeat_instance=1`},
	{"card", `SELECT id entity,json_object('origin',json_object('note',source_note_id,'block',source_note_block_id,'missing',json(iif(source_note_missing,'true','false')))) fields FROM workspace_items WHERE source_note_id IS NOT NULL`},
	{"card", `SELECT card_id entity,json_object('tag:'||tag_id,json('true')) fields FROM card_tags`},
	{"habit", `SELECT id entity,json_object('title',title,'color',color,'lifecycle',` + lifeSQL + `,'plan',json_object('kind',kind,'targetValue',target_value,'unit',unit,'weekdays',json(weekdays_json),'monthDays',json(month_days_json),'startDate',start_date,'endDate',end_date,'projectId',project_id)) fields FROM habits`},
	{"habit_checkin", `SELECT habit_id||':'||date entity,json_object('entry',json_object('value',value,'completed',json(iif(completed,'true','false')),'note',note,'targetAtCheckin',target_at_checkin,'completedAt',completed_at)) fields FROM habit_checkins`},
	{"card_relation", `SELECT id entity,json_object('link',json_object('sourceCardId',source_card_id,'targetType',target_type,'targetId',target_id,'relationKind',relation_kind),'deleted',json(iif(deleted_at IS NOT NULL,'true','false'))) fields FROM card_relations`},
	{"note_document", `SELECT note_id entity,json_object('format',format) fields FROM note_documents`},
	{"note_block", `SELECT block_id entity,json_object('noteId',note_id,'block',json(block_json),'placement',json_object('parent',coalesce(parent_block_id,''),'order',sort),'deleted',json(iif(deleted_at IS NOT NULL,'true','false'))) fields FROM note_block_sync`},
	{"reminder_settings", `SELECT card_id entity,json_object('specs',json(specs_json)) fields FROM card_reminder_settings`},
	{"focus_record", `SELECT id entity,json_object('credit',json_object('targetType',target_type,'targetId',target_id,'projectId',project_id,'completedAt',completed_at,'minutes',minutes,'pomodoros',pomodoros),'journal',journal,'deleted',json('false')) fields FROM focus_records`},
}

// The v1 sync mirror can contain abandoned edits. Retain the old evidence
// separately and reconstruct live rows from blocks_v1, never from Markdown.
func seedDocumentBlocks(tx *sql.Tx) error {
	if _, err := tx.Exec(`CREATE TABLE v2_prior_note_rows AS SELECT * FROM note_block_sync;
 CREATE TEMP TABLE imported_blocks(id TEXT PRIMARY KEY);
 UPDATE note_block_sync SET deleted_at=updated_at WHERE deleted_at IS NULL;`); err != nil {
		return err
	}
	rows, err := tx.Query("SELECT note_id,document_json,updated_at FROM note_documents ORDER BY note_id")
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id, raw, at string
		if err = rows.Scan(&id, &raw, &at); err != nil {
			return err
		}
		var doc map[string]any
		if err = json.Unmarshal([]byte(raw), &doc); err != nil {
			return err
		}
		blocks, err := flattenSyncedNoteDocument(id, doc)
		if err != nil {
			return err
		}
		for _, block := range blocks {
			if _, err = tx.Exec("INSERT INTO imported_blocks VALUES(?)", block.ID); err != nil {
				return err
			}
			body, err := json.Marshal(block.Block)
			if err != nil {
				return err
			}
			if _, err = tx.Exec(`INSERT INTO note_block_sync(block_id,note_id,parent_block_id,block_type,sort,block_json,deleted_at,updated_at)
 VALUES(?,?,?,?,?,?,NULL,?) ON CONFLICT(block_id) DO UPDATE SET note_id=excluded.note_id,parent_block_id=excluded.parent_block_id,
 block_type=excluded.block_type,sort=excluded.sort,block_json=excluded.block_json,deleted_at=NULL,updated_at=excluded.updated_at`, block.ID, id, block.ParentID, block.Block["type"], block.Sort, string(body), at); err != nil {
				return err
			}
		}
	}
	if err = rows.Err(); err != nil {
		return err
	}
	_, err = tx.Exec("DROP TABLE imported_blocks")
	return err
}

// Restore to a newly created private tree only. Reject symlink components
// and require all images used by nested blocks as well as card projections.
func (s *SyncStage) seedAssets(backup, dest string, manifest map[string]string) error {
	root, err := os.OpenRoot(backup)
	if err != nil {
		return err
	}
	defer root.Close()
	for name, digest := range manifest {
		if name == "data.sqlite" {
			continue
		}
		if !filepath.IsLocal(name) || filepath.Clean(name) != name || name != "workspace.json" && !strings.HasPrefix(name, "assets/") {
			return ErrInvalidWorkspace
		}
		for part := name; part != "."; part = filepath.Dir(part) {
			info, err := root.Lstat(part)
			if err != nil || info.Mode()&os.ModeSymlink != 0 {
				return ErrInvalidWorkspace
			}
		}
		target := filepath.Join(dest, name)
		if err = os.MkdirAll(filepath.Dir(target), 0700); err != nil {
			return err
		}
		if err = restoreAsset(root, name, target, digest); err != nil {
			return err
		}
	}
	names, err := (&Repository{db: s.db}).BootstrapImages()
	if err != nil {
		return err
	}
	for _, name := range names {
		data, err := os.ReadFile(filepath.Join(dest, "assets", "images", name))
		if err != nil {
			return err
		}
		if err = s.AcceptImage(name, data); err != nil {
			return err
		}
	}
	return nil
}
func restoreAsset(root *os.Root, name, target, digest string) error {
	src, err := root.Open(name)
	if err != nil {
		return err
	}
	defer src.Close()
	out, err := os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	h := sha256.New()
	_, err = io.Copy(io.MultiWriter(out, h), src)
	if err == nil {
		err = out.Sync()
	}
	if closeErr := out.Close(); err != nil {
		return err
	} else if closeErr != nil {
		return closeErr
	}
	if hex.EncodeToString(h.Sum(nil)) != digest {
		return ErrInvalidWorkspace
	}
	return nil
}

// FinalizeCandidate closes the staging gate for a verified private copy.
// It neither replaces a live file nor publishes a cloud protocol marker.
func (s *SyncStage) FinalizeCandidate(workspaceID, device, generation, fingerprint string) error {
	digest, err := hex.DecodeString(fingerprint)
	if err != nil || len(digest) != sha256.Size || len(generation) < 1 || len(generation) > 128 || strings.Trim(generation, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-") != "" {
		return ErrInvalidWorkspace
	}
	if names, e := s.MissingImages(); e != nil {
		return e
	} else if len(names) > 0 {
		return ErrInvalidWorkspace
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var ready bool
	err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM v2_identity WHERE singleton=1 AND device=? AND workspace=?
 AND workspace=(SELECT value FROM metadata WHERE key='workspace_sync_id')
 AND replica=(SELECT value FROM metadata WHERE key='replica_id')
 AND wall=0 AND logical=0)
 AND (SELECT value FROM metadata WHERE key='v2_baseline_sha256')=?
 AND NOT EXISTS(SELECT 1 FROM sync_outbox WHERE synced_at IS NULL AND `+publishableSQL+`)
 AND NOT EXISTS(SELECT 1 FROM sync_inbox WHERE applied_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM sync_conflicts WHERE resolved_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM v2_local_policy) AND NOT EXISTS(SELECT 1 FROM v2_outbox)
 AND NOT EXISTS(SELECT 1 FROM v2_inbox)
 AND NOT EXISTS(SELECT 1 FROM v2_receipts)
 AND NOT EXISTS(SELECT 1 FROM pragma_foreign_key_check)`, device, workspaceID, fingerprint).Scan(&ready)
	if err != nil {
		return err
	}
	if !ready {
		return ErrInvalidWorkspace
	}
	if _, err = tx.Exec("INSERT INTO metadata(key,value) VALUES('sync_v2_generation',?)", generation); err != nil {
		return err
	}
	// Do not let an older writer report success for mutations that the V2
	// scheduler cannot observe. Both triggers roll back with activation.
	if _, err = tx.Exec(`CREATE TRIGGER v2_fence_v1_insert BEFORE INSERT ON sync_outbox
 BEGIN SELECT RAISE(ABORT,'sync_protocol'); END;
 CREATE TRIGGER v2_fence_v1_update BEFORE UPDATE ON sync_outbox
 BEGIN SELECT RAISE(ABORT,'sync_protocol'); END;`); err != nil {
		return err
	}
	var key string
	if err = tx.QueryRow("UPDATE metadata SET value='2' WHERE key='sync_protocol' AND value='2-stage' RETURNING key").Scan(&key); err != nil {
		return err
	}
	return tx.Commit()
}
