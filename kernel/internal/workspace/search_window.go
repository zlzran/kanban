package workspace

import (
	"crypto/sha256"
	"encoding/json"
	"sync"
)

// Only page keys are retained. Payloads, ancestry and waiting status always
// come from the requesting snapshot. The connection token is local to the
// pool: SQLite data_version must never be compared across connections.
type searchWindowCache struct {
	mu      sync.Mutex
	owner   any
	serial  uint64
	windows [2]searchWindow
}
type searchWindowKey struct {
	serial  uint64
	version int64
	digest  [32]byte
}
type searchWindow struct {
	merged string
	key    searchWindowKey
	head   []globalCandidate
	total  int64
}

func (r *Repository) searchWindowKey(q SearchRequest) searchWindowKey {
	var k searchWindowKey
	c := r.searchCache
	if c == nil || r.readConn == nil {
		return k
	}
	var hidden string
	var scoped bool
	if r.db.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_temp_schema WHERE name='hidden_projects')").Scan(&scoped) != nil {
		return k
	}
	if scoped && r.db.QueryRow("SELECT json_group_array(id) FROM (SELECT id FROM hidden_projects ORDER BY id)").Scan(&hidden) != nil {
		return k
	}
	if r.db.QueryRow("PRAGMA main.data_version").Scan(&k.version) != nil {
		return k
	}
	// Compare opaque identity inside Raw only. A replacement physical
	// connection always starts a new generation, including after cancellation.
	if r.readConn.Raw(func(dc any) error {
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.owner != dc {
			c.owner = dc
			c.serial++
			c.windows = [2]searchWindow{}
		}
		k.serial = c.serial
		return nil
	}) != nil {
		return searchWindowKey{}
	}
	q.Now = ""
	q.Cursor = nil
	q.Limit = 0
	b, _ := json.Marshal([]any{q, hidden})
	k.digest = sha256.Sum256(b)
	return k
}
func (r *Repository) windowIDs(k searchWindowKey, merge bool, cursor *GlobalCardCursor, limit int) (string, int64, bool) {
	if k.serial == 0 {
		return "", 0, false
	}
	c := r.searchCache
	i := 0
	if merge {
		i = 1
	}
	c.mu.Lock()
	w := c.windows[i]
	c.mu.Unlock()
	if w.key != k {
		return "", 0, false
	}
	if merge {
		return w.merged, 0, true
	}
	start := 0
	for cursor != nil && start < len(w.head) {
		x := w.head[start]
		if x.time < cursor.Time || x.time == cursor.Time && x.id > cursor.ID {
			break
		}
		start++
	}
	end := start + limit + 1
	if end > len(w.head) && int64(len(w.head)) < w.total {
		return "", 0, false
	}
	ids := make([]string, 0, limit+1)
	for _, x := range w.head[start:min(end, len(w.head))] {
		ids = append(ids, x.id)
	}
	b, _ := json.Marshal(ids)
	return string(b), w.total, true
}
func (r *Repository) storeWindow(k searchWindowKey, w searchWindow) {
	if k.serial == 0 {
		return
	}
	c := r.searchCache
	i := 0
	if w.merged != "" {
		i = 1
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if k.serial == c.serial {
		w.key = k
		c.windows[i] = w
	}
}
