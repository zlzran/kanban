package workspace

import (
	"errors"
	"modernc.org/sqlite"
	"strings"
)

// Retrying the same expired key can never succeed. Keep trigger errors
// behind the existing non-retryable conflict response on both platforms.
func IsRetiredCommand(err error) bool {
	var dbErr *sqlite.Error
	return errors.As(err, &dbErr) && dbErr.Code() == 1811 && strings.Contains(dbErr.Error(), "retired command")
}

// Legacy IDs carry no timestamp. Once the window fills, a cache miss
// cannot be distinguished from an evicted retry. Reject all such misses.
// The versioned command path remains open regardless of the old cache.
const legacyIDs = `NOT (substr(command_id,-18,5)=':yc1:' AND substr(command_id,-13) NOT GLOB '*[^0-9]*')`

// The response lookup precedes insertion. Rejected inserts propagate
// through the caller's transaction and roll back the entire business write.
const journalRetention = `
CREATE TABLE IF NOT EXISTS kernel_commands (
		command_id TEXT PRIMARY KEY, response_json TEXT NOT NULL, created_at TEXT NOT NULL);
		CREATE TABLE IF NOT EXISTS kernel_events (
		sequence INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, command_id TEXT,
		entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, operation TEXT NOT NULL,
		project_id TEXT, kanban_id TEXT, changed_fields_json TEXT NOT NULL DEFAULT '[]', occurred_at TEXT NOT NULL);
		CREATE INDEX IF NOT EXISTS idx_kernel_events_sequence ON kernel_events(sequence);

CREATE TABLE IF NOT EXISTS kernel_retry_window (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1), floor INTEGER NOT NULL);
INSERT OR IGNORE INTO kernel_retry_window VALUES(1,0);
CREATE TABLE IF NOT EXISTS kernel_retry_ids (
 seq INTEGER PRIMARY KEY, command_id TEXT NOT NULL, stamp INTEGER NOT NULL);
CREATE TRIGGER IF NOT EXISTS kernel_legacy_fence BEFORE INSERT ON kernel_commands
 WHEN NOT (substr(NEW.command_id,-18,5)=':yc1:' AND substr(NEW.command_id,-13) NOT GLOB '*[^0-9]*')
 BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM kernel_commands WHERE ` + legacyIDs + ` LIMIT 1 OFFSET 255)
 THEN RAISE(ABORT,'retired command') END;
 END;
DELETE FROM kernel_commands WHERE rowid IN (
 SELECT rowid FROM kernel_commands WHERE ` + legacyIDs + ` ORDER BY rowid DESC LIMIT -1 OFFSET 256);
CREATE TRIGGER IF NOT EXISTS kernel_bound_responses AFTER INSERT ON kernel_commands
 WHEN substr(NEW.command_id,-18,5)=':yc1:' AND
 substr(NEW.command_id,-13) NOT GLOB '*[^0-9]*'
 BEGIN
 SELECT CASE WHEN CAST(substr(NEW.command_id,-13) AS INTEGER)<=(SELECT floor FROM kernel_retry_window)
 THEN RAISE(ABORT,'retired command') END;
 INSERT INTO kernel_retry_ids(command_id,stamp) VALUES(NEW.command_id,CAST(substr(NEW.command_id,-13) AS INTEGER));
 UPDATE kernel_retry_window SET floor=max(floor,(SELECT stamp FROM kernel_retry_ids ORDER BY seq LIMIT 1))
 WHERE (SELECT max(seq) FROM kernel_retry_ids)-(SELECT min(seq) FROM kernel_retry_ids)>=256;
 DELETE FROM kernel_commands WHERE command_id IN
 (SELECT command_id FROM kernel_retry_ids WHERE seq<=(SELECT max(seq)-256 FROM kernel_retry_ids));
 DELETE FROM kernel_retry_ids WHERE seq<=(SELECT max(seq)-256 FROM kernel_retry_ids);
 END;
CREATE TRIGGER IF NOT EXISTS kernel_bound_events AFTER INSERT ON kernel_events
 BEGIN
 DELETE FROM kernel_events WHERE sequence<=NEW.sequence-512;
 END;`
