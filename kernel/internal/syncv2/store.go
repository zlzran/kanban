package syncv2

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"sort"
	"strings"
	"time"
)

// This schema is installed only for a new protocol-v2 store. It never upgrades a
// v1 workspace on open. S5 must first fence older writers and import baselines.
const schema = `
CREATE TABLE IF NOT EXISTS v2_identity (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),workspace TEXT NOT NULL,device TEXT NOT NULL,replica TEXT NOT NULL,
 wall INTEGER NOT NULL,logical INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS v2_fields(
 kind TEXT NOT NULL,entity TEXT NOT NULL,field TEXT NOT NULL,value BLOB NOT NULL,
 wall INTEGER NOT NULL,logical INTEGER NOT NULL,replica TEXT NOT NULL,op TEXT NOT NULL,
 PRIMARY KEY(kind,entity,field)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS v2_versions(
 kind TEXT NOT NULL,entity TEXT NOT NULL,version INTEGER NOT NULL,
 PRIMARY KEY(kind,entity)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS v2_receipts(
 id TEXT PRIMARY KEY,digest BLOB NOT NULL,wire BLOB NOT NULL,wall INTEGER NOT NULL,logical INTEGER NOT NULL,
 local INTEGER NOT NULL,version INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS v2_outbox(
 seq INTEGER PRIMARY KEY,id TEXT NOT NULL UNIQUE REFERENCES v2_receipts(id),body BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS v2_history(
 kind TEXT NOT NULL,entity TEXT NOT NULL,field TEXT NOT NULL,value BLOB NOT NULL,
 wall INTEGER NOT NULL,logical INTEGER NOT NULL,replica TEXT NOT NULL,op TEXT NOT NULL,
 saved INTEGER NOT NULL,PRIMARY KEY(kind,entity,field,op)) WITHOUT ROWID;
`

// A batch projection may defer derived indexes until flush, never beyond commit.
type BatchProject func() (project Project, flush func(*sql.Tx) error)

func (s Store) WithBatch(project BatchProject) *Store { s.batch = project; return &s }

type Store struct {
	packed    bool
	batch     BatchProject
	db        *sql.DB
	id        Identity
	now       func() time.Time
	project   Project
	jobs      *jobs
	authorize func(*sql.Tx, Operation) error
}

// Project runs in the same write transaction as receipts, history, versions
// and outbox. It must never perform network I/O or emit user-visible events.
type Project func(*sql.Tx, Entity, Fields, Stamp) error

func Open(db *sql.DB, id Identity, project Project) (*Store, error) {
	if !id.valid() || project == nil {
		return nil, ErrInvalid
	}
	tx, err := db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if _, err = tx.Exec(schema + queueSchema + receiptSchema); err != nil {
		return nil, err
	}
	// Install and backfill atomically. Use the merge order, never arrival order.
	var bounded bool
	if err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='v2_bound_history')").Scan(&bounded); err != nil {
		return nil, err
	}
	if !bounded {
		if _, err = tx.Exec(`DELETE FROM v2_history WHERE (kind,entity,field,op) IN (
 SELECT kind,entity,field,op FROM (SELECT kind,entity,field,op,
 row_number() OVER (PARTITION BY kind,entity,field ORDER BY wall DESC,logical DESC,replica DESC,op DESC) AS n FROM v2_history) WHERE n>3);
 CREATE TRIGGER v2_bound_history AFTER INSERT ON v2_history BEGIN
 DELETE FROM v2_history WHERE kind=NEW.kind AND entity=NEW.entity AND field=NEW.field AND op IN (
 SELECT op FROM v2_history WHERE kind=NEW.kind AND entity=NEW.entity AND field=NEW.field
 ORDER BY wall DESC,logical DESC,replica DESC,op DESC LIMIT -1 OFFSET 3);
 END;`); err != nil {
			return nil, err
		}
	}
	if _, err = tx.Exec("INSERT OR IGNORE INTO v2_identity VALUES(1,?,?,?,0,0)", id.Workspace, id.Device, id.Replica); err != nil {
		return nil, err
	}
	var current Identity
	if err = tx.QueryRow("SELECT workspace,device,replica FROM v2_identity").Scan(&current.Workspace, &current.Device, &current.Replica); err != nil {
		return nil, err
	}
	if current != id {
		return nil, ErrIdentity
	}
	if err = pruneLegacy(tx); err != nil {
		return nil, err
	}
	var packed bool
	if err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='v2_card_values')").Scan(&packed); err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return &Store{packed: packed, db: db, id: id, now: time.Now, project: project, jobs: newJobs()}, nil
}

type Value struct {
	Stamp
	Data json.RawMessage
}
type Result struct {
	Changed   []string
	Duplicate bool
	Version   int64
	Stamp     Stamp
}

func read(tx *sql.Tx, e Entity, k string) (Value, error) {
	var v Value
	err := tx.QueryRow("SELECT value,wall,logical,replica,op FROM v2_fields WHERE kind=? AND entity=? AND field=?", e.Kind, e.Key, k).Scan(&v.Data, &v.Wall, &v.Logical, &v.Replica, &v.ID)
	return v, err
}

func (s *Store) Write(command string, e Entity, fields Fields, expected int64) (Result, error) {
	if expected < 0 {
		return Result{}, ErrInvalid
	}
	return s.commit(Operation{Version: 2, ID: command, Origin: s.id, Target: e, Fields: fields}, &expected)
}
func (s *Store) Receive(op Operation) (Result, error) { return s.commit(op, nil) }

func (s *Store) commit(input Operation, expected *int64) (Result, error) {
	s.jobs.foreground.Add(1)
	defer s.jobs.foreground.Add(-1)
	op, err := normalize(input)
	if err != nil {
		return Result{}, err
	}
	if op.Origin.Workspace != s.id.Workspace {
		return Result{}, ErrIdentity
	}
	tx, err := s.db.Begin()
	if err != nil {
		return Result{}, err
	}
	defer tx.Rollback()
	// Reserve the SQLite writer before reading any version or clock, including
	// when the database driver starts deferred transactions.
	if _, err = tx.Exec("UPDATE v2_identity SET wall=wall WHERE singleton=1"); err != nil {
		return Result{}, err
	}
	result, err := s.merge(tx, op, expected)
	if err != nil {
		return Result{}, err
	}
	if err = tx.Commit(); err != nil {
		return Result{}, err
	}
	if expected != nil && !result.Duplicate && len(result.Changed) > 0 {
		signal(s.jobs.send)
	}
	return result, nil
}
func digest(op Operation) ([]byte, []byte, error) {
	raw, err := json.Marshal(op)
	if err != nil {
		return nil, nil, err
	}
	sum := sha256.Sum256(raw)
	return raw, sum[:], nil
}
func (s *Store) merge(tx *sql.Tx, op Operation, expected *int64) (Result, error) {
	return s.mergeOperation(tx, op, expected, false)
}

func (s *Store) mergeOperation(tx *sql.Tx, op Operation, expected *int64, generate bool) (Result, error) {
	var r Result
	var seq int64
	if strings.HasPrefix(op.ID, streamPrefix) {
		if expected != nil {
			return r, ErrReuse
		}
		var err error
		seq, err = sequence(op)
		if err != nil {
			return r, err
		}
		if op.Origin.Replica != s.id.Replica {
			done, err := covered(tx, op.Origin.Replica, seq)
			if err != nil {
				return r, err
			}
			if done {
				return Result{Duplicate: true, Stamp: op.Stamp()}, nil
			}
		}
	}
	var seen Clock
	var previous, wire []byte
	var local bool
	err := tx.QueryRow("SELECT digest,wire,wall,logical,local,version FROM v2_receipts WHERE id=?", op.ID).Scan(&previous, &wire, &seen.Wall, &seen.Logical, &local, &r.Version)
	if err == nil {
		if expected != nil {
			if !local {
				return r, ErrReuse
			}
			op.At = seen
		}
		_, sum, e := digest(op)
		if e != nil {
			return r, e
		}
		if expected == nil {
			previous = wire
		}
		if !bytes.Equal(sum, previous) {
			return r, ErrReuse
		}
		r.Duplicate = true
		r.Stamp = op.Stamp()
		return r, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return r, err
	}
	if expected != nil && !generate {
		var full bool
		if err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM v2_receipts WHERE " + oldLocal + " LIMIT 1 OFFSET 255)").Scan(&full); err != nil {
			return r, err
		}
		if full {
			return r, ErrReuse
		}
	}
	if expected == nil && op.Origin.Replica == s.id.Replica {
		return r, ErrIdentity
	}
	if op.Target.Kind == "privacy" {
		if s.authorize == nil {
			return r, ErrInvalid
		}
		if err = s.authorize(tx, op); err != nil {
			return r, err
		}
	}
	now := s.now().UnixMilli()
	var last Clock
	if err = tx.QueryRow("SELECT wall,logical FROM v2_identity WHERE singleton=1 AND workspace=? AND device=? AND replica=?", s.id.Workspace, s.id.Device, s.id.Replica).Scan(&last.Wall, &last.Logical); err != nil {
		return r, err
	}
	target := op.Target
	err = tx.QueryRow("SELECT version FROM v2_versions WHERE kind=? AND entity=?", target.Kind, target.Key).Scan(&r.Version)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return r, err
	}
	var received *Clock
	if expected != nil {
		if *expected != r.Version {
			return r, ErrStale
		}
	} else {
		received = &op.At
	}
	high, err := advance(last, now, received)
	if err != nil {
		return r, err
	}
	if expected != nil {
		op.At = high
		if generate {
			op.At = noteCaptureClock(tx, target, high)
		}
	}
	r.Stamp = op.Stamp()
	changed := Fields{}
	outgoing := Fields{}
	var packed map[string]Value
	if generate || s.packed && target.Kind == "card" {
		packed, err = s.readValues(tx, target)
		if err != nil {
			return r, err
		}
	}
	decision := generate && op.NoteClock != nil
	if generate {
		delta := Fields{}
		for k, v := range op.Fields {
			if decision || !bytes.Equal(packed[k].Data, v) {
				delta[k] = v
			}
		}
		if len(delta) == 0 {
			return r, nil
		}
		op.Fields = delta
		if err = tx.QueryRow("INSERT INTO v2_issued VALUES(?,1) ON CONFLICT(replica) DO UPDATE SET last=last+1 RETURNING last", s.id.Replica).Scan(&seq); err != nil {
			return r, err
		}
		if seq >= 1<<62 {
			return r, ErrInvalid
		}
		if paragraph(op) {
			clock, e := readNoteClock(tx, target.Key)
			if e != nil {
				return r, e
			}
			clock.join(op.NoteClock)
			clock[s.id.Replica] = seq
			op.NoteClock = clock
		}
		op.ID, err = streamID(op, seq)
		if err != nil {
			return r, err
		}
		r.Stamp = op.Stamp()
	}
	// Numbered occurrence images are immutable and content-addressed.
	// Their projection validates the complete image and the receipt range
	// provides replay protection. Existing mutable/legacy rows stay untouched.
	image := false
	if seq > 0 && target.Kind == "occurrence_run" && r.Version == 0 && len(op.Fields) == 1 {
		var b RunDescriptor
		image = decode(op.Fields["run"], &b) == nil && b.Key() == target.Key
	}
	for field, data := range op.Fields {
		if image {
			changed[field], outgoing[field] = data, data
			r.Changed = append(r.Changed, field)
			continue
		}
		var old Value
		var err error
		if packed != nil {
			var found bool
			old, found = packed[field]
			if !found {
				err = sql.ErrNoRows
			}
		} else {
			old, err = read(tx, target, field)
		}
		exists := err == nil
		if !exists && !errors.Is(err, sql.ErrNoRows) {
			return r, err
		}
		same := exists && bytes.Equal(old.Data, data)
		if exists && !same && immutable(target.Kind, field) {
			return r, ErrInvalid
		}
		if expected != nil && same && !decision {
			continue
		}
		outgoing[field] = data
		wins := !exists || r.Stamp.Compare(old.Stamp) > 0
		if field == "block" && op.NoteClock != nil {
			var conflict bool
			wins, conflict, err = mergeParagraph(tx, op, old, same, now)
			if err != nil {
				return r, err
			}
			if conflict {
				r.Changed = append(r.Changed, field)
			}
		}
		if exists && !same {
			loser := old
			if !wins {
				loser = Value{r.Stamp, data}
			}
			if _, err = tx.Exec("INSERT INTO v2_history VALUES(?,?,?,?,?,?,?,?,?)", target.Kind, target.Key, field, []byte(loser.Data), loser.Wall, loser.Logical, loser.Replica, loser.ID, now); err != nil {
				return r, err
			}
		}
		if !wins {
			continue
		}
		// Equal values still advance the watermark, preventing an intervening
		// older operation from winning after a delayed delivery.
		if _, err = tx.Exec("INSERT OR REPLACE INTO v2_fields VALUES(?,?,?,?,?,?,?,?)", target.Kind, target.Key, field, []byte(data), op.At.Wall, op.At.Logical, op.Origin.Replica, op.ID); err != nil {
			return r, err
		}
		// The winning position stamp ranks competing cycle edges even if the
		// requested parent itself has not changed.
		if !same || field == "position" || target.Kind == "tag" && field == "placement" {
			changed[field] = data
			r.Changed = append(r.Changed, field)
		}
	}
	sort.Strings(r.Changed)
	if len(changed) > 0 {
		if err = s.project(tx, target, changed, r.Stamp); err != nil {
			return r, err
		}
		r.Version++
		if !image {
			if _, err = tx.Exec("INSERT OR REPLACE INTO v2_versions VALUES(?,?,?)", target.Kind, target.Key, r.Version); err != nil {
				return r, err
			}
		}
	}
	if _, err = tx.Exec("UPDATE v2_identity SET wall=?,logical=?", high.Wall, high.Logical); err != nil {
		return r, err
	}
	if seq > 0 && expected == nil {
		return r, recordSequence(tx, op.Origin.Replica, seq)
	}
	_, sum, err := digest(op)
	if err != nil {
		return r, err
	}
	op.Fields = outgoing
	raw, wire, err := digest(op)
	if err != nil {
		return r, err
	}
	if _, err = tx.Exec("INSERT INTO v2_receipts VALUES(?,?,?,?,?,?,?)", op.ID, sum, wire, op.At.Wall, op.At.Logical, expected != nil, r.Version); err != nil {
		return r, err
	}
	if expected != nil && len(outgoing) > 0 {
		if _, err = tx.Exec("INSERT INTO v2_outbox(id,body) VALUES(?,?)", op.ID, raw); err != nil {
			return r, err
		}
	}
	return r, nil
}
func (s *Store) Pending(limit int) ([]Operation, error) {
	if limit < 1 || limit > 500 {
		return nil, ErrInvalid
	}
	rows, err := s.db.Query("SELECT body FROM v2_outbox ORDER BY seq LIMIT ?", limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var result []Operation
	for rows.Next() {
		var raw []byte
		var op Operation
		if err = rows.Scan(&raw); err != nil {
			return nil, err
		}
		if err = decode(raw, &op); err != nil {
			return nil, err
		}
		result = append(result, op)
	}
	return result, rows.Err()
}

// Ack only the immutable operation confirmed by the transport.
func (s *Store) Ack(op Operation) error {
	if op.Origin != s.id {
		return ErrIdentity
	}
	raw, sum, err := digest(op)
	if err != nil {
		return err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	res, err := tx.Exec("DELETE FROM v2_outbox WHERE id=? AND body=?", op.ID, raw)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		seq, e := sequence(op)
		if e != nil {
			return e
		}
		if seq > 0 {
			var issued bool
			if e = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM v2_issued WHERE replica=? AND last>=?) AND NOT EXISTS(SELECT 1 FROM v2_outbox WHERE id=?)", s.id.Replica, seq, op.ID).Scan(&issued); e != nil {
				return e
			}
			if !issued {
				return ErrReuse
			}
			return nil
		}
		var saved []byte
		if err = tx.QueryRow("SELECT wire FROM v2_receipts WHERE id=? AND local=1", op.ID).Scan(&saved); err != nil {
			return err
		}
		if !bytes.Equal(saved, sum) {
			return ErrReuse
		}
	} else if err = retireSent(tx, op); err != nil {
		return err
	}
	return tx.Commit()
}

// History returns the most recent losing versions in logical order. Restoring a value is a new CAS write,
// never a clock rollback or a direct mutation of an older receipt.
func (s *Store) History(e Entity, field string, limit int) ([]Value, error) {
	if limit < 1 || limit > 500 {
		return nil, ErrInvalid
	}
	rows, err := s.db.Query(`SELECT value,wall,logical,replica,op FROM v2_history WHERE kind=? AND entity=? AND field=? ORDER BY wall DESC,logical DESC,replica DESC,op DESC LIMIT ?`, e.Kind, e.Key, field, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var result []Value
	for rows.Next() {
		var v Value
		if err = rows.Scan(&v.Data, &v.Wall, &v.Logical, &v.Replica, &v.ID); err != nil {
			return nil, err
		}
		result = append(result, v)
	}
	return result, rows.Err()
}

func (s *Store) Read(e Entity) (map[string]Value, int64, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return nil, 0, err
	}
	defer tx.Rollback()
	var version int64
	if err = tx.QueryRow("SELECT version FROM v2_versions WHERE kind=? AND entity=?", e.Kind, e.Key).Scan(&version); err != nil {
		return nil, 0, err
	}
	values, err := s.readValues(tx, e)
	return values, version, err
}

// RestoreField creates a fresh version. The caller supplies the entity version
// reviewed by the user. A concurrent edit therefore cancels the restore.
func (s *Store) RestoreField(command string, e Entity, field, loser string, expected int64) (Result, error) {
	var raw json.RawMessage
	if err := s.db.QueryRow("SELECT value FROM v2_history WHERE kind=? AND entity=? AND field=? AND op=?", e.Kind, e.Key, field, loser).Scan(&raw); err != nil {
		return Result{}, err
	}
	return s.Write(command, e, Fields{field: raw}, expected)
}
