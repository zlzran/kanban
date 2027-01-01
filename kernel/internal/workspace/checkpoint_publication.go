package workspace

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"regexp"
	"time"
)

// Only the transport owns network I/O. Cursor advancement and immutable object
// contents are deterministic for retries from the same acknowledged state.
type PublicationState struct {
	ID      string           `json:"checkpointId"`
	Device  string           `json:"deviceId"`
	Created string           `json:"createdAt"`
	Index   int              `json:"chunkCount"`
	Count   int              `json:"entityCount"`
	Through map[string]int64 `json:"through"`
}
type PublicationObjects struct {
	Chunk    string `json:"chunk,omitempty"`
	Manifest string `json:"manifest,omitempty"`
	Latest   string `json:"latest,omitempty"`
}

var safeCheckpointID = regexp.MustCompile("^[a-zA-Z0-9_-]{1,128}$")

func (s PublicationState) ready(tx *sql.Tx, workspace string) (bool, error) {
	if !safeCheckpointID.MatchString(s.ID) || !safeCheckpointID.MatchString(s.Device) || !safeCheckpointID.MatchString(workspace) || s.Index < 0 || s.Count < s.Index || s.Through == nil || len(s.Through) > 2000 {
		return false, ErrInvalidScopedRead
	}
	if _, err := time.Parse(time.RFC3339Nano, s.Created); err != nil {
		return false, ErrInvalidScopedRead
	}
	var ready bool
	var cursor string
	err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM metadata WHERE key='sync_baseline_complete')
 AND NOT EXISTS(SELECT 1 FROM sync_outbox WHERE synced_at IS NULL AND `+publishableSQL+`)
 AND NOT EXISTS(SELECT 1 FROM sync_inbox WHERE applied_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM sync_conflicts WHERE resolved_at IS NULL),
 COALESCE((SELECT value FROM metadata WHERE key='sync_pull_cursor'),'{}')`).Scan(&ready, &cursor)
	if err != nil || !ready {
		return false, err
	}
	var positions map[string]struct {
		Sequence int64 `json:"sequence"`
	}
	for id, n := range s.Through {
		if !safeCheckpointID.MatchString(id) || n < 0 || n > 9007199254740991 {
			return false, ErrInvalidScopedRead
		}
		if id == s.Device || n == 0 {
			continue
		}
		if positions == nil && json.Unmarshal([]byte(cursor), &positions) != nil {
			return false, ErrConflict
		}
		if positions[id].Sequence <= n {
			return false, nil
		}
	}
	return true, nil
}
func (s PublicationState) objects(workspace string, p CheckpointPage) (*PublicationObjects, error) {
	objects := &PublicationObjects{}
	if len(p.Rows) > 0 {
		data, err := json.Marshal(map[string]any{"version": 1, "workspaceId": workspace, "checkpointId": s.ID, "index": s.Index, "entities": p.Rows})
		if err != nil {
			return nil, err
		}
		objects.Chunk = string(data)
		s.Count += len(p.Rows)
		s.Index++
	}
	if p.Next == nil {
		key := fmt.Sprintf("yishankanban-sync/workspaces/%s/checkpoints/%s/manifest.json", workspace, s.ID)
		completed := time.Now().UTC().Format(time.RFC3339Nano)
		manifest, err := json.Marshal(map[string]any{"version": 1, "workspaceId": workspace, "checkpointId": s.ID, "createdAt": s.Created, "completedAt": completed, "chunkCount": s.Index, "entityCount": s.Count, "through": s.Through})
		if err != nil {
			return nil, err
		}
		latest, err := json.Marshal(map[string]any{"version": 1, "workspaceId": workspace, "checkpointId": s.ID, "manifestKey": key, "completedAt": completed})
		if err != nil {
			return nil, err
		}
		objects.Manifest, objects.Latest = string(manifest), string(latest)
	}
	return objects, nil
}
