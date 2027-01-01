package workspace

import (
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"yishankanban/kernel/internal/syncv2"
)

func v2Require(tx *sql.Tx, query string, args ...any) error {
	var found bool
	if err := tx.QueryRow("SELECT EXISTS("+query+")", args...).Scan(&found); err != nil {
		return err
	}
	if !found {
		return syncv2.ErrMissing
	}
	return nil
}

// Reassemble the winners, including tombstones, so a later edit never
// implicitly restores a deleted record.
func winners(tx *sql.Tx, e syncv2.Entity) (map[string]any, error) {
	rows, err := tx.Query("SELECT field,value FROM v2_fields WHERE kind=? AND entity=?", e.Kind, e.Key)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	m := map[string]any{}
	for rows.Next() {
		var k string
		var raw []byte
		var v any
		if err = rows.Scan(&k, &raw); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(raw, &v); err != nil {
			return nil, err
		}
		m[k] = v
	}
	return m, rows.Err()
}

func group(v any, keys string) (map[string]any, error) {
	m, ok := v.(map[string]any)
	if v == nil {
		return nil, syncv2.ErrMissing
	}
	names := strings.Fields(keys)
	if !ok || len(names) != len(m) {
		return nil, syncv2.ErrInvalid
	}
	for _, k := range names {
		if _, ok = m[k]; !ok {
			return nil, syncv2.ErrInvalid
		}
	}
	return m, nil
}
func projectBusiness(tx *sql.Tx, e syncv2.Entity, at string, rebuild func(*sql.Tx, string, string) error) error {
	err := applyBusiness(tx, e, at, rebuild)
	if errors.Is(err, errSyncDependency) {
		return syncv2.ErrMissing
	}
	return err
}
func applyBusiness(tx *sql.Tx, e syncv2.Entity, at string, rebuild func(*sql.Tx, string, string) error) error {
	m, err := winners(tx, e)
	if err != nil {
		return err
	}
	id := e.Key
	var wall, lifecycleWall int64
	if err = tx.QueryRow("SELECT max(wall),coalesce(max(CASE WHEN field IN ('deleted','lifecycle') THEN wall END),0) FROM v2_fields WHERE kind=? AND entity=?", e.Kind, id).Scan(&wall, &lifecycleWall); err != nil {
		return err
	}
	at = time.UnixMilli(wall).UTC().Format("2006-01-02T15:04:05.000Z")
	lifecycleAt := time.UnixMilli(lifecycleWall).UTC().Format("2006-01-02T15:04:05.000Z")
	p := map[string]any{"updatedAt": at}
	if raw, ok := m["deleted"]; ok {
		deleted, ok := raw.(bool)
		if !ok {
			return syncv2.ErrInvalid
		}
		p["deletedAt"] = nil
		if deleted {
			p["deletedAt"] = lifecycleAt
		}
	}
	switch e.Kind {
	case "tag", "habit":
		title, ok := m["title"].(string)
		if !ok || strings.TrimSpace(title) == "" {
			return syncv2.ErrMissing
		}
		p["title"] = title
		if e.Kind == "tag" {
			if v, ok := m["placement"]; ok {
				pos, err := group(v, "parent order")
				if err != nil {
					return err
				}
				parent, ok := pos["parent"].(string)
				order, valid := numberValue(pos["order"])
				if !ok || !valid || parent == id {
					return syncv2.ErrInvalid
				}
				if parent != "" {
					if err = v2Require(tx, "SELECT 1 FROM tags WHERE id=?", parent); err != nil {
						return err
					}
				}
				p["sort"] = order
			}
		} else {
			plan, err := group(m["plan"], "kind targetValue unit weekdays monthDays startDate endDate projectId")
			if err != nil {
				return err
			}
			for k, v := range plan {
				p[k] = v
			}
			if v, has := m["color"]; has {
				p["color"] = v
			}
			raw, _ := json.Marshal(p)
			var input HabitInput
			if json.Unmarshal(raw, &input) != nil {
				return syncv2.ErrInvalid
			}
			normalized, err := normalizeHabitInput(input)
			if err != nil || normalized.Kind != input.Kind || normalized.TargetValue != input.TargetValue {
				return syncv2.ErrInvalid
			}
			p["weekdays"] = normalized.Weekdays
			p["monthDays"] = normalized.MonthDays
			p["unit"] = normalized.Unit
			if v, ok := m["lifecycle"]; ok {
				p["archivedAt"] = nil
				p["deletedAt"] = nil
				switch v {
				case "normal":
				case "archived":
					p["archivedAt"] = lifecycleAt
				case "deleted":
					p["deletedAt"] = lifecycleAt
				default:
					return syncv2.ErrInvalid
				}
			}
		}
	case "habit_checkin":
		habit, date, ok := splitHabitCheckinID(id)
		if !ok {
			return syncv2.ErrInvalid
		}
		if m["entry"] == nil {
			_, err = tx.Exec("DELETE FROM habit_checkins WHERE habit_id=? AND date=?", habit, date)
			return err
		}
		keys := "value completed note completedAt"
		if raw, ok := m["entry"].(map[string]any); ok {
			if v, exists := raw["targetAtCheckin"]; exists {
				keys += " targetAtCheckin"
				if n, ok := numberValue(v); v != nil && (!ok || n < 1) {
					return syncv2.ErrInvalid
				}
			}
		}
		entry, err := group(m["entry"], keys)
		if err != nil {
			return err
		}
		value, ok := numberValue(entry["value"])
		done, dok := entry["completed"].(bool)
		note, nok := entry["note"].(string)
		if !ok || !dok || !nok || value < 0 {
			return syncv2.ErrInvalid
		}
		if value := entry["completedAt"]; value != nil {
			dateText, _ := value.(string)
			if _, err = time.Parse(time.RFC3339Nano, dateText); err != nil {
				return syncv2.ErrInvalid
			}
		}
		if err = v2Require(tx, "SELECT 1 FROM habits WHERE id=?", habit); err != nil {
			return err
		}
		_, err = tx.Exec(`INSERT INTO habit_checkins(habit_id,date,value,completed,note,completed_at,updated_at,target_at_checkin) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(habit_id,date) DO UPDATE SET target_at_checkin=COALESCE(excluded.target_at_checkin,habit_checkins.target_at_checkin),value=excluded.value,completed=excluded.completed,note=excluded.note,completed_at=excluded.completed_at,updated_at=excluded.updated_at,record_version=habit_checkins.record_version+1`, habit, date, value, done, note, entry["completedAt"], at, entry["targetAtCheckin"])
		return err
	case "reminder_settings":
		if v, present := m["specs"]; present && v == nil {
			if err = resetInstanceReminder(tx, id); err != nil {
				return err
			}
			return rebuildOneReminderRows(tx, id, at)
		}
		if _, ok := m["specs"].([]any); !ok {
			return syncv2.ErrInvalid
		}
		p["specs"] = m["specs"]
	case "card_relation":
		link, err := group(m["link"], "sourceCardId targetType targetId relationKind")
		if err != nil {
			return err
		}
		for k, v := range link {
			p[k] = v
		}
	case "note_document":
		if m["format"] != "blocks_v1" {
			return syncv2.ErrInvalid
		}
		if err = v2Require(tx, "SELECT 1 FROM cards WHERE id=? AND card_type='note'", id); err != nil {
			return err
		}
		p["format"] = "blocks_v1"
		p["schemaVersion"] = 1.0
	case "note_block":
		note, _ := m["noteId"].(string)
		block, _ := m["block"].(map[string]any)
		if note == "" || block == nil {
			return syncv2.ErrMissing
		}
		if children, has := block["children"]; has {
			items, ok := children.([]any)
			if !ok || len(items) > 0 {
				return syncv2.ErrInvalid
			}
		}
		if !validSyncedNoteBlock(id, block) || block["id"] != nil && block["id"] != id {
			return syncv2.ErrInvalid
		}
		pos, err := group(m["placement"], "parent order")
		if err != nil {
			return err
		}
		parent, ok := pos["parent"].(string)
		order, valid := numberValue(pos["order"])
		if !ok || !valid || parent == id {
			return syncv2.ErrInvalid
		}
		if parent != "" {
			if err = v2Require(tx, "SELECT 1 FROM note_block_sync WHERE block_id=? AND note_id=?", parent, note); err != nil {
				return err
			}
		}
		p["noteId"] = note
		p["block"] = block
		p["blockType"] = block["type"]
		p["parentBlockId"] = nullableText(parent)
		p["sort"] = order
	case "app_state":
		if !sharesPreference(id) || id == privacyKey {
			return syncv2.ErrInvalid
		}
		if id == "focus" {
			value, ok := m["pref:session"]
			if !ok || len(m) != 1 {
				return syncv2.ErrInvalid
			}
			p["value"] = value
			break
		}
		prefs := map[string]any{}
		if err = ensureSyncEntity(tx, "app_state", id, p, at); err != nil {
			return err
		}
		var raw string
		if err = tx.QueryRow("SELECT value_json FROM app_state WHERE key=?", id).Scan(&raw); err != nil {
			return err
		}
		if raw != "null" && json.Unmarshal([]byte(raw), &prefs) != nil {
			return syncv2.ErrInvalid
		}
		for k, v := range m {
			key := k[5:]
			if id == pageKey && containsString(pageLocal, key) {
				return syncv2.ErrInvalid
			}
			prefs[key] = v
		}
		p["value"] = prefs
	case "privacy":
		if id != privacyKey {
			return syncv2.ErrInvalid
		}
		policy, err := group(m["policy"], "previous value")
		if err != nil {
			return err
		}
		p["value"] = policy["value"]
		e.Kind = "app_state"
	case "focus_record":
		return projectCredit(tx, id, m, at)
	default:
		return syncv2.ErrInvalid
	}
	if err = projectSyncFields(tx, e.Kind, id, p, at, 0, "", -1, nil, nil, rebuild); err != nil {
		return err
	}
	if e.Kind == "tag" && m["placement"] != nil {
		return tagTree(tx, id)
	}
	return nil
}

func projectCredit(tx *sql.Tx, id string, m map[string]any, at string) error {
	credit, err := group(m["credit"], "targetType targetId projectId completedAt minutes pomodoros")
	if err != nil {
		return err
	}
	minutes, ok := numberValue(credit["minutes"])
	count, valid := numberValue(credit["pomodoros"])
	target, _ := credit["targetId"].(string)
	kind, _ := credit["targetType"].(string)
	completed, _ := credit["completedAt"].(string)
	if _, err = time.Parse(time.RFC3339Nano, completed); err != nil || !ok || !valid || minutes < 0 || count < 0 || target == "" {
		return syncv2.ErrInvalid
	}
	tables := map[string]string{"card": "cards", "project": "projects", "board": "boards"}
	if kind != "global" {
		if tables[kind] == "" {
			return syncv2.ErrInvalid
		}
		if err = v2Require(tx, "SELECT 1 FROM "+tables[kind]+" WHERE id=?", target); err != nil {
			return err
		}
	}
	oldKind, oldTarget := "", ""
	err = tx.QueryRow("SELECT target_type,target_id FROM focus_records WHERE id=?", id).Scan(&oldKind, &oldTarget)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if m["deleted"] == true {
		_, err = tx.Exec("DELETE FROM focus_records WHERE id=?", id)
	} else {
		if v, has := m["journal"]; has {
			if _, ok := v.(string); !ok && v != nil {
				return syncv2.ErrInvalid
			}
			credit["journal"] = v
		}
		err = projectSyncFields(tx, "focus_record", id, credit, at, 0, "", -1, nil, nil, rebuildSyncedNote)
	}
	if err != nil {
		return err
	}
	for _, t := range [][2]string{{oldKind, oldTarget}, {kind, target}} {
		if table := tables[t[0]]; table != "" {
			_, err = tx.Exec("UPDATE "+table+" SET (focus_minutes,pomodoro_count)=(SELECT COALESCE(sum(minutes),0)+coalesce((SELECT minutes FROM v2_focus_base WHERE kind=?1 AND id=?2),0),COALESCE(sum(pomodoros),0)+coalesce((SELECT pomodoros FROM v2_focus_base WHERE kind=?1 AND id=?2),0) FROM focus_records WHERE target_type=?1 AND target_id=?2) WHERE id=?2", t[0], t[1])
			if err != nil {
				return err
			}
		}
	}
	return nil
}

// Project resolved placements without changing their sync stamps. A move can
// change descendant depths, including edges suppressed on a previous pull.
// Resolve cycles first, then lift each fourth level to a root on both devices.
func tagTree(tx *sql.Tx, id string) error {
	// Titles, membership and sibling ordering cannot change another edge.
	var unchanged bool
	if err := tx.QueryRow(`SELECT coalesce(t.parent_id,'')=json_extract(CAST(f.value AS TEXT),'$.parent')
      FROM tags t JOIN v2_fields f ON f.kind='tag' AND f.entity=t.id AND f.field='placement' WHERE t.id=?`, id).Scan(&unchanged); err != nil {
		return err
	}
	if unchanged {
		return nil
	}
	rows, err := tx.Query(`SELECT t.id,coalesce(t.parent_id,''),json_extract(CAST(f.value AS TEXT),'$.parent'),
 f.wall,f.logical,f.replica,f.op FROM tags t JOIN v2_fields f ON f.kind='tag' AND f.entity=t.id AND f.field='placement'`)
	if err != nil {
		return err
	}
	defer rows.Close()
	parents, old := map[string]string{}, map[string]string{}
	stamps := map[string]syncv2.Stamp{}
	for rows.Next() {
		var node, prior, parent string
		var stamp syncv2.Stamp
		if err = rows.Scan(&node, &prior, &parent, &stamp.Wall, &stamp.Logical, &stamp.Replica, &stamp.ID); err != nil {
			return err
		}
		parents[node], old[node], stamps[node] = parent, prior, stamp
	}
	if err = rows.Err(); err != nil {
		return err
	}
	// Chain nodes without an explicit placement (for example a title-only
	// creation) are roots. Only traverse the affected component.
	children := map[string][]string{}
	for key, parent := range parents {
		if parent != "" {
			children[parent] = append(children[parent], key)
		}
	}
	depths := map[string]int{"": 0}
	pending := []string{id, old[id]}
	visited := map[string]bool{}
	for len(pending) > 0 {
		start := pending[len(pending)-1]
		pending = pending[:len(pending)-1]
		if start == "" || visited[start] {
			continue
		}
		visited[start] = true
		pending = append(pending, children[start]...)
		if _, known := depths[start]; known {
			continue
		}
		var path []string
		seen := map[string]int{}
		for k := start; k != ""; k = parents[k] {
			if _, known := depths[k]; known {
				break
			}
			if i, cycle := seen[k]; cycle {
				drop := path[i]
				for _, node := range path[i+1:] {
					if stamps[node].Compare(stamps[drop]) < 0 {
						drop = node
					}
				}
				parents[drop] = ""
				break
			}
			seen[k] = len(path)
			path = append(path, k)
			pending = append(pending, k)
		}
		// Re-walk after cutting a cycle so the chain ends at its chosen root.
		path = path[:0]
		for k := start; k != ""; k = parents[k] {
			if _, known := depths[k]; known {
				break
			}
			path = append(path, k)
		}
		for i := len(path) - 1; i >= 0; i-- {
			node := path[i]
			parent := parents[node]
			if depths[parent] >= 3 {
				parent = ""
			}
			depths[node] = depths[parent] + 1
			if previous, exists := old[node]; exists && previous != parent {
				if _, err = tx.Exec("UPDATE tags SET parent_id=nullif(?,'') WHERE id=?", parent, node); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

// Old versions rejected the encoder's explicit null for an optional journal.
// Requeue only these invalid packets once, keeping their body and identity.
// The normal apply pipeline still validates the credit and deduplicates it.
func (r *Repository) retryNullableJournals() error {
	var done bool
	if err := r.db.QueryRow("SELECT EXISTS(SELECT 1 FROM metadata WHERE key='local_nullable_journal_retry_v1')").Scan(&done); err != nil || done {
		return err
	}
	tx, err := r.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	_, err = tx.Exec(`UPDATE v2_inbox SET due=0,attempt=0,reason=''
 WHERE due<0 AND reason='invalid' AND CASE WHEN json_valid(CAST(body AS TEXT))
 THEN json_extract(CAST(body AS TEXT),'$.target.kind')='focus_record'
 AND json_type(CAST(body AS TEXT),'$.fields.journal')='null' ELSE 0 END;
 INSERT OR IGNORE INTO metadata(key,value) VALUES('local_nullable_journal_retry_v1','1')`)
	if err != nil {
		return err
	}
	return tx.Commit()
}
