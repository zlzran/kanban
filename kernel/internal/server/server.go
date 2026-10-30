package server

import (
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"yishankanban/kernel/internal/protocol"
	"yishankanban/kernel/internal/workspace"
)

type Config struct {
	Token         string
	KernelVersion string
	Workspace     WorkspaceReader
}

type WorkspaceReader interface {
	Writable() bool
	ListProjects(cursor *workspace.ProjectCursor, limit int, includeArchived bool) (workspace.ProjectPage, error)
	ListKanbanShells(projectID string) ([]workspace.KanbanShell, error)
	ListRootCards(request workspace.CardPageRequest) (workspace.CardPage, error)
	LoadCalendarCards(request workspace.CalendarCardQuery) (workspace.GlobalCardPage, error)
	LoadScheduleCards(request workspace.ScheduleCardQuery) (workspace.GlobalCardPage, error)
	LoadOverdueCards(request workspace.OverdueCardQuery) (workspace.GlobalCardPage, error)
	LoadImportantCards(request workspace.ImportantCardQuery) (workspace.GlobalCardPage, error)
	LoadNowCards(request workspace.NowCardQuery) (workspace.NowCardPage, error)
	LoadTagCards(request workspace.TagCardQuery) (workspace.GlobalCardPage, error)
	CountTagCards(request workspace.TagCardQuery) (int64, error)
	ListTags() ([]workspace.Tag, error)
	LoadProjectStatusCards(request workspace.ProjectStatusCardQuery) (workspace.GlobalCardPage, error)
	SearchWorkspace(request workspace.SearchRequest) (workspace.SearchPage, error)
	ListChildCards(parentID string, cursor *workspace.CardCursor, limit int, query *workspace.CardPageQuery) (workspace.CardPage, error)
	LoadHierarchySummary(cardID string) (workspace.HierarchySummary, error)
	LoadHierarchyStatistics(cardIDs []string, now string) (map[string]workspace.HierarchyStatistics, error)
	LoadKanbanStatistics(kanbanIDs []string) (map[string]workspace.KanbanStatistics, error)
	HasActiveProjectNotes(projectID string) (bool, error)
	LoadWorkspaceSummary() (workspace.WorkspaceSummary, error)
	CountProjectQuotaCards(projectID string) (int64, error)
	LoadDeletionImpact(entityType, id string) (workspace.DeletionImpact, error)
	LoadDataManagementPage(lifecycle string, limit int, locateType, locateID string) (workspace.DataManagementPage, error)
	LoadCardEntities(ids []string) ([]workspace.Card, error)
	LoadCardContext(cardID string) (*workspace.CardLoadContext, error)
	LoadCardExecutionContext(cardID string, includeHierarchy bool) (*workspace.CardExecutionContext, error)
	LoadCardExecutionContexts(ids []string) (map[string]workspace.CardExecutionContext, error)
	LoadSyncConflicts(limit int) (workspace.SyncConflictPage, error)
	LoadSyncStatus() (workspace.SyncStatusSummary, error)
	ResolveSyncConflict(id, resolution string) (*workspace.SyncEntityChange, error)
	SearchReferenceTargets(query string, limit int) ([]workspace.ReferenceTarget, error)
	LoadBacklinks(targetType, targetID string) ([]workspace.EntityBacklink, error)
	LoadCardReferences(cardID string) ([]workspace.CardReference, error)
	ResolveReferenceTarget(targetType, targetID string) (*workspace.ReferenceLocation, error)
	SetCardReference(cardID, targetType, targetID string, add bool) (bool, error)
	LoadAppState(key string) (map[string]any, error)
	PatchAppState(key string, patch map[string]any) (bool, error)
	ListDueRecurrenceRules(at, afterID string, limit int) ([]workspace.DueRecurrenceRule, error)
	LoadTaskStatistics(request workspace.TaskStatisticsRequest) (workspace.TaskStatisticsSummary, error)
	LoadFocusStatistics(request workspace.FocusStatisticsRequest) (workspace.FocusStatisticsSummary, error)
	RecordFocusCredit(commandID string, record workspace.FocusRecord) (workspace.FocusCreditResult, error)
	SaveFocusState(commandID string, focus *workspace.FocusState) (workspace.FocusStateResult, error)
	CompleteFocusSession(commandID string, completion workspace.FocusCompletion) (workspace.FocusCreditResult, error)
	SyncIdentity() (workspace.SyncIdentity, error)
	PendingSyncOperations(limit int) ([]workspace.SyncOperation, error)
	AcknowledgeSyncOperation(operationID string, revision int64) error
	DeferSyncOperation(operationID, message string) error
	SyncCursor() (*string, error)
	StageRemoteSyncBatch(batch workspace.SyncPullBatch) error
	ApplyStagedCoreSync(limit int) (workspace.SyncApplyResult, error)
	RecordSyncRuntimeStatus(message *string) error
	LoadHabitPage(start, end, statisticsRange, statisticsEnd string) (workspace.HabitPage, error)
	CreateHabit(commandID string, input workspace.HabitInput) (workspace.HabitMutationResult, error)
	UpdateHabit(commandID, id string, expectedVersion int64, input workspace.HabitInput) (workspace.HabitMutationResult, error)
	SetHabitLifecycle(commandID, id string, expectedVersion int64, archived bool) (workspace.HabitMutationResult, error)
	RestoreHabit(commandID, id string, expectedVersion int64) (workspace.HabitMutationResult, error)
	PermanentlyDeleteHabit(commandID, id string, expectedVersion int64) (workspace.HabitMutationResult, error)
	SetHabitCheckin(commandID, habitID, date string, value float64, note string) (workspace.HabitCheckinMutationResult, error)
	LoadNoteDocument(noteID string) (workspace.NoteDocument, error)
	SaveNoteDocument(commandID, noteID string, expectedRevision int64, document map[string]any) (workspace.NoteDocumentMutationResult, error)
	CreateTag(commandID string, tag workspace.Tag) (workspace.TagMutationResult, error)
	PatchTag(commandID, id string, expectedVersion int64, patch map[string]any) (workspace.TagMutationResult, error)
	PermanentlyDeleteTag(commandID, id string, expectedVersion int64) (workspace.TagMutationResult, error)
	CreateProject(commandID string, project workspace.Project) (workspace.ProjectMutationResult, error)
	PatchProject(commandID, id string, expectedVersion int64, patch map[string]any) (workspace.ProjectMutationResult, error)
	PermanentlyDeleteProject(commandID, id string, expectedVersion int64) (workspace.ProjectMutationResult, error)
	CreateKanban(commandID string, kanban workspace.KanbanShell) (workspace.KanbanMutationResult, error)
	PatchKanban(commandID, id string, expectedVersion int64, patch map[string]any) (workspace.KanbanMutationResult, error)
	PermanentlyDeleteKanban(commandID, id string, expectedVersion int64) (workspace.KanbanMutationResult, error)
	CreateTaskCards(commandID string, cards []workspace.Card) (workspace.CardBatchMutationResult, error)
	PatchTaskCard(commandID, id string, expectedVersion int64, patch map[string]any) (workspace.CardMutationResult, error)
	ExpandRecurrenceRule(commandID, id string, expectedVersion int64, at string) (workspace.CardBatchMutationResult, error)
	ReorderTaskCards(commandID string, positions []workspace.CardPosition) (workspace.CardPositionMutationResult, error)
	RestoreTaskCard(commandID, id string, expectedVersion int64) (workspace.CardLifecycleMutationResult, error)
	PermanentlyDeleteTaskCard(commandID, id string, expectedVersion int64) (workspace.CardLifecycleMutationResult, error)
	ListEvents(after int64, limit int) ([]workspace.ChangeEvent, error)
	CurrentEventSequence() (int64, error)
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
		page, err := config.Workspace.ListProjects(cursor, limit, request.URL.Query().Get("includeArchived") == "true")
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
		items, err := config.Workspace.ListDueRecurrenceRules(
			request.URL.Query().Get("at"), request.URL.Query().Get("after"), limit,
		)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[[]workspace.DueRecurrenceRule]{OK: true, Data: items})
	})
	mux.HandleFunc("GET /v1/projects/{projectId}/kanbans", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		kanbans, err := config.Workspace.ListKanbanShells(request.PathValue("projectId"))
		if err != nil {
			writeFailure(writer, http.StatusInternalServerError, "internal_error", "kernel.error.readFailed", true)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.KanbanShells]{
			OK: true, Data: workspace.KanbanShells{ProjectID: request.PathValue("projectId"), Kanbans: kanbans},
		})
	})
	mux.HandleFunc("POST /v1/kanbans/{kanbanId}/root-cards/query", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		request.Body = http.MaxBytesReader(writer, request.Body, 64*1024)
		var input struct {
			Cursor    *workspace.CardCursor `json:"cursor"`
			Limit     int                   `json:"limit"`
			Statuses  []string              `json:"statuses"`
			CardTypes []string              `json:"cardTypes"`
			Now       string                `json:"now"`
		}
		decoder := json.NewDecoder(request.Body)
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&input); err != nil {
			writeFailure(writer, http.StatusBadRequest, "invalid_request", "kernel.error.invalidRequest", false)
			return
		}
		page, err := config.Workspace.ListRootCards(workspace.CardPageRequest{
			KanbanID: request.PathValue("kanbanId"), Cursor: input.Cursor, Limit: input.Limit,
			Query: &workspace.CardPageQuery{Statuses: input.Statuses, CardTypes: input.CardTypes, Now: input.Now},
		})
		if err != nil {
			if errors.Is(err, workspace.ErrInvalidCardPage) || errors.Is(err, workspace.ErrInvalidCursor) {
				writeFailure(writer, http.StatusBadRequest, "invalid_request", "kernel.error.invalidRequest", false)
				return
			}
			writeFailure(writer, http.StatusInternalServerError, "internal_error", "kernel.error.readFailed", true)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.CardPage]{OK: true, Data: page})
	})
	mux.HandleFunc("POST /v1/calendar/cards/query", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		request.Body = http.MaxBytesReader(writer, request.Body, 128*1024)
		var input workspace.CalendarCardQuery
		decoder := json.NewDecoder(request.Body)
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&input); err != nil {
			writeFailure(writer, http.StatusBadRequest, "invalid_request", "kernel.error.invalidRequest", false)
			return
		}
		page, err := config.Workspace.LoadCalendarCards(input)
		if err != nil {
			if errors.Is(err, workspace.ErrInvalidGlobalCardQuery) || errors.Is(err, workspace.ErrInvalidCursor) {
				writeFailure(writer, http.StatusBadRequest, "invalid_request", "kernel.error.invalidRequest", false)
				return
			}
			writeFailure(writer, http.StatusInternalServerError, "internal_error", "kernel.error.readFailed", true)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.GlobalCardPage]{OK: true, Data: page})
	})
	mux.HandleFunc("POST /v1/schedule/cards/query", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		var input workspace.ScheduleCardQuery
		if !decodeCommandLimit(writer, request, &input, 128*1024) {
			return
		}
		page, err := config.Workspace.LoadScheduleCards(input)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.GlobalCardPage]{OK: true, Data: page})
	})
	mux.HandleFunc("POST /v1/overdue/cards/query", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		var input workspace.OverdueCardQuery
		if !decodeCommandLimit(writer, request, &input, 128*1024) {
			return
		}
		page, err := config.Workspace.LoadOverdueCards(input)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.GlobalCardPage]{OK: true, Data: page})
	})
	mux.HandleFunc("POST /v1/important/cards/query", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		var input workspace.ImportantCardQuery
		if !decodeCommandLimit(writer, request, &input, 128*1024) {
			return
		}
		page, err := config.Workspace.LoadImportantCards(input)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.GlobalCardPage]{OK: true, Data: page})
	})
	mux.HandleFunc("POST /v1/now/cards/query", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		var input workspace.NowCardQuery
		if !decodeCommandLimit(writer, request, &input, 128*1024) {
			return
		}
		page, err := config.Workspace.LoadNowCards(input)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.NowCardPage]{OK: true, Data: page})
	})
	mux.HandleFunc("POST /v1/tags/cards/query", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		var input workspace.TagCardQuery
		if !decodeCommandLimit(writer, request, &input, 128*1024) {
			return
		}
		page, err := config.Workspace.LoadTagCards(input)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.GlobalCardPage]{OK: true, Data: page})
	})
	mux.HandleFunc("POST /v1/tags/cards/count", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		var input workspace.TagCardQuery
		if !decodeCommandLimit(writer, request, &input, 128*1024) {
			return
		}
		count, err := config.Workspace.CountTagCards(input)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[map[string]int64]{OK: true, Data: map[string]int64{"count": count}})
	})
	mux.HandleFunc("GET /v1/tags", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		tags, err := config.Workspace.ListTags()
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[[]workspace.Tag]{OK: true, Data: tags})
	})
	mux.HandleFunc("POST /v1/projects/status-cards/query", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		var input workspace.ProjectStatusCardQuery
		if !decodeCommandLimit(writer, request, &input, 128*1024) {
			return
		}
		page, err := config.Workspace.LoadProjectStatusCards(input)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.GlobalCardPage]{OK: true, Data: page})
	})
	mux.HandleFunc("POST /v1/search/query", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		var input workspace.SearchRequest
		if !decodeCommandLimit(writer, request, &input, 256*1024) {
			return
		}
		page, err := config.Workspace.SearchWorkspace(input)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.SearchPage]{OK: true, Data: page})
	})
	mux.HandleFunc("POST /v1/cards/{cardId}/children/query", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		var input struct {
			Cursor *workspace.CardCursor    `json:"cursor"`
			Limit  int                      `json:"limit"`
			Query  *workspace.CardPageQuery `json:"query"`
		}
		if !decodeCommandLimit(writer, request, &input, 128*1024) {
			return
		}
		page, err := config.Workspace.ListChildCards(request.PathValue("cardId"), input.Cursor, input.Limit, input.Query)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.CardPage]{OK: true, Data: page})
	})
	mux.HandleFunc("GET /v1/cards/{cardId}/hierarchy-summary", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		value, err := config.Workspace.LoadHierarchySummary(request.PathValue("cardId"))
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.HierarchySummary]{OK: true, Data: value})
	})
	mux.HandleFunc("POST /v1/cards/hierarchy-statistics/query", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		var input struct {
			CardIDs []string `json:"cardIds"`
			Now     string   `json:"now"`
		}
		if !decodeCommandLimit(writer, request, &input, 64*1024) {
			return
		}
		value, err := config.Workspace.LoadHierarchyStatistics(input.CardIDs, input.Now)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[map[string]workspace.HierarchyStatistics]{OK: true, Data: value})
	})
	mux.HandleFunc("POST /v1/kanbans/statistics/query", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		var input struct {
			KanbanIDs []string `json:"boardIds"`
		}
		if !decodeCommandLimit(writer, request, &input, 64*1024) {
			return
		}
		value, err := config.Workspace.LoadKanbanStatistics(input.KanbanIDs)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[map[string]workspace.KanbanStatistics]{OK: true, Data: value})
	})
	mux.HandleFunc("GET /v1/projects/{projectId}/has-active-notes", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		value, err := config.Workspace.HasActiveProjectNotes(request.PathValue("projectId"))
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[map[string]bool]{OK: true, Data: map[string]bool{"exists": value}})
	})
	mux.HandleFunc("GET /v1/workspace/summary", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		value, err := config.Workspace.LoadWorkspaceSummary()
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.WorkspaceSummary]{OK: true, Data: value})
	})
	mux.HandleFunc("GET /v1/projects/{projectId}/quota-card-count", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		count, err := config.Workspace.CountProjectQuotaCards(request.PathValue("projectId"))
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[map[string]int64]{OK: true, Data: map[string]int64{"count": count}})
	})
	mux.HandleFunc("POST /v1/data-management/deletion-impact/query", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		var input struct {
			Type string `json:"type"`
			ID   string `json:"id"`
		}
		if !decodeCommandLimit(writer, request, &input, 32*1024) {
			return
		}
		value, err := config.Workspace.LoadDeletionImpact(input.Type, input.ID)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.DeletionImpact]{OK: true, Data: value})
	})
	mux.HandleFunc("POST /v1/data-management/query", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		var input struct {
			Lifecycle  string `json:"lifecycle"`
			Limit      int    `json:"limit"`
			LocateType string `json:"locateType"`
			LocateID   string `json:"locateId"`
		}
		if !decodeCommandLimit(writer, request, &input, 32*1024) {
			return
		}
		value, err := config.Workspace.LoadDataManagementPage(input.Lifecycle, input.Limit, input.LocateType, input.LocateID)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.DataManagementPage]{OK: true, Data: value})
	})
	mux.HandleFunc("POST /v1/cards/entities/query", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		var input struct {
			IDs []string `json:"cardIds"`
		}
		if !decodeCommandLimit(writer, request, &input, 128*1024) {
			return
		}
		value, err := config.Workspace.LoadCardEntities(input.IDs)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[[]workspace.Card]{OK: true, Data: value})
	})
	mux.HandleFunc("GET /v1/cards/{cardId}/context", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		value, err := config.Workspace.LoadCardContext(request.PathValue("cardId"))
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[*workspace.CardLoadContext]{OK: true, Data: value})
	})
	mux.HandleFunc("GET /v1/cards/{cardId}/execution-context", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		value, err := config.Workspace.LoadCardExecutionContext(request.PathValue("cardId"), true)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[*workspace.CardExecutionContext]{OK: true, Data: value})
	})
	mux.HandleFunc("POST /v1/cards/execution-contexts/query", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		var input struct {
			IDs []string `json:"cardIds"`
		}
		if !decodeCommandLimit(writer, request, &input, 64*1024) {
			return
		}
		value, err := config.Workspace.LoadCardExecutionContexts(input.IDs)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[map[string]workspace.CardExecutionContext]{OK: true, Data: value})
	})
	mux.HandleFunc("GET /v1/sync/conflicts", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		limit, _ := strconv.Atoi(request.URL.Query().Get("limit"))
		value, err := config.Workspace.LoadSyncConflicts(limit)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.SyncConflictPage]{OK: true, Data: value})
	})
	mux.HandleFunc("GET /v1/sync/status", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		value, err := config.Workspace.LoadSyncStatus()
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.SyncStatusSummary]{OK: true, Data: value})
	})
	mux.HandleFunc("POST /v1/sync/conflicts/{conflictId}/resolve", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		var input struct {
			Resolution string `json:"resolution"`
		}
		if !decodeCommandLimit(writer, request, &input, 8*1024) {
			return
		}
		value, err := config.Workspace.ResolveSyncConflict(request.PathValue("conflictId"), input.Resolution)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[*workspace.SyncEntityChange]{OK: true, Data: value})
	})
	mux.HandleFunc("POST /v1/references/targets/query", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		var input struct {
			Query string `json:"query"`
			Limit int    `json:"limit"`
		}
		if !decodeCommandLimit(writer, request, &input, 64*1024) {
			return
		}
		value, err := config.Workspace.SearchReferenceTargets(input.Query, input.Limit)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[[]workspace.ReferenceTarget]{OK: true, Data: value})
	})
	mux.HandleFunc("POST /v1/references/backlinks/query", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		var input struct {
			TargetType string `json:"targetType"`
			TargetID   string `json:"targetId"`
		}
		if !decodeCommandLimit(writer, request, &input, 32*1024) {
			return
		}
		value, err := config.Workspace.LoadBacklinks(input.TargetType, input.TargetID)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[[]workspace.EntityBacklink]{OK: true, Data: value})
	})
	mux.HandleFunc("GET /v1/cards/{cardId}/references", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		value, err := config.Workspace.LoadCardReferences(request.PathValue("cardId"))
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[[]workspace.CardReference]{OK: true, Data: value})
	})
	mux.HandleFunc("POST /v1/references/resolve", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		var input struct {
			TargetType string `json:"targetType"`
			TargetID   string `json:"targetId"`
		}
		if !decodeCommandLimit(writer, request, &input, 32*1024) {
			return
		}
		value, err := config.Workspace.ResolveReferenceTarget(input.TargetType, input.TargetID)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[*workspace.ReferenceLocation]{OK: true, Data: value})
	})
	mux.HandleFunc("POST /v1/cards/{cardId}/references", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			TargetType string `json:"targetType"`
			TargetID   string `json:"targetId"`
			Add        bool   `json:"add"`
		}
		if !decodeCommandLimit(writer, request, &input, 32*1024) {
			return
		}
		value, err := config.Workspace.SetCardReference(request.PathValue("cardId"), input.TargetType, input.TargetID, input.Add)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[map[string]bool]{OK: true, Data: map[string]bool{"applied": value}})
	})
	mux.HandleFunc("GET /v1/app-state/{key}", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		value, err := config.Workspace.LoadAppState(request.PathValue("key"))
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[map[string]any]{OK: true, Data: value})
	})
	mux.HandleFunc("PATCH /v1/app-state/{key}", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			Patch map[string]any `json:"patch"`
		}
		if !decodeCommandLimit(writer, request, &input, 256*1024) {
			return
		}
		value, err := config.Workspace.PatchAppState(request.PathValue("key"), input.Patch)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[map[string]bool]{OK: true, Data: map[string]bool{"applied": value}})
	})
	mux.HandleFunc("POST /v1/statistics/tasks/query", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		request.Body = http.MaxBytesReader(writer, request.Body, 64*1024)
		var input workspace.TaskStatisticsRequest
		decoder := json.NewDecoder(request.Body)
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&input); err != nil {
			writeFailure(writer, http.StatusBadRequest, "invalid_request", "kernel.error.invalidRequest", false)
			return
		}
		result, err := config.Workspace.LoadTaskStatistics(input)
		if err != nil {
			if errors.Is(err, workspace.ErrInvalidTaskCard) {
				writeFailure(writer, http.StatusBadRequest, "invalid_request", "kernel.error.invalidRequest", false)
				return
			}
			writeFailure(writer, http.StatusInternalServerError, "internal_error", "kernel.error.readFailed", true)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.TaskStatisticsSummary]{OK: true, Data: result})
	})
	mux.HandleFunc("POST /v1/statistics/focus/query", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		request.Body = http.MaxBytesReader(writer, request.Body, 64*1024)
		var input workspace.FocusStatisticsRequest
		decoder := json.NewDecoder(request.Body)
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&input); err != nil {
			writeFailure(writer, http.StatusBadRequest, "invalid_request", "kernel.error.invalidRequest", false)
			return
		}
		result, err := config.Workspace.LoadFocusStatistics(input)
		if err != nil {
			if errors.Is(err, workspace.ErrInvalidTaskCard) {
				writeFailure(writer, http.StatusBadRequest, "invalid_request", "kernel.error.invalidRequest", false)
				return
			}
			writeFailure(writer, http.StatusInternalServerError, "internal_error", "kernel.error.readFailed", true)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.FocusStatisticsSummary]{OK: true, Data: result})
	})
	mux.HandleFunc("POST /v1/focus-records", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			CommandID string                `json:"commandId"`
			Payload   workspace.FocusRecord `json:"payload"`
		}
		if !decodeCommand(writer, request, &input) {
			return
		}
		result, err := config.Workspace.RecordFocusCredit(input.CommandID, input.Payload)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.FocusCreditResult]{OK: true, Data: result})
	})
	mux.HandleFunc("POST /v1/focus-state", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			CommandID string                `json:"commandId"`
			Payload   *workspace.FocusState `json:"payload"`
		}
		if !decodeCommand(writer, request, &input) {
			return
		}
		result, err := config.Workspace.SaveFocusState(input.CommandID, input.Payload)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.FocusStateResult]{OK: true, Data: result})
	})
	mux.HandleFunc("POST /v1/focus-sessions/complete", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			CommandID string                    `json:"commandId"`
			Payload   workspace.FocusCompletion `json:"payload"`
		}
		if !decodeCommand(writer, request, &input) {
			return
		}
		result, err := config.Workspace.CompleteFocusSession(input.CommandID, input.Payload)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.FocusCreditResult]{OK: true, Data: result})
	})
	mux.HandleFunc("GET /v1/sync/identity", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		result, err := config.Workspace.SyncIdentity()
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.SyncIdentity]{OK: true, Data: result})
	})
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
		result, err := config.Workspace.PendingSyncOperations(limit)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[[]workspace.SyncOperation]{OK: true, Data: result})
	})
	mux.HandleFunc("POST /v1/sync/outbox/{operationId}/ack", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			Revision int64 `json:"revision"`
		}
		if !decodeCommand(writer, request, &input) {
			return
		}
		if err := config.Workspace.AcknowledgeSyncOperation(request.PathValue("operationId"), input.Revision); err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[map[string]bool]{OK: true, Data: map[string]bool{"applied": true}})
	})
	mux.HandleFunc("POST /v1/sync/outbox/{operationId}/defer", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			Message string `json:"message"`
		}
		if !decodeCommand(writer, request, &input) {
			return
		}
		if err := config.Workspace.DeferSyncOperation(request.PathValue("operationId"), input.Message); err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[map[string]bool]{OK: true, Data: map[string]bool{"applied": true}})
	})
	mux.HandleFunc("GET /v1/sync/cursor", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		result, err := config.Workspace.SyncCursor()
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[map[string]*string]{OK: true, Data: map[string]*string{"cursor": result}})
	})
	mux.HandleFunc("POST /v1/sync/inbox/stage", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input workspace.SyncPullBatch
		if !decodeCommandLimit(writer, request, &input, 8*1024*1024) {
			return
		}
		if err := config.Workspace.StageRemoteSyncBatch(input); err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[map[string]bool]{OK: true, Data: map[string]bool{"applied": true}})
	})
	mux.HandleFunc("POST /v1/sync/inbox/apply-core", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			Limit int `json:"limit"`
		}
		if !decodeCommand(writer, request, &input) {
			return
		}
		result, err := config.Workspace.ApplyStagedCoreSync(input.Limit)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.SyncApplyResult]{OK: true, Data: result})
	})
	mux.HandleFunc("POST /v1/sync/runtime-status", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			Message *string `json:"message"`
		}
		if !decodeCommand(writer, request, &input) {
			return
		}
		if err := config.Workspace.RecordSyncRuntimeStatus(input.Message); err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[map[string]bool]{OK: true, Data: map[string]bool{"applied": true}})
	})
	mux.HandleFunc("GET /v1/habits", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		result, err := config.Workspace.LoadHabitPage(request.URL.Query().Get("start"), request.URL.Query().Get("end"), request.URL.Query().Get("statisticsRange"), request.URL.Query().Get("statisticsEnd"))
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.HabitPage]{OK: true, Data: result})
	})
	mux.HandleFunc("POST /v1/habits", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			CommandID string               `json:"commandId"`
			Payload   workspace.HabitInput `json:"payload"`
		}
		if !decodeCommand(writer, request, &input) {
			return
		}
		result, err := config.Workspace.CreateHabit(input.CommandID, input.Payload)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.HabitMutationResult]{OK: true, Data: result})
	})
	mux.HandleFunc("PUT /v1/habits/{habitId}", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			CommandID             string               `json:"commandId"`
			ExpectedRecordVersion int64                `json:"expectedRecordVersion"`
			Payload               workspace.HabitInput `json:"payload"`
		}
		if !decodeCommand(writer, request, &input) {
			return
		}
		result, err := config.Workspace.UpdateHabit(input.CommandID, request.PathValue("habitId"), input.ExpectedRecordVersion, input.Payload)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.HabitMutationResult]{OK: true, Data: result})
	})
	mux.HandleFunc("POST /v1/habits/{habitId}/lifecycle", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			CommandID             string `json:"commandId"`
			ExpectedRecordVersion int64  `json:"expectedRecordVersion"`
			Archived              bool   `json:"archived"`
		}
		if !decodeCommand(writer, request, &input) {
			return
		}
		result, err := config.Workspace.SetHabitLifecycle(input.CommandID, request.PathValue("habitId"), input.ExpectedRecordVersion, input.Archived)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.HabitMutationResult]{OK: true, Data: result})
	})
	habitDataHandler := func(restore bool) http.HandlerFunc {
		return func(writer http.ResponseWriter, request *http.Request) {
			if config.Workspace == nil || !config.Workspace.Writable() {
				writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
				return
			}
			var input struct {
				CommandID             string `json:"commandId"`
				ExpectedRecordVersion int64  `json:"expectedRecordVersion"`
			}
			if !decodeCommand(writer, request, &input) {
				return
			}
			var result workspace.HabitMutationResult
			var err error
			if restore {
				result, err = config.Workspace.RestoreHabit(input.CommandID, request.PathValue("habitId"), input.ExpectedRecordVersion)
			} else {
				result, err = config.Workspace.PermanentlyDeleteHabit(input.CommandID, request.PathValue("habitId"), input.ExpectedRecordVersion)
			}
			if err != nil {
				writeWorkspaceError(writer, err)
				return
			}
			writeJSON(writer, http.StatusOK, protocol.Success[workspace.HabitMutationResult]{OK: true, Data: result})
		}
	}
	mux.HandleFunc("POST /v1/habits/{habitId}/restore", habitDataHandler(true))
	mux.HandleFunc("DELETE /v1/habits/{habitId}", habitDataHandler(false))
	mux.HandleFunc("PUT /v1/habits/{habitId}/checkins/{date}", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			CommandID string  `json:"commandId"`
			Value     float64 `json:"value"`
			Note      string  `json:"note"`
		}
		if !decodeCommand(writer, request, &input) {
			return
		}
		result, err := config.Workspace.SetHabitCheckin(input.CommandID, request.PathValue("habitId"), request.PathValue("date"), input.Value, input.Note)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.HabitCheckinMutationResult]{OK: true, Data: result})
	})
	mux.HandleFunc("GET /v1/notes/{noteId}/document", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil {
			writeFailure(writer, http.StatusConflict, "workspace_not_open", "kernel.error.workspaceNotOpen", false)
			return
		}
		result, err := config.Workspace.LoadNoteDocument(request.PathValue("noteId"))
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.NoteDocument]{OK: true, Data: result})
	})
	mux.HandleFunc("PUT /v1/notes/{noteId}/document", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			CommandID        string         `json:"commandId"`
			ExpectedRevision int64          `json:"expectedRevision"`
			Document         map[string]any `json:"document"`
		}
		if !decodeCommandLimit(writer, request, &input, 8*1024*1024) {
			return
		}
		result, err := config.Workspace.SaveNoteDocument(input.CommandID, request.PathValue("noteId"), input.ExpectedRevision, input.Document)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.NoteDocumentMutationResult]{OK: true, Data: result})
	})
	mux.HandleFunc("POST /v1/tags", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			CommandID string        `json:"commandId"`
			Payload   workspace.Tag `json:"payload"`
		}
		if !decodeCommand(writer, request, &input) {
			return
		}
		result, err := config.Workspace.CreateTag(input.CommandID, input.Payload)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.TagMutationResult]{OK: true, Data: result})
	})
	mux.HandleFunc("POST /v1/projects", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			CommandID string            `json:"commandId"`
			Payload   workspace.Project `json:"payload"`
		}
		if !decodeCommand(writer, request, &input) {
			return
		}
		result, err := config.Workspace.CreateProject(input.CommandID, input.Payload)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.ProjectMutationResult]{OK: true, Data: result})
	})
	mux.HandleFunc("PATCH /v1/projects/{projectId}", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			CommandID             string         `json:"commandId"`
			ExpectedRecordVersion int64          `json:"expectedRecordVersion"`
			Payload               map[string]any `json:"payload"`
		}
		if !decodeCommand(writer, request, &input) {
			return
		}
		result, err := config.Workspace.PatchProject(input.CommandID, request.PathValue("projectId"), input.ExpectedRecordVersion, input.Payload)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.ProjectMutationResult]{OK: true, Data: result})
	})
	mux.HandleFunc("DELETE /v1/projects/{projectId}", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			CommandID             string `json:"commandId"`
			ExpectedRecordVersion int64  `json:"expectedRecordVersion"`
		}
		if !decodeCommand(writer, request, &input) {
			return
		}
		result, err := config.Workspace.PermanentlyDeleteProject(input.CommandID, request.PathValue("projectId"), input.ExpectedRecordVersion)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.ProjectMutationResult]{OK: true, Data: result})
	})
	mux.HandleFunc("POST /v1/kanbans", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			CommandID string                `json:"commandId"`
			Payload   workspace.KanbanShell `json:"payload"`
		}
		if !decodeCommand(writer, request, &input) {
			return
		}
		result, err := config.Workspace.CreateKanban(input.CommandID, input.Payload)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.KanbanMutationResult]{OK: true, Data: result})
	})
	mux.HandleFunc("PATCH /v1/kanbans/{kanbanId}", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			CommandID             string         `json:"commandId"`
			ExpectedRecordVersion int64          `json:"expectedRecordVersion"`
			Payload               map[string]any `json:"payload"`
		}
		if !decodeCommand(writer, request, &input) {
			return
		}
		result, err := config.Workspace.PatchKanban(input.CommandID, request.PathValue("kanbanId"), input.ExpectedRecordVersion, input.Payload)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.KanbanMutationResult]{OK: true, Data: result})
	})
	mux.HandleFunc("DELETE /v1/kanbans/{kanbanId}", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			CommandID             string `json:"commandId"`
			ExpectedRecordVersion int64  `json:"expectedRecordVersion"`
		}
		if !decodeCommand(writer, request, &input) {
			return
		}
		result, err := config.Workspace.PermanentlyDeleteKanban(input.CommandID, request.PathValue("kanbanId"), input.ExpectedRecordVersion)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.KanbanMutationResult]{OK: true, Data: result})
	})
	mux.HandleFunc("POST /v1/cards/batch", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			CommandID string           `json:"commandId"`
			Payload   []workspace.Card `json:"payload"`
		}
		if !decodeCommandLimit(writer, request, &input, 4*1024*1024) {
			return
		}
		result, err := config.Workspace.CreateTaskCards(input.CommandID, input.Payload)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.CardBatchMutationResult]{OK: true, Data: result})
	})
	mux.HandleFunc("PATCH /v1/cards/{cardId}", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			CommandID             string         `json:"commandId"`
			ExpectedRecordVersion int64          `json:"expectedRecordVersion"`
			Payload               map[string]any `json:"payload"`
		}
		if !decodeCommand(writer, request, &input) {
			return
		}
		result, err := config.Workspace.PatchTaskCard(input.CommandID, request.PathValue("cardId"), input.ExpectedRecordVersion, input.Payload)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.CardMutationResult]{OK: true, Data: result})
	})
	mux.HandleFunc("POST /v1/cards/{cardId}/expand-recurrence", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			CommandID             string `json:"commandId"`
			ExpectedRecordVersion int64  `json:"expectedRecordVersion"`
			At                    string `json:"at"`
		}
		if !decodeCommand(writer, request, &input) {
			return
		}
		result, err := config.Workspace.ExpandRecurrenceRule(input.CommandID, request.PathValue("cardId"), input.ExpectedRecordVersion, input.At)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.CardBatchMutationResult]{OK: true, Data: result})
	})
	mux.HandleFunc("POST /v1/cards/reorder", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			CommandID string                   `json:"commandId"`
			Payload   []workspace.CardPosition `json:"payload"`
		}
		if !decodeCommandLimit(writer, request, &input, 16*1024*1024) {
			return
		}
		result, err := config.Workspace.ReorderTaskCards(input.CommandID, input.Payload)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.CardPositionMutationResult]{OK: true, Data: result})
	})
	mux.HandleFunc("POST /v1/cards/{cardId}/restore", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			CommandID             string `json:"commandId"`
			ExpectedRecordVersion int64  `json:"expectedRecordVersion"`
		}
		if !decodeCommand(writer, request, &input) {
			return
		}
		result, err := config.Workspace.RestoreTaskCard(input.CommandID, request.PathValue("cardId"), input.ExpectedRecordVersion)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.CardLifecycleMutationResult]{OK: true, Data: result})
	})
	mux.HandleFunc("DELETE /v1/cards/{cardId}", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			CommandID             string `json:"commandId"`
			ExpectedRecordVersion int64  `json:"expectedRecordVersion"`
		}
		if !decodeCommand(writer, request, &input) {
			return
		}
		result, err := config.Workspace.PermanentlyDeleteTaskCard(input.CommandID, request.PathValue("cardId"), input.ExpectedRecordVersion)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.CardLifecycleMutationResult]{OK: true, Data: result})
	})
	mux.HandleFunc("PATCH /v1/tags/{tagId}", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			CommandID             string         `json:"commandId"`
			ExpectedRecordVersion int64          `json:"expectedRecordVersion"`
			Payload               map[string]any `json:"payload"`
		}
		if !decodeCommand(writer, request, &input) {
			return
		}
		result, err := config.Workspace.PatchTag(input.CommandID, request.PathValue("tagId"), input.ExpectedRecordVersion, input.Payload)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.TagMutationResult]{OK: true, Data: result})
	})
	mux.HandleFunc("DELETE /v1/tags/{tagId}", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		var input struct {
			CommandID             string `json:"commandId"`
			ExpectedRecordVersion int64  `json:"expectedRecordVersion"`
		}
		if !decodeCommand(writer, request, &input) {
			return
		}
		result, err := config.Workspace.PermanentlyDeleteTag(input.CommandID, request.PathValue("tagId"), input.ExpectedRecordVersion)
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[workspace.TagMutationResult]{OK: true, Data: result})
	})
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
			events, err = config.Workspace.ListEvents(after, limit)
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
	mux.HandleFunc("GET /v1/events/cursor", func(writer http.ResponseWriter, request *http.Request) {
		if config.Workspace == nil || !config.Workspace.Writable() {
			writeFailure(writer, http.StatusForbidden, "validation_failed", "kernel.error.readOnly", false)
			return
		}
		sequence, err := config.Workspace.CurrentEventSequence()
		if err != nil {
			writeWorkspaceError(writer, err)
			return
		}
		writeJSON(writer, http.StatusOK, protocol.Success[map[string]int64]{OK: true, Data: map[string]int64{"sequence": sequence}})
	})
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
	case errors.Is(err, workspace.ErrConflict):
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
