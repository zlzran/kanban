package workspace

import (
	"database/sql"
	"encoding/json"
	"github.com/google/uuid"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// Never accept an existing destination. Only the newly allocated copy is
// writable, including when source and destination resolve to the same path.
func (r *Repository) ExportBootstrap(path string) error {
	dest, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	file, err := os.OpenFile(dest, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	done := false
	defer func() {
		if !done {
			os.Remove(dest)
		}
	}()
	if err = file.Close(); err != nil {
		return err
	}
	if _, err = r.db.Exec("VACUUM INTO ?", dest); err != nil {
		return err
	}
	db, err := sql.Open("sqlite", (&url.URL{Scheme: "file", Path: sqliteURLPath(dest), RawQuery: "mode=rw"}).String())
	if err != nil {
		return err
	}
	db.SetMaxOpenConns(1)
	defer db.Close()
	if _, err = db.Exec("PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON"); err != nil {
		return err
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if r.UsesV2() {
		var busy bool
		if err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM v2_local_policy) OR EXISTS(SELECT 1 FROM v2_outbox) OR EXISTS(SELECT 1 FROM v2_inbox)
 OR EXISTS(SELECT 1 FROM sync_outbox WHERE synced_at IS NULL AND ` + publishableSQL + `)`).Scan(&busy); err != nil {
			return err
		}
		if busy {
			return ErrConflict
		}
		// Preserve legacy wire digests as inbound replay evidence. Sequence
		// ranges cover numbered operations. No local response is transferable.
		if _, err = tx.Exec(`DELETE FROM v2_history;
 DROP TABLE IF EXISTS v2_prior_note_rows;
 DELETE FROM v2_receipts WHERE local=1 AND id GLOB 'ys2seq1_*';
 UPDATE v2_receipts SET local=0,digest=wire WHERE local=1;
 DELETE FROM v2_images`); err != nil {
			return err
		}
		if err = resetV2Peer(tx); err != nil {
			return err
		}
	}
	if err = dropStatsTriggers(tx, "local_search_v1_*"); err != nil {
		return err
	}
	if err = dropStatsTriggers(tx, "local_search_family1_*"); err != nil {
		return err
	}
	if _, err = tx.Exec("DROP INDEX IF EXISTS local_plain_search; DROP INDEX IF EXISTS local_body_search; DROP TABLE IF EXISTS local_search_family; DROP TABLE IF EXISTS local_search_pending; DROP TABLE IF EXISTS local_search_changes"); err != nil {
		return err
	}
	if err = dropStatsTriggers(tx, "local_stats_v[12]_*"); err != nil {
		return err
	}
	if _, err = tx.Exec(`DROP TRIGGER IF EXISTS local_run_insert; DROP TRIGGER IF EXISTS local_run_delete;
 DROP TRIGGER IF EXISTS local_run_update; DROP TABLE IF EXISTS local_run_counts;
 DROP TRIGGER IF EXISTS local_free_update; DROP TRIGGER IF EXISTS local_free_delete; DROP TABLE IF EXISTS local_free_runs;
 DROP INDEX IF EXISTS local_stats_created; DROP INDEX IF EXISTS local_stats_by_board;
 DROP INDEX IF EXISTS local_stats_by_rule; DROP INDEX IF EXISTS local_stats_locations;
 DROP TABLE IF EXISTS local_status_order; DROP TABLE IF EXISTS local_stats_revision;
 DROP TABLE IF EXISTS local_stats_chunks; DROP TABLE IF EXISTS local_stats_rule_move`); err != nil {
		return err
	}
	if _, err = tx.Exec("UPDATE boards SET height=NULL WHERE height IS NOT NULL"); err != nil {
		return err
	}
	if _, err = tx.Exec("UPDATE app_state SET value_json=json_remove(value_json,"+pageRemovalPaths()+") WHERE key=?", pageKey); err != nil {
		return err
	}
	if _, err = tx.Exec("DELETE FROM app_state WHERE key NOT IN ('" + strings.Join(sharedKeys, "','") + "')"); err != nil {
		return err
	}
	if _, err = tx.Exec(`DELETE FROM sync_outbox; DELETE FROM sync_inbox; DELETE FROM sync_conflicts;
 DELETE FROM metadata WHERE key IN ('sync_provider','sync_pull_cursor','sync_baseline_cursor','sync_checkpoint_build','sync_runtime_error','sync_bootstrap_adopted')`); err != nil {
		return err
	}
	// Receipts may contain local drafts and cannot be reused by another device.
	for _, table := range []string{"kernel_commands", "kernel_events", "kernel_retry_ids", "kernel_retry_window", "local_rule_progress", "local_rule_slots"} {
		var exists bool
		if err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?)", table).Scan(&exists); err != nil {
			return err
		}
		if exists {
			if _, err = tx.Exec("DELETE FROM " + table); err != nil {
				return err
			}
		}
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	// Reclaim the pages just emptied on the disposable export only.
	if r.UsesV2() {
		if _, err = db.Exec("VACUUM"); err != nil {
			return err
		}
	}
	if err = db.Close(); err != nil {
		return err
	}
	done = true
	return nil
}

// Scan the block authority as well as projections.
// Stream rows to keep memory proportional to the distinct image names.
// InspectBootstrapImages also runs before the platform publishes a staged database.
func InspectBootstrapImages(path, id string) ([]string, error) {
	r, err := OpenReadOnly(path)
	if err != nil {
		return nil, err
	}
	defer r.Close()
	identity, err := r.SyncIdentity()
	if err != nil {
		return nil, err
	}
	if id == "" || identity.WorkspaceID != id {
		return nil, ErrConflict
	}
	return r.BootstrapImages()
}

func (r *Repository) BootstrapImages() ([]string, error) {
	names := []string{}
	seen := map[string]bool{}
	for _, entry := range [][2]string{{"cards", "content"}, {"note_documents", "document_json"}, {"note_block_sync", "block_json"}} {
		var exists bool
		if err := r.db.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name=? AND type IN ('table','view'))", entry[0]).Scan(&exists); err != nil {
			return nil, err
		}
		if !exists {
			continue
		}
		rows, err := r.db.Query("SELECT " + entry[1] + " FROM " + entry[0] + " WHERE " + entry[1] + " LIKE '%yishankanban-attachment://image/%'")
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var raw string
			if err = rows.Scan(&raw); err != nil {
				rows.Close()
				return nil, err
			}
			for _, m := range versionImageURL.FindAllStringSubmatch(raw, -1) {
				name := strings.ToLower(m[1])
				if !seen[name] {
					names = append(names, name)
					seen[name] = true
				}
			}
		}
		if err = rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		rows.Close()
	}
	sort.Strings(names)
	return names, nil
}

// Restore only to a newly created staging file. The platform publishes the
// directory after the migration, identity reset and integrity check succeed.
func (r *Repository) RestoreBootstrap(destination string, through map[string]int64) error {
	if r.UsesV2() && len(through) != 0 {
		return ErrInvalidWorkspace
	}
	cursor := map[string]map[string]int64{}
	for device, sequence := range through {
		if device == "" || sequence < 0 || sequence >= 1<<53-1 {
			return ErrInvalidWorkspace
		}
		cursor[device] = map[string]int64{"sequence": sequence + 1, "offset": 0}
	}
	data, err := json.Marshal(cursor)
	if err != nil {
		return err
	}
	if err = r.ExportBootstrap(destination); err != nil {
		return err
	}
	copy, err := OpenReadWrite(destination)
	if err != nil {
		return err
	}
	defer copy.Close()
	var check string
	if err = copy.db.QueryRow("PRAGMA quick_check").Scan(&check); err != nil || check != "ok" {
		return ErrInvalidWorkspace
	}
	tx, err := copy.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if copy.UsesV2() {
		if err = resetV2Peer(tx); err != nil {
			return err
		}
		return tx.Commit()
	}
	for k, v := range map[string]string{"replica_id": strings.ReplaceAll(uuid.NewString(), "-", ""), "sync_pull_cursor": string(data), "sync_baseline_complete": time.Now().UTC().Format(time.RFC3339Nano)} {
		if _, err = tx.Exec("INSERT OR REPLACE INTO metadata(key,value) VALUES(?,?)", k, v); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// A transport copy and each installed peer must have independent streams.
func resetV2Peer(tx *sql.Tx) error {
	// A drained bootstrap already contains the publisher's own edits. Move
	// its prefix into replay protection before assigning a new replica ID.
	var numbered bool
	if err := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='v2_issued')").Scan(&numbered); err != nil {
		return err
	}
	if numbered {
		if _, err := tx.Exec(`INSERT INTO v2_received_ranges(replica,lo,hi)
		 SELECT replica,1,last FROM v2_issued;
		 DELETE FROM v2_issued;`); err != nil {
			return err
		}
	}
	replica := strings.ReplaceAll(uuid.NewString(), "-", "")
	var key string
	if err := tx.QueryRow("UPDATE metadata SET value=? WHERE key='replica_id' RETURNING key", replica).Scan(&key); err != nil {
		return err
	}
	return tx.QueryRow("UPDATE v2_identity SET device=?,replica=? WHERE singleton=1 RETURNING replica", uuid.NewString(), replica).Scan(&key)
}
