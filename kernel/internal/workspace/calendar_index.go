package workspace

import (
	"crypto/sha256"
	"encoding/json"
	"maps"
	"sync"
	"time"
)

// Only cache IDs, cursor keys and aggregates. Payloads, reminders, kanban
// shells and privacy policy are read from the caller's own snapshot.
type calendarCandidate struct {
	id, updatedAt, slot, spans string
	count, total               int64
}
type calendarWindowResult struct {
	rows []calendarCandidate
	days map[string]int64
}
type calendarIndex struct {
	mu    sync.Mutex
	pages map[[32]byte]calendarWindowResult
}

func (r *Repository) calendarKey(q CalendarCardQuery, split bool) ([32]byte, bool) {
	var zero [32]byte
	if _, ok := r.db.(snapshot); !ok || r.stats == nil || split || q.Unscheduled {
		return zero, false
	}
	var ready bool
	if err := r.db.QueryRow(statsObserversReady).Scan(&ready); err != nil || !ready {
		return zero, false
	}
	// Observers cover membership, hierarchy, ordering and slot edits.
	// Include rule anchors explicitly, even for imports preserving updated_at.
	var meta string
	var hidden bool
	err := r.db.QueryRow(`SELECT json_array(
 (SELECT schema_version FROM pragma_schema_version),
 (SELECT json_group_array(json_array(board,rev)) FROM local_stats_revision),
 (SELECT json_group_array(json_array(board,rev)) FROM local_status_order),
 (SELECT json_group_array(json_array(board,part,rev)) FROM local_stats_chunks),
 (SELECT json_group_array(json_array(id,repeat_start,repeat_paused)) FROM workspace_items WHERE repeat_enabled=1 AND card_type='recurrence_rule' AND deleted_at IS NULL AND lifecycle_status='normal' AND note_archived_at IS NULL AND status<>'deleted' AND repeat_paused=0 AND repeat_start IS NOT NULL)),
 EXISTS(SELECT 1 FROM sqlite_temp_schema WHERE name='hidden_projects')`).Scan(&meta, &hidden)
	if err != nil {
		return zero, false
	}
	if hidden {
		var ids string
		if r.db.QueryRow("SELECT json_group_array(id) FROM hidden_projects").Scan(&ids) != nil {
			return zero, false
		}
		meta += ids
	}
	// With both waiting and active selected (or neither), membership does
	// not depend on the current time. Range and local calendar still matter.
	q.Now = ""
	a, _ := parseGlobalTime(q.RangeStart)
	b, _ := parseGlobalTime(q.RangeEnd)
	key, err := json.Marshal([]any{"calendar-v1", q, meta, time.Local.String(), a.Local().String(), b.Local().String()})
	return sha256.Sum256(key), err == nil
}
func (idx *calendarIndex) load(key [32]byte) (calendarWindowResult, bool) {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	v, ok := idx.pages[key]
	v.days = maps.Clone(v.days)
	return v, ok
}
func (idx *calendarIndex) put(key [32]byte, v calendarWindowResult) bool {
	size := 0
	for _, c := range v.rows {
		size += len(c.id) + len(c.spans) + len(c.slot) + len(c.updatedAt)
	}
	if size > 1<<20 || len(v.days) > 366 {
		return false
	}
	idx.mu.Lock()
	defer idx.mu.Unlock()
	if idx.pages == nil {
		idx.pages = map[[32]byte]calendarWindowResult{}
	}
	if len(idx.pages) >= 32 {
		for k := range idx.pages {
			delete(idx.pages, k)
			break
		}
	}
	v.days = maps.Clone(v.days)
	idx.pages[key] = v
	return true
}

// Only persist the latest dense month. Cursor pages stay in memory. The
// key includes all filters, local dates, visibility and transaction tokens.
func calendarFile(key [32]byte) statsFile {
	return statsFile{name: "month.calendar", key: key}
}

type storedCalendarRow struct {
	ID, Updated, Slot, Spans string
	Count, Total             int64
}

func storeCalendar(rows []calendarCandidate) []storedCalendarRow {
	out := make([]storedCalendarRow, len(rows))
	for i, c := range rows {
		out[i] = storedCalendarRow{c.id, c.updatedAt, c.slot, c.spans, c.count, c.total}
	}
	return out
}
func (d *statsDisk) readCalendar(key [32]byte) (calendarWindowResult, bool) {
	var rows []storedCalendarRow
	var v calendarWindowResult
	if !d.decode(calendarFile(key), &rows) || len(rows) == 0 || len(rows) > 241 {
		return v, false
	}
	for _, c := range rows {
		if c.ID == "" || c.Total != rows[0].Total || c.Total < int64(len(rows)) || c.Count < 0 {
			return calendarWindowResult{}, false
		}
		v.rows = append(v.rows, calendarCandidate{c.ID, c.Updated, c.Slot, c.Spans, c.Count, c.Total})
	}
	return v, true
}
