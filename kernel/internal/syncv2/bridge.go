package syncv2

import (
	"context"
	"errors"
)

// Replay one bounded exchange without holding a database lock across platform I/O.
// The caller keeps the original request opaque and appends each verified I/O result.
type ExchangeInput struct {
	Generation string         `json:"generation"`
	Request    Request        `json:"request"`
	Results    []ObjectResult `json:"results"`
}
type ObjectResult struct {
	// Round-trip only on LIST. Zero is a frozen empty upload, nil an older caller.
	UploadCount *int     `json:"uploadCount,omitempty"`
	Kind        string   `json:"kind"`
	Key         string   `json:"key"`
	Keys        []string `json:"keys,omitempty"`
	Body        []byte   `json:"body,omitempty"`
}
type ExchangeStep struct {
	Completion string        `json:"completion,omitempty"`
	Action     *ObjectResult `json:"action,omitempty"`
	Reply      *Reply        `json:"reply,omitempty"`
}

// One immutable, read-back verified predecessor per open workspace. The
// listing must still contain the exact SHA key. Never satisfy PUT readback,
// interrupted publication recovery or a peer download from this cache.
type verifiedTail struct {
	key  string
	data segment
}
type replayObjects struct {
	previous, verified *verifiedTail
	directory          *directory
	results            []ObjectResult
	next               *ObjectResult
}

var needIO = errors.New("platform I/O needed")

func (o *replayObjects) take(action ObjectResult) (ObjectResult, error) {
	if len(o.results) == 0 {
		o.next = &action
		return ObjectResult{}, needIO
	}
	r := o.results[0]
	o.results = o.results[1:]
	if r.Kind != action.Kind || r.Key != action.Key {
		return ObjectResult{}, ErrInvalid
	}
	return r, nil
}
func (o *replayObjects) List(_ context.Context, k string) ([]string, error) {
	r, e := o.take(ObjectResult{Kind: "list", Key: k})
	return r.Keys, e
}
func (o *replayObjects) Get(_ context.Context, k string) ([]byte, error) {
	r, e := o.take(ObjectResult{Kind: "get", Key: k})
	return r.Body, e
}
func (o *replayObjects) Put(_ context.Context, k string, b []byte) error {
	_, e := o.take(ObjectResult{Kind: "put", Key: k, Body: b})
	return e
}
func (in ExchangeInput) Step(ctx context.Context) (ExchangeStep, error) {
	if len(in.Results) > 4 {
		return ExchangeStep{}, ErrInvalid
	}
	objects := &replayObjects{results: in.Results}
	reply, err := (ObjectLog{objects, in.Generation}).Exchange(ctx, in.Request)
	if errors.Is(err, needIO) {
		return ExchangeStep{Action: objects.next}, nil
	}
	if err != nil {
		return ExchangeStep{}, err
	}
	if len(objects.results) != 0 {
		return ExchangeStep{}, ErrInvalid
	}
	return ExchangeStep{Reply: &reply}, nil
}

// Freeze the append-only upload prefix across platform I/O. Acknowledgement
// still checks the exact id and body inside the cursor transaction.
// A fresh LIST then recovers the already stored prefix without duplicating it.
func (s *Store) ObjectStep(ctx context.Context, generation string, results []ObjectResult) (*ObjectResult, bool, error) {
	if len(results) > 7 {
		return nil, false, ErrInvalid
	}
	objects := &replayObjects{results: results}
	var count *int
	if len(results) > 0 {
		count = results[0].UploadCount
	}
	if count != nil && (*count < 0 || *count > PackLimit) {
		return nil, false, ErrInvalid
	}
	root := "yishankanban-sync/v2/" + s.id.Workspace + "/" + generation + "/streams/"
	// A page is not an exchange. Read progress once per listing and avoid
	// decoding the frozen outbox once per page. Recheck it on the final LIST.
	if len(results) > 0 && (results[0].Kind == "page" || results[0].Kind == "end") {
		first := results[0]
		if len(results) != 1 || count == nil || !identifier.MatchString(generation) {
			return nil, false, ErrInvalid
		}
		var cursor logCursor
		if len(first.Body) == 0 {
			var raw string
			if err := s.db.QueryRowContext(ctx, "SELECT cursor FROM v2_progress WHERE singleton=1").Scan(&raw); err != nil {
				return nil, false, err
			}
			var err error
			cursor, err = parseCursor(generation, raw)
			if err != nil {
				return nil, false, err
			}
		}
		next, err := s.jobs.scans.page(root, s.id.Replica, cursor, first)
		return next, false, err
	}
	req, sent, err := s.preparePrefix(ctx, count, false)
	if err != nil {
		return nil, false, err
	}
	if count != nil && len(sent) != *count {
		return nil, false, ErrStale
	}
	if len(results) > 0 && len(results[0].Body) > 0 {
		objects.directory, err = s.jobs.scans.lookup(root, results[0].Body)
		if err != nil {
			return nil, false, err
		}
	}
	if CheckpointGeneration(generation) && len(sent) > 0 {
		objects.previous = s.jobs.tail.Load()
	}
	more, err := s.exchangePrepared(ctx, checkedReplay{ObjectLog{retiringReplay{objects}, generation}, objects}, req, sent)
	if errors.Is(err, needIO) {
		if objects.next.Kind == "list" {
			n := len(sent)
			objects.next.UploadCount = &n
		}
		return objects.next, false, nil
	}
	if err == nil && objects.verified != nil {
		s.jobs.tail.Store(objects.verified)
	}
	// An edit arriving during a pull-only exchange is outside the frozen
	// prefix. Schedule the next turn without waiting for a poll or user action.
	if err == nil && !more && count != nil && *count == 0 {
		err = s.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM v2_outbox)").Scan(&more)
	}
	return nil, more, err
}

type checkedReplay struct {
	log     ObjectLog
	objects *replayObjects
}

func (r checkedReplay) Exchange(ctx context.Context, req Request) (Reply, error) {
	reply, err := r.log.Exchange(ctx, req)
	if err == nil && len(r.objects.results) > 0 {
		return Reply{}, ErrInvalid
	}
	return reply, err
}

type retiringReplay struct{ *replayObjects }

func (o retiringReplay) Delete(_ context.Context, k string) error {
	_, e := o.take(ObjectResult{Kind: "delete", Key: k})
	return e
}
