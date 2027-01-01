package workspace

import (
	"crypto/sha256"
	"database/sql"
	_ "embed"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"yishankanban/kernel/internal/syncv2"

	"github.com/google/uuid"
	_ "modernc.org/sqlite"
)

var (
	ErrInvalidWorkspace = errors.New("invalid YishanKanban workspace")
	ErrInvalidCursor    = errors.New("invalid cursor")
)

type Repository struct {
	searchCache               *searchWindowCache
	readConn                  *sql.Conn
	search                    *localSearch
	stats                     *statisticsIndex
	v2                        *syncv2.Store
	v2Generation, v2Workspace string
	privacyMu                 sync.Mutex
	unlockedPolicy            atomic.Value
	hasSettings               bool
	freeEdition               bool
	// Only the short-lived repository created by MutateWorkspace borrows a transaction.
	batchTx       *sql.Tx
	batchResult   *WorkspaceResult
	db            database
	readers       *sql.DB
	readerDSN     string
	snapshotOwner *Repository
	writable      bool
}

func OpenReadOnly(filename string) (*Repository, error) {
	return open(filename, false)
}

func OpenReadWrite(filename string) (*Repository, error) {
	return open(filename, true)
}

// SQLite file URIs need an empty authority before a Windows drive letter.
// Preserve UNC prefixes and literal backslashes in Unix filenames.
func sqliteURLPath(path string) string {
	slash := filepath.ToSlash(path)
	if volume := filepath.VolumeName(path); len(volume) == 2 && volume[1] == ':' {
		return "/" + slash
	}
	return slash
}

func open(filename string, writable bool) (*Repository, error) {
	absolute, err := filepath.Abs(filename)
	if err != nil {
		return nil, fmt.Errorf("resolve workspace: %w", err)
	}
	mode := "ro"
	if writable {
		mode = "rw"
	}
	query := url.Values{}
	query.Set("mode", mode)
	// Electron and the optional Go kernel intentionally share one WAL-backed
	// workspace. Wait through short writer transactions instead of surfacing a
	// transient SQLITE_BUSY as a failed title/content save.
	query.Add("_pragma", "busy_timeout(5000)")
	// Electron enables foreign keys for every workspace connection. The native
	// kernel must use the same constraint behavior so permanent deletion cannot
	// leave reminder, note-document, or other card-owned rows orphaned.
	query.Add("_pragma", "foreign_keys(1)")
	if writable {
		// A deferred transaction can read successfully and then fail immediately
		// with SQLITE_BUSY when upgrading to a writer while Electron commits a
		// short app-state write. Acquire the reserved writer lock at BEGIN so the
		// configured busy timeout can serialize the two processes safely.
		query.Set("_txlock", "immediate")
	}
	dsn := (&url.URL{Scheme: "file", Path: sqliteURLPath(absolute), RawQuery: query.Encode()}).String()
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open workspace: %w", err)
	}
	db.SetMaxOpenConns(1)
	repository := &Repository{db: db, writable: writable}
	if writable {
		// A future client can advance any of these markers. Refuse before
		// activation, including the one-time sync generation cutover.
		var version, hasMigrations int
		if err := db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version > workspaceSchemaVersion {
			db.Close()
			return nil, ErrInvalidWorkspace
		}
		if err := db.QueryRow("SELECT COALESCE((SELECT value FROM metadata WHERE key='schema_version'),0), EXISTS(SELECT 1 FROM sqlite_master WHERE name='schema_migrations')").Scan(&version, &hasMigrations); err != nil || version > workspaceSchemaVersion {
			db.Close()
			return nil, ErrInvalidWorkspace
		}
		if hasMigrations != 0 {
			if err := db.QueryRow("SELECT COALESCE(MAX(version),0) FROM schema_migrations").Scan(&version); err != nil || version > workspaceSchemaVersion {
				db.Close()
				return nil, ErrInvalidWorkspace
			}
		}
		if err := activateSlotCutover(db, absolute); err != nil {
			db.Close()
			return nil, err
		}
	}
	if err := repository.validate(); err != nil {
		_ = db.Close()
		return nil, err
	}
	if writable {
		if err := repository.ensureKernelSchema(absolute); err != nil {
			_ = db.Close()
			return nil, err
		}
		var missing bool
		if err := db.QueryRow(`SELECT EXISTS(SELECT 1 FROM pragma_table_info('focus_records'))
			AND NOT EXISTS(SELECT 1 FROM pragma_table_info('focus_records') WHERE name='journal')`).Scan(&missing); err != nil {
			db.Close()
			return nil, err
		}
		if missing {
			if _, err := db.Exec("ALTER TABLE focus_records ADD COLUMN journal TEXT"); err != nil {
				db.Close()
				return nil, err
			}
		}
	}
	if writable {
		var mode string
		if err := db.QueryRow("PRAGMA journal_mode").Scan(&mode); err != nil {
			db.Close()
			return nil, err
		}
		if mode != "wal" {
			if err := db.QueryRow("PRAGMA journal_mode=WAL").Scan(&mode); err != nil {
				db.Close()
				return nil, err
			}
		}
	}
	if writable && repository.v2 == nil {
		if err := reconcilePageSync(db); err != nil {
			db.Close()
			return nil, err
		}
	}
	if err := repository.preparePrivacy(); err != nil {
		db.Close()
		return nil, err
	}
	if writable {
		if err := installStatisticsVersions(db); err != nil {
			db.Close()
			return nil, err
		}
	}
	var revisioned bool
	if err := db.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='local_stats_revision')").Scan(&revisioned); err != nil {
		db.Close()
		return nil, err
	}
	if revisioned {
		repository.stats = &statisticsIndex{}
	}
	query.Set("mode", "ro")
	query.Del("_txlock")
	query.Add("_pragma", "query_only(1)")
	repository.readerDSN = (&url.URL{Scheme: "file", Path: sqliteURLPath(absolute), RawQuery: query.Encode()}).String()
	readers, err := sql.Open("sqlite", repository.readerDSN)
	if err != nil {
		db.Close()
		return nil, err
	}
	readers.SetMaxOpenConns(3)
	readers.SetMaxIdleConns(3)
	repository.readers = readers
	repository.searchCache = &searchWindowCache{}
	if writable {
		repository.search = newLocalSearch(db, readers)
		repository.search.startFamilies()
	}
	return repository, nil
}

func (repository *Repository) Writable() bool { return repository != nil && repository.writable }

//go:embed split_items.sql
var splitItemsSQL string

//go:embed split_search.sql
var splitSearchSQL string

//go:embed recurrence_triggers.sql
var recurrenceTriggersSQL string

// Preserve committed WAL data beside the selected file before the one-time
// split, using the same directory and filename convention as the Mac runner.
func (repository *Repository) protectBeforeSplit(path string, from int) error {
	dir := filepath.Join(filepath.Dir(path), ".yishankanban-backups")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	name := regexp.MustCompile("[^a-zA-Z0-9._-]+").ReplaceAllString(filepath.Base(path), "-")
	if len(name) > 80 {
		name = name[:80]
	}
	hash := sha256.Sum256([]byte(path))
	filename := fmt.Sprintf("%s-%x-schema-%d-to-%d-%s-%s.sqlite", name, hash[:6], from, workspaceSchemaVersion, strings.ReplaceAll(time.Now().UTC().Format("2006-01-02T15-04-05.000Z"), ".", "-"), uuid.NewString()[:8])
	_, err := repository.db.Exec("VACUUM INTO ?", filepath.Join(dir, filename))
	return err
}

//go:embed card_indexes.sql
var cardIndexesSQL string

func (repository *Repository) ensureKernelSchema(path string) error {
	if err := repository.ensureCoreSchema(path); err != nil {
		return err
	}
	// Local query accelerators only. Older fixtures may still use a cards table.
	var split bool
	if err := repository.db.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='workspace_items')").Scan(&split); err != nil {
		return err
	}
	if split {
		var upgrade bool
		if err := repository.db.QueryRow(`SELECT count(*)<>4 FROM sqlite_schema WHERE type='index' AND tbl_name='workspace_items' AND name IN ('idx_cards_scheduled_order','idx_cards_updated_order','idx_cards_parent_board_order','idx_cards_rule_children')`).Scan(&upgrade); err != nil {
			return err
		}
		if upgrade {
			tx, err := repository.db.Begin()
			if err != nil {
				return err
			}
			defer tx.Rollback()
			if _, err = tx.Exec(cardIndexesSQL); err != nil {
				return err
			}
			if err = tx.Commit(); err != nil {
				return err
			}
		}
		if _, err := repository.db.Exec(statisticsDetailIndex); err != nil {
			return fmt.Errorf("prepare statistics index: %w", err)
		}
		if _, err := repository.db.Exec(kanbanStatisticsIndexes); err != nil {
			return fmt.Errorf("prepare kanban aggregates: %w", err)
		}
		var locations bool
		if err := repository.db.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ys_locations')").Scan(&locations); err != nil {
			return err
		}
		if locations {
			if _, err := repository.db.Exec("CREATE INDEX IF NOT EXISTS local_stats_locations ON ys_locations(board)"); err != nil {
				return err
			}
		}
		if _, err := repository.db.Exec(calendarOrdinaryIndexes + timelineIndexes + nowExceptionIndex); err != nil {
			return fmt.Errorf("prepare planning indexes: %w", err)
		}
	}
	if repository.v2 != nil {
		if err := repository.retryNullableJournals(); err != nil {
			return err
		}
	}
	_, err := repository.db.Exec(journalRetention)
	return err
}

//go:embed note_block_triggers.sql
var noteBlockTriggersSQL string

// Early desktop files may have block properties already. Only extend the
// missing columns, then use the same search triggers as the Mac migration.
func upgradeLegacyNotes(tx *sql.Tx) error {
	for _, field := range []struct{ name, fallback string }{
		{"block_name", "''"}, {"aliases_json", "'[]'"}, {"memo", "''"},
	} {
		var exists bool
		if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM pragma_table_info('note_blocks') WHERE name=?)`, field.name).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			if _, err := tx.Exec("ALTER TABLE note_blocks ADD COLUMN " + field.name + " TEXT NOT NULL DEFAULT " + field.fallback); err != nil {
				return err
			}
		}
	}
	if _, err := tx.Exec(noteBlockTriggersSQL); err != nil {
		return err
	}
	_, err := tx.Exec(`CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL,applied_at TEXT NOT NULL);
 INSERT OR IGNORE INTO schema_migrations(version,name,applied_at) VALUES
 (1,'legacy_baseline',strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 (2,'note_block_metadata',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
 INSERT INTO metadata(key,value) VALUES('schema_version','2') ON CONFLICT(key) DO UPDATE SET value=excluded.value;
 PRAGMA user_version=2;`)
	return err
}

func (repository *Repository) ensureCoreSchema(path string) error {
	// Use the same split migration for all complete legacy desktop workspaces.
	var declared int
	errVersion := repository.db.QueryRow("SELECT value FROM metadata WHERE key='schema_version'").Scan(&declared)
	if errVersion != nil && !errors.Is(errVersion, sql.ErrNoRows) {
		return ErrInvalidWorkspace
	}
	if declared < 0 || declared > workspaceSchemaVersion {
		return ErrInvalidWorkspace
	}
	if declared == workspaceSchemaVersion {
		var count int
		if err := repository.db.QueryRow("SELECT count(*) FROM pragma_table_info('cards') WHERE name='repeat_policy'").Scan(&count); err != nil || count != 1 {
			return ErrInvalidWorkspace
		}
		if err := repository.db.QueryRow(`SELECT count(*) FROM sqlite_schema WHERE (type='table' AND name IN ('workspace_items','notes','directories','task_cards'))
 OR (type='trigger' AND tbl_name='cards' AND name IN ('cards_update','cards_insert','cards_delete'))
 OR (type='view' AND name='cards')`).Scan(&count); err != nil || count != 8 {
			return ErrInvalidWorkspace
		}
		return nil
	}
	// Partial unversioned repositories have no complete desktop schema.
	// Keep their compatibility path without stamping them as fully migrated.
	legacyDesktop := false
	if declared < 2 {
		if err := repository.db.QueryRow(`SELECT count(*)=6 FROM sqlite_schema WHERE type='table'
   AND name IN ('cards','app_state','note_blocks','note_blocks_fts','habit_checkins','sync_outbox')`).Scan(&legacyDesktop); err != nil {
			return err
		}
		if !legacyDesktop && errVersion == nil {
			return ErrInvalidWorkspace
		}
	}
	if legacyDesktop || declared >= 2 {
		if err := repository.protectBeforeSplit(path, declared); err != nil {
			return fmt.Errorf("protect workspace before split: %w", err)
		}
	}
	tx, err := repository.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if legacyDesktop {
		if err := upgradeLegacyNotes(tx); err != nil {
			return fmt.Errorf("upgrade legacy note metadata: %w", err)
		}
		declared = 2
	}
	if declared == 5 {
		return migrateHabitTargets(tx)
	}
	if declared == 4 {
		if err := migrateRecurrencePolicy(tx); err != nil {
			return err
		}
		return migrateHabitTargets(tx)
	}
	if err := ensureCardCompatibilityColumns(tx); err != nil {
		return err
	}
	var hadReminderSettings int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='card_reminder_settings'`).Scan(&hadReminderSettings); err != nil {
		return fmt.Errorf("inspect reminder settings schema: %w", err)
	}
	_, err = tx.Exec(`CREATE TABLE IF NOT EXISTS sync_field_revisions (
		entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,field_path TEXT NOT NULL,revision INTEGER NOT NULL,
		device_id TEXT,PRIMARY KEY(entity_type,entity_id,field_path));
		CREATE INDEX IF NOT EXISTS idx_sync_field_revisions_entity ON sync_field_revisions(entity_type,entity_id,revision);
		CREATE TABLE IF NOT EXISTS note_versions (
		id TEXT PRIMARY KEY,note_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,format TEXT NOT NULL,
		schema_version INTEGER NOT NULL DEFAULT 1,document_json TEXT,markdown TEXT NOT NULL DEFAULT '',
		plain_text TEXT NOT NULL DEFAULT '',source_revision INTEGER NOT NULL DEFAULT 0,kind TEXT NOT NULL,name TEXT,
		pinned INTEGER NOT NULL DEFAULT 0,content_hash TEXT NOT NULL,asset_manifest_json TEXT NOT NULL DEFAULT '[]',created_at TEXT NOT NULL);
		CREATE INDEX IF NOT EXISTS idx_note_versions_note_created ON note_versions(note_id,created_at DESC,id DESC);
		` + reminderTables + `
    CREATE TABLE IF NOT EXISTS card_reminder_settings (
			card_id TEXT PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,
			specs_json TEXT NOT NULL DEFAULT '[]',updated_at TEXT NOT NULL,
			record_version INTEGER NOT NULL DEFAULT 1,sync_revision INTEGER NOT NULL DEFAULT 0,
			last_modified_device_id TEXT);
		INSERT OR IGNORE INTO card_reminder_settings(card_id,specs_json,updated_at)
		SELECT card_id,json_group_array(json_object('anchor',anchor,'offsetMinutes',offset_minutes)),MAX(updated_at)
		FROM reminders GROUP BY card_id;`)
	if err != nil {
		return fmt.Errorf("prepare kernel schema: %w", err)
	}
	var originalTriggerColumn int
	if err = tx.QueryRow(`SELECT count(*) FROM pragma_table_info('reminders') WHERE name='original_trigger_at'`).Scan(&originalTriggerColumn); err != nil {
		return err
	}
	if originalTriggerColumn == 0 {
		if _, err = tx.Exec("ALTER TABLE reminders ADD COLUMN original_trigger_at TEXT"); err != nil {
			return err
		}
	}
	var legacy int
	if err = tx.QueryRow("SELECT count(*) FROM sqlite_master WHERE name IN ('reminders','reminder_activity') AND instr(lower(sql),'check')>0 AND instr(sql,?)=0", "'at'").Scan(&legacy); err != nil {
		return err
	}
	if legacy != 0 {
		if _, err = tx.Exec(`ALTER TABLE reminders RENAME TO reminders_before_fixed;
      ALTER TABLE reminder_activity RENAME TO activity_before_fixed;
      DROP INDEX IF EXISTS idx_reminders_pending_time;
      DROP INDEX IF EXISTS idx_reminders_card;
      DROP INDEX IF EXISTS idx_reminder_activity_time;
      DROP INDEX IF EXISTS idx_reminder_activity_unread;
      ` + reminderTables + `
      INSERT INTO reminders(id,card_id,anchor,offset_minutes,trigger_at,status,delivered_at,created_at,updated_at,original_trigger_at)
        SELECT id,card_id,anchor,offset_minutes,trigger_at,status,delivered_at,created_at,updated_at,original_trigger_at FROM reminders_before_fixed;
      INSERT INTO reminder_activity(id,reminder_id,card_id,project_id,title,anchor,scheduled_at,occurred_at,kind,read_at)
        SELECT id,reminder_id,card_id,project_id,title,anchor,scheduled_at,occurred_at,kind,read_at FROM activity_before_fixed;
      DROP TABLE activity_before_fixed;
      DROP TABLE reminders_before_fixed;`); err != nil {
			return err
		}
	}
	if hadReminderSettings == 0 {
		if _, err = tx.Exec(`DELETE FROM metadata WHERE key IN ('sync_baseline_cursor','sync_baseline_complete')`); err != nil {
			return fmt.Errorf("reset reminder sync baseline: %w", err)
		}
	}
	if declared == 2 {
		if _, err = tx.Exec(`CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL,applied_at TEXT NOT NULL);
			INSERT INTO schema_migrations(version,name,applied_at) VALUES(3,'fixed_and_snoozed_reminders',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
			UPDATE metadata SET value='3' WHERE key='schema_version';
			PRAGMA user_version=3;`); err != nil {
			return fmt.Errorf("upgrade v2 reminders: %w", err)
		}
	}
	if declared == 2 || declared == 3 {
		var search int
		if err = tx.QueryRow("SELECT count(*) FROM sqlite_schema WHERE name='cards_fts'").Scan(&search); err != nil {
			return err
		}
		if _, err = tx.Exec(splitItemsSQL); err != nil {
			return fmt.Errorf("split workspace items: %w", err)
		}
		if search != 0 {
			if _, err = tx.Exec(splitSearchSQL); err != nil {
				return err
			}
		}
		var invalid int
		if err = tx.QueryRow("SELECT count(*) FROM pragma_foreign_key_check").Scan(&invalid); err != nil || invalid != 0 {
			return ErrInvalidWorkspace
		}
		if _, err = tx.Exec(`CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL,applied_at TEXT NOT NULL);
      INSERT INTO schema_migrations(version,name,applied_at) VALUES(4,'split_workspace_items',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
      UPDATE metadata SET value='4' WHERE key='schema_version'; PRAGMA user_version=4;`); err != nil {
			return err
		}
	}
	if declared == 2 || declared == 3 {
		if err := migrateRecurrencePolicy(tx); err != nil {
			return err
		}
	}
	if declared == 2 || declared == 3 {
		return migrateHabitTargets(tx)
	}
	return tx.Commit()
}

func migrateHabitTargets(tx *sql.Tx) error {
	var n int
	if err := tx.QueryRow("SELECT count(*) FROM pragma_table_info('habit_checkins') WHERE name='target_at_checkin'").Scan(&n); err != nil {
		return err
	}
	if n == 0 {
		if _, err := tx.Exec("ALTER TABLE habit_checkins ADD COLUMN target_at_checkin REAL"); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(`INSERT INTO schema_migrations(version,name,applied_at) VALUES(6,'habit_checkin_target',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
 UPDATE metadata SET value='6' WHERE key='schema_version'; PRAGMA user_version=6;`); err != nil {
		return err
	}
	return tx.Commit()
}

func migrateRecurrencePolicy(tx *sql.Tx) error {
	var count int
	if err := tx.QueryRow("SELECT count(*) FROM pragma_table_info('workspace_items') WHERE name='repeat_policy'").Scan(&count); err != nil {
		return err
	}
	if count == 0 {
		if _, err := tx.Exec("ALTER TABLE workspace_items ADD COLUMN repeat_policy TEXT"); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(recurrenceTriggersSQL); err != nil {
		return err
	}
	_, err := tx.Exec(`INSERT INTO schema_migrations(version,name,applied_at) VALUES(5,'recurrence_policy',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
		UPDATE metadata SET value='5' WHERE key='schema_version'; PRAGMA user_version=5;`)
	return err
}

const reminderTables = `CREATE TABLE IF NOT EXISTS reminders (
			id TEXT PRIMARY KEY,card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
			anchor TEXT NOT NULL CHECK(anchor IN ('start','due','at')),offset_minutes INTEGER NOT NULL DEFAULT 0,
			trigger_at TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','delivered','cancelled')),
			delivered_at TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,
			original_trigger_at TEXT, UNIQUE(card_id,anchor,offset_minutes));
		CREATE INDEX IF NOT EXISTS idx_reminders_pending_time ON reminders(status,trigger_at,id);
		CREATE INDEX IF NOT EXISTS idx_reminders_card ON reminders(card_id,status);
		CREATE TABLE IF NOT EXISTS reminder_activity (
			id TEXT PRIMARY KEY,reminder_id TEXT NOT NULL,card_id TEXT NOT NULL,project_id TEXT,title TEXT NOT NULL DEFAULT '',
			anchor TEXT NOT NULL CHECK(anchor IN ('start','due','at')),scheduled_at TEXT NOT NULL,occurred_at TEXT NOT NULL,
			kind TEXT NOT NULL CHECK(kind IN ('delivered','missed','snoozed')),read_at TEXT);
		CREATE INDEX IF NOT EXISTS idx_reminder_activity_time ON reminder_activity(occurred_at DESC,id DESC);
		CREATE INDEX IF NOT EXISTS idx_reminder_activity_unread ON reminder_activity(read_at,occurred_at DESC);`

// ensureCardCompatibilityColumns keeps the native kernel able to open older
// Electron-created snapshots directly. iOS may download a workspace that has
// not been opened by the current desktop release, so it cannot rely on the
// Electron migration runner having introduced every compatibility mirror.
func ensureCardCompatibilityColumns(tx *sql.Tx) error {
	rows, err := tx.Query(`PRAGMA table_info(cards)`)
	if err != nil {
		return fmt.Errorf("inspect card schema: %w", err)
	}
	existing := map[string]bool{}
	for rows.Next() {
		var cid int
		var name, dataType string
		var notNull, primaryKey int
		var defaultValue any
		if err := rows.Scan(&cid, &name, &dataType, &notNull, &defaultValue, &primaryKey); err != nil {
			rows.Close()
			return fmt.Errorf("inspect card schema: %w", err)
		}
		existing[name] = true
	}
	if err := rows.Close(); err != nil {
		return fmt.Errorf("inspect card schema: %w", err)
	}
	columns := []struct{ name, definition string }{
		{"board_id", "TEXT NOT NULL DEFAULT ''"}, {"parent_id", "TEXT"},
		{"title", "TEXT NOT NULL DEFAULT ''"}, {"content", "TEXT NOT NULL DEFAULT ''"},
		{"status", "TEXT NOT NULL DEFAULT 'in_progress'"}, {"flagged", "INTEGER NOT NULL DEFAULT 0"},
		{"due_at", "TEXT"}, {"trigger_at", "TEXT"}, {"available_at", "TEXT"},
		{"repeat_enabled", "INTEGER NOT NULL DEFAULT 0"}, {"sort", "REAL NOT NULL DEFAULT 0"},
		{"created_at", "TEXT NOT NULL DEFAULT ''"}, {"updated_at", "TEXT NOT NULL DEFAULT ''"}, {"deleted_at", "TEXT"},
		{"title_auto_generated", "INTEGER NOT NULL DEFAULT 0"},
		{"reference_count", "INTEGER NOT NULL DEFAULT 0"},
		{"kind", "TEXT NOT NULL DEFAULT 'task'"},
		{"card_type", "TEXT NOT NULL DEFAULT 'task'"},
		{"content_mode", "TEXT NOT NULL DEFAULT 'standard'"},
		{"execution_status", "TEXT NOT NULL DEFAULT 'in_progress'"},
		{"lifecycle_status", "TEXT NOT NULL DEFAULT 'normal'"},
		{"generated_by_rule_id", "TEXT"}, {"source_note_id", "TEXT"},
		{"source_note_block_id", "TEXT"}, {"source_note_missing", "INTEGER NOT NULL DEFAULT 0"},
		{"note_archived_at", "TEXT"}, {"status_before_delete", "TEXT"}, {"status_changed_at", "TEXT"},
		{"started_at", "TEXT"}, {"repeat_paused", "INTEGER NOT NULL DEFAULT 0"},
		{"repeat_paused_at", "TEXT"}, {"repeat_instance", "INTEGER NOT NULL DEFAULT 0"},
		{"is_directory", "INTEGER NOT NULL DEFAULT 0"}, {"repeat_interval", "INTEGER NOT NULL DEFAULT 1"},
		{"repeat_unit", "TEXT NOT NULL DEFAULT 'day'"}, {"repeat_start", "TEXT"}, {"repeat_policy", "TEXT"},
		{"repeat_weekdays", "TEXT NOT NULL DEFAULT '[]'"}, {"repeat_month_days", "TEXT NOT NULL DEFAULT '[]'"},
		{"repeat_auto_abandon_enabled", "INTEGER NOT NULL DEFAULT 0"},
		{"repeat_auto_abandon_after", "INTEGER NOT NULL DEFAULT 1"},
		{"repeat_due_enabled", "INTEGER NOT NULL DEFAULT 0"}, {"repeat_due_interval", "INTEGER NOT NULL DEFAULT 1"},
		{"repeat_due_unit", "TEXT NOT NULL DEFAULT 'hour'"}, {"repeat_cycle_interval", "INTEGER"},
		{"repeat_cycle_unit", "TEXT"}, {"child_mode", "TEXT NOT NULL DEFAULT 'parallel'"},
		{"focus_minutes", "REAL NOT NULL DEFAULT 0"}, {"pomodoro_count", "REAL NOT NULL DEFAULT 0"},
		{"record_version", "INTEGER NOT NULL DEFAULT 1"}, {"sync_revision", "INTEGER NOT NULL DEFAULT 0"}, {"last_modified_device_id", "TEXT"},
	}
	for _, column := range columns {
		if existing[column.name] {
			continue
		}
		if _, err := tx.Exec(`ALTER TABLE cards ADD COLUMN ` + column.name + ` ` + column.definition); err != nil {
			return fmt.Errorf("add card compatibility column %s: %w", column.name, err)
		}
	}
	_, err = tx.Exec(`UPDATE cards SET
		kind=COALESCE(NULLIF(kind,''),'task'), card_type=COALESCE(NULLIF(card_type,''),CASE WHEN kind='note' THEN 'note' ELSE 'task' END),
		content_mode=COALESCE(NULLIF(content_mode,''),CASE WHEN kind='note' THEN 'note' ELSE 'standard' END),
		execution_status=COALESCE(NULLIF(execution_status,''),CASE WHEN status='staged' THEN 'staged' WHEN status='done' THEN 'done' WHEN status='abandoned' THEN 'paused' ELSE 'in_progress' END),
		lifecycle_status=COALESCE(NULLIF(lifecycle_status,''),CASE WHEN status='deleted' THEN 'deleted' ELSE 'normal' END),
		repeat_weekdays=COALESCE(repeat_weekdays,'[]'),repeat_month_days=COALESCE(repeat_month_days,'[]')`)
	if err != nil {
		return fmt.Errorf("normalize card compatibility columns: %w", err)
	}
	return nil
}

func (repository *Repository) Close() error {
	if repository == nil || repository.db == nil {
		return nil
	}
	if repository.search != nil {
		repository.search.close()
	}
	if repository.stats != nil && repository.stats.disk != nil && repository.readers != nil {
		repository.stats.disk.close()
	}
	if repository.v2 != nil {
		repository.v2.Shutdown()
	}
	if repository.readers != nil {
		return errors.Join(repository.readers.Close(), repository.db.Close())
	}
	return repository.db.Close()
}

func (repository *Repository) validate() error {
	rows, err := repository.db.Query(`SELECT name FROM sqlite_master
		WHERE (type = 'table' OR (type='view' AND name='cards')) AND name IN ('metadata', 'projects', 'boards', 'cards', 'board_card_metrics')`)
	if err != nil {
		return fmt.Errorf("inspect workspace: %w", err)
	}
	defer rows.Close()
	found := map[string]bool{}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return fmt.Errorf("inspect workspace: %w", err)
		}
		found[name] = true
	}
	for _, required := range []string{"metadata", "projects", "boards", "cards", "board_card_metrics"} {
		if !found[required] {
			return ErrInvalidWorkspace
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	var fenced bool
	if err := repository.db.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='v2_identity')").Scan(&fenced); err != nil {
		return err
	}
	if fenced {
		var id syncv2.Identity
		if err := repository.db.QueryRow(`SELECT workspace,device,replica,g.value FROM v2_identity,metadata g WHERE singleton=1
 AND g.key='sync_v2_generation' AND length(g.value)>0
 AND workspace=(SELECT value FROM metadata WHERE key='workspace_sync_id')
 AND replica=(SELECT value FROM metadata WHERE key='replica_id')
 AND (SELECT value FROM metadata WHERE key='sync_protocol') IN ('2','2.1')`).Scan(&id.Workspace, &id.Device, &id.Replica, &repository.v2Generation); err != nil {
			return ErrInvalidWorkspace
		}
		repository.v2Workspace = id.Workspace
		if repository.writable {
			db, ok := repository.db.(*sql.DB)
			if !ok {
				return ErrInvalidWorkspace
			}
			engine, err := syncv2.Open(db, id, projectV2)
			if err != nil {
				return err
			}
			repository.v2 = engine.WithBatch(batchV2)
		}
	}
	return nil
}

func (repository *Repository) ListProjects(cursor *ProjectCursor, limit int, includeArchived bool) (ProjectPage, error) {
	if limit < 1 {
		limit = 30
	}
	if limit > 100 {
		limit = 100
	}
	if cursor != nil && strings.TrimSpace(cursor.ID) == "" {
		return ProjectPage{}, ErrInvalidCursor
	}
	return repository.projectPage(cursor, limit, includeArchived, false)
}

type WorkspaceCatalog struct {
	Projects []Project `json:"projects"`
	Tags     []Tag     `json:"tags"`
}

// The desktop shell also needs tombstones for history and data management.
// Read both collections from the same snapshot, without truncating the shell.
func (repository *Repository) WorkspaceCatalog() (WorkspaceCatalog, error) {
	page, err := repository.projectPage(nil, 0, true, true)
	if err != nil {
		return WorkspaceCatalog{}, err
	}
	tags, err := repository.tags(true)
	return WorkspaceCatalog{Projects: page.Items, Tags: tags}, err
}

func (repository *Repository) projectPage(cursor *ProjectCursor, limit int, includeArchived, all bool) (ProjectPage, error) {
	query := `SELECT id, title, title_auto_generated, color, sort, focus_minutes, pomodoro_count,
		record_version, sync_revision, created_at, updated_at, deleted_at, archived_at
		FROM projects WHERE 1=1`
	if !all {
		query += " AND deleted_at IS NULL"
	}
	arguments := []any{}
	if !includeArchived {
		query += ` AND archived_at IS NULL`
	}
	if cursor != nil {
		query += ` AND (sort > ? OR (sort = ? AND id > ?))`
		arguments = append(arguments, cursor.Sort, cursor.Sort, cursor.ID)
	}
	query += ` ORDER BY sort, id`
	if !all {
		query += " LIMIT ?"
		arguments = append(arguments, limit+1)
	}
	rows, err := repository.db.Query(query, arguments...)
	if err != nil {
		return ProjectPage{}, fmt.Errorf("list projects: %w", err)
	}
	defer rows.Close()
	projects := make([]Project, 0, limit+1)
	for rows.Next() {
		var project Project
		var titleAutoGenerated int64
		var deletedAt, archivedAt sql.NullString
		if err := rows.Scan(&project.ID, &project.Title, &titleAutoGenerated, &project.Color, &project.Sort,
			&project.FocusMinutes, &project.PomodoroCount, &project.RecordVersion, &project.SyncRevision,
			&project.CreatedAt, &project.UpdatedAt, &deletedAt, &archivedAt); err != nil {
			return ProjectPage{}, fmt.Errorf("list projects: %w", err)
		}
		project.TitleAutoGenerated = titleAutoGenerated != 0
		project.DeletedAt = nullableString(deletedAt)
		project.ArchivedAt = nullableString(archivedAt)
		projects = append(projects, project)
	}
	if err := rows.Err(); err != nil {
		return ProjectPage{}, fmt.Errorf("list projects: %w", err)
	}
	page := ProjectPage{Items: projects}
	if !all && len(projects) > limit {
		page.Items = projects[:limit]
		last := page.Items[len(page.Items)-1]
		page.NextCursor = &ProjectCursor{Sort: last.Sort, ID: last.ID}
	}
	return page, nil
}

func (repository *Repository) ListKanbanShells(projectID string) ([]KanbanShell, error) {
	table, err := itemMetadataTable(repository.db)
	if err != nil {
		return nil, err
	}
	cardCount, rootCount := homeCountSQL(table)
	rows, err := repository.db.Query(`
		SELECT b.id, COALESCE(b.project_id, ''), b.status, b.status_changed_at, b.title,
			b.title_auto_generated, b.color, b.sort, b.height, b.execution_mode,
			b.focus_minutes, b.pomodoro_count, b.filter_pending, b.filter_staged,
			b.filter_in_progress, b.filter_done, b.filter_abandoned, b.filter_deleted,
			b.record_version, b.sync_revision, b.created_at, b.updated_at, b.deleted_at,
			`+cardCount+`, `+rootCount+`
		FROM boards b LEFT JOIN board_card_metrics m ON m.board_id = b.id
		WHERE COALESCE(b.project_id, '') = ? AND b.status = 'active'
		ORDER BY (b.id = ?) DESC, b.sort, b.id`, projectID, projectInboxPrefix+projectID)
	if err != nil {
		return nil, fmt.Errorf("list kanban shells: %w", err)
	}
	defer rows.Close()
	kanbans := []KanbanShell{}
	for rows.Next() {
		var kanban KanbanShell
		var statusChangedAt, deletedAt sql.NullString
		var height sql.NullInt64
		var titleAutoGenerated, waiting, staged, inProgress, done, abandoned, deleted int64
		if err := rows.Scan(&kanban.ID, &kanban.ProjectID, &kanban.Status, &statusChangedAt,
			&kanban.Title, &titleAutoGenerated, &kanban.Color, &kanban.Sort, &height,
			&kanban.ExecutionMode, &kanban.FocusMinutes, &kanban.PomodoroCount, &waiting,
			&staged, &inProgress, &done, &abandoned, &deleted, &kanban.RecordVersion,
			&kanban.SyncRevision, &kanban.CreatedAt, &kanban.UpdatedAt, &deletedAt,
			&kanban.CardCount, &kanban.RootCardCount); err != nil {
			return nil, fmt.Errorf("list kanban shells: %w", err)
		}
		kanban.TitleAutoGenerated = titleAutoGenerated != 0
		kanban.StatusChangedAt = nullableString(statusChangedAt)
		kanban.DeletedAt = nullableString(deletedAt)
		if height.Valid {
			value := height.Int64
			kanban.Height = &value
		}
		if kanban.ExecutionMode != "serial" {
			kanban.ExecutionMode = "parallel"
		}
		kanban.Filter = CardFilter{
			Waiting: waiting != 0, Staged: staged != 0, InProgress: inProgress != 0,
			Done: done != 0, Abandoned: abandoned != 0, Deleted: deleted != 0,
		}
		kanbans = append(kanbans, kanban)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list kanban shells: %w", err)
	}
	return kanbans, nil
}

func nullableString(value sql.NullString) *string {
	if !value.Valid {
		return nil
	}
	result := value.String
	return &result
}
