package workspace

import (
	"bytes"
	"compress/flate"
	"crypto/sha256"
	"encoding/gob"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
)

// Desktop and mobile hosts opt in. Files live outside workspace, attachment,
// backup and cloud roots. Changing timeline semantics requires a format bump.
const statsFormat = 3
const maxStatsPart = 128 << 20

type diskSeries struct {
	Values []string
	Prefix []int
	Count  int
}
type diskTimeline struct {
	Series                                [6]diskSeries
	Important                             int64
	Active, Parents, Serial, Dependencies int
	Births, FlagBirths                    []float64
	Flags, ByID                           map[string]float64
}
type diskGroup struct {
	Shard   int
	Tags    string
	Rule    string
	HasRule bool
	Kinds   [2]diskTimeline
}

func (t *taskTimeline) series() [6]*stampSeries {
	return [6]*stampSeries{&t.created, &t.completed, &t.due, &t.importantDue, &t.available, &t.starts}
}
func diskGroups(board *boardStatistics) []diskGroup {
	groups := make([]diskGroup, 0, len(board.groups))
	for k, g := range board.groups {
		d := diskGroup{Shard: k.shard, Tags: k.tags, Rule: k.rule.String, HasRule: k.rule.Valid}
		for i := range g.kinds {
			t := &g.kinds[i]
			v := &d.Kinds[i]
			v.Important = t.important
			v.Active, v.Parents, v.Serial, v.Dependencies = t.active, t.parents, t.serial, t.dependencies
			v.ByID = t.byID
			v.Births, v.FlagBirths, v.Flags = t.births, t.flagBirths, t.flags
			for j, s := range t.series() {
				v.Series[j] = diskSeries{s.values, s.prefix, s.count}
			}
		}
		groups = append(groups, d)
	}
	return groups
}
func restoreGroups(groups []diskGroup) map[groupKey]*tagTimelines {
	result := make(map[groupKey]*tagTimelines, len(groups))
	for _, g := range groups {
		k := groupKey{shard: g.Shard, tags: g.Tags}
		k.rule.String, k.rule.Valid = g.Rule, g.HasRule
		v := &tagTimelines{}
		if json.Unmarshal([]byte(k.tags), &v.tags) != nil {
			return nil
		}
		if len(v.tags) == 0 {
			v.tags = []string{""}
		}
		for i := range g.Kinds {
			d := &g.Kinds[i]
			t := &v.kinds[i]
			t.important = d.Important
			t.active, t.parents, t.serial, t.dependencies = d.Active, d.Parents, d.Serial, d.Dependencies
			t.byID = d.ByID
			t.births, t.flagBirths, t.flags = d.Births, d.FlagBirths, d.Flags
			for j, s := range t.series() {
				a := d.Series[j]
				if len(a.Prefix) == 0 {
					if len(a.Values) != a.Count {
						return nil
					}
				} else if len(a.Prefix) != len(a.Values) || a.Prefix[len(a.Prefix)-1] != a.Count {
					return nil
				}
				*s = stampSeries{a.Values, a.Prefix, a.Count}
			}
		}
		result[k] = v
	}
	return result
}

type statsFile struct {
	name string
	key  [32]byte
}
type statsWrite struct {
	calendar []calendarCandidate
	status   *projectStatusEntry
	file     statsFile
	board    *boardStatistics
}
type statsDisk struct {
	root            string
	mu              sync.Mutex
	pending         map[string]statsWrite
	running, closed bool
	wg              sync.WaitGroup
	hits            int
}

// EnableStatisticsCache does no filesystem I/O. The first snapshot checks
// version tokens before attempting to decode any partition.
func (r *Repository) EnableStatisticsCache(path string) {
	if r.stats == nil || !r.writable {
		return
	}
	base, err := os.UserCacheDir()
	if err != nil {
		return
	}
	absolute, err := filepath.Abs(path)
	if err != nil {
		return
	}
	if runtime.GOOS == "ios" {
		if home, e := os.UserHomeDir(); e == nil {
			absolute = mobileStatsKey(home, absolute)
		}
	}
	r.stats.disk = &statsDisk{root: filepath.Join(base, "YishanKanban", "statistics", fmt.Sprintf("%x", sha256.Sum256([]byte(absolute))))}
}

// iOS may assign a new sandbox UUID on an update. Only normalize
// documents inside our own container. External files retain their path.
// Schema, visibility and partition revision still gate every cache hit.
func mobileStatsKey(home, path string) string {
	if !filepath.IsAbs(home) || !filepath.IsAbs(path) || filepath.Clean(home) == "/" {
		return path
	}
	normalize := func(p string) string {
		p = filepath.Clean(p)
		if strings.HasPrefix(p, "/private/var/") {
			return strings.TrimPrefix(p, "/private")
		}
		return p
	}
	a, b := normalize(home), normalize(path)
	rel, err := filepath.Rel(a, b)
	if err != nil || rel == ".." || strings.HasPrefix(rel, "../") || rel == "." {
		return path
	}
	return "app-container/" + rel
}

func (idx *statisticsIndex) file(id statsPartition, b *boardStatistics) statsFile {
	identity, _ := json.Marshal([]any{id.board, id.part})
	meta, _ := json.Marshal([]any{statsFormat, id.board, id.part, b.project, b.projectValid, b.revision, idx.schema, idx.epoch, idx.visibility})
	return statsFile{fmt.Sprintf("%x.idx", sha256.Sum256(identity)), sha256.Sum256(meta)}
}
func (d *statsDisk) load(f statsFile, b *boardStatistics) bool {
	var groups []diskGroup
	if !d.decode(f, &groups) {
		return false
	}
	restored := restoreGroups(groups)
	if restored == nil {
		return false
	}
	b.groups = restored
	d.hits++
	return true
}
func (d *statsDisk) decode(f statsFile, target any) bool {
	file, err := os.Open(filepath.Join(d.root, f.name))
	if err != nil {
		return false
	}
	defer file.Close()
	var header [64]byte
	if _, err = io.ReadFull(file, header[:]); err != nil || !bytes.Equal(header[:32], f.key[:]) {
		return false
	}
	data, err := io.ReadAll(io.LimitReader(file, maxStatsPart+1))
	if err != nil || len(data) > maxStatsPart {
		return false
	}
	digest := sha256.Sum256(data)
	if !bytes.Equal(header[32:], digest[:]) {
		return false
	}
	reader := flate.NewReader(bytes.NewReader(data))
	defer reader.Close()
	return gob.NewDecoder(io.LimitReader(reader, maxStatsPart)).Decode(target) == nil
}

// Publish a complete, checksummed partition by rename. A failed write leaves
// the old file intact and never affects a workspace transaction.
func (d *statsDisk) save(job statsWrite) {
	if os.MkdirAll(d.root, 0700) != nil {
		return
	}
	var buf bytes.Buffer
	z, err := flate.NewWriter(&buf, flate.BestSpeed)
	if err != nil {
		return
	}
	if job.calendar != nil {
		err = gob.NewEncoder(z).Encode(storeCalendar(job.calendar))
	} else if job.status != nil {
		err = gob.NewEncoder(z).Encode(exportStatus(job.status))
	} else {
		err = gob.NewEncoder(z).Encode(diskGroups(job.board))
	}
	if z.Close() != nil || err != nil || buf.Len() > maxStatsPart {
		return
	}
	digest := sha256.Sum256(buf.Bytes())
	tmp, err := os.CreateTemp(d.root, ".pending-")
	if err != nil {
		return
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.Write(job.file.key[:])
	if err == nil {
		_, err = tmp.Write(digest[:])
	}
	if err == nil {
		_, err = buf.WriteTo(tmp)
	}
	if tmp.Close() == nil && err == nil {
		_ = os.Rename(tmp.Name(), filepath.Join(d.root, job.file.name))
	}
}
func (d *statsDisk) queue(job statsWrite) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.closed {
		return
	}
	if d.pending == nil {
		d.pending = make(map[string]statsWrite)
	}
	d.pending[job.file.name] = job
	if d.running {
		return
	}
	d.running = true
	d.wg.Add(1)
	go func() {
		defer d.wg.Done()
		for {
			d.mu.Lock()
			if len(d.pending) == 0 {
				d.running = false
				d.mu.Unlock()
				return
			}
			var next statsWrite
			for name, v := range d.pending {
				next = v
				delete(d.pending, name)
				break
			}
			d.mu.Unlock()
			d.save(next)
		}
	}()
}
func (d *statsDisk) close() {
	d.mu.Lock()
	d.closed = true
	d.mu.Unlock()
	d.wg.Wait()
}
func (d *statsDisk) prune(live map[string]bool) {
	files, _ := os.ReadDir(d.root)
	for _, file := range files {
		name := file.Name()
		if len(name) == 68 && strings.HasSuffix(name, ".idx") && !live[name] && !file.IsDir() {
			_ = os.Remove(filepath.Join(d.root, name))
		}
	}
}
