package workspace

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

// Only legacy materialized occurrences need a title histogram. Compact slots
// already share their payload. Never store bodies or a second list of IDs.
const familySchema = `SELECT count(*)=11 FROM sqlite_schema WHERE
(type='table' AND name IN ('local_search_family','local_search_pending')) OR
(type='trigger' AND name GLOB 'local_search_family1_*')`

const familyExpr = "coalesce(generated_by_rule_id,parent_id,id)"

func (s *localSearch) startFamilies() {
	s.familyWG.Add(1)
	go func() {
		defer s.familyWG.Done()
		// Opening a workspace never waits for a migration or a scan.
		triedAux := false
		delay := 3 * time.Second
		for {
			select {
			case <-s.ctx.Done():
				return
			case <-time.After(delay):
			}
			more, e := s.refreshFamilies()
			if e == nil && !more && !triedAux {
				triedAux = s.trySearchIndexes()
			}
			delay = 15 * time.Second
			if e == nil && more {
				delay = 30 * time.Millisecond
			}
		}
	}()
}

func (s *localSearch) installFamilies() error {
	tx, e := s.db.BeginTx(s.ctx, nil)
	if e != nil {
		return e
	}
	defer tx.Rollback()
	var ready bool
	if e = tx.QueryRow(familySchema).Scan(&ready); e != nil || ready {
		return e
	}
	if e = dropStatsTriggers(tx, "local_search_family1_*"); e != nil {
		return e
	}
	_, e = tx.Exec(`DROP TABLE IF EXISTS local_search_family; DROP TABLE IF EXISTS local_search_pending;
 CREATE TABLE local_search_family(family TEXT PRIMARY KEY,groups_json TEXT NOT NULL) WITHOUT ROWID;
 CREATE TABLE local_search_pending(family TEXT PRIMARY KEY, revision INTEGER NOT NULL) WITHOUT ROWID;`)
	if e != nil {
		return e
	}
	for _, table := range []string{"workspace_items", "task_cards", "ys_instance"} {
		for _, op := range []string{"INSERT", "DELETE", "UPDATE"} {
			event, condition := op, ""
			if op == "UPDATE" {
				cols := map[string]string{"workspace_items": "id,board_id,status,repeat_instance,parent_id,generated_by_rule_id", "task_cards": "id,title", "ys_instance": "id"}[table]
				event += " OF " + cols
				var changed []string
				for _, col := range strings.Split(cols, ",") {
					changed = append(changed, "OLD."+col+" IS NOT NEW."+col)
				}
				condition = " WHEN " + strings.Join(changed, " OR ")
			}
			var body string
			for _, v := range []string{"OLD", "NEW"} {
				if v == "OLD" && op == "INSERT" || v == "NEW" && op == "DELETE" {
					continue
				}
				q := "SELECT " + familyExpr + ",random() FROM workspace_items WHERE id=" + v + ".id AND repeat_instance=1"
				if table == "workspace_items" {
					q = fmt.Sprintf("SELECT coalesce(%[1]s.generated_by_rule_id,%[1]s.parent_id,%[1]s.id),random() WHERE %[1]s.repeat_instance=1", v)
				}
				body += "INSERT INTO local_search_pending " + q + " ON CONFLICT(family) DO UPDATE SET revision=excluded.revision;"
			}
			if _, e = tx.Exec(fmt.Sprintf("CREATE TRIGGER local_search_family1_%s_%s AFTER %s ON %s%s BEGIN %s END", table, op, event, table, condition, body)); e != nil {
				return e
			}
		}
	}
	// Discover existing families off the writer connection. The marker prevents
	// readers from seeing an incomplete initial enumeration.
	if _, e = tx.Exec("INSERT INTO local_search_pending VALUES('',1)"); e != nil {
		return e
	}
	return tx.Commit()
}

func (s *localSearch) refreshFamilies() (bool, error) {
	var eligible, ready bool
	if e := s.readers.QueryRowContext(s.ctx, `SELECT count(*)=2,(`+familySchema+`) FROM sqlite_schema WHERE name IN ('local_timeline_family','ys_instance')`).Scan(&eligible, &ready); e != nil || !eligible {
		return false, e
	}
	if !ready {
		return true, s.installFamilies()
	}
	var family string
	var rev int64
	e := s.readers.QueryRowContext(s.ctx, "SELECT family,revision FROM local_search_pending ORDER BY family LIMIT 1").Scan(&family, &rev)
	if e == sql.ErrNoRows {
		return false, nil
	}
	if e != nil {
		return false, e
	}
	var data string
	if family == "" {
		e = s.readers.QueryRowContext(s.ctx, "SELECT json_group_array(f) FROM (SELECT DISTINCT "+familyExpr+" f FROM workspace_items INDEXED BY local_timeline_family WHERE repeat_instance=1)").Scan(&data)
	} else {
		e = s.readers.QueryRowContext(s.ctx, `SELECT json_group_array(json_array(board_id,title,n,CASE WHEN n=1 THEN singleton END)) FROM (
 SELECT i.board_id,t.title,count(*) n,min(i.id) singleton FROM workspace_items i INDEXED BY local_timeline_family
 CROSS JOIN task_cards t ON t.id=i.id WHERE i.repeat_instance=1 AND coalesce(i.generated_by_rule_id,i.parent_id,i.id)=?
 AND i.status<>'abandoned' AND i.id NOT IN (SELECT id FROM ys_instance)
 GROUP BY i.board_id,t.title)`, family).Scan(&data)
	}
	if e != nil {
		return false, e
	}
	tx, e := s.db.BeginTx(s.ctx, nil)
	if e != nil {
		return false, e
	}
	defer tx.Rollback()
	res, e := tx.Exec("DELETE FROM local_search_pending WHERE family=? AND revision=?", family, rev)
	if e != nil {
		return false, e
	}
	if n, e := res.RowsAffected(); e != nil || n != 1 {
		return true, e
	}
	if family == "" {
		_, e = tx.Exec("INSERT OR IGNORE INTO local_search_pending SELECT value,random() FROM json_each(?) WHERE value<>''", data)
	} else if data == "[]" {
		_, e = tx.Exec("DELETE FROM local_search_family WHERE family=?", family)
	} else {
		_, e = tx.Exec("INSERT OR REPLACE INTO local_search_family VALUES(?,?)", family, data)
	}
	if e != nil {
		return false, e
	}
	return true, tx.Commit()
}

// Seek only the leading entries of each matching relevance tier. Every
// omitted member has at least limit better members in that same tier.
func (r *Repository) familyTitles(term string, projects []string, merge bool) (string, int64, bool) {
	var ready bool
	if e := r.db.QueryRow(familySchema).Scan(&ready); e != nil || !ready {
		return "", 0, false
	}
	scope := ""
	if len(projects) > 0 {
		scope = " WHERE project_id IN (" + sqlPlaceholders(len(projects)) + ")"
		if globalContainsString(projects, "__yishankanban_inbox__") {
			scope += " OR id='__yishankanban_inbox__'"
		}
	}
	var pending bool
	if e := r.db.QueryRow("SELECT EXISTS(SELECT 1 FROM local_search_pending)").Scan(&pending); e != nil || pending {
		return "", 0, false
	}
	args := append(stringsToAny(projects), term, term, term)
	rows, e := r.db.Query(`WITH allowed AS (SELECT id FROM boards`+scope+`)
 SELECT family,CASE WHEN value->>1=? THEN 6 WHEN instr(value->>1,?)=1 THEN 5 ELSE 4 END tier,sum(value->>2),coalesce(max(value->>3),'')
 FROM local_search_family,json_each(groups_json)
 WHERE value->>0 IN (SELECT id FROM allowed) AND instr(value->>1,?)>0 GROUP BY family,tier LIMIT 129`, args...)
	if e != nil {
		return "", 0, false
	}
	type group struct {
		family, singleton string
		tier, n           int
	}
	var groups []group
	for rows.Next() {
		var g group
		if rows.Scan(&g.family, &g.tier, &g.n, &g.singleton) != nil {
			rows.Close()
			return "", 0, false
		}
		groups = append(groups, g)
	}
	if rows.Err() != nil || len(groups) > 128 {
		return "", 0, false
	}
	ids := []string{}
	var omitted int64
	for _, g := range groups {
		if g.n == 1 && g.singleton != "" {
			ids = append(ids, g.singleton)
			continue
		}
		n := min(g.n, 512)
		if merge {
			n = 1
		}
		a := append(stringsToAny(projects), g.family, term, term, term, g.tier, n)
		hits, e := r.db.Query(`WITH allowed AS (SELECT id FROM boards`+scope+`)
 SELECT i.id FROM main.workspace_items i INDEXED BY local_timeline_family CROSS JOIN task_cards t ON t.id=i.id
 WHERE i.repeat_instance=1 AND coalesce(i.generated_by_rule_id,i.parent_id,i.id)=?
 AND i.status<>'abandoned' AND i.board_id IN (SELECT id FROM allowed)
 AND i.id NOT IN (SELECT id FROM ys_instance)
 AND CASE WHEN t.title=? THEN 6 WHEN instr(t.title,?)=1 THEN 5 WHEN instr(t.title,?)>0 THEN 4 ELSE 0 END=?
 ORDER BY i.updated_at DESC,i.id LIMIT ?`, a...)
		if e != nil {
			return "", 0, false
		}
		before := len(ids)
		for hits.Next() {
			var id string
			if hits.Scan(&id) != nil {
				hits.Close()
				return "", 0, false
			}
			ids = append(ids, id)
		}
		if hits.Err() != nil || len(ids)-before != n || len(ids) > 4096 {
			return "", 0, false
		}
		omitted += int64(g.n - n)
	}
	b, _ := json.Marshal(ids)
	return string(b), omitted, true
}

// Both access paths are optional. Limit writer occupancy during creation,
// and never retry an expensive build in a loop on a busy device.
func (s *localSearch) trySearchIndexes() bool {
	var n int
	if e := s.readers.QueryRowContext(s.ctx, "SELECT count(*) FROM sqlite_schema WHERE name IN ('local_plain_search','local_body_search','local_search_family')").Scan(&n); e != nil || n == 0 {
		return false
	}
	if n == 3 {
		return true
	}
	var large bool
	if s.readers.QueryRowContext(s.ctx, "SELECT EXISTS(SELECT 1 FROM workspace_items INDEXED BY local_timeline_family WHERE repeat_instance=1 LIMIT 1 OFFSET 4096)").Scan(&large) != nil || !large {
		return true
	}
	for _, ddl := range []string{
		"CREATE INDEX IF NOT EXISTS local_body_search ON task_cards(id) WHERE content<>''",
		"CREATE INDEX IF NOT EXISTS local_plain_search ON workspace_items(id) WHERE repeat_instance=0",
	} {
		ctx, cancel := context.WithTimeout(s.ctx, 250*time.Millisecond)
		_, _ = s.db.ExecContext(ctx, ddl)
		cancel()
		select {
		case <-s.ctx.Done():
			return true
		case <-time.After(200 * time.Millisecond):
		}
	}
	return true
}
