package workspace

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/url"
	"path/filepath"
	"strings"
	"time"

	"yishankanban/kernel/internal/syncv2"
)

// SyncStage is a private protocol-2 workspace. Old clients never receive its
// path. The production switch and v1 baseline conversion belong to S5.
type SyncStage struct {
	*syncv2.Store
	db *sql.DB
}

func (s *SyncStage) Close() error { s.Shutdown(); return s.db.Close() }

// CreateSyncStage refuses existing files, even when they contain no data.
func CreateSyncStage(path, workspaceID, device string) (*SyncStage, error) {
	if !CreateLocalWorkspace(path, workspaceID, "Sync V2") {
		return nil, ErrInvalidWorkspace
	}
	return openSyncStage(path, device, true)
}
func OpenSyncStage(path, device string) (*SyncStage, error) {
	return openSyncStage(path, device, false)
}
func openSyncStage(path, device string, create bool) (*SyncStage, error) {
	path, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", (&url.URL{Scheme: "file", Path: sqliteURLPath(path), RawQuery: "mode=rw&_txlock=immediate&_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)&_pragma=temp_store(MEMORY)&_pragma=synchronous(FULL)"}).String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	ready := false
	defer func() {
		if !ready {
			db.Close()
		}
	}()
	if create {
		if _, err = db.Exec("INSERT INTO metadata(key,value) VALUES('sync_protocol','2-stage')"); err != nil {
			return nil, err
		}
	}
	var id syncv2.Identity
	id.Device = device
	err = db.QueryRow(`SELECT a.value,b.value FROM metadata a,metadata b WHERE a.key='workspace_sync_id' AND b.key='replica_id' AND EXISTS(SELECT 1 FROM metadata WHERE key='sync_protocol' AND value='2-stage')`).Scan(&id.Workspace, &id.Replica)
	if err != nil {
		return nil, ErrInvalidWorkspace
	}
	// Savepoints use temporary subjournals. Keep only those in memory.
	// Durable receipts, inbox, projections and cursor still commit to WAL.
	var mode string
	if err = db.QueryRow("PRAGMA journal_mode=WAL").Scan(&mode); err != nil {
		return nil, err
	}
	if !strings.EqualFold(mode, "wal") {
		return nil, ErrInvalidWorkspace
	}
	if _, err = db.Exec(`CREATE TABLE IF NOT EXISTS v2_moves(id TEXT PRIMARY KEY,parent TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS v2_legacy_slots(rule TEXT NOT NULL,trigger_at TEXT,id TEXT PRIMARY KEY);

 CREATE TABLE IF NOT EXISTS v2_focus_base(kind TEXT,id TEXT,minutes REAL NOT NULL,pomodoros REAL NOT NULL,PRIMARY KEY(kind,id)) WITHOUT ROWID;
 CREATE TABLE IF NOT EXISTS v2_images(name TEXT PRIMARY KEY,data BLOB NOT NULL);
 CREATE INDEX IF NOT EXISTS v2_moves_parent ON v2_moves(parent)`); err != nil {
		return nil, err
	}
	// A packed baseline already has this lookup as its primary key.
	var packed bool
	if err = db.QueryRow("SELECT type='view' OR wr FROM pragma_table_list WHERE schema='main' AND name='v2_legacy_slots'").Scan(&packed); err != nil {
		return nil, err
	}
	if !packed {
		if _, err = db.Exec("CREATE INDEX IF NOT EXISTS v2_slot_lookup ON v2_legacy_slots(rule,trigger_at)"); err != nil {
			return nil, err
		}
	}
	if _, err = db.Exec(policyQueueDDL); err != nil {
		return nil, err
	}
	engine, err := syncv2.Open(db, id, projectV2)
	if err != nil {
		return nil, err
	}
	ready = true
	return &SyncStage{engine.WithBatch(batchV2), db}, nil
}

func projectV2(tx *sql.Tx, e syncv2.Entity, fields syncv2.Fields, stamp syncv2.Stamp) error {
	if e.Kind == "occurrence_run" {
		var b slotRun
		if json.Unmarshal(fields["run"], &b) != nil || b.key() != e.Key {
			return syncv2.ErrInvalid
		}
		// Read support must precede activation of writers. A new bootstrap
		// replica can replay earlier batches before opting into generation.
		return applyRun(tx, b, true)
	}
	table := syncDescriptors[e.Kind].table
	at := time.UnixMilli(stamp.Wall).UTC().Format("2006-01-02T15:04:05.000Z")
	if e.Kind != "card" && e.Kind != "project" && e.Kind != "board" {
		return projectBusiness(tx, e, at, rebuildSyncedNote)
	}
	base := e.Kind == "card" && fields["instanceBase"] != nil
	if base {
		linked, x := inheritedGeneration(tx)
		if x != nil {
			return x
		}
		if !linked || string(fields["instanceBase"]) != "true" || fields["occurrence"] == nil {
			return syncv2.ErrInvalid
		}
		if err := installSlots(tx); err != nil {
			return err
		}
	}
	var current int64
	lookup := table
	if e.Kind == "card" {
		lookup = "cards"
	}
	var insertBoard string
	err := tx.QueryRow("SELECT record_version FROM "+lookup+" WHERE id=?", e.Key).Scan(&current)
	if errors.Is(err, sql.ErrNoRows) {
		if fields["title"] == nil {
			return syncv2.ErrMissing
		}
		if e.Kind == "card" {
			var pos syncv2.Position
			if json.Unmarshal(fields["position"], &pos) != nil {
				return syncv2.ErrMissing
			}
			insertBoard = pos.Board
		} else if _, err = tx.Exec("INSERT INTO "+table+"(id,title,created_at,updated_at) VALUES(?,'',?,?)", e.Key, at, at); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	set := []string{"record_version=?", "updated_at=max(updated_at,?)"}
	args := []any{current + 1, at}
	assign := func(column string, value any) { set = append(set, column+"=?"); args = append(args, value) }
	for field, raw := range fields {
		if base && field == "instanceBase" {
			continue
		}
		if insertBoard != "" && strings.HasPrefix(field, "tag:") {
			continue
		}
		var value any
		if err = json.Unmarshal(raw, &value); err != nil {
			return err
		}
		if _, ok := instanceColumns[field]; ok && e.Kind == "card" {
			if insertBoard != "" {
				return syncv2.ErrInvalid
			}
			continue
		}
		switch field {
		case "sort":
			if _, ok := numberValue(value); !ok {
				return syncv2.ErrInvalid
			}
			assign("sort", value)
		case "placement":
			p, err := group(value, "project order")
			if err != nil {
				return err
			}
			project, ok := p["project"].(string)
			order, valid := numberValue(p["order"])
			if !ok || !valid {
				return syncv2.ErrInvalid
			}
			if project != "" {
				if err = v2Require(tx, "SELECT 1 FROM projects WHERE id=?", project); err != nil {
					return err
				}
			}
			assign("project_id", nullableText(project))
			assign("sort", order)
		case "titleAutoGenerated":
			if _, ok := value.(bool); !ok {
				return syncv2.ErrInvalid
			}
			assign("title_auto_generated", value)
		case "title", "color", "content", "flagged", "executionMode":
			col, ok := syncFields[e.Kind][field]
			if !ok {
				return syncv2.ErrInvalid
			}
			assign(col, value)
		case "schedule":
			var pair syncv2.Schedule
			if err = json.Unmarshal(raw, &pair); err != nil {
				return err
			}
			assign("available_at", pair.Start)
			assign("due_at", pair.Due)
		case "position":
			var p syncv2.Position
			if err = json.Unmarshal(raw, &p); err != nil {
				return err
			}
			var exists bool
			if err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM boards WHERE id=?)", p.Board).Scan(&exists); err != nil {
				return err
			}
			if !exists {
				return syncv2.ErrMissing
			}
			assign("sort", p.Order)
		case "execution":
			assign("execution_status", value)
			assign("status_changed_at", at)
		case "lifecycle":
			var deleted, archived any
			if value == "deleted" {
				deleted = at
			}
			if value == "archived" {
				archived = at
			}
			assign("deleted_at", deleted)
			switch e.Kind {
			case "card":
				assign("lifecycle_status", value)
			case "project":
				assign("archived_at", archived)
			case "board":
				if value == "normal" {
					value = "active"
				}
				assign("status", value)
			}
		default:
			if e.Kind != "card" {
				return syncv2.ErrInvalid
			}
			if err = cardGroup(tx, e.Key, field, value, assign); err != nil {
				return err
			}
		}
	}
	var written string
	if insertBoard != "" {
		// Insert the complete card once. Avoid a placeholder payload, second FTS
		// update and a full view trigger pass for every newly downloaded item.
		columns := []string{"id", "board_id", "created_at", "record_version", "updated_at"}
		for _, assignment := range set[2:] {
			columns = append(columns, strings.TrimSuffix(assignment, "=?"))
		}
		params := append([]any{e.Key, insertBoard, at}, args...)
		if _, err = tx.Exec("INSERT INTO cards("+strings.Join(columns, ",")+") VALUES(?"+strings.Repeat(",?", len(params)-1)+")", params...); err != nil {
			return err
		}
		for field, raw := range fields {
			if strings.HasPrefix(field, "tag:") {
				var value any
				if err = json.Unmarshal(raw, &value); err != nil {
					return err
				}
				if err = cardGroup(tx, e.Key, field, value, assign); err != nil {
					return err
				}
			}
		}
	} else if err = tx.QueryRow("UPDATE "+table+" SET "+strings.Join(set, ",")+" WHERE id=? RETURNING id", append(args, e.Key)...).Scan(&written); err != nil {
		return err
	}
	if e.Kind != "card" {
		return nil
	}
	if base && insertBoard != "" {
		if err = linkFullInstance(tx, e.Key); err != nil {
			return err
		}
	}
	if err = applyInstanceFields(tx, e.Key, fields); err != nil {
		return err
	}
	if fields["lifecycle"] != nil || fields["execution"] != nil {
		if _, err = tx.Exec(`UPDATE workspace_items SET status=CASE WHEN lifecycle_status='deleted' THEN 'deleted' ELSE execution_status END,
 status_before_delete=CASE WHEN lifecycle_status='deleted' THEN execution_status ELSE NULL END WHERE id=?`, e.Key); err != nil {
			return err
		}
	}
	if fields["position"] != nil {
		if err = materializePosition(tx, e.Key); err != nil {
			return err
		}
	}
	if err = validateV2Card(tx, e.Key, fields); err != nil {
		return err
	}
	if fields["schedule"] != nil || fields["lifecycle"] != nil || fields["execution"] != nil {
		return rebuildReminderRows(tx, e.Key, at)
	}
	return nil
}

// A concurrent A→B / B→A move must converge regardless of arrival order.
// Store both intentions. Suppress only the lowest ranked edge in each cycle
// and re-evaluate it if a later move breaks the cycle.
func materializePosition(tx *sql.Tx, id string) error {
	type edge struct {
		syncv2.Position
		syncv2.Stamp
	}
	edges := map[string]edge{}
	// Only a moved node, its old/new ancestor chains and direct children
	// can change effective parent (including an edge suppressed by a cycle).
	var oldParent string
	err := tx.QueryRow("SELECT parent FROM v2_moves WHERE id=?", id).Scan(&oldParent)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	var position []byte
	if err = tx.QueryRow("SELECT value FROM v2_fields WHERE kind='card' AND entity=? AND field='position'", id).Scan(&position); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return syncv2.ErrMissing
		}
		return err
	}
	if err = syncv2.IndexPosition(tx, id, position); err != nil {
		return err
	}
	seeds := []string{id, oldParent}
	// Bound instances follow the rule in one write. Replaying each old
	// position here would also make the version bump depend on map order.
	rows, err := tx.Query(`SELECT m.id FROM v2_moves m WHERE m.parent=? AND NOT EXISTS(
 SELECT 1 FROM workspace_items w JOIN workspace_items owner ON owner.id=w.parent_id
 WHERE w.id=m.id AND w.parent_id=m.parent AND w.generated_by_rule_id=m.parent
 AND w.repeat_instance=1 AND owner.card_type='recurrence_rule')`, id)
	if err != nil {
		return err
	}
	for rows.Next() {
		var key string
		if err = rows.Scan(&key); err != nil {
			rows.Close()
			return err
		}
		seeds = append(seeds, key)
	}
	if err = rows.Err(); err != nil {
		return err
	}
	rows.Close()
	for _, seed := range seeds {
		seen := map[string]int{}
		var path []string
		for k := seed; k != ""; {
			if start, ok := seen[k]; ok {
				drop := path[start]
				for _, candidate := range path[start+1:] {
					if edges[candidate].Stamp.Compare(edges[drop].Stamp) < 0 {
						drop = candidate
					}
				}
				x := edges[drop]
				x.Parent = ""
				edges[drop] = x
				break
			}
			if _, ok := edges[k]; ok {
				break
			}
			seen[k] = len(path)
			path = append(path, k)
			var x edge
			var raw []byte
			err = tx.QueryRow("SELECT value,wall,logical,replica,op FROM v2_fields WHERE kind='card' AND entity=? AND field='position'", k).Scan(&raw, &x.Wall, &x.Logical, &x.Replica, &x.ID)
			if errors.Is(err, sql.ErrNoRows) {
				return syncv2.ErrMissing
			}
			if err != nil {
				return err
			}
			if err = json.Unmarshal(raw, &x.Position); err != nil {
				return err
			}
			if x.Parent != "" {
				var board string
				if err = tx.QueryRow("SELECT json_extract(CAST(value AS TEXT),'$.board') FROM v2_fields WHERE kind='card' AND entity=? AND field='position'", x.Parent).Scan(&board); errors.Is(err, sql.ErrNoRows) {
					return syncv2.ErrMissing
				} else if err != nil {
					return err
				}
				if board != x.Board {
					var generated bool
					if err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM workspace_items WHERE id=? AND generated_by_rule_id=? AND repeat_instance=1)", k, x.Parent).Scan(&generated); err != nil {
						return err
					}
					if generated {
						x.Board = board
					} else {
						x.Parent = ""
					}
				}
			}
			edges[k] = x
			k = x.Parent
		}
	}
	for key, x := range edges {
		if x.Parent != "" && edges[x.Parent].Board != x.Board {
			x.Parent = ""
		}
		result, err := tx.Exec("UPDATE workspace_items SET parent_id=NULLIF(?,''),board_id=? WHERE id=? AND (coalesce(parent_id,'')<>? OR board_id<>?)", x.Parent, x.Board, key, x.Parent, x.Board)
		if err != nil {
			return err
		}
		if n, e := result.RowsAffected(); e != nil {
			return e
		} else if n == 0 {
			continue
		}
		var rule bool
		if err = tx.QueryRow("SELECT card_type='recurrence_rule' FROM workspace_items WHERE id=?", key).Scan(&rule); err != nil {
			return err
		}
		if rule {
			if err = moveRuleRuns(tx, key, x.Board); err != nil {
				return err
			}
			// This peer may have promoted different instances.
			if err = moveEditedInstances(tx, key, x.Board); err != nil {
				return err
			}
		}
	}
	return nil
}

// Rebuild a note once per contiguous block batch. The callback runs only
// after the block row has been validated and written successfully.
func batchV2() (syncv2.Project, func(*sql.Tx) error) {
	dirty := map[string]string{}
	mark := func(_ *sql.Tx, id, at string) error { dirty[id] = max(dirty[id], at); return nil }
	project := func(tx *sql.Tx, e syncv2.Entity, f syncv2.Fields, stamp syncv2.Stamp) error {
		if e.Kind != "note_block" {
			return projectV2(tx, e, f, stamp)
		}
		return projectBusiness(tx, e, time.UnixMilli(stamp.Wall).UTC().Format("2006-01-02T15:04:05.000Z"), mark)
	}
	flush := func(tx *sql.Tx) error {
		for note, at := range dirty {
			if err := rebuildSyncedNote(tx, note, at); err != nil {
				return err
			}
		}
		clear(dirty)
		return nil
	}
	return project, flush
}
