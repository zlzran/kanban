package syncv2

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
)

type retiringObjects interface {
	Delete(context.Context, string) error
}

func (d segment) key(root, id string, raw []byte) string {
	k := segmentKey(root, id, d.Sequence, raw)
	if d.First == 0 {
		return k
	}
	return fmt.Sprintf("%s/%s/%020d~%s", root, id, d.First, k[len(root)+len(id)+2:])
}

// A multi-field operation stays indivisible. Preserve the first creation
// packet so a new peer can project later patches even if every field changed.
type registerKey struct {
	entity Entity
	field  string
}

func anchor(op Operation) bool {
	f := op.Fields
	switch op.Target.Kind {
	case "card":
		return f["position"] != nil && f["title"] != nil
	case "board", "project":
		return f["title"] != nil
	case "note_block":
		return f["noteId"] != nil
	case "focus_record":
		return f["credit"] != nil
	}
	return false
}

func rollable(op Operation) bool {
	f := op.Fields
	switch op.Target.Kind {
	case "card":
		if anchor(op) {
			return true
		}
		if len(f) != 1 {
			return false
		}
		return f["title"] != nil || f["content"] != nil || f["flagged"] != nil || f["lifecycle"] != nil
	case "board", "project":
		return anchor(op) || len(f) == 1 && (f["color"] != nil || f["lifecycle"] != nil)
	case "note_document":
		return len(f) == 1 && f["format"] != nil
	case "note_block", "focus_record":
		// Credits are registers keyed by the independent record id, never
		// deltas keyed by the task. Do not aggregate across distinct records.
		for field := range f {
			if !businessField(op.Target.Kind, field) {
				return false
			}
		}
		return true
	}
	return false
}

// A new wire generation is required: old readers validate the narrower
// replacement allowlist. Never emit these segments into an existing stream.
func CheckpointGeneration(gen string) bool { return strings.HasPrefix(gen, "slots2-log1-") }
func replaceable(op Operation) bool {
	return rollable(op) || op.Target.Kind == "card" && len(op.Fields) == 1 && (op.Fields["execution"] != nil || op.Fields["schedule"] != nil)
}

// Only an already reduced history may contain gaps. All other sequence
// numbers, including the boundary between packs, must be consecutive.
func replacements(ops []Operation, history int, generation string) bool {
	if len(ops) == 0 {
		return false
	}
	var last int64
	for i, op := range ops {
		if !CheckpointGeneration(generation) && !rollable(op) || op.Origin != ops[0].Origin {
			return false
		}
		if _, e := normalize(op); e != nil {
			return false
		}
		n, e := sequence(op)
		if e != nil || n == 0 || i > 0 && (n <= last || i >= history && n != last+1 || op.Stamp().Compare(ops[i-1].Stamp()) <= 0) {
			return false
		}
		last = n
	}
	return true
}

func roll(prev, next segment) segment {
	ops := append(append([]Operation{}, prev.History...), prev.Operations...)
	if !replacements(append(ops, next.Operations...), len(prev.History), next.Generation) {
		return next
	}
	d := next
	d.First = prev.First
	if d.First == 0 {
		d.First = prev.Sequence
	}
	initial := map[Entity]int{}
	for i, op := range ops {
		if _, exists := initial[op.Target]; !exists && anchor(op) {
			initial[op.Target] = i
		}
	}
	counts := map[registerKey]int{}
	for i := len(ops) - 1; i >= 0; i-- {
		op := ops[i]
		first, exists := initial[op.Target]
		// Unrecognised groups, additive records and immutable runs retain
		// their full payload and position, even when sharing a checkpoint.
		keep := exists && first == i || !replaceable(op)
		for field := range op.Fields {
			k := registerKey{op.Target, field}
			counts[k]++
			if counts[k] <= 3 {
				keep = true
			}
		}
		if keep {
			d.History = append(d.History, op)
		}
	}
	if len(d.History) > PackLimit {
		return next
	}
	slices.Reverse(d.History)
	if b, e := json.Marshal(d); e != nil || len(b) > PackBytes {
		return next
	}
	return d
}
