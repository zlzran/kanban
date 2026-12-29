package syncv2

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
)

// Objects is a platform adapter. List must exhaust pagination, and Get
// must bound decoded bytes. The kernel never receives provider credentials.
type Objects interface {
	List(context.Context, string) ([]string, error)
	Get(context.Context, string) ([]byte, error)
	Put(context.Context, string, []byte) error
}

type ObjectLog struct {
	Store      Objects
	Generation string
}

var ErrFork = errors.New("divergent stream or missing predecessor")

type logCursor struct {
	Generation string            `json:"generation"`
	Through    map[string]uint64 `json:"through"`
}
type segment struct {
	Version    int         `json:"version"`
	Generation string      `json:"generation"`
	Sequence   uint64      `json:"sequence"`
	First      uint64      `json:"first,omitempty"`
	History    []Operation `json:"history,omitempty"`
	Operations []Operation `json:"operations"`
}
type slot struct {
	replica  string
	sequence uint64
}

func segmentKey(root, replica string, n uint64, body []byte) string {
	return fmt.Sprintf("%s/%s/%020d-%x.json", root, replica, n, sha256.Sum256(body))
}

// Never publish a mutable latest pointer. Concurrent writers using the same
// slot leave two distinct, discoverable objects; stop rather than choose one.
func (l ObjectLog) Exchange(ctx context.Context, r Request) (Reply, error) {
	var out Reply
	if l.Store == nil || !r.Identity.valid() || !identifier.MatchString(l.Generation) || len(r.Upload) > PackLimit {
		return out, ErrInvalid
	}
	root := "yishankanban-sync/v2/" + r.Identity.Workspace + "/" + l.Generation + "/streams"
	cursor := logCursor{l.Generation, map[string]uint64{}}
	if r.Cursor != "" {
		var prior logCursor
		if decode([]byte(r.Cursor), &prior) != nil || prior.Generation != l.Generation || prior.Through == nil {
			return out, ErrStale
		}
		cursor = prior
	}
	keys, err := l.Store.List(ctx, root+"/")
	if err != nil {
		return out, err
	}
	slots := map[slot]string{}
	heads := map[string]uint64{}
	starts := map[slot]uint64{}
	overlap := map[string]bool{}
	sort.Strings(keys)
	for _, key := range keys {
		suffix, ok := strings.CutPrefix(key, root+"/")
		replica, file, _ := strings.Cut(suffix, "/")
		var first uint64
		if len(file) == 111 && file[20] == '~' {
			first, err = strconv.ParseUint(file[:20], 10, 64)
			if err != nil || first == 0 {
				return out, ErrFork
			}
			file = file[21:]
		}
		if !ok || !identifier.MatchString(replica) || len(file) != 90 || file[20] != '-' || !strings.HasSuffix(file, ".json") {
			return out, ErrInvalid
		}
		seq, err := strconv.ParseUint(file[:20], 10, 64)
		if err != nil || seq == 0 || first >= seq {
			return out, ErrFork
		}
		k := slot{replica, seq}
		if prior, found := slots[k]; found && prior != key {
			return out, ErrFork
		}
		if slots[k] == key {
			continue
		}
		start := first
		if start == 0 {
			start = seq
		}
		head := heads[replica]
		if start != head+1 {
			if head == 0 || seq != head+1 || starts[slot{replica, head}] != start || overlap[replica] {
				return out, ErrFork
			}
			overlap[replica] = true
		} else if overlap[replica] {
			return out, ErrFork
		}
		slots[k] = key
		starts[k] = start
		heads[replica] = seq
	}
	for replica, seen := range cursor.Through {
		if seen > heads[replica] {
			return out, ErrFork
		}
	}
	read := func(k slot) (segment, error) {
		key := slots[k]
		raw, err := l.Store.Get(ctx, key)
		if err != nil {
			return segment{}, err
		}
		var data segment
		if decode(raw, &data) != nil || data.Version != 2 || data.Generation != l.Generation || data.Sequence != k.sequence || len(data.Operations) == 0 || len(data.Operations) > PackLimit {
			return segment{}, ErrInvalid
		}
		if data.key(root, k.replica, raw) != key {
			return segment{}, ErrReuse
		}
		if data.First != 0 {
			if len(data.History) == 0 || len(data.History) > PackLimit || !replacements(append(data.History, data.Operations...), len(data.History)) {
				return segment{}, ErrFork
			}
		} else if len(data.History) != 0 {
			return segment{}, ErrFork
		}
		for _, op := range data.Operations {
			if op.Origin.Workspace != r.Identity.Workspace || op.Origin.Replica != k.replica {
				return segment{}, ErrIdentity
			}
		}
		return data, nil
	}
	self := r.Identity.Replica
	gc, canRetire := l.Store.(retiringObjects)
	if overlap[self] && cursor.Through[self]+1 != heads[self] {
		return out, ErrFork
	}
	if len(r.Upload) > 0 {
		for _, op := range r.Upload {
			if op.Origin != r.Identity {
				return out, ErrIdentity
			}
		}
		seq := cursor.Through[self] + 1
		if seq == 0 {
			return out, ErrFork
		}
		prior := slot{self, seq - 1}
		if seq <= heads[self] {
			// A lost reply leaves the previous prefix durable. The next upload can
			// contain more local edits, but it must still begin with that exact prefix.
			d, err := read(slot{self, seq})
			if err != nil {
				return out, err
			}
			saved := d.Operations
			if len(saved) > len(r.Upload) {
				return out, ErrFork
			}
			a, _ := json.Marshal(saved)
			b, _ := json.Marshal(r.Upload[:len(saved)])
			if !bytes.Equal(a, b) {
				return out, ErrFork
			}
			if overlap[self] {
				if !canRetire || seq != heads[self] {
					return out, ErrFork
				}
				prev, e := read(prior)
				if e != nil {
					return out, e
				}
				expected := roll(prev, segment{Version: 2, Generation: l.Generation, Sequence: seq, Operations: saved})
				raw, e := json.Marshal(expected)
				if e != nil || expected.First == 0 || expected.key(root, self, raw) != slots[slot{self, seq}] {
					return out, ErrFork
				}
				if e = gc.Delete(ctx, slots[prior]); e != nil {
					return out, e
				}
			}
			out.Accepted = len(saved)
		} else {
			d := segment{Version: 2, Generation: l.Generation, Sequence: seq, Operations: r.Upload}
			if canRetire && seq > 1 && replacements(r.Upload, 0) {
				prev, e := read(prior)
				if e != nil {
					return out, e
				}
				d = roll(prev, d)
			}
			raw, err := json.Marshal(d)
			if err != nil {
				return out, err
			}
			key := d.key(root, self, raw)
			if err = l.Store.Put(ctx, key, raw); err != nil {
				return out, err
			}
			saved, err := l.Store.Get(ctx, key)
			if err != nil {
				return out, err
			}
			if !bytes.Equal(saved, raw) {
				return out, ErrReuse
			}
			if d.First != 0 {
				if err = gc.Delete(ctx, slots[prior]); err != nil {
					return out, err
				}
			}
			out.Accepted = len(r.Upload)
		}
		cursor.Through[self] = seq
	} else if heads[self] > cursor.Through[self] {
		return out, ErrFork
	}
	peers := []string{}
	for id, n := range heads {
		if id != self && n > cursor.Through[id] {
			peers = append(peers, id)
		}
	}
	if len(peers) > 0 {
		sort.Slice(peers, func(i, j int) bool {
			a, b := cursor.Through[peers[i]], cursor.Through[peers[j]]
			return a < b || a == b && peers[i] < peers[j]
		})
		id := peers[0]
		seq := cursor.Through[id] + 1
		end := heads[id]
		for k := range slots {
			if k.replica == id && k.sequence >= seq && k.sequence < end {
				end = k.sequence
			}
		}
		d, err := read(slot{id, end})
		if err != nil {
			return Reply{}, err
		}
		if seq < end {
			out.Download = d.History
			seq = end - 1
		} else {
			out.Download = d.Operations
		}
		cursor.Through[id] = seq
		out.More = len(peers) > 1 || seq < heads[id]
	}
	encoded, err := json.Marshal(cursor)
	out.Cursor = string(encoded)
	return out, err
}
