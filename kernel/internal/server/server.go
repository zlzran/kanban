package server

import (
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"yishankanban/kernel/internal/dispatch"
	"yishankanban/kernel/internal/protocol"
	"yishankanban/kernel/internal/workspace"
)

type Config struct {
	Token         string
	KernelVersion string
	Workspace     WorkspaceReader
}

type WorkspaceReader = dispatch.Repository

// Each route explicitly selects an operation and access mode. Never allow
// request data to select an embedded-only command.
func command(config Config, operation string, limit int64, writable bool, pathKey string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if writable && (config.Workspace == nil || !config.Workspace.Writable()) {
			writeFailure(w, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		if config.Workspace == nil && operation != "tags.move.plan" && operation != "reminders.plan" {
			writeFailure(w, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		var body io.Reader = strings.NewReader("{}")
		if r.Method != http.MethodGet {
			body = http.MaxBytesReader(w, r.Body, limit)
		}
		result, err := dispatch.CallContext(r.Context(), config.Workspace, operation, body, r.PathValue(pathKey))
		if errors.Is(err, dispatch.ErrInvalidRequest) || errors.Is(err, dispatch.ErrUnsupported) {
			writeFailure(w, http.StatusBadRequest, "invalid_request", "kernel.error.invalidRequest", false)
			return
		}
		if err != nil {
			writeWorkspaceError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, protocol.Success[any]{OK: true, Data: result})
	}
}

func New(config Config) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/health", func(writer http.ResponseWriter, request *http.Request) {
		capabilities := []protocol.Feature{}
		if config.Workspace != nil {
			capabilities = append(capabilities, protocol.FeatureWorkspaceRead)
			if config.Workspace.Writable() {
				capabilities = append(capabilities, protocol.FeatureTagWrite, protocol.FeatureProjectWrite, protocol.FeatureKanbanWrite, protocol.FeatureCardWrite, protocol.FeatureHabitWrite, protocol.FeatureEvents, protocol.FeatureSync, protocol.FeatureNoteBlocks)
			}
		}
		writeJSON(writer, http.StatusOK, protocol.Success[protocol.Health]{
			OK: true,
			Data: protocol.Health{
				ProtocolVersion: protocol.Version,
				KernelVersion:   config.KernelVersion,
				SchemaVersion:   0,
				Capabilities:    capabilities,
				WorkspaceOpen:   config.Workspace != nil,
			},
		})
	})
	mux.HandleFunc("GET /v1/projects", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		limit, err := parseLimit(request.URL.Query().Get("limit"), 30)
		if err != nil {
			writeFailure(writer, http.StatusBadRequest, "invalid_request", "kernel.error.invalidRequest", false)
			return
		}
		cursor, err := decodeProjectCursor(request.URL.Query().Get("cursor"))
		if err != nil {
			writeFailure(writer, http.StatusBadRequest, "invalid_request", "kernel.error.invalidCursor", false)
			return
		}
		reader, release, readErr := dispatch.Snapshot(request.Context(), config.Workspace)
		if readErr != nil {
			writeWorkspaceError(writer, readErr)
			return
		}
		defer release()
		page, err := reader.ListProjects(cursor, limit, request.URL.Query().Get("includeArchived") == "true")
		if err != nil {
			writeFailure(writer, http.StatusInternalServerError, "internal_error", "kernel.error.readFailed", true)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.ProjectPage]{OK: true, Data: page})
	})
	mux.HandleFunc("GET /v1/recurrence/due", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		limit, err := parseLimit(request.URL.Query().Get("limit"), 100)
		if err != nil {
			writeFailure(writer, http.StatusBadRequest, "invalid_request", "kernel.error.invalidRequest", false)
			return
		}
		reader, release, readErr := dispatch.Snapshot(request.Context(), config.Workspace)
		if readErr != nil {
			writeWorkspaceError(writer, readErr)
			return
		}
		defer release()
		items, err := reader.ListDueRecurrenceRules(
			request.URL.Query().Get("at"), request.URL.Query().Get("after"), limit,
		)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[[]workspace.DueRecurrenceRule]{OK: true, Data: items})
	})
	mux.HandleFunc("GET /v1/projects/{projectId}/kanbans", command(config, "kanbans.list", 0, false, "projectId"))
	mux.HandleFunc("POST /v1/kanbans/{kanbanId}/root-cards/query", command(config, "cards.root.list", 64*1024, false, "kanbanId"))
	mux.HandleFunc("POST /v1/calendar/cards/query", command(config, "calendar.cards.list", 128*1024, false, ""))
	mux.HandleFunc("POST /v1/schedule/cards/query", command(config, "schedule.cards.list", 128*1024, false, ""))
	mux.HandleFunc("POST /v1/overdue/cards/query", command(config, "overdue.cards.list", 128*1024, false, ""))
	mux.HandleFunc("POST /v1/important/cards/query", command(config, "important.cards.list", 128*1024, false, ""))
	mux.HandleFunc("POST /v1/now/cards/query", command(config, "now.cards.list", 128*1024, false, ""))
	mux.HandleFunc("POST /v1/tags/cards/query", command(config, "tags.cards.list", 128*1024, false, ""))
	mux.HandleFunc("POST /v1/tags/cards/count", command(config, "tags.cards.count", 128*1024, false, ""))
	mux.HandleFunc("GET /v1/tags", command(config, "tags.list", 0, false, ""))
	mux.HandleFunc("POST /v1/projects/status-cards/query", command(config, "project-status.cards.list", 128*1024, false, ""))
	mux.HandleFunc("POST /v1/search/query", command(config, "search.query", 256*1024, false, ""))
	mux.HandleFunc("POST /v1/cards/{cardId}/children/query", command(config, "cards.children.list", 128*1024, false, "cardId"))
	mux.HandleFunc("GET /v1/cards/{cardId}/hierarchy-summary", command(config, "cards.hierarchy.summary", 0, false, "cardId"))
	mux.HandleFunc("POST /v1/cards/hierarchy-statistics/query", command(config, "cards.hierarchy.statistics", 64*1024, false, ""))
	mux.HandleFunc("POST /v1/kanbans/statistics/query", command(config, "kanbans.statistics", 64*1024, false, ""))
	mux.HandleFunc("GET /v1/projects/{projectId}/has-active-notes", command(config, "projects.has-active-notes", 0, false, "projectId"))
	mux.HandleFunc("POST /v1/notes/task-groups", command(config, "notes.task-groups", 16384, false, ""))
	mux.HandleFunc("GET /v1/workspace/catalog", command(config, "workspace.catalog", 0, false, ""))
	mux.HandleFunc("GET /v1/workspace/summary", command(config, "workspace.summary", 0, false, ""))
	mux.HandleFunc("POST /v1/data-management/deletion-impact/query", command(config, "data-management.deletion-impact", 32*1024, false, ""))
	mux.HandleFunc("POST /v1/data-management/query", command(config, "data-management.list", 32*1024, false, ""))
	mux.HandleFunc("POST /v1/cards/entities/query", command(config, "cards.entities.list", 128*1024, false, ""))
	mux.HandleFunc("GET /v1/cards/{cardId}/project-path", command(config, "cards.project-path", 0, false, "cardId"))
	mux.HandleFunc("GET /v1/cards/{cardId}/context", command(config, "cards.context.get", 0, false, "cardId"))
	mux.HandleFunc("GET /v1/cards/{cardId}/execution-context", command(config, "cards.execution-context.get", 0, false, "cardId"))
	mux.HandleFunc("POST /v1/cards/execution-contexts/query", command(config, "cards.execution-contexts.list", 64*1024, false, ""))
	mux.HandleFunc("GET /v1/sync/conflicts", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		limit, _ := strconv.Atoi(request.URL.Query().Get("limit"))
		reader, release, readErr := dispatch.Snapshot(request.Context(), config.Workspace)
		if readErr != nil {
			writeWorkspaceError(writer, readErr)
			return
		}
		defer release()
		value, err := reader.LoadSyncConflicts(limit)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.SyncConflictPage]{OK: true, Data: value})
	})
	mux.HandleFunc("GET /v1/sync/status", command(config, "sync.status", 0, false, ""))
	mux.HandleFunc("POST /v1/sync/conflicts/{conflictId}/resolve", command(config, "sync.conflicts.resolve", 8*1024, false, "conflictId"))
	mux.HandleFunc("POST /v1/references/targets/query", command(config, "references.targets.search", 64*1024, false, ""))
	mux.HandleFunc("POST /v1/references/backlinks/query", command(config, "references.backlinks.list", 32*1024, false, ""))
	mux.HandleFunc("GET /v1/cards/{cardId}/references", command(config, "references.card.list", 0, false, "cardId"))
	mux.HandleFunc("POST /v1/references/resolve", command(config, "references.resolve", 32*1024, false, ""))
	mux.HandleFunc("POST /v1/cards/{cardId}/references", command(config, "references.card.set", 32*1024, true, "cardId"))
	mux.HandleFunc("POST /v1/privacy/access", command(config, "privacy.access", 16384, true, ""))
	mux.HandleFunc("GET /v1/app-state/{key}", command(config, "app-state.get", 0, false, "key"))
	mux.HandleFunc("PATCH /v1/app-state/{key}", command(config, "app-state.patch", 256*1024, true, "key"))
	mux.HandleFunc("POST /v1/statistics/tasks/query", command(config, "statistics.tasks", 64*1024, false, ""))
	mux.HandleFunc("POST /v1/statistics/focus/query", command(config, "statistics.focus", 64*1024, false, ""))
	mux.HandleFunc("POST /v1/focus-records/assign", command(config, "focus.assign", 64*1024, true, ""))
	mux.HandleFunc("POST /v1/tags/move/plan", command(config, "tags.move.plan", 4<<20, false, ""))
	mux.HandleFunc("POST /v1/reminders/delay", command(config, "reminders.delay", 16384, true, ""))
	mux.HandleFunc("POST /v1/reminders/plan", command(config, "reminders.plan", 64*1024, false, ""))
	mux.HandleFunc("POST /v1/focus-records", command(config, "focus.record", 64*1024, true, ""))
	mux.HandleFunc("POST /v1/focus-state", command(config, "focus.state.save", 64*1024, true, ""))
	mux.HandleFunc("POST /v1/focus-sessions/complete", command(config, "focus.complete", 64*1024, true, ""))
	mux.HandleFunc("GET /v1/sync/identity", command(config, "sync.identity", 0, false, ""))
	mux.HandleFunc("POST /v1/sync/baseline", command(config, "sync.baseline", 64*1024, true, ""))
	mux.HandleFunc("POST /v1/sync/image", func(w http.ResponseWriter, r *http.Request) {
		data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, workspace.MaxImageSize))
		if err != nil {
			writeFailure(w, http.StatusBadRequest, "invalid_request", "kernel.error.invalidRequest", false)
			return
		}
		writeJSON(w, http.StatusOK, protocol.Success[bool]{OK: true, Data: workspace.ValidSyncImage(r.URL.Query().Get("name"), data)})
	})
	mux.HandleFunc("POST /v1/sync/checkpoint", command(config, "sync.checkpoint", 64*1024, false, ""))
	mux.HandleFunc("POST /v1/notes/history", command(config, "notes.history", 64*1024, false, ""))
	mux.HandleFunc("POST /v1/sync/v2/exchange", command(config, "sync.v2.exchange", 32<<20, false, ""))
	mux.HandleFunc("POST /v1/sync/claim", command(config, "sync.claim", 64*1024, false, ""))
	mux.HandleFunc("GET /v1/sync/outbox", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		limit, err := parseLimit(request.URL.Query().Get("limit"), 100)
		if err != nil {
			writeFailure(writer, http.StatusBadRequest, "invalid_request", "kernel.error.invalidRequest", false)
			return
		}
		reader, release, readErr := dispatch.Snapshot(request.Context(), config.Workspace)
		if readErr != nil {
			writeWorkspaceError(writer, readErr)
			return
		}
		defer release()
		result, err := reader.PendingSyncOperations(limit)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[[]workspace.SyncOperation]{OK: true, Data: result})
	})
	mux.HandleFunc("POST /v1/sync/outbox/{operationId}/ack", command(config, "sync.ack", 64*1024, true, "operationId"))
	mux.HandleFunc("POST /v1/sync/outbox/{operationId}/defer", command(config, "sync.defer", 64*1024, true, "operationId"))
	mux.HandleFunc("GET /v1/sync/cursor", command(config, "sync.cursor", 0, false, ""))
	mux.HandleFunc("POST /v1/sync/inbox/stage", command(config, "sync.stage", 8*1024*1024, true, ""))
	mux.HandleFunc("POST /v1/sync/inbox/apply-core", command(config, "sync.apply-core", 64*1024, true, ""))
	mux.HandleFunc("POST /v1/sync/runtime-status", command(config, "sync.runtime-status", 64*1024, true, ""))
	mux.HandleFunc("GET /v1/cards/{cardId}/reminders", command(config, "reminders.card.get", 0, false, "cardId"))
	mux.HandleFunc("PUT /v1/cards/{cardId}/reminders", command(config, "reminders.card.save", 32*1024, true, "cardId"))
	mux.HandleFunc("POST /v1/statistics/habits/query", command(config, "statistics.habits", 256*1024, false, ""))
	mux.HandleFunc("GET /v1/habits", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		q := request.URL.Query()
		reader, release, readErr := dispatch.Snapshot(request.Context(), config.Workspace)
		if readErr != nil {
			writeWorkspaceError(writer, readErr)
			return
		}
		defer release()
		result, err := reader.ScopedHabitPage(q.Get("start"), q.Get("end"), q.Get("statisticsRange"), q.Get("statisticsEnd"), workspace.HabitScope{HabitID: q.Get("habitId"), ProjectIDs: q["projectId"], IncludeUnassigned: q.Get("includeUnassigned") == "true"})
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.HabitPage]{OK: true, Data: result})
	})
	mux.HandleFunc("POST /v1/habits", command(config, "habits.create", 64*1024, true, ""))
	mux.HandleFunc("PUT /v1/habits/{habitId}", command(config, "habits.update", 64*1024, true, "habitId"))
	mux.HandleFunc("POST /v1/habits/{habitId}/lifecycle", command(config, "habits.lifecycle", 64*1024, true, "habitId"))
	mux.HandleFunc("POST /v1/habits/{habitId}/restore", command(config, "habits.restore", 64*1024, true, "habitId"))
	mux.HandleFunc("DELETE /v1/habits/{habitId}", command(config, "habits.delete", 64*1024, true, "habitId"))
	mux.HandleFunc("PUT /v1/habits/{habitId}/checkins/{date}", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			Expected  *workspace.HabitCheckinExpectation `json:"expected"`
			CommandID string                             `json:"commandId"`
			Value     float64                            `json:"value"`
			Note      string                             `json:"note"`
		}
		if !decodeCommand(writer, request, &input) {
			return
		}
		result, err := config.Workspace.SetHabitCheckinChecked(input.CommandID, request.PathValue("habitId"), request.PathValue("date"), input.Value, input.Note, input.Expected)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.HabitCheckinMutationResult]{OK: true, Data: result})
	})
	mux.HandleFunc("GET /v1/notes/{noteId}/document", command(config, "notes.document.get", 0, false, "noteId"))
	mux.HandleFunc("PUT /v1/notes/{noteId}/document", command(config, "notes.document.save", 8*1024*1024, true, "noteId"))
	mux.HandleFunc("POST /v1/tags", command(config, "tags.create", 64*1024, true, ""))
	mux.HandleFunc("POST /v1/projects", command(config, "projects.create", 64*1024, true, ""))
	mux.HandleFunc("PATCH /v1/projects/{projectId}", command(config, "projects.patch", 64*1024, true, "projectId"))
	mux.HandleFunc("DELETE /v1/projects/{projectId}", command(config, "projects.delete", 64*1024, true, "projectId"))
	mux.HandleFunc("POST /v1/kanbans", command(config, "kanbans.create", 64*1024, true, ""))
	mux.HandleFunc("PATCH /v1/kanbans/{kanbanId}", command(config, "kanbans.patch", 64*1024, true, "kanbanId"))
	mux.HandleFunc("DELETE /v1/kanbans/{kanbanId}", command(config, "kanbans.delete", 64*1024, true, "kanbanId"))
	mux.HandleFunc("POST /v1/notes/metadata", command(config, "notes.metadata", 128<<10, false, ""))
	mux.HandleFunc("POST /v1/workspace/mutations", command(config, "workspace.mutate", 32<<20, true, ""))
	mux.HandleFunc("POST /v1/cards/mutations", command(config, "cards.mutate", 4*1024*1024, true, ""))
	mux.HandleFunc("POST /v1/cards/batch", command(config, "cards.create", 4*1024*1024, true, ""))
	mux.HandleFunc("PATCH /v1/cards/{cardId}", command(config, "cards.patch", 64*1024, true, "cardId"))
	mux.HandleFunc("POST /v1/cards/{cardId}/expand-recurrence", command(config, "cards.expand-recurrence", 64*1024, true, "cardId"))
	mux.HandleFunc("POST /v1/cards/reorder", command(config, "cards.reorder", 16*1024*1024, true, ""))
	mux.HandleFunc("POST /v1/cards/{cardId}/restore", command(config, "cards.restore", 64*1024, true, "cardId"))
	mux.HandleFunc("DELETE /v1/cards/{cardId}", command(config, "cards.delete", 64*1024, true, "cardId"))
	mux.HandleFunc("PATCH /v1/tags/{tagId}", command(config, "tags.patch", 64*1024, true, "tagId"))
	mux.HandleFunc("DELETE /v1/tags/{tagId}", command(config, "tags.delete", 64*1024, true, "tagId"))
	mux.HandleFunc("GET /v1/events", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		afterValue := request.URL.Query().Get("after")
		after, afterErr := strconv.ParseInt(afterValue, 10, 64)
		if afterValue == "" {
			after = 0
			afterErr = nil
		}
		if afterErr != nil || after < 0 {
			writeFailure(writer, http.StatusBadRequest, "invalid_request", "kernel.error.invalidCursor", false)
			return
		}
		limit, err := parseLimit(request.URL.Query().Get("limit"), 100)
		if err != nil {
			writeFailure(writer, http.StatusBadRequest, "invalid_request", "kernel.error.invalidRequest", false)
			return
		}
		waitValue := request.URL.Query().Get("waitMs")
		waitMs, waitErr := strconv.Atoi(waitValue)
		if waitValue == "" {
			waitMs = 0
			waitErr = nil
		}
		if waitErr != nil || waitMs < 0 || waitMs > 25_000 {
			writeFailure(writer, http.StatusBadRequest, "invalid_request", "kernel.error.invalidRequest", false)
			return
		}
		deadline := time.Now().Add(time.Duration(waitMs) * time.Millisecond)
		var events []workspace.ChangeEvent
		for {
			reader, release, readErr := dispatch.Snapshot(request.Context(), config.Workspace)
			if readErr != nil {
				writeWorkspaceError(writer, readErr)
				return
			}

			events, err = reader.ListEvents(after, limit)
			release()
			if err != nil {
				writeWorkspaceError(writer, err)
				return
			}
			if len(events) > 0 || waitMs == 0 || !time.Now().Before(deadline) {
				break
			}
			timer := time.NewTimer(min(250*time.Millisecond, time.Until(deadline)))
			select {
			case <-request.Context().Done():
				timer.Stop()
				return
			case <-timer.C:
			}
		}
		writeJSON(writer, http.StatusOK, protocol.Success[[]workspace.ChangeEvent]{OK: true, Data: events})
	})
	mux.HandleFunc("GET /v1/events/cursor", command(config, "events.cursor", 0, true, ""))
	return securityHeaders(authenticate(config.Token, mux))
}

func validToken(authorization string, expected string) bool {
	if expected == "" || !strings.HasPrefix(authorization, "Bearer ") {
		return false
	}
	provided := strings.TrimPrefix(authorization, "Bearer ")
	return subtle.ConstantTimeCompare([]byte(provided), []byte(expected)) == 1
}

func authenticate(token string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if !validToken(request.Header.Get("Authorization"), token) {
			writeFailure(writer, http.StatusUnauthorized, "unauthorized", "kernel.error.unauthorized", false)
			return
		}
		next.ServeHTTP(writer, request)
	})
}

func parseLimit(value string, fallback int) (int, error) {
	if value == "" {
		return fallback, nil
	}
	limit, err := strconv.Atoi(value)
	if err != nil || limit < 1 || limit > 100 {
		return 0, workspace.ErrInvalidCursor
	}
	return limit, nil
}

func decodeProjectCursor(value string) (*workspace.ProjectCursor, error) {
	if value == "" {
		return nil, nil
	}
	decoded, err := base64.RawURLEncoding.DecodeString(value)
	if err != nil {
		return nil, err
	}
	var cursor workspace.ProjectCursor
	if err := json.Unmarshal(decoded, &cursor); err != nil || cursor.ID == "" {
		return nil, workspace.ErrInvalidCursor
	}
	return &cursor, nil
}

func writeFailure(writer http.ResponseWriter, status int, code, messageKey string, retryable bool) {
	writeJSON(writer, status, protocol.Failure{OK: false, Error: protocol.Error{
		Code: code, MessageKey: messageKey, Retryable: retryable,
	}})
}

func decodeCommand(writer http.ResponseWriter, request *http.Request, target any) bool {
	return decodeCommandLimit(writer, request, target, 64*1024)
}

func decodeCommandLimit(writer http.ResponseWriter, request *http.Request, target any, limit int64) bool {
	request.Body = http.MaxBytesReader(writer, request.Body, limit)
	decoder := json.NewDecoder(request.Body)
	decoder.DisallowUnknownFields()
	if decoder.Decode(target) != nil {
		writeFailure(writer, http.StatusBadRequest, "invalid_request", "kernel.error.invalidRequest", false)
		return false
	}
	return true
}
func writeWorkspaceError(writer http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, workspace.ErrKanbanLimit):
		writeFailure(writer, http.StatusBadRequest, "validation_failed", "kernel.error.kanbanLimit", false)
	case errors.Is(err, workspace.ErrHabitLimit):
		writeFailure(writer, http.StatusBadRequest, "validation_failed", "kernel.error.habitLimit", false)
	case errors.Is(err, workspace.ErrProjectLimit):
		writeFailure(writer, http.StatusBadRequest, "validation_failed", "kernel.error.projectLimit", false)
	case errors.Is(err, workspace.ErrEarlyCompletionLimit):
		writeFailure(writer, http.StatusBadRequest, "validation_failed", "kernel.error.earlyCompletionLimit", false)
	case errors.Is(err, workspace.ErrConflict), workspace.IsRetiredCommand(err):
		writeFailure(writer, http.StatusConflict, "conflict", "kernel.error.conflict", false)
	case errors.Is(err, workspace.ErrNotFound):
		writeFailure(writer, http.StatusNotFound, "not_found", "kernel.error.notFound", false)
	case errors.Is(err, workspace.ErrInvalidTag), errors.Is(err, workspace.ErrInvalidProject), errors.Is(err, workspace.ErrInvalidKanban), errors.Is(err, workspace.ErrInvalidTaskCard), errors.Is(err, workspace.ErrInvalidCardPage), errors.Is(err, workspace.ErrInvalidGlobalCardQuery), errors.Is(err, workspace.ErrInvalidCursor):
		writeFailure(writer, http.StatusBadRequest, "validation_failed", "kernel.error.validationFailed", false)
	case errors.Is(err, workspace.ErrReadOnly):
		writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
	default:
		log.Printf("kernel workspace operation failed: %v", err)
		writeFailure(writer, http.StatusInternalServerError, "internal_error", "kernel.error.writeFailed", true)
	}
}

func writeJSON(writer http.ResponseWriter, status int, value any) {
	writer.Header().Set("Content-Type", "application/json; charset=utf-8")
	writer.WriteHeader(status)
	_ = json.NewEncoder(writer).Encode(value)
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		writer.Header().Set("Cache-Control", "no-store")
		writer.Header().Set("X-Content-Type-Options", "nosniff")
		next.ServeHTTP(writer, request)
	})
}
