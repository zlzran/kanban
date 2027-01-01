package workspace

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
)

// Four bounded slots per workspace. A collision can evict a warm entry,
// never select a different project, epoch or privacy scope.
func statusFile(project, scope string) statsFile {
	key, _ := json.Marshal([]any{"status-v1", project, scope})
	slot := sha256.Sum256([]byte(project))
	return statsFile{fmt.Sprintf("project-%d.status", slot[0]%4), sha256.Sum256(key)}
}

type storedStatus struct {
	From, Until string
	Parts       []storedPart
}
type storedPart struct {
	Board           string
	Part            int
	Revision, Order int64
	Tagged          bool
	Groups          []storedHead
	Plain           storedHead
	Winners         map[string][2]string
}
type storedHead struct {
	Kind, Status string
	N            int64
	Tags         map[string]int64
	Best         [][2]string
}

func storeHead(h *statusHead) storedHead {
	a := storedHead{N: h.n, Tags: h.tags}
	for _, c := range h.best {
		a.Best = append(a.Best, [2]string{c.id, c.time})
	}
	return a
}
func exportStatus(e *projectStatusEntry) storedStatus {
	out := storedStatus{From: e.from, Until: e.until}
	for key, p := range e.parts {
		a := storedPart{Board: key.board, Part: key.part, Revision: p.rev, Order: p.order, Tagged: p.tagged, Plain: storeHead(&p.plainWaiting), Winners: map[string][2]string{}}
		for g, h := range p.groups {
			v := storeHead(h)
			v.Kind = g.kind
			v.Status = g.status
			a.Groups = append(a.Groups, v)
		}
		for k, c := range p.repeats {
			a.Winners[k] = [2]string{c.id, c.time}
		}
		out.Parts = append(out.Parts, a)
	}
	return out
}
func (h storedHead) restore() *statusHead {
	if h.N < 0 || int64(len(h.Best)) != min(h.N, int64(statusHeadLimit)) {
		return nil
	}
	out := &statusHead{n: h.N, tags: h.Tags}
	for _, c := range h.Best {
		out.best = append(out.best, globalCandidate{id: c[0], time: c[1]})
	}
	return out
}
func (d *statsDisk) readStatus(f statsFile) *projectStatusEntry {
	var v storedStatus
	if !d.decode(f, &v) || v.From == "" {
		return nil
	}
	out := &projectStatusEntry{from: v.From, until: v.Until, parts: map[statsPartition]*statusPart{}}
	for _, a := range v.Parts {
		plain := a.Plain.restore()
		if plain == nil {
			return nil
		}
		p := &statusPart{rev: a.Revision, order: a.Order, tagged: a.Tagged, plainWaiting: *plain, groups: map[statusGroup]*statusHead{}, repeats: map[string]globalCandidate{}}
		for _, v := range a.Groups {
			h := v.restore()
			if h == nil {
				return nil
			}
			p.groups[statusGroup{v.Kind, v.Status}] = h
		}
		for k, c := range a.Winners {
			p.repeats[k] = globalCandidate{id: c[0], time: c[1]}
		}
		out.parts[statsPartition{a.Board, a.Part}] = p
	}
	return out
}
