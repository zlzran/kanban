package syncv2

import (
	"bytes"
	"encoding/hex"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

// Keep the next pull window per publisher, and the writer's tail for retry.
// Validate the entire sorted listing, including history behind our cursor.
const pullKeys = 68

type directory struct {
	// Only a previously observed, consumed and sealed predecessor can
	// authorize a jump. Always enumerate new replicas and the mutable tail.
	previous, latest       map[string]string
	resume                 string
	publisher              string
	root, self, last       string
	through, heads, starts map[string]uint64
	overlap                map[string]bool
	slots                  map[slot]string
	kept                   map[string]int
}

func newDirectory(root, self string, through map[string]uint64) *directory {
	return &directory{previous: map[string]string{}, latest: map[string]string{}, root: root, self: self, through: through, heads: map[string]uint64{}, starts: map[string]uint64{}, overlap: map[string]bool{}, slots: map[slot]string{}, kept: map[string]int{}}
}
func (d *directory) add(keys []string) error {
	for _, key := range keys {
		if key == "" || key < d.last {
			return ErrFork
		}
		if key == d.last {
			continue
		}
		d.last = key
		suffix, ok := strings.CutPrefix(key, d.root)
		replica, file, _ := strings.Cut(suffix, "/")
		var first uint64
		if len(file) == 111 && file[20] == '~' {
			var err error
			first, err = strconv.ParseUint(file[:20], 10, 64)
			if err != nil || first == 0 {
				return ErrFork
			}
			file = file[21:]
		}
		if !ok || !identifier.MatchString(replica) || len(file) != 90 || file[20] != '-' || !strings.HasSuffix(file, ".json") {
			return ErrInvalid
		}
		var hash [32]byte
		if _, err := hex.Decode(hash[:], []byte(file[21:85])); err != nil {
			return ErrInvalid
		}
		seq, err := strconv.ParseUint(file[:20], 10, 64)
		if err != nil || seq == 0 || first >= seq {
			return ErrFork
		}
		if first == 0 {
			first = seq
		}
		head := d.heads[replica]
		if key == d.resume && first > head+1 && head > 0 && d.publisher == replica && seq < d.through[replica] {
			head = first - 1
		}
		d.resume = ""
		d.publisher = replica
		if seq <= d.through[replica] {
			d.previous[replica], d.latest[replica] = d.latest[replica], key
		}
		if d.overlap[replica] || seq <= head {
			return ErrFork
		}
		if first != head+1 {
			if head == 0 || seq != head+1 || d.starts[replica] != first {
				return ErrFork
			}
			d.overlap[replica] = true
		}
		d.heads[replica], d.starts[replica] = seq, first
		if replica == d.self && seq == d.through[replica] || seq > d.through[replica] && d.kept[replica] < pullKeys {
			d.slots[slot{replica, seq}] = key
			d.kept[replica]++
		}
	}
	return nil
}

// Tickets are scoped to a Store and an exact generation. Never trust high
// watermarks supplied by the bridge. A failed page or restart forces a rescan.
type scans struct {
	anchors map[string]string
	checked time.Time
	full    bool
	mu      sync.Mutex
	token   []byte
	index   *directory
	sealed  bool
}

func (p *scans) page(root, self string, c logCursor, r ObjectResult) (*ObjectResult, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if r.Key != root || len(r.Keys) > 4096 {
		return nil, ErrInvalid
	}
	if len(r.Body) == 0 {
		p.full = p.index == nil || !p.sealed || p.index.root != root || time.Since(p.checked) >= 5*time.Minute
		if p.full {
			p.anchors = nil
		}
		p.index = newDirectory(root, self, c.Through)
		p.sealed = false
	} else if !bytes.Equal(p.token, r.Body) || p.index == nil || p.index.root != root || p.sealed {
		return nil, ErrStale
	}
	p.token = nil
	if err := p.index.add(r.Keys); err != nil {
		return nil, err
	}
	p.token = []byte(uuid.NewString())
	action := &ObjectResult{Key: root, Kind: "page", Body: p.token, UploadCount: r.UploadCount}
	if r.Kind == "page" {
		d := p.index
		if k := p.anchors[d.publisher]; k > d.last && !d.overlap[d.publisher] {
			// Start before the whole sequence (not the hash), so same-slot
			// forks at the boundary remain visible.
			prefix := k[:strings.LastIndexByte(k, '/')+21]
			if prefix > d.last {
				d.resume = k
				action.Keys = []string{prefix}
			}
		}
	}
	if r.Kind == "end" {
		if p.full {
			p.checked = time.Now()
		}
		p.anchors = p.index.previous
		p.sealed = true
		action.Kind = "list"
		for _, key := range p.index.slots {
			action.Keys = append(action.Keys, key)
		}
		sort.Strings(action.Keys)
	}
	return action, nil
}
func (p *scans) lookup(root string, ticket []byte) (*directory, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if !p.sealed || p.index == nil || p.index.root != root || !bytes.Equal(ticket, p.token) {
		return nil, ErrStale
	}
	return p.index, nil
}
