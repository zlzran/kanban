// Package dispatch implements the shared JSON protocol for desktop and mobile.
package dispatch

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"runtime/trace"
	"yishankanban/kernel/internal/syncv2"
	"yishankanban/kernel/internal/workspace"
)

var ErrInvalidRequest = errors.New("invalid request")
var ErrUnsupported = errors.New("unsupported operation")

// DeviceOperations are available to the embedded client. They are never
// registered as HTTP endpoints.
type DeviceOperations interface {
	DelayReminder(workspace.ReminderDelay) (bool, error)
	NoteTaskGroups(boardID, now string) ([]workspace.NoteTaskGroup, error)
	WorkspaceCatalog() (workspace.WorkspaceCatalog, error)
	PlanCardReminders(ids []string, q workspace.ReminderPlanQuery) ([]workspace.PendingReminder, error)
	LoadPendingReminders(limit int) ([]workspace.PendingReminder, error)
	RecordReminderActivity(input workspace.ReminderActivityInput) (workspace.ReminderActivity, error)
	LoadReminderActivity(limit int) (workspace.ReminderActivityPage, error)
	MarkReminderActivityRead() error
	ClearReminderActivity() error
	LoadFocusState() (*workspace.FocusState, error)
	AdoptReplica(replicaID string, pullCursor *string) error
}
type Repository interface {
	DeviceOperations
	Writable() bool
	ListProjects(cursor *workspace.ProjectCursor, limit int, includeArchived bool) (workspace.ProjectPage, error)
	ListKanbanShells(projectID string) ([]workspace.KanbanShell, error)
	ListRootCards(request workspace.CardPageRequest) (workspace.CardPage, error)
	CalendarPreviews(workspace.CalendarPreviewQuery) (workspace.CalendarForecast, error)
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
	LoadDeletionImpact(entityType, id string) (workspace.DeletionImpact, error)
	LoadDataManagementPage(lifecycle string, limit int, locateType, locateID string, after *workspace.DataManagementCursor) (workspace.DataManagementPage, error)
	LoadCardEntities(ids []string) ([]workspace.Card, error)
	LoadProjectCardPath(id string) (*workspace.ProjectCardPath, error)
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
	SetCardReferenceCommand(commandID string, cardID, targetType, targetID string, add bool, kind string) (bool, error)
	PrivacyAccess(workspace.PrivacyRequest) (workspace.PrivacyState, error)
	LoadAppState(key string) (map[string]any, error)
	PatchAppStateChecked(commandID string, key string, patch, expected map[string]any) (bool, error)
	ListDueRecurrenceRules(at, afterID string, limit int) ([]workspace.DueRecurrenceRule, error)
	LoadTaskStatistics(request workspace.TaskStatisticsRequest) (workspace.TaskStatisticsSummary, error)
	FocusHistory(workspace.FocusHistoryQuery) ([]workspace.FocusJournalEntry, error)
	LoadFocusStatistics(request workspace.FocusStatisticsRequest) (workspace.FocusStatisticsSummary, error)
	AssignFocus(workspace.FocusAssignment) (workspace.FocusRecord, error)
	RecordFocusCredit(commandID string, record workspace.FocusRecord) (workspace.FocusCreditResult, error)
	SaveFocusState(commandID string, focus *workspace.FocusState) (workspace.FocusStateResult, error)
	FocusChoices(kind, parent string, offset int) ([]workspace.FocusChoice, error)
	CompleteFocusSession(commandID string, completion workspace.FocusCompletion) (workspace.FocusCreditResult, error)
	SyncIdentity() (workspace.SyncIdentity, error)
	SeedSyncBaseline(int) (bool, error)
	CheckpointPage(workspace.CheckpointRequest) (workspace.CheckpointPage, error)
	NoteHistory(workspace.NoteHistoryRequest) (workspace.HistoryPage, error)
	ClaimSyncOperations(int) ([]workspace.SyncOperation, error)
	PendingSyncOperations(limit int) ([]workspace.SyncOperation, error)
	AcknowledgeSyncOperation(operationID string, revision int64) error
	DeferSyncOperation(operationID, message string) error
	SyncCursor() (*string, error)
	StageRemoteSyncBatch(batch workspace.SyncPullBatch) error
	ApplyStagedCoreSync(limit int) (workspace.SyncApplyResult, error)
	RecordSyncRuntimeStatus(message *string) error
	ScopedHabitPage(start, end, statisticsRange, statisticsEnd string, scope workspace.HabitScope) (workspace.HabitPage, error)
	HabitStatistics(query workspace.HabitStatisticsQuery) (workspace.HabitSummary, error)
	LoadCardReminderSettings(cardID string) ([]workspace.ReminderSpec, error)
	SaveReminderCommand(commandID, cardID string, specs []workspace.ReminderSpec) ([]workspace.Reminder, error)
	CreateHabit(commandID string, input workspace.HabitInput) (workspace.HabitMutationResult, error)
	UpdateHabit(commandID, id string, expectedVersion int64, input workspace.HabitInput) (workspace.HabitMutationResult, error)
	SetHabitLifecycle(commandID, id string, expectedVersion int64, archived bool) (workspace.HabitMutationResult, error)
	RestoreHabit(commandID, id string, expectedVersion int64) (workspace.HabitMutationResult, error)
	PermanentlyDeleteHabit(commandID, id string, expectedVersion int64) (workspace.HabitMutationResult, error)
	SetHabitCheckinChecked(commandID, habitID, date string, value float64, note string, expected *workspace.HabitCheckinExpectation) (workspace.HabitCheckinMutationResult, error)
	LoadNoteDocument(noteID string) (workspace.NoteDocument, error)
	SaveNoteDocument(commandID, noteID string, expectedRevision int64, document map[string]any, options ...workspace.NoteChanges) (workspace.NoteDocumentMutationResult, error)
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
	NoteSearchFields([]string) (map[string]any, error)
	NoteSnapshots([]string) ([]map[string]any, error)
	MutateWorkspace(string, workspace.WorkspaceMutations) (workspace.WorkspaceResult, error)
	MutateTaskCards(commandID string, batch workspace.TaskMutations) (workspace.CardBatchMutationResult, error)
	PatchTaskCard(commandID, id string, expectedVersion int64, patch map[string]any) (workspace.CardMutationResult, error)
	ExpandRecurrenceRule(commandID, id string, expectedVersion int64, at string, maxChanges int) (workspace.CardBatchMutationResult, error)
	ReorderTaskCards(commandID string, positions []workspace.CardPosition) (workspace.CardPositionMutationResult, error)
	RestoreTaskCard(commandID, id string, expectedVersion int64) (workspace.CardLifecycleMutationResult, error)
	PermanentlyDeleteTaskCard(commandID, id string, expectedVersion int64) (workspace.CardLifecycleMutationResult, error)
	ListEvents(after int64, limit int) ([]workspace.ChangeEvent, error)
	CurrentEventSequence() (int64, error)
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
	IndependentChildren bool                  `json:"independentChildren,omitempty"`
	KanbanID            string                `json:"kanbanId"`
	Cursor              *workspace.CardCursor `json:"cursor"`
	Limit               int                   `json:"limit"`
	Statuses            []string              `json:"statuses"`
	CardTypes           []string              `json:"cardTypes"`
	Now                 string                `json:"now"`
}

type inboxCardPageRequest struct {
	Cursor    *workspace.CardCursor `json:"cursor"`
	Limit     int                   `json:"limit"`
	Statuses  []string              `json:"statuses"`
	CardTypes []string              `json:"cardTypes"`
	Now       string                `json:"now"`
}

// Call decodes exactly one payload. HTTP paths own their IDs, while embedded
// callers provide the same field in the JSON object.
func Call(repo Repository, operation string, body io.Reader, pathID string) (any, error) {
	return CallContext(context.Background(), repo, operation, body, pathID)
}

// New operations default to the writer until their read-only semantics are verified.
func IsRead(operation string) bool {
	switch operation {
	case "projects.list", "kanbans.list", "cards.root.list", "cards.children.list", "cards.hierarchy.summary",
		"cards.hierarchy.statistics", "kanbans.statistics", "projects.has-active-notes", "workspace.summary", "workspace.catalog", "notes.task-groups",
		"cards.entities.list", "cards.project-path", "cards.context.get", "cards.execution-context.get", "cards.execution-contexts.list",
		"inbox.cards.list", "calendar.previews", "calendar.cards.list", "schedule.cards.list", "overdue.cards.list", "important.cards.list",
		"tags.cards.list", "tags.cards.count", "project-status.cards.list", "search.query", "statistics.tasks", "statistics.focus",
		"statistics.habits", "habits.list", "data-management.deletion-impact", "data-management.list", "references.targets.search",
		"references.backlinks.list", "references.card.list", "references.resolve", "notes.metadata", "notes.document.get",
		"tags.list", "events.list", "events.cursor", "recurrence.due", "sync.conflicts.list", "sync.outbox", "sync.status", "sync.identity",
		"reminders.plan", "reminders.pending.list", "reminders.card.get", "reminders.activity.list", "focus.state.get", "focus.choices", "focus.history", "app-state.get", "sync.cursor":
		return true
	}
	return false
}

func Snapshot(ctx context.Context, repo Repository) (Repository, func(), error) {
	if root, ok := repo.(*workspace.Repository); ok {
		return root.ReadSnapshot(ctx)
	}
	return repo, func() {}, nil
}
func CallContext(ctx context.Context, repo Repository, operation string, body io.Reader, pathID string) (any, error) {
	if root, ok := repo.(*workspace.Repository); ok && root.UsesV2() {
		switch operation {
		case "sync.adopt-replica", "sync.baseline", "sync.checkpoint", "sync.claim", "sync.outbox", "sync.ack", "sync.defer", "sync.cursor", "sync.stage", "sync.apply-core", "sync.conflicts.resolve":
			return nil, ErrUnsupported
		}
	}
	if IsRead(operation) {
		wait := trace.StartRegion(ctx, "snapshot.admission")
		reader, release, err := Snapshot(ctx, repo)
		wait.End()
		if err != nil {
			return nil, err
		}
		defer release()
		repo = reader
	}
	region := trace.StartRegion(ctx, "kernel.dispatch")
	defer region.End()
	var result any
	var err error
	switch operation {
	case "sync.v2.exchange":
		var wire struct {
			WorkspaceID string                `json:"workspaceId"`
			Generation  string                `json:"generation"`
			Request     string                `json:"request"`
			Results     []syncv2.ObjectResult `json:"results"`
		}
		var input syncv2.ExchangeInput
		if !decode(body, &wire) {
			return nil, ErrInvalidRequest
		}
		if wire.WorkspaceID == "" {
			if root, ok := repo.(*workspace.Repository); ok && root.UsesV2() {
				return nil, ErrInvalidRequest
			}
		}
		if wire.WorkspaceID != "" {
			root, ok := repo.(*workspace.Repository)
			if ok && wire.Request == "drain" && len(wire.Results) == 0 {
				return root.DrainV2(ctx, wire.Generation, wire.WorkspaceID)
			}
			if !ok || wire.Request != "" {
				return nil, ErrInvalidRequest
			}
			return root.SyncV2Step(ctx, wire.Generation, wire.WorkspaceID, wire.Results)
		}
		if json.Unmarshal([]byte(wire.Request), &input.Request) != nil {
			return nil, ErrInvalidRequest
		}
		input.Generation, input.Results = wire.Generation, wire.Results
		id, e := repo.SyncIdentity()
		if e != nil {
			return nil, e
		}
		if id.WorkspaceID != input.Request.Identity.Workspace || id.ReplicaID != input.Request.Identity.Replica {
			return nil, ErrInvalidRequest
		}
		step, e := input.Step(ctx)
		if e != nil {
			return nil, ErrInvalidRequest
		}
		if step.Action != nil {
			return step, nil
		}
		raw, e := json.Marshal(step.Reply)
		return map[string]string{"reply": string(raw)}, e
	case "recurrence.due":
		var request struct {
			At    string `json:"at"`
			After string `json:"after"`
			Limit int    `json:"limit"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		if request.Limit == 0 {
			request.Limit = 100
		}
		result, err = repo.ListDueRecurrenceRules(request.At, request.After, request.Limit)
	case "statistics.tasks":
		var request workspace.TaskStatisticsRequest
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadTaskStatistics(request)
	case "statistics.focus":
		var request workspace.FocusStatisticsRequest
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadFocusStatistics(request)
	case "focus.assign":
		var request workspace.FocusAssignment
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.AssignFocus(request)
	case "tags.move.plan":
		var request workspace.TagMove
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = workspace.PlanTagMove(request)
	case "reminders.plan":
		var request struct {
			workspace.ReminderPlanQuery
			CardIDs []string `json:"cardIds"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		if request.CardIDs != nil {
			if repo == nil {
				return nil, ErrInvalidRequest
			}
			result, err = repo.PlanCardReminders(request.CardIDs, request.ReminderPlanQuery)
		} else {
			result, err = workspace.PlanReminders(request.ReminderPlanQuery)
		}
	case "focus.record":
		var request struct {
			CommandID string                `json:"commandId"`
			Payload   workspace.FocusRecord `json:"payload"`
		}
		if !decode(body, &request) || request.CommandID == "" {
			return nil, ErrInvalidRequest
		}
		result, err = repo.RecordFocusCredit(request.CommandID, request.Payload)
	case "projects.list":
		var request projectListRequest
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.ListProjects(request.Cursor, request.Limit, request.IncludeArchived)
	case "kanbans.list":
		var request kanbanListRequest
		if !decodeTarget(body, &request, &request.ProjectID, pathID) || request.ProjectID == "" {
			return nil, ErrInvalidRequest
		}
		var kanbans []workspace.KanbanShell
		kanbans, err = repo.ListKanbanShells(request.ProjectID)
		result = workspace.KanbanShells{ProjectID: request.ProjectID, Kanbans: kanbans}
	case "cards.root.list":
		var request cardPageRequest
		if !decodeTarget(body, &request, &request.KanbanID, pathID) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.ListRootCards(workspace.CardPageRequest{
			KanbanID: request.KanbanID, Cursor: request.Cursor, Limit: request.Limit,
			Query: &workspace.CardPageQuery{IndependentChildren: request.IndependentChildren, Statuses: request.Statuses, CardTypes: request.CardTypes, Now: request.Now},
		})
	case "inbox.cards.list":
		var request inboxCardPageRequest
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.ListRootCards(workspace.CardPageRequest{
			KanbanID: "__yishankanban_inbox__", Cursor: request.Cursor, Limit: request.Limit,
			Query: &workspace.CardPageQuery{Statuses: request.Statuses, CardTypes: request.CardTypes, Now: request.Now},
		})
	case "calendar.previews":
		var query workspace.CalendarPreviewQuery
		if !decode(body, &query) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.CalendarPreviews(query)
	case "calendar.cards.list":
		var request workspace.CalendarCardQuery
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadCalendarCards(request)
	case "schedule.cards.list":
		var request workspace.ScheduleCardQuery
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadScheduleCards(request)
	case "overdue.cards.list":
		var request workspace.OverdueCardQuery
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadOverdueCards(request)
	case "important.cards.list":
		var request workspace.ImportantCardQuery
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadImportantCards(request)
	case "now.cards.list":
		var request workspace.NowCardQuery
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadNowCards(request)
	case "tags.cards.list":
		var request workspace.TagCardQuery
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadTagCards(request)
	case "tags.cards.count":
		var request workspace.TagCardQuery
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		var count int64
		count, err = repo.CountTagCards(request)
		result = map[string]int64{"count": count}
	case "project-status.cards.list":
		var request workspace.ProjectStatusCardQuery
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadProjectStatusCards(request)
	case "search.query":
		var request workspace.SearchRequest
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.SearchWorkspace(request)
	case "cards.children.list":
		var request struct {
			CardID string                   `json:"cardId"`
			Cursor *workspace.CardCursor    `json:"cursor"`
			Limit  int                      `json:"limit"`
			Query  *workspace.CardPageQuery `json:"query"`
		}
		if !decodeTarget(body, &request, &request.CardID, pathID) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.ListChildCards(request.CardID, request.Cursor, request.Limit, request.Query)
	case "cards.hierarchy.summary":
		var request struct {
			CardID string `json:"cardId"`
		}
		if !decodeTarget(body, &request, &request.CardID, pathID) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadHierarchySummary(request.CardID)
	case "cards.hierarchy.statistics":
		var request struct {
			CardIDs []string `json:"cardIds"`
			Now     string   `json:"now"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadHierarchyStatistics(request.CardIDs, request.Now)
	case "kanbans.statistics":
		var request struct {
			KanbanIDs []string `json:"boardIds"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadKanbanStatistics(request.KanbanIDs)
	case "projects.has-active-notes":
		var request struct {
			ProjectID string `json:"projectId"`
		}
		if !decodeTarget(body, &request, &request.ProjectID, pathID) {
			return nil, ErrInvalidRequest
		}
		var exists bool
		exists, err = repo.HasActiveProjectNotes(request.ProjectID)
		result = map[string]bool{"exists": exists}
	case "notes.task-groups":
		var q struct {
			BoardID string `json:"boardId"`
			Now     string `json:"now"`
		}
		if !decode(body, &q) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.NoteTaskGroups(q.BoardID, q.Now)
	case "workspace.catalog":
		result, err = repo.WorkspaceCatalog()
	case "workspace.summary":
		result, err = repo.LoadWorkspaceSummary()
	case "data-management.deletion-impact":
		var request struct {
			MergeInto string `json:"mergeInto,omitempty"`
			Type      string `json:"type"`
			ID        string `json:"id"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		if request.MergeInto != "" {
			r, ok := repo.(interface {
				TagMergeImpact(string, string) (workspace.DeletionImpact, error)
			})
			if !ok || request.Type != "tag" {
				return nil, ErrInvalidRequest
			}
			result, err = r.TagMergeImpact(request.ID, request.MergeInto)
		} else {
			result, err = repo.LoadDeletionImpact(request.Type, request.ID)
		}
	case "data-management.list":
		var request struct {
			Lifecycle  string                          `json:"lifecycle"`
			Limit      int                             `json:"limit"`
			LocateType string                          `json:"locateType"`
			LocateID   string                          `json:"locateId"`
			After      *workspace.DataManagementCursor `json:"after"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadDataManagementPage(request.Lifecycle, request.Limit, request.LocateType, request.LocateID, request.After)
	case "cards.entities.list":
		var request struct {
			IDs []string `json:"cardIds"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadCardEntities(request.IDs)
	case "cards.project-path":
		var request struct {
			ID string `json:"cardId"`
		}
		if !decodeTarget(body, &request, &request.ID, pathID) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadProjectCardPath(request.ID)
	case "cards.context.get":
		var request struct {
			ID string `json:"cardId"`
		}
		if !decodeTarget(body, &request, &request.ID, pathID) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadCardContext(request.ID)
	case "cards.execution-context.get":
		var request struct {
			ID string `json:"cardId"`
		}
		if !decodeTarget(body, &request, &request.ID, pathID) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadCardExecutionContext(request.ID, true)
	case "cards.execution-contexts.list":
		var request struct {
			IDs []string `json:"cardIds"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadCardExecutionContexts(request.IDs)
	case "sync.conflicts.list":
		var request struct {
			Limit int `json:"limit"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadSyncConflicts(request.Limit)
	case "sync.status":
		result, err = repo.LoadSyncStatus()
	case "sync.conflicts.resolve":
		var request struct {
			ID         string `json:"id"`
			Resolution string `json:"resolution"`
		}
		if !decodeTarget(body, &request, &request.ID, pathID) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.ResolveSyncConflict(request.ID, request.Resolution)
	case "references.targets.search":
		var request struct {
			Query string `json:"query"`
			Limit int    `json:"limit"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.SearchReferenceTargets(request.Query, request.Limit)
	case "references.backlinks.list":
		var request struct {
			TargetType string `json:"targetType"`
			TargetID   string `json:"targetId"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadBacklinks(request.TargetType, request.TargetID)
	case "references.card.list":
		var request struct {
			CardID string `json:"cardId"`
		}
		if !decodeTarget(body, &request, &request.CardID, pathID) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadCardReferences(request.CardID)
	case "references.resolve":
		var request struct {
			TargetType string `json:"targetType"`
			TargetID   string `json:"targetId"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.ResolveReferenceTarget(request.TargetType, request.TargetID)
	case "references.card.set":
		var request struct {
			CommandID  string `json:"commandId"`
			CardID     string `json:"cardId"`
			TargetType string `json:"targetType"`
			TargetID   string `json:"targetId"`
			Add        bool   `json:"add"`
			Kind       string `json:"kind"`
		}
		if !decodeTarget(body, &request, &request.CardID, pathID) {
			return nil, ErrInvalidRequest
		}
		var applied bool
		applied, err = repo.SetCardReferenceCommand(request.CommandID, request.CardID, request.TargetType, request.TargetID, request.Add, request.Kind)
		result = map[string]bool{"applied": applied}
	case "privacy.access":
		var request workspace.PrivacyRequest
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.PrivacyAccess(request)
	case "app-state.get":
		var request struct {
			Key string `json:"key"`
		}
		if !decodeTarget(body, &request, &request.Key, pathID) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadAppState(request.Key)
	case "app-state.patch":
		var request struct {
			Expected  map[string]any `json:"expected"`
			CommandID string         `json:"commandId"`
			Key       string         `json:"key"`
			Patch     map[string]any `json:"patch"`
		}
		if !decodeTarget(body, &request, &request.Key, pathID) {
			return nil, ErrInvalidRequest
		}
		var applied bool
		applied, err = repo.PatchAppStateChecked(request.CommandID, request.Key, request.Patch, request.Expected)
		result = map[string]bool{"applied": applied}
	case "events.list":
		var request struct {
			After int64 `json:"after"`
			Limit int   `json:"limit"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.ListEvents(request.After, request.Limit)
	case "events.cursor":
		var sequence int64
		sequence, err = repo.CurrentEventSequence()
		result = map[string]int64{"sequence": sequence}
	case "focus.history":
		var query workspace.FocusHistoryQuery
		if !decode(body, &query) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.FocusHistory(query)
	case "focus.choices":
		var request struct {
			Kind, Parent string
			Offset       int
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.FocusChoices(request.Kind, request.Parent, request.Offset)
	case "focus.state.get":
		result, err = repo.LoadFocusState()
	case "focus.state.save":
		var request struct {
			CommandID string                `json:"commandId"`
			Payload   *workspace.FocusState `json:"payload"`
		}
		if !decode(body, &request) || request.CommandID == "" {
			return nil, ErrInvalidRequest
		}
		result, err = repo.SaveFocusState(request.CommandID, request.Payload)
	case "focus.complete":
		var request struct {
			CommandID string                    `json:"commandId"`
			Payload   workspace.FocusCompletion `json:"payload"`
		}
		if !decode(body, &request) || request.CommandID == "" {
			return nil, ErrInvalidRequest
		}
		result, err = repo.CompleteFocusSession(request.CommandID, request.Payload)
	case "reminders.card.get":
		var request struct {
			CardID string `json:"cardId"`
		}
		if !decodeTarget(body, &request, &request.CardID, pathID) || request.CardID == "" {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadCardReminderSettings(request.CardID)
	case "reminders.card.save":
		var request struct {
			CardID    string                   `json:"cardId"`
			CommandID string                   `json:"commandId"`
			Payload   []workspace.ReminderSpec `json:"payload"`
		}
		if !decodeTarget(body, &request, &request.CardID, pathID) || request.CardID == "" {
			return nil, ErrInvalidRequest
		}
		result, err = repo.SaveReminderCommand(request.CommandID, request.CardID, request.Payload)
	case "reminders.pending.list":
		var request struct {
			Limit int `json:"limit"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadPendingReminders(request.Limit)
	case "reminders.delay":
		var q workspace.ReminderDelay
		if !decode(body, &q) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.DelayReminder(q)
	case "reminders.activity.record":
		var request workspace.ReminderActivityInput
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.RecordReminderActivity(request)
	case "reminders.activity.list":
		var request struct {
			Limit int `json:"limit"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadReminderActivity(request.Limit)
	case "reminders.activity.read":
		if !decode(body, &struct{}{}) {
			return nil, ErrInvalidRequest
		}
		err = repo.MarkReminderActivityRead()
		result = map[string]bool{"applied": err == nil}
	case "reminders.activity.clear":
		if !decode(body, &struct{}{}) {
			return nil, ErrInvalidRequest
		}
		err = repo.ClearReminderActivity()
		result = map[string]bool{"applied": err == nil}
	case "notes.metadata":
		var request struct {
			SearchFields bool
			IDs          []string `json:"ids"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		if request.SearchFields {
			result, err = repo.NoteSearchFields(request.IDs)
		} else {
			result, err = repo.NoteSnapshots(request.IDs)
		}
	case "workspace.mutate":
		var request struct {
			CommandID string                       `json:"commandId"`
			Payload   workspace.WorkspaceMutations `json:"payload"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.MutateWorkspace(request.CommandID, request.Payload)
	case "cards.mutate":
		var request struct {
			CommandID string                  `json:"commandId"`
			Payload   workspace.TaskMutations `json:"payload"`
		}
		if !decode(body, &request) || request.CommandID == "" {
			return nil, ErrInvalidRequest
		}
		result, err = repo.MutateTaskCards(request.CommandID, request.Payload)
	case "cards.create":
		var request struct {
			CommandID string           `json:"commandId"`
			Payload   []workspace.Card `json:"payload"`
		}
		if !decode(body, &request) || request.CommandID == "" {
			return nil, ErrInvalidRequest
		}
		result, err = repo.CreateTaskCards(request.CommandID, request.Payload)
	case "projects.create":
		var request struct {
			FreeEdition bool              `json:"freeEdition"`
			CommandID   string            `json:"commandId"`
			Payload     workspace.Project `json:"payload"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		if request.FreeEdition {
			r, ok := repo.(*workspace.Repository)
			if !ok {
				return nil, ErrInvalidRequest
			}
			repo = r.ForFreeEdition()
		}
		result, err = repo.CreateProject(request.CommandID, request.Payload)
	case "projects.patch":
		var request struct {
			RequireUnused         bool           `json:"requireUnused,omitempty"`
			FreeEdition           bool           `json:"freeEdition"`
			CommandID             string         `json:"commandId"`
			ProjectID             string         `json:"projectId"`
			ExpectedRecordVersion int64          `json:"expectedRecordVersion"`
			Payload               map[string]any `json:"payload"`
		}
		if !decodeTarget(body, &request, &request.ProjectID, pathID) {
			return nil, ErrInvalidRequest
		}
		if request.FreeEdition {
			r, ok := repo.(*workspace.Repository)
			if !ok {
				return nil, ErrInvalidRequest
			}
			repo = r.ForFreeEdition()
		}
		if request.RequireUnused {
			r, ok := repo.(*workspace.Repository)
			if !ok {
				return nil, ErrInvalidRequest
			}
			result, err = r.PatchProjectChecked(request.CommandID, request.ProjectID, request.ExpectedRecordVersion, request.Payload, true)
		} else {
			result, err = repo.PatchProject(request.CommandID, request.ProjectID, request.ExpectedRecordVersion, request.Payload)
		}
	case "projects.delete":
		var request struct {
			CommandID             string `json:"commandId"`
			ProjectID             string `json:"projectId"`
			ExpectedRecordVersion int64  `json:"expectedRecordVersion"`
		}
		if !decodeTarget(body, &request, &request.ProjectID, pathID) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.PermanentlyDeleteProject(request.CommandID, request.ProjectID, request.ExpectedRecordVersion)
	case "kanbans.create":
		var request struct {
			FreeEdition bool                  `json:"freeEdition"`
			CommandID   string                `json:"commandId"`
			Payload     workspace.KanbanShell `json:"payload"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		if request.FreeEdition {
			r, ok := repo.(*workspace.Repository)
			if !ok {
				return nil, ErrInvalidRequest
			}
			repo = r.ForFreeEdition()
		}
		result, err = repo.CreateKanban(request.CommandID, request.Payload)
	case "kanbans.patch":
		var request struct {
			FreeEdition           bool           `json:"freeEdition"`
			CommandID             string         `json:"commandId"`
			KanbanID              string         `json:"kanbanId"`
			ExpectedRecordVersion int64          `json:"expectedRecordVersion"`
			Payload               map[string]any `json:"payload"`
		}
		if !decodeTarget(body, &request, &request.KanbanID, pathID) {
			return nil, ErrInvalidRequest
		}
		if request.FreeEdition {
			r, ok := repo.(*workspace.Repository)
			if !ok {
				return nil, ErrInvalidRequest
			}
			repo = r.ForFreeEdition()
		}
		result, err = repo.PatchKanban(request.CommandID, request.KanbanID, request.ExpectedRecordVersion, request.Payload)
	case "kanbans.delete":
		var request struct {
			CommandID             string `json:"commandId"`
			KanbanID              string `json:"kanbanId"`
			ExpectedRecordVersion int64  `json:"expectedRecordVersion"`
		}
		if !decodeTarget(body, &request, &request.KanbanID, pathID) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.PermanentlyDeleteKanban(request.CommandID, request.KanbanID, request.ExpectedRecordVersion)
	case "cards.patch":
		var request struct {
			CommandID             string         `json:"commandId"`
			CardID                string         `json:"cardId"`
			ExpectedRecordVersion int64          `json:"expectedRecordVersion"`
			Payload               map[string]any `json:"payload"`
		}
		if !decodeTarget(body, &request, &request.CardID, pathID) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.PatchTaskCard(request.CommandID, request.CardID, request.ExpectedRecordVersion, request.Payload)
	case "cards.delete":
		var request struct {
			CommandID             string `json:"commandId"`
			CardID                string `json:"cardId"`
			ExpectedRecordVersion int64  `json:"expectedRecordVersion"`
		}
		if !decodeTarget(body, &request, &request.CardID, pathID) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.PermanentlyDeleteTaskCard(request.CommandID, request.CardID, request.ExpectedRecordVersion)
	case "cards.restore":
		var request struct {
			CommandID             string `json:"commandId"`
			CardID                string `json:"cardId"`
			ExpectedRecordVersion int64  `json:"expectedRecordVersion"`
		}
		if !decodeTarget(body, &request, &request.CardID, pathID) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.RestoreTaskCard(request.CommandID, request.CardID, request.ExpectedRecordVersion)
	case "cards.reorder":
		var request struct {
			CommandID string                   `json:"commandId"`
			Payload   []workspace.CardPosition `json:"payload"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.ReorderTaskCards(request.CommandID, request.Payload)
	case "cards.expand-recurrence":
		var request struct {
			MaxChanges            int    `json:"maxChanges"`
			CommandID             string `json:"commandId"`
			CardID                string `json:"cardId"`
			At                    string `json:"at"`
			ExpectedRecordVersion int64  `json:"expectedRecordVersion"`
		}
		if !decodeTarget(body, &request, &request.CardID, pathID) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.ExpandRecurrenceRule(request.CommandID, request.CardID, request.ExpectedRecordVersion, request.At, request.MaxChanges)
	case "tags.create":
		var request struct {
			CommandID string        `json:"commandId"`
			Payload   workspace.Tag `json:"payload"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.CreateTag(request.CommandID, request.Payload)
	case "tags.list":
		result, err = repo.ListTags()
	case "tags.patch":
		var request struct {
			RequireUnused         bool           `json:"requireUnused,omitempty"`
			CommandID             string         `json:"commandId"`
			TagID                 string         `json:"tagId"`
			ExpectedRecordVersion int64          `json:"expectedRecordVersion"`
			Payload               map[string]any `json:"payload"`
		}
		if !decodeTarget(body, &request, &request.TagID, pathID) {
			return nil, ErrInvalidRequest
		}
		if request.RequireUnused {
			r, ok := repo.(*workspace.Repository)
			if !ok {
				return nil, ErrInvalidRequest
			}
			result, err = r.PatchTagChecked(request.CommandID, request.TagID, request.ExpectedRecordVersion, request.Payload, true)
		} else {
			result, err = repo.PatchTag(request.CommandID, request.TagID, request.ExpectedRecordVersion, request.Payload)
		}
	case "tags.delete":
		var request struct {
			CommandID             string `json:"commandId"`
			TagID                 string `json:"tagId"`
			ExpectedRecordVersion int64  `json:"expectedRecordVersion"`
		}
		if !decodeTarget(body, &request, &request.TagID, pathID) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.PermanentlyDeleteTag(request.CommandID, request.TagID, request.ExpectedRecordVersion)
	case "sync.identity":
		result, err = repo.SyncIdentity()
	case "sync.adopt-replica":
		var request struct {
			ReplicaID  string  `json:"replicaId"`
			PullCursor *string `json:"pullCursor"`
		}
		if !decode(body, &request) || request.ReplicaID == "" {
			return nil, ErrInvalidRequest
		}
		err = repo.AdoptReplica(request.ReplicaID, request.PullCursor)
		result = map[string]bool{"applied": err == nil}
	case "sync.baseline":
		var request struct {
			Limit int `json:"limit"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.SeedSyncBaseline(request.Limit)
	case "sync.image.validate":
		var request struct {
			Name string `json:"name"`
			Data []byte `json:"data"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result = workspace.ValidSyncImage(request.Name, request.Data)
	case "sync.checkpoint":
		var request workspace.CheckpointRequest
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.CheckpointPage(request)
	case "notes.history":
		var q workspace.NoteHistoryRequest
		if !decode(body, &q) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.NoteHistory(q)
	case "sync.claim":
		var q struct {
			Limit int `json:"limit"`
		}
		if !decode(body, &q) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.ClaimSyncOperations(q.Limit)
	case "sync.outbox":
		var request struct {
			Limit int `json:"limit"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.PendingSyncOperations(request.Limit)
	case "sync.ack":
		var request struct {
			OperationID string `json:"operationId"`
			Revision    int64  `json:"revision"`
		}
		if !decodeTarget(body, &request, &request.OperationID, pathID) || request.OperationID == "" {
			return nil, ErrInvalidRequest
		}
		err = repo.AcknowledgeSyncOperation(request.OperationID, request.Revision)
		result = map[string]bool{"applied": err == nil}
	case "sync.defer":
		var request struct {
			OperationID string `json:"operationId"`
			Message     string `json:"message"`
		}
		if !decodeTarget(body, &request, &request.OperationID, pathID) || request.OperationID == "" {
			return nil, ErrInvalidRequest
		}
		err = repo.DeferSyncOperation(request.OperationID, request.Message)
		result = map[string]bool{"applied": err == nil}
	case "sync.cursor":
		var cursor *string
		cursor, err = repo.SyncCursor()
		result = map[string]*string{"cursor": cursor}
	case "sync.stage":
		var request workspace.SyncPullBatch
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		err = repo.StageRemoteSyncBatch(request)
		result = map[string]bool{"applied": err == nil}
	case "sync.apply-core":
		var request struct {
			Limit int `json:"limit"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.ApplyStagedCoreSync(request.Limit)
	case "sync.runtime-status":
		var request struct {
			Message *string `json:"message"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		err = repo.RecordSyncRuntimeStatus(request.Message)
		result = map[string]bool{"applied": err == nil}
	case "statistics.habits":
		var query workspace.HabitStatisticsQuery
		if !decode(body, &query) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.HabitStatistics(query)
	case "habits.list":
		var request struct {
			Start string `json:"start"`
			End   string `json:"end"`
			workspace.HabitScope
			StatisticsRange string `json:"statisticsRange"`
			StatisticsEnd   string `json:"statisticsEnd"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.ScopedHabitPage(request.Start, request.End, request.StatisticsRange, request.StatisticsEnd, request.HabitScope)
	case "habits.create":
		var request struct {
			FreeEdition bool                 `json:"freeEdition"`
			CommandID   string               `json:"commandId"`
			Payload     workspace.HabitInput `json:"payload"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		if request.FreeEdition {
			r, ok := repo.(*workspace.Repository)
			if !ok {
				return nil, ErrInvalidRequest
			}
			repo = r.ForFreeEdition()
		}
		result, err = repo.CreateHabit(request.CommandID, request.Payload)
	case "habits.update":
		var request struct {
			FreeEdition           bool                 `json:"freeEdition"`
			CommandID             string               `json:"commandId"`
			HabitID               string               `json:"habitId"`
			ExpectedRecordVersion int64                `json:"expectedRecordVersion"`
			Payload               workspace.HabitInput `json:"payload"`
		}
		if !decodeTarget(body, &request, &request.HabitID, pathID) {
			return nil, ErrInvalidRequest
		}
		if request.FreeEdition {
			r, ok := repo.(*workspace.Repository)
			if !ok {
				return nil, ErrInvalidRequest
			}
			repo = r.ForFreeEdition()
		}
		result, err = repo.UpdateHabit(request.CommandID, request.HabitID, request.ExpectedRecordVersion, request.Payload)
	case "habits.lifecycle":
		var request struct {
			FreeEdition           bool   `json:"freeEdition"`
			CommandID             string `json:"commandId"`
			HabitID               string `json:"habitId"`
			ExpectedRecordVersion int64  `json:"expectedRecordVersion"`
			Archived              bool   `json:"archived"`
		}
		if !decodeTarget(body, &request, &request.HabitID, pathID) {
			return nil, ErrInvalidRequest
		}
		if request.FreeEdition {
			r, ok := repo.(*workspace.Repository)
			if !ok {
				return nil, ErrInvalidRequest
			}
			repo = r.ForFreeEdition()
		}
		result, err = repo.SetHabitLifecycle(request.CommandID, request.HabitID, request.ExpectedRecordVersion, request.Archived)
	case "habits.restore", "habits.delete":
		var request struct {
			FreeEdition           bool   `json:"freeEdition"`
			CommandID             string `json:"commandId"`
			HabitID               string `json:"habitId"`
			ExpectedRecordVersion int64  `json:"expectedRecordVersion"`
		}
		if !decodeTarget(body, &request, &request.HabitID, pathID) {
			return nil, ErrInvalidRequest
		}
		if request.FreeEdition {
			r, ok := repo.(*workspace.Repository)
			if !ok {
				return nil, ErrInvalidRequest
			}
			repo = r.ForFreeEdition()
		}
		if operation == "habits.restore" {
			result, err = repo.RestoreHabit(request.CommandID, request.HabitID, request.ExpectedRecordVersion)
		} else {
			result, err = repo.PermanentlyDeleteHabit(request.CommandID, request.HabitID, request.ExpectedRecordVersion)
		}
	case "habits.checkin":
		var request struct {
			Expected  *workspace.HabitCheckinExpectation `json:"expected"`
			CommandID string                             `json:"commandId"`
			HabitID   string                             `json:"habitId"`
			Date      string                             `json:"date"`
			Value     float64                            `json:"value"`
			Note      string                             `json:"note"`
		}
		if !decode(body, &request) {
			return nil, ErrInvalidRequest
		}
		result, err = repo.SetHabitCheckinChecked(request.CommandID, request.HabitID, request.Date, request.Value, request.Note, request.Expected)
	case "notes.document.get":
		var request struct {
			NoteID string `json:"noteId"`
		}
		if !decodeTarget(body, &request, &request.NoteID, pathID) || request.NoteID == "" {
			return nil, ErrInvalidRequest
		}
		result, err = repo.LoadNoteDocument(request.NoteID)
	case "notes.document.save":
		var request struct {
			CommandID string `json:"commandId"`
			NoteID    string `json:"noteId"`
			workspace.NoteChanges
			ExpectedRevision int64          `json:"expectedRevision"`
			Document         map[string]any `json:"document"`
		}
		if !decodeTarget(body, &request, &request.NoteID, pathID) || request.CommandID == "" || request.NoteID == "" {
			return nil, ErrInvalidRequest
		}
		result, err = repo.SaveNoteDocument(request.CommandID, request.NoteID, request.ExpectedRevision, request.Document, request.NoteChanges)
	default:
		return nil, ErrUnsupported
	}

	return result, err
}
func decodeTarget(body io.Reader, target any, id *string, pathID string) bool {
	if !decode(body, target) {
		return false
	}
	if pathID != "" {
		if *id != "" {
			return false
		}
		*id = pathID
	}
	return true
}
func decode(body io.Reader, target any) bool {
	decoder := json.NewDecoder(body)
	decoder.DisallowUnknownFields()
	return decoder.Decode(target) == nil && decoder.Decode(&struct{}{}) == io.EOF
}
