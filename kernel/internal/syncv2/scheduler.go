package syncv2

import (
	"context"
	"errors"
	"math/rand/v2"
	"sync"
	"sync/atomic"
	"time"
)

type jobs struct {
	tail                atomic.Pointer[verifiedTail]
	scans               scans
	mu                  sync.Mutex
	closed              bool
	cancel              context.CancelFunc
	stopped             chan struct{}
	foreground          atomic.Int32
	send, apply, manual chan struct{}
}

func newJobs() *jobs {
	return &jobs{send: make(chan struct{}, 1), apply: make(chan struct{}, 1), manual: make(chan struct{}, 1)}
}
func signal(ch chan struct{}) {
	select {
	case ch <- struct{}{}:
	default:
	}
}
func retryDelay(attempt int) time.Duration {
	return min(time.Minute, 250*time.Millisecond<<min(attempt, 8))
}

// Wake coalesces manual sync, network recovery and resume notifications.
func (s *Store) Wake() { signal(s.jobs.manual); signal(s.jobs.apply) }

var ErrRunning = errors.New("sync scheduler already running")

type Event struct {
	Slice   Slice
	Err     error
	Network bool
}

// Run owns both workers until cancellation. Events are advisory and must
// never stall either worker. The transport must honor context cancellation.
func (s *Store) Run(ctx context.Context, t Transport, events chan<- Event) error {
	if t == nil || s.authorize != nil {
		return ErrInvalid
	}
	j := s.jobs
	j.mu.Lock()
	if j.closed {
		j.mu.Unlock()
		return context.Canceled
	}
	if j.cancel != nil {
		j.mu.Unlock()
		return ErrRunning
	}
	ctx, j.cancel = context.WithCancel(ctx)
	j.stopped = make(chan struct{})
	j.mu.Unlock()
	defer func() {
		j.mu.Lock()
		j.cancel()
		j.cancel = nil
		close(j.stopped)
		j.mu.Unlock()
	}()
	report := func(e Event) {
		select {
		case events <- e:
		default:
		}
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		timer := time.NewTimer(0)
		defer timer.Stop()
		failures := 0
		catchingUp := false
		for {
			select {
			case <-ctx.Done():
				return
			case <-s.jobs.manual:
			case <-s.jobs.send:
				if failures != 0 || catchingUp {
					continue
				}
				// Bound coalescing latency even during continuous typing.
				timer.Reset(60 * time.Millisecond)
				select {
				case <-ctx.Done():
					return
				case <-s.jobs.manual:
				case <-timer.C:
				}
			case <-timer.C:
			}
			if ctx.Err() != nil {
				return
			}
			if s.jobs.foreground.Load() > 0 {
				timer.Reset(12 * time.Millisecond)
				continue
			}
			call, cancel := context.WithTimeout(ctx, 30*time.Second)
			more, err := s.exchange(call, t)
			cancel()
			if ctx.Err() != nil {
				return
			}
			report(Event{Network: true, Err: err})
			if err != nil {
				delay := retryDelay(failures)
				failures++
				timer.Reset(delay + rand.N(delay/4))
				continue
			}
			failures = 0
			catchingUp = more
			if more {
				timer.Reset(10 * time.Millisecond)
			} else {
				timer.Reset(30 * time.Second)
			}
		}
	}()
	defer func() { <-done }()
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-s.jobs.apply:
		case <-timer.C:
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		result, err := s.ApplySlice(ctx)
		if err != nil || result.Applied+result.Blocked+result.Deferred > 0 {
			report(Event{Slice: result, Err: err})
		}
		if err != nil {
			timer.Reset(time.Second)
			continue
		}
		if result.More {
			timer.Reset(4 * time.Millisecond)
			continue
		}
		// Indexed next deadline, no polling when the inbox is empty.
		var due int64
		err = s.db.QueryRowContext(ctx, "SELECT coalesce(min(due),-1) FROM v2_inbox WHERE due>=0").Scan(&due)
		switch {
		case err != nil:
			timer.Reset(time.Second)
		case due < 0:
			timer.Stop()
		default:
			timer.Reset(max(time.Millisecond, time.UnixMilli(due).Sub(s.now())))
		}
	}
}

// Shutdown prevents further starts and drains workers before the owner
// releases its SQLite handle. A new workspace gets a new Store.
func (s *Store) Shutdown() {
	j := s.jobs
	j.mu.Lock()
	j.closed = true
	if j.cancel != nil {
		j.cancel()
	}
	stopped := j.stopped
	j.mu.Unlock()
	if stopped != nil {
		<-stopped
	}
}
