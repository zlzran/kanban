// Package mobilebridge exposes a gomobile-compatible JSON boundary for the
// native iOS client. The JSON payloads use the same versioned wire contract as
// the macOS HTTP transport; only transport and lifecycle are platform-specific.
package mobilebridge

import (
	"encoding/json"
	"errors"
	"io"
	"strings"
	"sync"

	"yishankanban/kernel/internal/protocol"
	"yishankanban/kernel/internal/workspace"
)

const Version = protocol.Version

type Service struct {
	mu         sync.Mutex
	repository *workspace.Repository
}

type projectListRequest struct {
	Cursor          *workspace.ProjectCursor `json:"cursor"`
	Limit           int                      `json:"limit"`
	IncludeArchived bool                     `json:"includeArchived,omitempty"`
}

type kanbanListRequest struct {
	ProjectID string `json:"projectId"`
}

type cardPageRequest struct {
	KanbanID  string                `json:"kanbanId"`
	Cursor    *workspace.CardCursor `json:"cursor"`
	Limit     int                   `json:"limit"`
	Statuses  []string              `json:"statuses"`
	CardTypes []string              `json:"cardTypes"`
	Now       string                `json:"now"`
}

type inboxCardPageRequest struct {
	Cursor    *workspace.CardCursor `json:"cursor"`
	Limit     int                   `json:"limit"`
	Statuses  []string              `json:"statuses"`
	CardTypes []string              `json:"cardTypes"`
	Now       string                `json:"now"`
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
	} else {
		repository, err = workspace.OpenReadOnly(path)
	}
	if err != nil {
		return failure("workspace_unavailable", "kernel.error.workspaceUnavailable", true)
	}
	if service.repository != nil {
		_ = service.repository.Close()
	}
	service.repository = repository
	return success(map[string]any{"protocolVersion": Version, "workspaceOpen": true, "writable": writable})
}

func (service *Service) Close() string {
	service.mu.Lock()
	defer service.mu.Unlock()
	if service.repository != nil {
		_ = service.repository.Close()
		service.repository = nil
	}
	return success(map[string]any{"workspaceOpen": false})
}

// Call executes one versioned operation. String input/output keeps the mobile
// ABI stable while generated Swift Codable models retain type safety above it.
func (service *Service) Call(operation, requestJSON string) string {
	service.mu.Lock()
	defer service.mu.Unlock()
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
	var result any
	var err error
	switch operation {
	case "projects.list":
		var request projectListRequest
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.ListProjects(request.Cursor, request.Limit, request.IncludeArchived)
	case "kanbans.list":
		var request kanbanListRequest
		if !decode(requestJSON, &request) || request.ProjectID == "" {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		var kanbans []workspace.KanbanShell
		kanbans, err = service.repository.ListKanbanShells(request.ProjectID)
		result = workspace.KanbanShells{ProjectID: request.ProjectID, Kanbans: kanbans}
	case "cards.root.list":
		var request cardPageRequest
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.ListRootCards(workspace.CardPageRequest{
			KanbanID: request.KanbanID, Cursor: request.Cursor, Limit: request.Limit,
			Query: &workspace.CardPageQuery{Statuses: request.Statuses, CardTypes: request.CardTypes, Now: request.Now},
		})
	case "inbox.cards.list":
		var request inboxCardPageRequest
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.ListRootCards(workspace.CardPageRequest{
			KanbanID: "__yishankanban_inbox__", Cursor: request.Cursor, Limit: request.Limit,
			Query: &workspace.CardPageQuery{Statuses: request.Statuses, CardTypes: request.CardTypes, Now: request.Now},
		})
	case "calendar.cards.list":
		var request workspace.CalendarCardQuery
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.LoadCalendarCards(request)
	case "schedule.cards.list":
		var request workspace.ScheduleCardQuery
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.LoadScheduleCards(request)
	case "overdue.cards.list":
		var request workspace.OverdueCardQuery
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.LoadOverdueCards(request)
	case "important.cards.list":
		var request workspace.ImportantCardQuery
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.LoadImportantCards(request)
	case "now.cards.list":
		var request workspace.NowCardQuery
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.LoadNowCards(request)
	case "tags.cards.list":
		var request workspace.TagCardQuery
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.LoadTagCards(request)
	case "tags.cards.count":
		var request workspace.TagCardQuery
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		var count int64
		count, err = service.repository.CountTagCards(request)
		result = map[string]int64{"count": count}
	case "project-status.cards.list":
		var request workspace.ProjectStatusCardQuery
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.LoadProjectStatusCards(request)
	case "search.query":
		var request workspace.SearchRequest
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.SearchWorkspace(request)
	case "cards.children.list":
		var request struct {
			CardID string                   `json:"cardId"`
			Cursor *workspace.CardCursor    `json:"cursor"`
			Limit  int                      `json:"limit"`
			Query  *workspace.CardPageQuery `json:"query"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.ListChildCards(request.CardID, request.Cursor, request.Limit, request.Query)
	case "cards.hierarchy.summary":
		var request struct {
			CardID string `json:"cardId"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.LoadHierarchySummary(request.CardID)
	case "cards.hierarchy.statistics":
		var request struct {
			CardIDs []string `json:"cardIds"`
			Now     string   `json:"now"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.LoadHierarchyStatistics(request.CardIDs, request.Now)
	case "kanbans.statistics":
		var request struct {
			KanbanIDs []string `json:"boardIds"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.LoadKanbanStatistics(request.KanbanIDs)
	case "projects.has-active-notes":
		var request struct {
			ProjectID string `json:"projectId"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		var exists bool
		exists, err = service.repository.HasActiveProjectNotes(request.ProjectID)
		result = map[string]bool{"exists": exists}
	case "workspace.summary":
		result, err = service.repository.LoadWorkspaceSummary()
	case "projects.quota-card-count":
		var request struct {
			ProjectID string `json:"projectId"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		var count int64
		count, err = service.repository.CountProjectQuotaCards(request.ProjectID)
		result = map[string]int64{"count": count}
	case "data-management.deletion-impact":
		var request struct {
			Type string `json:"type"`
			ID   string `json:"id"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.LoadDeletionImpact(request.Type, request.ID)
	case "data-management.list":
		var request struct {
			Lifecycle  string `json:"lifecycle"`
			Limit      int    `json:"limit"`
			LocateType string `json:"locateType"`
			LocateID   string `json:"locateId"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.LoadDataManagementPage(request.Lifecycle, request.Limit, request.LocateType, request.LocateID)
	case "cards.entities.list":
		var request struct {
			IDs []string `json:"cardIds"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.LoadCardEntities(request.IDs)
	case "cards.context.get":
		var request struct {
			ID string `json:"cardId"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.LoadCardContext(request.ID)
	case "cards.execution-context.get":
		var request struct {
			ID string `json:"cardId"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.LoadCardExecutionContext(request.ID, true)
	case "cards.execution-contexts.list":
		var request struct {
			IDs []string `json:"cardIds"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.LoadCardExecutionContexts(request.IDs)
	case "sync.conflicts.list":
		var request struct {
			Limit int `json:"limit"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.LoadSyncConflicts(request.Limit)
	case "sync.status":
		result, err = service.repository.LoadSyncStatus()
	case "sync.conflicts.resolve":
		var request struct {
			ID         string `json:"id"`
			Resolution string `json:"resolution"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.ResolveSyncConflict(request.ID, request.Resolution)
	case "references.targets.search":
		var request struct {
			Query string `json:"query"`
			Limit int    `json:"limit"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.SearchReferenceTargets(request.Query, request.Limit)
	case "references.backlinks.list":
		var request struct {
			TargetType string `json:"targetType"`
			TargetID   string `json:"targetId"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.LoadBacklinks(request.TargetType, request.TargetID)
	case "references.card.list":
		var request struct {
			CardID string `json:"cardId"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.LoadCardReferences(request.CardID)
	case "references.resolve":
		var request struct {
			TargetType string `json:"targetType"`
			TargetID   string `json:"targetId"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.ResolveReferenceTarget(request.TargetType, request.TargetID)
	case "references.card.set":
		var request struct {
			CardID     string `json:"cardId"`
			TargetType string `json:"targetType"`
			TargetID   string `json:"targetId"`
			Add        bool   `json:"add"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		var applied bool
		applied, err = service.repository.SetCardReference(request.CardID, request.TargetType, request.TargetID, request.Add)
		result = map[string]bool{"applied": applied}
	case "app-state.get":
		var request struct {
			Key string `json:"key"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.LoadAppState(request.Key)
	case "app-state.patch":
		var request struct {
			Key   string         `json:"key"`
			Patch map[string]any `json:"patch"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		var applied bool
		applied, err = service.repository.PatchAppState(request.Key, request.Patch)
		result = map[string]bool{"applied": applied}
	case "events.list":
		var request struct {
			After int64 `json:"after"`
			Limit int   `json:"limit"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.ListEvents(request.After, request.Limit)
	case "events.cursor":
		var sequence int64
		sequence, err = service.repository.CurrentEventSequence()
		result = map[string]int64{"sequence": sequence}
	case "focus.state.get":
		result, err = service.repository.LoadFocusState()
	case "focus.state.save":
		var request struct {
			CommandID string                `json:"commandId"`
			Payload   *workspace.FocusState `json:"payload"`
		}
		if !decode(requestJSON, &request) || request.CommandID == "" {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.SaveFocusState(request.CommandID, request.Payload)
	case "focus.complete":
		var request struct {
			CommandID string                    `json:"commandId"`
			Payload   workspace.FocusCompletion `json:"payload"`
		}
		if !decode(requestJSON, &request) || request.CommandID == "" {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.CompleteFocusSession(request.CommandID, request.Payload)
	case "reminders.card.get":
		var request struct {
			CardID string `json:"cardId"`
		}
		if !decode(requestJSON, &request) || request.CardID == "" {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.LoadCardReminderSettings(request.CardID)
	case "reminders.card.save":
		var request struct {
			CardID  string                   `json:"cardId"`
			Payload []workspace.ReminderSpec `json:"payload"`
		}
		if !decode(requestJSON, &request) || request.CardID == "" {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.SaveCardReminderSettings(request.CardID, request.Payload)
	case "reminders.pending.list":
		var request struct {
			Limit int `json:"limit"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.LoadPendingReminders(request.Limit)
	case "reminders.activity.record":
		var request workspace.ReminderActivityInput
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.RecordReminderActivity(request)
	case "reminders.activity.list":
		var request struct {
			Limit int `json:"limit"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.LoadReminderActivity(request.Limit)
	case "reminders.activity.read":
		if !decode(requestJSON, &struct{}{}) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		err = service.repository.MarkReminderActivityRead()
		result = map[string]bool{"applied": err == nil}
	case "reminders.activity.clear":
		if !decode(requestJSON, &struct{}{}) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		err = service.repository.ClearReminderActivity()
		result = map[string]bool{"applied": err == nil}
	case "cards.create":
		var request struct {
			CommandID string           `json:"commandId"`
			Payload   []workspace.Card `json:"payload"`
		}
		if !decode(requestJSON, &request) || request.CommandID == "" {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.CreateTaskCards(request.CommandID, request.Payload)
	case "projects.create":
		var request struct {
			CommandID string            `json:"commandId"`
			Payload   workspace.Project `json:"payload"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.CreateProject(request.CommandID, request.Payload)
	case "projects.patch":
		var request struct {
			CommandID             string         `json:"commandId"`
			ProjectID             string         `json:"projectId"`
			ExpectedRecordVersion int64          `json:"expectedRecordVersion"`
			Payload               map[string]any `json:"payload"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.PatchProject(request.CommandID, request.ProjectID, request.ExpectedRecordVersion, request.Payload)
	case "projects.delete":
		var request struct {
			CommandID             string `json:"commandId"`
			ProjectID             string `json:"projectId"`
			ExpectedRecordVersion int64  `json:"expectedRecordVersion"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.PermanentlyDeleteProject(request.CommandID, request.ProjectID, request.ExpectedRecordVersion)
	case "kanbans.create":
		var request struct {
			CommandID string                `json:"commandId"`
			Payload   workspace.KanbanShell `json:"payload"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.CreateKanban(request.CommandID, request.Payload)
	case "kanbans.patch":
		var request struct {
			CommandID             string         `json:"commandId"`
			KanbanID              string         `json:"kanbanId"`
			ExpectedRecordVersion int64          `json:"expectedRecordVersion"`
			Payload               map[string]any `json:"payload"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.PatchKanban(request.CommandID, request.KanbanID, request.ExpectedRecordVersion, request.Payload)
	case "kanbans.delete":
		var request struct {
			CommandID             string `json:"commandId"`
			KanbanID              string `json:"kanbanId"`
			ExpectedRecordVersion int64  `json:"expectedRecordVersion"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.PermanentlyDeleteKanban(request.CommandID, request.KanbanID, request.ExpectedRecordVersion)
	case "cards.patch":
		var request struct {
			CommandID             string         `json:"commandId"`
			CardID                string         `json:"cardId"`
			ExpectedRecordVersion int64          `json:"expectedRecordVersion"`
			Payload               map[string]any `json:"payload"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.PatchTaskCard(request.CommandID, request.CardID, request.ExpectedRecordVersion, request.Payload)
	case "cards.delete":
		var request struct {
			CommandID             string `json:"commandId"`
			CardID                string `json:"cardId"`
			ExpectedRecordVersion int64  `json:"expectedRecordVersion"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.PermanentlyDeleteTaskCard(request.CommandID, request.CardID, request.ExpectedRecordVersion)
	case "cards.restore":
		var request struct {
			CommandID             string `json:"commandId"`
			CardID                string `json:"cardId"`
			ExpectedRecordVersion int64  `json:"expectedRecordVersion"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.RestoreTaskCard(request.CommandID, request.CardID, request.ExpectedRecordVersion)
	case "cards.reorder":
		var request struct {
			CommandID string                   `json:"commandId"`
			Payload   []workspace.CardPosition `json:"payload"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.ReorderTaskCards(request.CommandID, request.Payload)
	case "cards.expand-recurrence":
		var request struct {
			CommandID             string `json:"commandId"`
			CardID                string `json:"cardId"`
			At                    string `json:"at"`
			ExpectedRecordVersion int64  `json:"expectedRecordVersion"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.ExpandRecurrenceRule(request.CommandID, request.CardID, request.ExpectedRecordVersion, request.At)
	case "tags.create":
		var request struct {
			CommandID string        `json:"commandId"`
			Payload   workspace.Tag `json:"payload"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.CreateTag(request.CommandID, request.Payload)
	case "tags.list":
		result, err = service.repository.ListTags()
	case "tags.patch":
		var request struct {
			CommandID             string         `json:"commandId"`
			TagID                 string         `json:"tagId"`
			ExpectedRecordVersion int64          `json:"expectedRecordVersion"`
			Payload               map[string]any `json:"payload"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.PatchTag(request.CommandID, request.TagID, request.ExpectedRecordVersion, request.Payload)
	case "tags.delete":
		var request struct {
			CommandID             string `json:"commandId"`
			TagID                 string `json:"tagId"`
			ExpectedRecordVersion int64  `json:"expectedRecordVersion"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.PermanentlyDeleteTag(request.CommandID, request.TagID, request.ExpectedRecordVersion)
	case "sync.identity":
		result, err = service.repository.SyncIdentity()
	case "sync.adopt-replica":
		var request struct {
			ReplicaID  string  `json:"replicaId"`
			PullCursor *string `json:"pullCursor"`
		}
		if !decode(requestJSON, &request) || request.ReplicaID == "" {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		err = service.repository.AdoptReplica(request.ReplicaID, request.PullCursor)
		result = map[string]bool{"applied": err == nil}
	case "sync.outbox":
		var request struct {
			Limit int `json:"limit"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.PendingSyncOperations(request.Limit)
	case "sync.ack":
		var request struct {
			OperationID string `json:"operationId"`
			Revision    int64  `json:"revision"`
		}
		if !decode(requestJSON, &request) || request.OperationID == "" {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		err = service.repository.AcknowledgeSyncOperation(request.OperationID, request.Revision)
		result = map[string]bool{"applied": err == nil}
	case "sync.defer":
		var request struct {
			OperationID string `json:"operationId"`
			Message     string `json:"message"`
		}
		if !decode(requestJSON, &request) || request.OperationID == "" {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		err = service.repository.DeferSyncOperation(request.OperationID, request.Message)
		result = map[string]bool{"applied": err == nil}
	case "sync.cursor":
		var cursor *string
		cursor, err = service.repository.SyncCursor()
		result = map[string]*string{"cursor": cursor}
	case "sync.stage":
		var request workspace.SyncPullBatch
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		err = service.repository.StageRemoteSyncBatch(request)
		result = map[string]bool{"applied": err == nil}
	case "sync.apply-core":
		var request struct {
			Limit int `json:"limit"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.ApplyStagedCoreSync(request.Limit)
	case "sync.runtime-status":
		var request struct {
			Message *string `json:"message"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		err = service.repository.RecordSyncRuntimeStatus(request.Message)
		result = map[string]bool{"applied": err == nil}
	case "habits.list":
		var request struct {
			Start           string `json:"start"`
			End             string `json:"end"`
			StatisticsRange string `json:"statisticsRange"`
			StatisticsEnd   string `json:"statisticsEnd"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.LoadHabitPage(request.Start, request.End, request.StatisticsRange, request.StatisticsEnd)
	case "habits.create":
		var request struct {
			CommandID string               `json:"commandId"`
			Payload   workspace.HabitInput `json:"payload"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.CreateHabit(request.CommandID, request.Payload)
	case "habits.update":
		var request struct {
			CommandID             string               `json:"commandId"`
			HabitID               string               `json:"habitId"`
			ExpectedRecordVersion int64                `json:"expectedRecordVersion"`
			Payload               workspace.HabitInput `json:"payload"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.UpdateHabit(request.CommandID, request.HabitID, request.ExpectedRecordVersion, request.Payload)
	case "habits.lifecycle":
		var request struct {
			CommandID             string `json:"commandId"`
			HabitID               string `json:"habitId"`
			ExpectedRecordVersion int64  `json:"expectedRecordVersion"`
			Archived              bool   `json:"archived"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.SetHabitLifecycle(request.CommandID, request.HabitID, request.ExpectedRecordVersion, request.Archived)
	case "habits.restore", "habits.delete":
		var request struct {
			CommandID             string `json:"commandId"`
			HabitID               string `json:"habitId"`
			ExpectedRecordVersion int64  `json:"expectedRecordVersion"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		if operation == "habits.restore" {
			result, err = service.repository.RestoreHabit(request.CommandID, request.HabitID, request.ExpectedRecordVersion)
		} else {
			result, err = service.repository.PermanentlyDeleteHabit(request.CommandID, request.HabitID, request.ExpectedRecordVersion)
		}
	case "habits.checkin":
		var request struct {
			CommandID string  `json:"commandId"`
			HabitID   string  `json:"habitId"`
			Date      string  `json:"date"`
			Value     float64 `json:"value"`
			Note      string  `json:"note"`
		}
		if !decode(requestJSON, &request) {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.SetHabitCheckin(request.CommandID, request.HabitID, request.Date, request.Value, request.Note)
	case "notes.document.get":
		var request struct {
			NoteID string `json:"noteId"`
		}
		if !decode(requestJSON, &request) || request.NoteID == "" {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.LoadNoteDocument(request.NoteID)
	case "notes.document.save":
		var request struct {
			CommandID        string         `json:"commandId"`
			NoteID           string         `json:"noteId"`
			ExpectedRevision int64          `json:"expectedRevision"`
			Document         map[string]any `json:"document"`
		}
		if !decode(requestJSON, &request) || request.CommandID == "" || request.NoteID == "" {
			return failure("invalid_request", "kernel.error.invalidRequest", false)
		}
		result, err = service.repository.SaveNoteDocument(request.CommandID, request.NoteID, request.ExpectedRevision, request.Document)
	default:
		return failure("invalid_request", "kernel.error.unsupportedOperation", false)
	}
	if err != nil {
		return workspaceFailure(err)
	}
	return success(result)
}

func decode(value string, target any) bool {
	decoder := json.NewDecoder(strings.NewReader(value))
	decoder.DisallowUnknownFields()
	if decoder.Decode(target) != nil {
		return false
	}
	return decoder.Decode(&struct{}{}) == io.EOF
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
	case errors.Is(err, workspace.ErrInvalidCursor), errors.Is(err, workspace.ErrInvalidTaskCard),
		errors.Is(err, workspace.ErrInvalidCardPage), errors.Is(err, workspace.ErrInvalidGlobalCardQuery):
		return failure("invalid_request", "kernel.error.invalidRequest", false)
	case errors.Is(err, workspace.ErrNotFound):
		return failure("not_found", "kernel.error.notFound", false)
	case errors.Is(err, workspace.ErrConflict):
		return failure("conflict", "kernel.error.conflict", true)
	case errors.Is(err, workspace.ErrReadOnly):
		return failure("validation_failed", "kernel.error.readOnly", false)
	default:
		return failure("internal_error", "kernel.error.operationFailed", true)
	}
}
