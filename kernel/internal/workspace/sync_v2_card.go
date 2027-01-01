package workspace

import (
	"database/sql"
	"strings"
	"time"
	"yishankanban/kernel/internal/syncv2"
)

func cardGroup(tx *sql.Tx, id, key string, v any, set func(string, any)) error {
	switch key {
	case "childMode":
		mode, err := taskPatchValue(key, v)
		if err != nil {
			return err
		}
		set("child_mode", mode)
	case "origin":
		if v == nil {
			set("source_note_id", nil)
			set("source_note_block_id", nil)
			set("source_note_missing", false)
			return nil
		}
		p, err := group(v, "note block missing")
		if err != nil {
			return err
		}
		n, _ := p["note"].(string)
		b, _ := p["block"].(string)
		missing, ok := p["missing"].(bool)
		if !ok || n == "" || b == "" {
			return syncv2.ErrInvalid
		}
		set("source_note_id", n)
		set("source_note_block_id", b)
		set("source_note_missing", missing)
	case "type":
		p, ok := v.(map[string]any)
		if !ok {
			return syncv2.ErrInvalid
		}
		kind, _ := p["kind"].(string)
		if kind != "recurrence_rule" && len(p) != 1 {
			return syncv2.ErrInvalid
		}
		mirror, mode := "task", "standard"
		switch kind {
		case "note":
			mirror = "note"
			mode = "note"
		case "task", "directory":
		case "recurrence_rule":
			if _, err := group(v, "kind repeatInterval repeatUnit repeatStart repeatPolicy repeatWeekdays repeatMonthDays repeatPaused repeatPausedAt repeatDueEnabled repeatDueInterval repeatDueUnit repeatAutoAbandonEnabled repeatAutoAbandonAfter"); err != nil {
				return err
			}
			if !validRecurrenceTimePatch(p) || p["repeatStart"] == nil {
				return syncv2.ErrInvalid
			}
			for k, value := range p {
				if k == "kind" {
					continue
				}
				converted, err := taskPatchValue(k, value)
				if err != nil {
					return err
				}
				set(syncFields["card"][k], converted)
			}
		default:
			return syncv2.ErrInvalid
		}
		set("card_type", kind)
		set("kind", mirror)
		set("content_mode", mode)
		set("is_directory", kind == "directory")
		set("repeat_enabled", kind == "recurrence_rule")
	case "occurrence":
		p, err := group(v, "rule trigger")
		if err != nil {
			return err
		}
		rule, _ := p["rule"].(string)
		trigger, _ := p["trigger"].(string)
		if _, ok := parseScheduleTimestamp(&trigger); !ok || rule == "" {
			return syncv2.ErrInvalid
		}
		if instant, err := time.Parse(time.RFC3339Nano, trigger); err == nil {
			trigger = strings.Replace(instant.UTC().Format("2006-01-02T15:04:05.000Z"), ".000Z", "Z", 1)
		}
		// Do not manufacture a new deterministic ID where the baseline already
		// contains one or more historically named instances. Keep all originals.
		slot := trigger
		if len(slot) == 16 {
			slot += ":00"
		}
		var occupied bool
		if err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM v2_legacy_slots WHERE rule=? AND trigger_at=? AND id<>?)", rule, slot, id).Scan(&occupied); err != nil {
			return err
		}
		if occupied {
			return syncv2.ErrInvalid
		}
		if id != occurrenceID(rule, trigger) {
			return syncv2.ErrInvalid
		}
		if err = v2Require(tx, "SELECT 1 FROM cards WHERE id=? AND card_type='recurrence_rule'", rule); err != nil {
			return err
		}
		var interval int
		var unit string
		if err = tx.QueryRow("SELECT repeat_interval,repeat_unit FROM cards WHERE id=?", rule).Scan(&interval, &unit); err != nil {
			return err
		}
		set("repeat_cycle_interval", interval)
		set("repeat_cycle_unit", unit)
		set("repeat_instance", true)
		set("generated_by_rule_id", rule)
		set("trigger_at", trigger)
	default:
		if !strings.HasPrefix(key, "tag:") {
			return syncv2.ErrInvalid
		}
		present, ok := v.(bool)
		if !ok {
			return syncv2.ErrInvalid
		}
		if present {
			if err := v2Require(tx, "SELECT 1 FROM tags WHERE id=?", key[4:]); err != nil {
				return err
			}
			_, err := tx.Exec("INSERT OR IGNORE INTO card_tags(card_id,tag_id) VALUES(?,?)", id, key[4:])
			return err
		}
		_, err := tx.Exec("DELETE FROM card_tags WHERE card_id=? AND tag_id=?", id, key[4:])
		return err
	}
	return nil
}

func validateV2Card(tx *sql.Tx, id string, f syncv2.Fields) error {
	var kind, parent, rule string
	var scheduled, document bool
	if err := tx.QueryRow(`SELECT c.card_type,coalesce(p.card_type,''),coalesce(c.generated_by_rule_id,''),
 c.due_at IS NOT NULL OR c.available_at IS NOT NULL, EXISTS(SELECT 1 FROM note_documents WHERE note_id=c.id)
 FROM workspace_items c LEFT JOIN workspace_items p ON c.parent_id=p.id WHERE c.id=?`, id).Scan(&kind, &parent, &rule, &scheduled, &document); err != nil {
		return err
	}
	if parent == "recurrence_rule" {
		if err := v2Require(tx, "SELECT 1 FROM cards WHERE id=? AND parent_id=generated_by_rule_id", id); err != nil {
			return syncv2.ErrInvalid
		}
	}
	if kind == "note" && (scheduled || f["content"] != nil || parent != "" && parent != "directory" && parent != "note") || kind != "note" && (document || parent == "note") || rule != "" && kind != "task" || parent == "recurrence_rule" && rule == "" {
		return syncv2.ErrInvalid
	}
	return nil
}
