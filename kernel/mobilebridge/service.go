// Package mobilebridge exposes a gomobile-compatible JSON boundary for the
// native iOS client. The JSON payloads use the same versioned wire contract as
// the macOS HTTP transport; only transport and lifecycle are platform-specific.
package mobilebridge

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"time"
	_ "time/tzdata" // iOS does not guarantee that Go can read the system zoneinfo files.

	"yishankanban/kernel/internal/dispatch"
	"yishankanban/kernel/internal/protocol"
	"yishankanban/kernel/internal/workspace"
)

const Version = protocol.Version

type Service struct {
	mu         sync.RWMutex
	writer     sync.Mutex
	repository *workspace.Repository
	stopWarm   func()
}

// CreateService creates an unopened kernel service. One service owns at most one
// workspace, which keeps iOS scene lifecycle and database ownership explicit.
func CreateService() *Service { return &Service{} }

// Open switches the service to an existing workspace in place. It never copies
// or relocates the SQLite file.
func (service *Service) Open(path string, writable bool) string {
	service.mu.Lock()
	defer service.mu.Unlock()
	var repository *workspace.Repository
	var err error
	if writable {
		repository, err = workspace.OpenReadWrite(path)
		if err == nil && repository.UsesV2() {
			// The maintenance transaction is resumable. Low storage must
			// never lock the user out of an otherwise readable workspace.
			if repository.RetireV1Revisions() == nil {
				_ = repository.InitializeV2Cards()
			}
		}
	} else {
		repository, err = workspace.OpenReadOnly(path)
	}
	if err != nil {
		return failure("workspace_unavailable", "kernel.error.workspaceUnavailable", true)
	}
	if service.stopWarm != nil {
		service.stopWarm()
		service.stopWarm = nil
	}
	if service.repository != nil {
		_ = service.repository.Close()
	}
	service.repository = repository
	if writable {
		repository.EnableStatisticsCache(path)
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan struct{})
		service.stopWarm = func() { cancel(); <-done }
		go func() {
			defer close(done)
			select {
			case <-ctx.Done():
				return
			case <-time.After(1200 * time.Millisecond):
			}
			ctx, stop := context.WithTimeout(ctx, 30*time.Second)
			defer stop()
			_ = repository.WarmStatistics(ctx)
			if ctx.Err() == nil {
				_ = repository.WarmProjectStatus(ctx)
			}
		}()
	}
	return success(map[string]any{"protocolVersion": Version, "workspaceOpen": true, "writable": writable})
}

func (service *Service) Close() string {
	service.mu.Lock()
	defer service.mu.Unlock()
	if service.stopWarm != nil {
		service.stopWarm()
		service.stopWarm = nil
	}
	if service.repository != nil {
		_ = service.repository.Close()
		service.repository = nil
	}
	return success(map[string]any{"workspaceOpen": false})
}

// Call executes one versioned operation. String input/output keeps the mobile
// ABI stable while generated Swift Codable models retain type safety above it.
func (service *Service) Call(operation, requestJSON string) string {
	return service.call(context.Background(), operation, requestJSON)
}

// PageRead owns its cancellation independently of the service lock. A late
// cancellation cannot interrupt another request or an in-flight mutation.
type PageRead struct {
	service *Service
	ctx     context.Context
	cancel  context.CancelFunc
}

func (service *Service) NewPageRead() *PageRead {
	ctx, cancel := context.WithCancel(context.Background())
	return &PageRead{service, ctx, cancel}
}

func (p *PageRead) Cancel() {
	if p != nil && p.cancel != nil {
		p.cancel()
	}
}

func (p *PageRead) Run(operation, requestJSON string) string {
	if p == nil || p.service == nil || !dispatch.IsRead(operation) {
		return failure("invalid_request", "kernel.error.invalidRequest", false)
	}
	defer p.Cancel()
	return p.service.call(p.ctx, operation, requestJSON)
}

func (service *Service) call(ctx context.Context, operation, requestJSON string) string {
	service.mu.RLock()
	defer service.mu.RUnlock()
	if !dispatch.IsRead(operation) {
		service.writer.Lock()
		defer service.writer.Unlock()
	}
	if operation == "health" {
		capabilities := []protocol.Feature{protocol.FeatureWorkspaceRead}
		if service.repository != nil && service.repository.Writable() {
			capabilities = append(capabilities,
				protocol.FeatureProjectWrite,
				protocol.FeatureKanbanWrite,
				protocol.FeatureTagWrite,
				protocol.FeatureCardWrite,
				protocol.FeatureHabitWrite,
				protocol.FeatureEvents,
				protocol.FeatureSync,
				protocol.FeatureNoteBlocks,
			)
		}
		return success(protocol.Health{ProtocolVersion: Version, KernelVersion: "embedded", SchemaVersion: 0,
			Capabilities: capabilities, WorkspaceOpen: service.repository != nil})
	}
	if service.repository == nil {
		return failure("workspace_not_open", "kernel.error.workspaceNotOpen", false)
	}
	result, err := dispatch.CallContext(ctx, service.repository, operation, strings.NewReader(requestJSON), "")
	if errors.Is(err, dispatch.ErrInvalidRequest) {
		return failure("invalid_request", "kernel.error.invalidRequest", false)
	}
	if errors.Is(err, dispatch.ErrUnsupported) {
		return failure("invalid_request", "kernel.error.unsupportedOperation", false)
	}
	if err != nil {
		return workspaceFailure(err)
	}
	return success(result)
}

func success(data any) string {
	encoded, _ := json.Marshal(map[string]any{"ok": true, "data": data})
	return string(encoded)
}

func failure(code, messageKey string, retryable bool) string {
	encoded, _ := json.Marshal(map[string]any{"ok": false, "error": map[string]any{
		"code": code, "messageKey": messageKey, "retryable": retryable,
	}})
	return string(encoded)
}

func workspaceFailure(err error) string {
	switch {
	case errors.Is(err, workspace.ErrKanbanLimit):
		return failure("validation_failed", "kernel.error.kanbanLimit", false)
	case errors.Is(err, workspace.ErrHabitLimit):
		return failure("validation_failed", "kernel.error.habitLimit", false)
	case errors.Is(err, workspace.ErrProjectLimit):
		return failure("validation_failed", "kernel.error.projectLimit", false)
	case errors.Is(err, workspace.ErrEarlyCompletionLimit):
		return failure("validation_failed", "kernel.error.earlyCompletionLimit", false)
	case errors.Is(err, workspace.ErrInvalidCursor), errors.Is(err, workspace.ErrInvalidTaskCard),
		errors.Is(err, workspace.ErrInvalidCardPage), errors.Is(err, workspace.ErrInvalidGlobalCardQuery):
		return failure("invalid_request", "kernel.error.invalidRequest", false)
	case errors.Is(err, workspace.ErrNotFound):
		return failure("not_found", "kernel.error.notFound", false)
	case workspace.IsRetiredCommand(err):
		return failure("conflict", "kernel.error.conflict", false)
	case errors.Is(err, workspace.ErrConflict):
		return failure("conflict", "kernel.error.conflict", true)
	case errors.Is(err, workspace.ErrReadOnly):
		return failure("validation_failed", "kernel.error.readOnly", false)
	default:
		return failure("internal_error", "kernel.error.operationFailed", true)
	}
}

// ValidateSyncImage keeps bootstrap verification independent of database
// lifecycle and avoids serializing up to 20 MiB of bytes to JSON on iOS.
func ValidateSyncImage(name string, data []byte) bool {
	return workspace.ValidSyncImage(name, data)
}

// BootstrapImageNames runs independently of the active editor connection.
func BootstrapImageNames(path, id string) (string, error) {
	names, err := workspace.InspectBootstrapImages(path, id)
	if err != nil {
		return "", err
	}
	data, err := json.Marshal(names)
	return string(data), err
}

// ExportCheckpoint copies through an independent reader. Never export another
// workspace if the active account changed while uploading logical pages.
func ExportCheckpoint(path, id, destination string) error {
	r, err := workspace.OpenReadOnly(path)
	if err != nil {
		return err
	}
	defer r.Close()
	identity, err := r.SyncIdentity()
	if err != nil {
		return err
	}
	if identity.WorkspaceID != id || id == "" {
		return workspace.ErrConflict
	}
	return r.ExportBootstrap(destination)
}

func ExportWorkspaceZip(file, dest string) error { return workspace.ExportLocalArchive(file, dest) }
func ExtractWorkspaceZip(file, dir string) (string, error) {
	return workspace.ExtractLocalArchive(file, dir)
}

func ForkWorkspaceArchive(file, source, name string) (string, error) {
	return workspace.ForkLocalArchive(file, source, name)
}
