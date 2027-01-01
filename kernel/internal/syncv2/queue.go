package syncv2

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"time"
)

const queueSchema = `
CREATE TABLE IF NOT EXISTS v2_progress(singleton INTEGER PRIMARY KEY CHECK(singleton=1),cursor TEXT NOT NULL);
INSERT OR IGNORE INTO v2_progress VALUES(1,'');
CREATE TABLE IF NOT EXISTS v2_inbox(
 seq INTEGER PRIMARY KEY,id TEXT UNIQUE NOT NULL,body BLOB NOT NULL,
 due INTEGER NOT NULL DEFAULT 0,attempt INTEGER NOT NULL DEFAULT 0,reason TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS v2_due ON v2_inbox(due,seq) WHERE due>=0;
`

const PackLimit = 64
const PackBytes = 1 << 20
const SliceBudget = 8 * time.Millisecond

// A single large operation travels alone. Neither direction may split an
// atomic field group. The adapter must also bound its stream while decoding.
type Request struct {
	Identity Identity
	Cursor   string
	Upload   []Operation
}
type Reply struct {
	Cursor   string
	Download []Operation
	More     bool
	// Count of the contiguous upload prefix durably accepted by the peer.
	Accepted int
}
type Transport interface {
	Exchange(context.Context, Request) (Reply, error)
}

type packet struct {
	id   string
	body []byte
}

func (s *Store) prepare(ctx context.Context) (Request, []packet, error) {
	return s.preparePrefix(ctx, nil, true)
}

func (s *Store) preparePrefix(ctx context.Context, count *int, yield bool) (Request, []packet, error) {
	limit := PackLimit
	if count != nil {
		limit = *count
	}
	req := Request{Identity: s.id}
	if err := s.db.QueryRowContext(ctx, "SELECT cursor FROM v2_progress").Scan(&req.Cursor); err != nil {
		return req, nil, err
	}
	rows, err := s.db.QueryContext(ctx, "SELECT id,body FROM v2_outbox ORDER BY seq LIMIT ?", limit)
	if err != nil {
		return req, nil, err
	}
	defer rows.Close()
	var sent []packet
	size := 0
	for rows.Next() {
		var p packet
		if err = rows.Scan(&p.id, &p.body); err != nil {
			return req, nil, err
		}
		if size > 0 && size+len(p.body) > PackBytes {
			break
		}
		var op Operation
		if err = decode(p.body, &op); err != nil {
			return req, nil, err
		}
		req.Upload = append(req.Upload, op)
		sent = append(sent, p)
		size += len(p.body)
		if size >= PackBytes || yield && s.jobs.foreground.Load() > 0 {
			break
		}
	}
	return req, sent, rows.Err()
}

// Do not hold an SQLite connection during transport work. Commit progress,
// the exact upload acknowledgements and the inbound queue as one unit.
func (s *Store) exchange(ctx context.Context, t Transport) (bool, error) {
	req, sent, err := s.prepare(ctx)
	if err != nil {
		return false, err
	}
	return s.exchangePrepared(ctx, t, req, sent)
}

func (s *Store) exchangePrepared(ctx context.Context, t Transport, req Request, sent []packet) (bool, error) {
	reply, err := t.Exchange(ctx, req)
	if err != nil {
		return false, err
	}
	if reply.Accepted < 0 || reply.Accepted > len(sent) || len(reply.Download) > PackLimit ||
		(reply.More || len(reply.Download) > 0) && reply.Cursor == req.Cursor || req.Cursor != "" && reply.Cursor == "" {
		return false, ErrInvalid
	}
	var incoming []packet
	size := 0
	for _, input := range reply.Download {
		op, err := normalize(input)
		if err != nil {
			return false, err
		}
		if op.Origin.Workspace != s.id.Workspace {
			return false, ErrIdentity
		}
		body, _, err := digest(op)
		if err != nil {
			return false, err
		}
		size += len(body)
		if size > PackBytes && len(reply.Download) > 1 {
			return false, ErrInvalid
		}
		incoming = append(incoming, packet{op.ID, body})
	}
	if len(incoming) == 0 && reply.Accepted == 0 && reply.Cursor == req.Cursor {
		return false, nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	res, err := tx.Exec("UPDATE v2_progress SET cursor=? WHERE cursor=?", reply.Cursor, req.Cursor)
	if err != nil {
		return false, err
	}
	if n, err := res.RowsAffected(); err != nil {
		return false, err
	} else if n != 1 {
		return false, ErrStale
	}
	for _, p := range incoming {
		res, err = tx.Exec("INSERT INTO v2_inbox(id,body,due) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING", p.id, p.body, s.now().UnixMilli())
		if err != nil {
			return false, err
		}
		if n, err := res.RowsAffected(); err != nil {
			return false, err
		} else if n == 0 {
			var prior []byte
			if err = tx.QueryRow("SELECT body FROM v2_inbox WHERE id=?", p.id).Scan(&prior); err != nil {
				return false, err
			}
			if !bytes.Equal(prior, p.body) {
				return false, ErrReuse
			}
		}
	}
	for i, p := range sent[:reply.Accepted] {
		res, err = tx.Exec("DELETE FROM v2_outbox WHERE id=? AND body=?", p.id, p.body)
		if err != nil {
			return false, err
		}
		if n, err := res.RowsAffected(); err != nil {
			return false, err
		} else if n != 1 {
			return false, ErrStale
		}
		if err = retireSent(tx, req.Upload[i]); err != nil {
			return false, err
		}
	}
	if err = tx.Commit(); err != nil {
		return false, err
	}
	if len(incoming) > 0 {
		signal(s.jobs.apply)
	}
	if reply.Accepted > 0 {
		var more bool
		err = s.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM v2_outbox)").Scan(&more)
		return reply.More || more, err
	}
	return reply.More, nil
}

type Slice struct {
	Changed                    []Entity
	Applied, Deferred, Blocked int
	More                       bool
}

// Each operation has its own rollback boundary inside a short write batch.
// A failed projection cannot leave a receipt, clock or partially updated index.
func (s Store) ApplySlice(ctx context.Context) (Slice, error) {
	if s.batch == nil {
		return s.apply(ctx, nil)
	}
	project, flush := s.batch()
	original := s.project
	s.project = project
	result, err := s.apply(ctx, flush)
	if !errors.Is(err, errFlush) {
		return result, err
	}
	// Failed deferred validation rolls the whole batch back. Reapply with
	// per-operation validation to isolate the offender without losing peers.
	s.project = original
	return s.apply(ctx, nil)
}

var errFlush = errors.New("batch projection failed")

func (s *Store) apply(ctx context.Context, flush func(*sql.Tx) error) (Slice, error) {
	if s.jobs.foreground.Load() != 0 {
		return Slice{More: true}, nil
	}
	var ready bool
	if err := s.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM v2_inbox WHERE due>=0 AND due<=?)", s.now().UnixMilli()).Scan(&ready); err != nil || !ready {
		return Slice{}, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Slice{}, err
	}
	defer tx.Rollback()
	if _, err = tx.Exec("UPDATE v2_progress SET cursor=cursor"); err != nil {
		return Slice{}, err
	}
	started := time.Now()
	var result Slice
	for i := 0; ; i++ {
		if i >= PackLimit || s.jobs.foreground.Load() > 0 || i > 0 && time.Since(started) >= SliceBudget {
			result.More = true
			break
		}
		var seq int64
		var attempt int
		var body []byte
		err = tx.QueryRow("SELECT seq,body,attempt FROM v2_inbox WHERE due>=0 AND due<=? ORDER BY due,seq LIMIT 1", s.now().UnixMilli()).Scan(&seq, &body, &attempt)
		if errors.Is(err, sql.ErrNoRows) {
			break
		}
		if err != nil {
			return Slice{}, err
		}
		var op Operation
		if err = decode(body, &op); err != nil {
			return Slice{}, err
		}
		if flush != nil && op.Target.Kind != "note_block" {
			if err = flush(tx); err != nil {
				return Slice{}, errFlush
			}
		}
		if _, err = tx.Exec("SAVEPOINT item"); err != nil {
			return Slice{}, err
		}
		merged, failure := s.merge(tx, op, nil)
		if failure == nil {
			_, err = tx.Exec("DELETE FROM v2_inbox WHERE seq=?", seq)
			if len(merged.Changed) > 0 {
				result.Changed = append(result.Changed, op.Target)
			}
			result.Applied++
		} else {
			if _, err = tx.Exec("ROLLBACK TO item"); err != nil {
				return Slice{}, err
			}
			reason := "review"
			due := int64(-1)
			switch {
			case op.Target.Kind == "privacy":
				reason = "privacy"
				result.Changed = append(result.Changed, op.Target)
			case errors.Is(failure, ErrMissing):
				reason = "dependency"
			case errors.Is(failure, ErrClock):
				reason = "clock"
			case errors.Is(failure, ErrInvalid), errors.Is(failure, ErrIdentity), errors.Is(failure, ErrReuse):
				reason = "invalid"
			}
			if reason == "dependency" || reason == "clock" || reason == "review" && attempt < 5 {
				due = s.now().Add(retryDelay(attempt)).UnixMilli()
				result.Deferred++
			} else {
				result.Blocked++
			}
			_, err = tx.Exec("UPDATE v2_inbox SET attempt=attempt+1,due=?,reason=? WHERE seq=?", due, reason, seq)
		}
		if err != nil {
			return Slice{}, err
		}
		if _, err = tx.Exec("RELEASE item"); err != nil {
			return Slice{}, err
		}
	}
	if flush != nil {
		if err = flush(tx); err != nil {
			return Slice{}, errFlush
		}
	}
	if err = tx.Commit(); err != nil {
		return Slice{}, err
	}
	return result, nil
}

// Retry explicitly after authorization or repair. Never discard a blocked item.
func (s *Store) Retry(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, "UPDATE v2_inbox SET due=0,attempt=0,reason='' WHERE id=?", id)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil {
		return err
	} else if n == 0 {
		return sql.ErrNoRows
	}
	signal(s.jobs.apply)
	return nil
}

// PendingReview returns metadata only. Payloads can contain private content.
type Review struct {
	ID, Reason string
	Sequence   int64
}

func (s *Store) PendingReview(ctx context.Context, after int64) ([]Review, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT seq,id,reason FROM v2_inbox WHERE due<0 AND seq>? ORDER BY seq LIMIT ?", after, PackLimit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Review
	for rows.Next() {
		var v Review
		if err = rows.Scan(&v.Sequence, &v.ID, &v.Reason); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

// Only explicitly selected privacy operations receive the scoped password
// check. The background workers never retain or inherit those credentials.
func (s *Store) ApprovePrivacy(ctx context.Context, id string) error {
	if s.authorize == nil {
		return ErrInvalid
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var body []byte
	if err = tx.QueryRow("SELECT body FROM v2_inbox WHERE id=? AND reason='privacy' AND due<0", id).Scan(&body); err != nil {
		return err
	}
	var op Operation
	if decode(body, &op) != nil || op.Target.Kind != "privacy" {
		return ErrInvalid
	}
	if _, err = s.merge(tx, op, nil); err != nil {
		return err
	}
	if _, err = tx.Exec("DELETE FROM v2_inbox WHERE id=?", id); err != nil {
		return err
	}
	return tx.Commit()
}
