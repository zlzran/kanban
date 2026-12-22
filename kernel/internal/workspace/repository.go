package workspace

import (
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"path/filepath"
	"strings"

	_ "modernc.org/sqlite"
)

var (
	ErrInvalidWorkspace = errors.New("invalid YishanKanban workspace")
	ErrInvalidCursor    = errors.New("invalid cursor")
)

type Repository struct {
	db       *sql.DB
	writable bool
}

func OpenReadOnly(filename string) (*Repository, error) {
	return open(filename, false)
}

func OpenReadWrite(filename string) (*Repository, error) {
	return open(filename, true)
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
	dsn := (&url.URL{Scheme: "file", Path: absolute, RawQuery: query.Encode()}).String()
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open workspace: %w", err)
	}
	db.SetMaxOpenConns(1)
	repository := &Repository{db: db, writable: writable}
	if err := repository.validate(); err != nil {
		_ = db.Close()
		return nil, err
	}
	if writable {
		if err := repository.ensureKernelSchema(); err != nil {
			_ = db.Close()
			return nil, err
		}
	}
	return repository, nil
}

func (repository *Repository) Writable() bool { return repository != nil && repository.writable }

func (repository *Repository) ensureKernelSchema() error {
	// The desktop migrator owns versioned databases. Check before any DDL.
	var declared int
	errVersion := repository.db.QueryRow("SELECT value FROM metadata WHERE key='schema_version'").Scan(&declared)
	if errVersion != nil && !errors.Is(errVersion, sql.ErrNoRows) {
		return ErrInvalidWorkspace
	}
	if errVersion == nil && declared != workspaceSchemaVersion {
		return ErrInvalidWorkspace
	}
	if err := repository.ensureCardCompatibilityColumns(); err != nil {
		return err
	}
	var hadReminderSettings int
	if err := repository.db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='card_reminder_settings'`).Scan(&hadReminderSettings); err != nil {
		return fmt.Errorf("inspect reminder settings schema: %w", err)
	}
	_, err := repository.db.Exec(`CREATE TABLE IF NOT EXISTS sync_field_revisions (
		entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,field_path TEXT NOT NULL,revision INTEGER NOT NULL,
		device_id TEXT,PRIMARY KEY(entity_type,entity_id,field_path));
		CREATE INDEX IF NOT EXISTS idx_sync_field_revisions_entity ON sync_field_revisions(entity_type,entity_id,revision);
		CREATE TABLE IF NOT EXISTS kernel_commands (
		command_id TEXT PRIMARY KEY, response_json TEXT NOT NULL, created_at TEXT NOT NULL);
		CREATE TABLE IF NOT EXISTS kernel_events (
		sequence INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, command_id TEXT,
		entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, operation TEXT NOT NULL,
		project_id TEXT, kanban_id TEXT, changed_fields_json TEXT NOT NULL DEFAULT '[]', occurred_at TEXT NOT NULL);
		CREATE INDEX IF NOT EXISTS idx_kernel_events_sequence ON kernel_events(sequence);
		CREATE TABLE IF NOT EXISTS note_versions (
		id TEXT PRIMARY KEY,note_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,format TEXT NOT NULL,
		schema_version INTEGER NOT NULL DEFAULT 1,document_json TEXT,markdown TEXT NOT NULL DEFAULT '',
		plain_text TEXT NOT NULL DEFAULT '',source_revision INTEGER NOT NULL DEFAULT 0,kind TEXT NOT NULL,name TEXT,
		pinned INTEGER NOT NULL DEFAULT 0,content_hash TEXT NOT NULL,asset_manifest_json TEXT NOT NULL DEFAULT '[]',created_at TEXT NOT NULL);
		CREATE INDEX IF NOT EXISTS idx_note_versions_note_created ON note_versions(note_id,created_at DESC,id DESC);
		CREATE TABLE IF NOT EXISTS reminders (
			id TEXT PRIMARY KEY,card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
			anchor TEXT NOT NULL CHECK(anchor IN ('start','due')),offset_minutes INTEGER NOT NULL DEFAULT 0,
			trigger_at TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','delivered','cancelled')),
			delivered_at TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,
			UNIQUE(card_id,anchor,offset_minutes));
		CREATE INDEX IF NOT EXISTS idx_reminders_pending_time ON reminders(status,trigger_at,id);
		CREATE INDEX IF NOT EXISTS idx_reminders_card ON reminders(card_id,status);
		CREATE TABLE IF NOT EXISTS reminder_activity (
			id TEXT PRIMARY KEY,reminder_id TEXT NOT NULL,card_id TEXT NOT NULL,project_id TEXT,title TEXT NOT NULL DEFAULT '',
			anchor TEXT NOT NULL CHECK(anchor IN ('start','due')),scheduled_at TEXT NOT NULL,occurred_at TEXT NOT NULL,
			kind TEXT NOT NULL CHECK(kind IN ('delivered','missed','snoozed')),read_at TEXT);
		CREATE INDEX IF NOT EXISTS idx_reminder_activity_time ON reminder_activity(occurred_at DESC,id DESC);
		CREATE INDEX IF NOT EXISTS idx_reminder_activity_unread ON reminder_activity(read_at,occurred_at DESC);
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
	if hadReminderSettings == 0 {
		if _, err = repository.db.Exec(`DELETE FROM metadata WHERE key IN ('sync_baseline_cursor','sync_baseline_complete')`); err != nil {
			return fmt.Errorf("reset reminder sync baseline: %w", err)
		}
	}
	return nil
}

// ensureCardCompatibilityColumns keeps the native kernel able to open older
// Electron-created snapshots directly. iOS may download a workspace that has
// not been opened by the current desktop release, so it cannot rely on the
// Electron migration runner having introduced every compatibility mirror.
func (repository *Repository) ensureCardCompatibilityColumns() error {
	rows, err := repository.db.Query(`PRAGMA table_info(cards)`)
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
		{"repeat_unit", "TEXT NOT NULL DEFAULT 'day'"}, {"repeat_start", "TEXT"},
		{"repeat_weekdays", "TEXT NOT NULL DEFAULT '[]'"}, {"repeat_month_days", "TEXT NOT NULL DEFAULT '[]'"},
		{"repeat_auto_abandon_enabled", "INTEGER NOT NULL DEFAULT 0"},
		{"repeat_auto_abandon_after", "INTEGER NOT NULL DEFAULT 1"},
		{"repeat_due_enabled", "INTEGER NOT NULL DEFAULT 0"}, {"repeat_due_interval", "INTEGER NOT NULL DEFAULT 1"},
		{"repeat_due_unit", "TEXT NOT NULL DEFAULT 'hour'"}, {"repeat_cycle_interval", "INTEGER"},
		{"repeat_cycle_unit", "TEXT"}, {"child_mode", "TEXT NOT NULL DEFAULT 'parallel'"},
		{"focus_minutes", "REAL NOT NULL DEFAULT 0"}, {"pomodoro_count", "REAL NOT NULL DEFAULT 0"},
		{"record_version", "INTEGER NOT NULL DEFAULT 1"}, {"sync_revision", "INTEGER NOT NULL DEFAULT 0"},
	}
	for _, column := range columns {
		if existing[column.name] {
			continue
		}
		if _, err := repository.db.Exec(`ALTER TABLE cards ADD COLUMN ` + column.name + ` ` + column.definition); err != nil {
			return fmt.Errorf("add card compatibility column %s: %w", column.name, err)
		}
	}
	_, err = repository.db.Exec(`UPDATE cards SET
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
	return repository.db.Close()
}

func (repository *Repository) validate() error {
	rows, err := repository.db.Query(`SELECT name FROM sqlite_master
		WHERE type = 'table' AND name IN ('metadata', 'projects', 'boards', 'cards', 'board_card_metrics')`)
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
	return rows.Err()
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
	query := `SELECT id, title, title_auto_generated, color, sort, focus_minutes, pomodoro_count,
		record_version, sync_revision, created_at, updated_at, deleted_at, archived_at
		FROM projects WHERE deleted_at IS NULL`
	arguments := []any{}
	if !includeArchived {
		query += ` AND archived_at IS NULL`
	}
	if cursor != nil {
		query += ` AND (sort > ? OR (sort = ? AND id > ?))`
		arguments = append(arguments, cursor.Sort, cursor.Sort, cursor.ID)
	}
	query += ` ORDER BY sort, id LIMIT ?`
	arguments = append(arguments, limit+1)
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
	if len(projects) > limit {
		page.Items = projects[:limit]
		last := page.Items[len(page.Items)-1]
		page.NextCursor = &ProjectCursor{Sort: last.Sort, ID: last.ID}
	}
	return page, nil
}

func (repository *Repository) ListKanbanShells(projectID string) ([]KanbanShell, error) {
	rows, err := repository.db.Query(`
		SELECT b.id, COALESCE(b.project_id, ''), b.status, b.status_changed_at, b.title,
			b.title_auto_generated, b.color, b.sort, b.height, b.execution_mode,
			b.focus_minutes, b.pomodoro_count, b.filter_pending, b.filter_staged,
			b.filter_in_progress, b.filter_done, b.filter_abandoned, b.filter_deleted,
			b.record_version, b.sync_revision, b.created_at, b.updated_at, b.deleted_at,
			COALESCE(m.active_card_count, 0), COALESCE(m.active_root_count, 0)
		FROM boards b LEFT JOIN board_card_metrics m ON m.board_id = b.id
		WHERE COALESCE(b.project_id, '') = ? AND b.status = 'active'
		ORDER BY b.sort, b.id`, projectID)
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
