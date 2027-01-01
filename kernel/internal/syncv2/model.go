// Package syncv2 contains the transport-independent merge kernel. No v1
// revision or upload timestamp is accepted as a field clock.
package syncv2

import (
	"bytes"
	"cmp"
	"encoding/json"
	"errors"
	"io"
	"regexp"
	"strings"
	"time"
)

var (
	ErrInvalid  = errors.New("invalid v2 mutation")
	ErrClock    = errors.New("clock outside trusted window")
	ErrIdentity = errors.New("workspace or replica mismatch")
	ErrReuse    = errors.New("operation ID reused with different contents")
	ErrStale    = errors.New("local write version changed")
	ErrMissing  = errors.New("unversioned baseline requires migration")
)

const MaxSkew = 5 * time.Minute
const maxWall int64 = 253402300799999

type Identity struct {
	Workspace string `json:"workspace"`
	Device    string `json:"device"`
	Replica   string `json:"replica"`
}
type Clock struct {
	Wall    int64  `json:"wallMs"`
	Logical uint32 `json:"logical"`
}
type Stamp struct {
	Clock
	Replica string `json:"replica"`
	ID      string `json:"operationId"`
}

func (a Stamp) Compare(b Stamp) int {
	return cmp.Or(cmp.Compare(a.Wall, b.Wall), cmp.Compare(a.Logical, b.Logical), strings.Compare(a.Replica, b.Replica), strings.Compare(a.ID, b.ID))
}

// Receiving an event advances the durable high water mark, never the
// timestamp of the received mutation. The next local event increments it.
func advance(last Clock, now int64, received *Clock) (Clock, error) {
	if now <= 0 || now > maxWall || last.Wall > now+MaxSkew.Milliseconds() {
		return last, ErrClock
	}
	if received != nil {
		if received.Wall <= 0 || received.Wall > maxWall || received.Wall > now+MaxSkew.Milliseconds() || received.Logical >= 1<<31-1 {
			return last, ErrClock
		}
		if received.Wall > last.Wall || received.Wall == last.Wall && received.Logical > last.Logical {
			last = *received
		}
		if now > last.Wall {
			return Clock{Wall: now}, nil
		}
		return last, nil
	}
	if now > last.Wall {
		return Clock{Wall: now}, nil
	}
	if last.Logical >= 1<<31-2 {
		if last.Wall >= now+MaxSkew.Milliseconds() || last.Wall >= maxWall {
			return last, ErrClock
		}
		return Clock{Wall: last.Wall + 1}, nil
	}
	last.Logical++
	return last, nil
}

type Entity struct {
	Kind string `json:"kind"`
	Key  string `json:"key"`
}
type Fields map[string]json.RawMessage
type Operation struct {
	NoteClock noteClock `json:"noteClock,omitempty"`
	Version   int       `json:"version"`
	Origin    Identity  `json:"origin"`
	ID        string    `json:"operationId"`
	At        Clock     `json:"at"`
	Target    Entity    `json:"target"`
	Fields    Fields    `json:"fields"`
}

func (op Operation) Stamp() Stamp { return Stamp{op.At, op.Origin.Replica, op.ID} }

var identifier = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)

func (id Identity) valid() bool {
	return identifier.MatchString(id.Workspace) && identifier.MatchString(id.Device) && identifier.MatchString(id.Replica)
}
func validKey(k string) bool { return k != "" && len(k) <= 512 && !strings.ContainsRune(k, 0) }

// A group is one register. Both endpoints, all location components, etc.
// must be present even if one of the members has a null value.
type Schedule struct {
	Start *string `json:"start"`
	Due   *string `json:"due"`
}
type Position struct {
	Board  string  `json:"board"`
	Parent string  `json:"parent"`
	Order  float64 `json:"order"`
}

func decode(raw []byte, target any) error {
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	d.UseNumber()
	if err := d.Decode(target); err != nil {
		return ErrInvalid
	}
	if d.Decode(new(any)) != io.EOF {
		return ErrInvalid
	}
	return nil
}
func complete(raw []byte, keys ...string) bool {
	var m Fields
	if decode(raw, &m) != nil || len(m) != len(keys) {
		return false
	}
	for _, k := range keys {
		if _, ok := m[k]; !ok {
			return false
		}
	}
	return true
}
func canonical(kind, key, field string, raw json.RawMessage) (json.RawMessage, error) {
	if len(raw) > 4_000_000 {
		return nil, ErrInvalid
	}
	var v any
	if decode(raw, &v) != nil {
		return nil, ErrInvalid
	}
	if businessField(kind, field) {
		return json.Marshal(v)
	}
	if kind != "card" && kind != "project" && kind != "board" {
		return nil, ErrInvalid
	}
	text, isString := v.(string)
	switch field {
	case "lifecycle":
		if !isString || (text != "normal" && text != "deleted" && text != "archived") || kind == "card" && text == "archived" {
			return nil, ErrInvalid
		}
	case "title", "color":
		if !isString || field == "color" && kind == "card" {
			return nil, ErrInvalid
		}
	case "executionMode":
		if kind != "board" || text != "serial" && text != "parallel" {
			return nil, ErrInvalid
		}
	case "content":
		if kind != "card" || !isString {
			return nil, ErrInvalid
		}
	case "flagged":
		if _, ok := v.(bool); kind != "card" || !ok {
			return nil, ErrInvalid
		}
	case "execution":
		if kind != "card" || (text != "staged" && text != "in_progress" && text != "paused" && text != "done") {
			return nil, ErrInvalid
		}
	case "schedule":
		var s Schedule
		if kind != "card" || !complete(raw, "start", "due") || decode(raw, &s) != nil {
			return nil, ErrInvalid
		}
		var first time.Time
		var zone bool
		for _, p := range []*string{s.Start, s.Due} {
			if p == nil {
				continue
			}
			t, err := time.Parse(time.RFC3339Nano, *p)
			explicit := err == nil
			if !explicit {
				t, err = time.Parse("2006-01-02T15:04:05", *p)
				if err != nil {
					t, err = time.Parse("2006-01-02T15:04", *p)
				}
			}
			if err != nil || !first.IsZero() && (explicit != zone || t.Before(first)) {
				return nil, ErrInvalid
			}
			first, zone = t, explicit
		}
		v = s
	case "position":
		var p Position
		if kind != "card" || !complete(raw, "board", "parent", "order") || decode(raw, &p) != nil || p.Parent == key || !validKey(p.Board) || p.Parent != "" && !validKey(p.Parent) {
			return nil, ErrInvalid
		}
		m := v.(map[string]any)
		if m["order"] == nil || m["parent"] == nil {
			return nil, ErrInvalid
		}
		v = p
	default:
		return nil, ErrInvalid
	}
	return json.Marshal(v)
}
func normalize(op Operation) (Operation, error) {
	if op.Version != 2 || !op.Origin.valid() || !identifier.MatchString(op.ID) || !validKey(op.Target.Key) || len(op.Fields) == 0 {
		return op, ErrInvalid
	}
	switch op.Target.Kind {
	case "occurrence_run", "card", "project", "board", "tag", "card_relation", "focus_record", "habit", "habit_checkin", "note_document", "note_block", "reminder_settings", "app_state", "privacy":
	default:
		return op, ErrInvalid
	}
	fields := Fields{}
	for key, value := range op.Fields {
		out, err := canonical(op.Target.Kind, op.Target.Key, key, value)
		if err != nil {
			return op, err
		}
		fields[key] = out
	}
	op.Fields = fields
	if op.NoteClock != nil && (!paragraph(op) || !op.NoteClock.valid(op.Origin.Replica)) {
		return op, ErrInvalid
	}
	return op, nil
}
