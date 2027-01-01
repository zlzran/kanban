package syncv2

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"time"
)

// RunDescriptor is the immutable creation image. Its field order is part of
// the existing content address and must not change between wire generations.
type RunDescriptor struct {
	Inherit                                  bool `json:"inherit,omitempty"`
	Rule, Board, Title, Created, First, Unit string
	Auto                                     bool
	Interval, Count                          int
	Sort                                     float64
	DueSeconds                               int64 `json:"dueSeconds,omitempty"`
}

func (b RunDescriptor) Key() string {
	raw, _ := json.Marshal(b)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

// Keep the first operation intact. Encode exact differences, never infer
// a timezone or re-run a schedule. A noncanonical time uses its original text.
// Start is the actual UTC or floating-clock difference in seconds. CreatedNS
// is relative to this trigger, Wall relative to the preceding operation.
type runDelta struct {
	Wall      int64   `json:"w,omitempty"`
	Logical   uint32  `json:"l,omitempty"`
	Start     int64   `json:"t,omitempty"`
	CreatedNS int64   `json:"d,omitempty"`
	Created   string  `json:"c,omitempty"`
	First     string  `json:"f,omitempty"`
	Sort      float64 `json:"s,omitempty"`
	Count     int     `json:"n,omitempty"`
}

func runTime(s string) (time.Time, string) {
	layout := time.RFC3339
	if len(s) == 16 {
		layout = "2006-01-02T15:04"
	}
	at, _ := time.Parse(layout, s)
	return at, layout
}

// The normalizer sorts JSON keys. Emit that same canonical field directly
// on decode. The encoder checks the result byte for byte against each input.
func (b RunDescriptor) canonical() ([]byte, error) {
	return json.Marshal(struct {
		Auto           bool
		Board          string
		Count          int
		Created, First string
		Interval       int
		Rule           string
		Sort           float64
		Title, Unit    string
		DueSeconds     int64 `json:"dueSeconds,omitempty"`
		Inherit        bool  `json:"inherit,omitempty"`
	}{b.Auto, b.Board, b.Count, b.Created, b.First, b.Interval, b.Rule, b.Sort, b.Title, b.Unit, b.DueSeconds, b.Inherit})
}

func expandRunGroup(ops []Operation, tail []runDelta) ([]Operation, error) {
	if len(tail) == 0 {
		return ops, nil
	}
	if len(ops) != 1 || len(tail) >= PackLimit {
		return nil, ErrInvalid
	}
	first := ops[0]
	var b RunDescriptor
	n, err := sequence(first)
	if err != nil || n == 0 || n+int64(len(tail)) >= 1<<62 || first.Target.Kind != "occurrence_run" || len(first.Fields) != 1 || len(first.Fields["run"]) > 4096 || decode(first.Fields["run"], &b) != nil || !b.Inherit || b.Title != "" || b.Key() != first.Target.Key {
		return nil, ErrInvalid
	}
	wall := first.At.Wall
	at, layout := runTime(b.First)
	for i, v := range tail {
		if v.Wall < 0 || wall <= 0 || v.Wall > maxWall-wall || v.Start < -maxWall/1000 || v.Start > maxWall/1000 {
			return nil, ErrInvalid
		}
		wall += v.Wall
		b.Sort += float64(b.Count) + v.Sort
		if v.Count != 0 {
			b.Count = v.Count
		}
		if v.First != "" {
			b.First = v.First
			at, layout = runTime(b.First)
		} else {
			at = time.Unix(at.Unix()+v.Start, 0).UTC()
			b.First = at.Format(layout)
		}
		b.Created = v.Created
		if b.Created == "" {
			b.Created = at.Add(time.Duration(v.CreatedNS)).UTC().Format(time.RFC3339Nano)
		}
		if len(v.Created) > 64 || len(v.First) > 64 {
			return nil, ErrInvalid
		}
		op := first
		op.At = Clock{wall, v.Logical}
		op.Target.Key = b.Key()
		data, e := b.canonical()
		if e != nil {
			return nil, e
		}
		op.Fields = Fields{"run": data}
		op.ID, e = streamID(op, n+int64(i)+1)
		if e != nil {
			return nil, e
		}
		ops = append(ops, op)
	}
	return ops, nil
}
func packRunGroup(ops []Operation) ([]Operation, []runDelta) {
	if len(ops) < 2 || ops[0].Target.Kind != "occurrence_run" {
		return ops, nil
	}
	tail := make([]runDelta, 0, len(ops)-1)
	var prev RunDescriptor
	if decode(ops[0].Fields["run"], &prev) != nil {
		return ops, nil
	}
	prior, format := runTime(prev.First)
	for i, op := range ops[1:] {
		var b RunDescriptor
		if op.Target.Kind != "occurrence_run" || decode(op.Fields["run"], &b) != nil {
			return ops, nil
		}
		v := runDelta{Wall: op.At.Wall - ops[i].At.Wall, Logical: op.At.Logical, Sort: b.Sort - prev.Sort - float64(prev.Count)}
		if b.Count != prev.Count {
			v.Count = b.Count
		}
		at, layout := runTime(b.First)
		if format == layout && at.UTC().Format(layout) == b.First {
			v.Start = at.Unix() - prior.Unix()
		} else {
			v.First = b.First
		}
		created, err := time.Parse(time.RFC3339Nano, b.Created)
		if err == nil && at.Add(created.Sub(at)).UTC().Format(time.RFC3339Nano) == b.Created {
			v.CreatedNS = int64(created.Sub(at))
		} else {
			v.Created = b.Created
		}
		prior, format, prev = at, layout, b
		tail = append(tail, v)
	}
	// Unknown fields, sequence gaps and independent changes fall back intact.
	expanded, err := expandRunGroup(ops[:1:1], tail)
	if err != nil {
		return ops, nil
	}
	for i, op := range expanded {
		if op.ID != ops[i].ID || op.Origin != ops[i].Origin || op.Target != ops[i].Target || op.Version != ops[i].Version || op.At != ops[i].At || ops[i].NoteClock != nil || len(ops[i].Fields) != 1 || !bytes.Equal(op.Fields["run"], ops[i].Fields["run"]) {
			return ops, nil
		}
	}
	return ops[:1], tail
}
func (d segment) encode() ([]byte, error) {
	if CheckpointGeneration(d.Generation) {
		d.Operations, d.Runs = packRunGroup(d.Operations)
		d.History, d.Past = packRunGroup(d.History)
	}
	return json.Marshal(d)
}
func (d *segment) expandRuns() error {
	if d.Runs == nil && d.Past == nil {
		return nil
	}
	if !CheckpointGeneration(d.Generation) {
		return ErrInvalid
	}
	var err error
	d.Operations, err = expandRunGroup(d.Operations, d.Runs)
	if err != nil {
		return err
	}
	d.History, err = expandRunGroup(d.History, d.Past)
	d.Runs, d.Past = nil, nil
	return err
}
