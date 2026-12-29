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
	Kind string   `json:"kind"`
	Key  string   `json:"key"`
	Keys []string `json:"keys,omitempty"`
	Body []byte   `json:"body,omitempty"`
}
type ExchangeStep struct {
	Completion string        `json:"completion,omitempty"`
	Action     *ObjectResult `json:"action,omitempty"`
	Reply      *Reply        `json:"reply,omitempty"`
}
type replayObjects struct {
	results []ObjectResult
	next    *ObjectResult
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

// ObjectStep runs against the durable queue. Rebuilding the prefix each time
// makes a concurrent edit invalidate a stale PUT result (its digest changes).
// A fresh LIST then recovers the already stored prefix without duplicating it.
func (s *Store) ObjectStep(ctx context.Context, generation string, results []ObjectResult) (*ObjectResult, bool, error) {
	if len(results) > 7 {
		return nil, false, ErrInvalid
	}
	objects := &replayObjects{results: results}
	more, err := s.exchange(ctx, checkedReplay{ObjectLog{retiringReplay{objects}, generation}, objects})
	if errors.Is(err, needIO) {
		return objects.next, false, nil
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
