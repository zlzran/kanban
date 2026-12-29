package server

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"yishankanban/kernel/internal/dispatch"

	"yishankanban/kernel/internal/protocol"
	"yishankanban/kernel/internal/workspace"
)

type fakeWorkspace struct{ dispatch.DeviceOperations }

func (fakeWorkspace) Writable() bool { return false }

func (fakeWorkspace) ListProjects(_ *workspace.ProjectCursor, _ int, _ bool) (workspace.ProjectPage, error) {
	return workspace.ProjectPage{Items: []workspace.Project{{ID: "project-1", Title: "Project"}}}, nil
}

func (fakeWorkspace) ListKanbanShells(projectID string) ([]workspace.KanbanShell, error) {
	return []workspace.KanbanShell{{ID: "kanban-1", ProjectID: projectID, Title: "Inbox"}}, nil
}

func (fakeWorkspace) ListRootCards(request workspace.CardPageRequest) (workspace.CardPage, error) {
	return workspace.CardPage{KanbanID: request.KanbanID, Cards: []workspace.Card{{ID: "card-1", BoardID: request.KanbanID}}}, nil
}
func (fakeWorkspace) LoadCalendarCards(workspace.CalendarCardQuery) (workspace.GlobalCardPage, error) {
	return workspace.GlobalCardPage{Cards: []workspace.Card{}, Kanbans: []workspace.KanbanShell{}}, nil
}
func (fakeWorkspace) LoadScheduleCards(workspace.ScheduleCardQuery) (workspace.GlobalCardPage, error) {
	return workspace.GlobalCardPage{}, nil
}
func (fakeWorkspace) LoadOverdueCards(workspace.OverdueCardQuery) (workspace.GlobalCardPage, error) {
	return workspace.GlobalCardPage{}, nil
}
func (fakeWorkspace) LoadImportantCards(workspace.ImportantCardQuery) (workspace.GlobalCardPage, error) {
	return workspace.GlobalCardPage{}, nil
}
func (fakeWorkspace) LoadNowCards(workspace.NowCardQuery) (workspace.NowCardPage, error) {
	return workspace.NowCardPage{}, nil
}
func (fakeWorkspace) LoadTagCards(workspace.TagCardQuery) (workspace.GlobalCardPage, error) {
	return workspace.GlobalCardPage{}, nil
}
func (fakeWorkspace) CountTagCards(workspace.TagCardQuery) (int64, error) { return 0, nil }
func (fakeWorkspace) ListTags() ([]workspace.Tag, error)                  { return nil, nil }
func (fakeWorkspace) LoadProjectStatusCards(workspace.ProjectStatusCardQuery) (workspace.GlobalCardPage, error) {
	return workspace.GlobalCardPage{}, nil
}
func (fakeWorkspace) SearchWorkspace(workspace.SearchRequest) (workspace.SearchPage, error) {
	return workspace.SearchPage{}, nil
}
func (fakeWorkspace) ListChildCards(string, *workspace.CardCursor, int, *workspace.CardPageQuery) (workspace.CardPage, error) {
	return workspace.CardPage{}, nil
}
func (fakeWorkspace) LoadHierarchySummary(string) (workspace.HierarchySummary, error) {
	return workspace.HierarchySummary{}, nil
}
func (fakeWorkspace) LoadHierarchyStatistics([]string, string) (map[string]workspace.HierarchyStatistics, error) {
	return map[string]workspace.HierarchyStatistics{}, nil
}
func (fakeWorkspace) LoadKanbanStatistics([]string) (map[string]workspace.KanbanStatistics, error) {
	return map[string]workspace.KanbanStatistics{}, nil
}
func (fakeWorkspace) HasActiveProjectNotes(string) (bool, error) { return false, nil }
func (fakeWorkspace) LoadWorkspaceSummary() (workspace.WorkspaceSummary, error) {
	return workspace.WorkspaceSummary{}, nil
}
func (fakeWorkspace) LoadDeletionImpact(string, string) (workspace.DeletionImpact, error) {
	return workspace.DeletionImpact{}, nil
}
func (fakeWorkspace) LoadDataManagementPage(string, int, string, string, *workspace.DataManagementCursor) (workspace.DataManagementPage, error) {
	return workspace.DataManagementPage{}, nil
}
func (fakeWorkspace) LoadCardEntities([]string) ([]workspace.Card, error) {
	return []workspace.Card{}, nil
}
func (fakeWorkspace) LoadProjectCardPath(string) (*workspace.ProjectCardPath, error) { return nil, nil }
func (fakeWorkspace) LoadCardContext(string) (*workspace.CardLoadContext, error)     { return nil, nil }
func (fakeWorkspace) LoadCardExecutionContext(string, bool) (*workspace.CardExecutionContext, error) {
	return nil, nil
}
func (fakeWorkspace) LoadCardExecutionContexts([]string) (map[string]workspace.CardExecutionContext, error) {
	return map[string]workspace.CardExecutionContext{}, nil
}
func (fakeWorkspace) LoadSyncConflicts(int) (workspace.SyncConflictPage, error) {
	return workspace.SyncConflictPage{}, nil
}
func (fakeWorkspace) LoadSyncStatus() (workspace.SyncStatusSummary, error) {
	return workspace.SyncStatusSummary{}, nil
}
func (fakeWorkspace) ResolveSyncConflict(string, string) (*workspace.SyncEntityChange, error) {
	return nil, nil
}
func (fakeWorkspace) SearchReferenceTargets(string, int) ([]workspace.ReferenceTarget, error) {
	return []workspace.ReferenceTarget{}, nil
}
func (fakeWorkspace) LoadBacklinks(string, string) ([]workspace.EntityBacklink, error) {
	return []workspace.EntityBacklink{}, nil
}
func (fakeWorkspace) LoadCardReferences(string) ([]workspace.CardReference, error) {
	return []workspace.CardReference{}, nil
}
func (fakeWorkspace) ResolveReferenceTarget(string, string) (*workspace.ReferenceLocation, error) {
	return nil, nil
}
func (fakeWorkspace) SetCardReferenceCommand(string, string, string, string, bool, string) (bool, error) {
	return true, nil
}
func (fakeWorkspace) LoadAppState(string) (map[string]any, error) { return map[string]any{}, nil }
func (fakeWorkspace) PatchAppStateChecked(string, string, map[string]any, map[string]any) (bool, error) {
	return true, nil
}
func (fakeWorkspace) ListDueRecurrenceRules(string, string, int) ([]workspace.DueRecurrenceRule, error) {
	return []workspace.DueRecurrenceRule{}, nil
}
func (fakeWorkspace) LoadTaskStatistics(workspace.TaskStatisticsRequest) (workspace.TaskStatisticsSummary, error) {
	return workspace.TaskStatisticsSummary{}, nil
}
func (fakeWorkspace) LoadFocusStatistics(workspace.FocusStatisticsRequest) (workspace.FocusStatisticsSummary, error) {
	return workspace.FocusStatisticsSummary{}, nil
}
func (fakeWorkspace) AssignFocus(workspace.FocusAssignment) (workspace.FocusRecord, error) {
	return workspace.FocusRecord{}, nil
}
func (fakeWorkspace) RecordFocusCredit(string, workspace.FocusRecord) (workspace.FocusCreditResult, error) {
	return workspace.FocusCreditResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) SaveFocusState(string, *workspace.FocusState) (workspace.FocusStateResult, error) {
	return workspace.FocusStateResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) FocusChoices(string, string, int) ([]workspace.FocusChoice, error) {
	return []workspace.FocusChoice{}, nil
}
func (fakeWorkspace) CompleteFocusSession(string, workspace.FocusCompletion) (workspace.FocusCreditResult, error) {
	return workspace.FocusCreditResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) SyncIdentity() (workspace.SyncIdentity, error) {
	return workspace.SyncIdentity{}, nil
}
func (fakeWorkspace) SeedSyncBaseline(int) (bool, error) { return false, nil }
func (fakeWorkspace) CheckpointPage(workspace.CheckpointRequest) (workspace.CheckpointPage, error) {
	return workspace.CheckpointPage{}, nil
}
func (fakeWorkspace) NoteHistory(workspace.NoteHistoryRequest) (workspace.HistoryPage, error) {
	return workspace.HistoryPage{}, nil
}
func (fakeWorkspace) ClaimSyncOperations(int) ([]workspace.SyncOperation, error) {
	return []workspace.SyncOperation{}, nil
}
func (fakeWorkspace) PendingSyncOperations(int) ([]workspace.SyncOperation, error) { return nil, nil }
func (fakeWorkspace) AcknowledgeSyncOperation(string, int64) error                 { return workspace.ErrReadOnly }
func (fakeWorkspace) DeferSyncOperation(string, string) error                      { return workspace.ErrReadOnly }
func (fakeWorkspace) SyncCursor() (*string, error)                                 { return nil, nil }
func (fakeWorkspace) StageRemoteSyncBatch(workspace.SyncPullBatch) error {
	return workspace.ErrReadOnly
}
func (fakeWorkspace) ApplyStagedCoreSync(int) (workspace.SyncApplyResult, error) {
	return workspace.SyncApplyResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) RecordSyncRuntimeStatus(*string) error { return workspace.ErrReadOnly }
func (fakeWorkspace) LoadCardReminderSettings(string) ([]workspace.ReminderSpec, error) {
	return nil, nil
}
func (fakeWorkspace) SaveReminderCommand(string, string, []workspace.ReminderSpec) ([]workspace.Reminder, error) {
	return nil, nil
}
func (fakeWorkspace) HabitStatistics(workspace.HabitStatisticsQuery) (workspace.HabitSummary, error) {
	return workspace.HabitSummary{}, nil
}
func (fakeWorkspace) ScopedHabitPage(string, string, string, string, workspace.HabitScope) (workspace.HabitPage, error) {
	return workspace.HabitPage{}, nil
}
func (fakeWorkspace) CreateHabit(string, workspace.HabitInput) (workspace.HabitMutationResult, error) {
	return workspace.HabitMutationResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) UpdateHabit(string, string, int64, workspace.HabitInput) (workspace.HabitMutationResult, error) {
	return workspace.HabitMutationResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) SetHabitLifecycle(string, string, int64, bool) (workspace.HabitMutationResult, error) {
	return workspace.HabitMutationResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) RestoreHabit(string, string, int64) (workspace.HabitMutationResult, error) {
	return workspace.HabitMutationResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) PermanentlyDeleteHabit(string, string, int64) (workspace.HabitMutationResult, error) {
	return workspace.HabitMutationResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) SetHabitCheckinChecked(string, string, string, float64, string, *workspace.HabitCheckinExpectation) (workspace.HabitCheckinMutationResult, error) {
	return workspace.HabitCheckinMutationResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) LoadNoteDocument(string) (workspace.NoteDocument, error) {
	return workspace.NoteDocument{}, workspace.ErrNotFound
}
func (fakeWorkspace) SaveNoteDocument(string, string, int64, map[string]any, ...workspace.NoteChanges) (workspace.NoteDocumentMutationResult, error) {
	return workspace.NoteDocumentMutationResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) CreateTag(string, workspace.Tag) (workspace.TagMutationResult, error) {
	return workspace.TagMutationResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) PatchTag(string, string, int64, map[string]any) (workspace.TagMutationResult, error) {
	return workspace.TagMutationResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) PermanentlyDeleteTag(string, string, int64) (workspace.TagMutationResult, error) {
	return workspace.TagMutationResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) CreateProject(string, workspace.Project) (workspace.ProjectMutationResult, error) {
	return workspace.ProjectMutationResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) PatchProject(string, string, int64, map[string]any) (workspace.ProjectMutationResult, error) {
	return workspace.ProjectMutationResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) PermanentlyDeleteProject(string, string, int64) (workspace.ProjectMutationResult, error) {
	return workspace.ProjectMutationResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) CreateKanban(string, workspace.KanbanShell) (workspace.KanbanMutationResult, error) {
	return workspace.KanbanMutationResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) PatchKanban(string, string, int64, map[string]any) (workspace.KanbanMutationResult, error) {
	return workspace.KanbanMutationResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) PermanentlyDeleteKanban(string, string, int64) (workspace.KanbanMutationResult, error) {
	return workspace.KanbanMutationResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) NoteSnapshots([]string) ([]map[string]any, error) { return nil, nil }
func (fakeWorkspace) MutateWorkspace(string, workspace.WorkspaceMutations) (workspace.WorkspaceResult, error) {
	return workspace.WorkspaceResult{}, nil
}
func (fakeWorkspace) MutateTaskCards(string, workspace.TaskMutations) (workspace.CardBatchMutationResult, error) {
	return workspace.CardBatchMutationResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) CreateTaskCards(string, []workspace.Card) (workspace.CardBatchMutationResult, error) {
	return workspace.CardBatchMutationResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) PatchTaskCard(string, string, int64, map[string]any) (workspace.CardMutationResult, error) {
	return workspace.CardMutationResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) ExpandRecurrenceRule(string, string, int64, string, int) (workspace.CardBatchMutationResult, error) {
	return workspace.CardBatchMutationResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) ReorderTaskCards(string, []workspace.CardPosition) (workspace.CardPositionMutationResult, error) {
	return workspace.CardPositionMutationResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) RestoreTaskCard(string, string, int64) (workspace.CardLifecycleMutationResult, error) {
	return workspace.CardLifecycleMutationResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) PermanentlyDeleteTaskCard(string, string, int64) (workspace.CardLifecycleMutationResult, error) {
	return workspace.CardLifecycleMutationResult{}, workspace.ErrReadOnly
}
func (fakeWorkspace) ListEvents(int64, int) ([]workspace.ChangeEvent, error) {
	return []workspace.ChangeEvent{}, nil
}
func (fakeWorkspace) CurrentEventSequence() (int64, error) { return 0, nil }

type fakeWritableWorkspace struct{ fakeWorkspace }

func (fakeWritableWorkspace) Writable() bool { return true }
func (fakeWritableWorkspace) CreateTag(commandID string, tag workspace.Tag) (workspace.TagMutationResult, error) {
	event := &workspace.ChangeEvent{Sequence: 1, EventID: "event-1", EntityType: "tag", EntityID: tag.ID, Operation: "created"}
	return workspace.TagMutationResult{Tag: tag, Event: event}, nil
}

func TestHealthRequiresLaunchToken(t *testing.T) {
	request := httptest.NewRequest(http.MethodGet, "/v1/health", nil)
	response := httptest.NewRecorder()
	New(Config{Token: "secret", KernelVersion: "test"}).ServeHTTP(response, request)

	if response.Code != http.StatusUnauthorized {
		t.Fatalf("expected %d, got %d", http.StatusUnauthorized, response.Code)
	}
	var result protocol.Failure
	if err := json.NewDecoder(response.Body).Decode(&result); err != nil {
		t.Fatal(err)
	}
	if result.OK || result.Error.Code != "unauthorized" {
		t.Fatalf("unexpected response: %#v", result)
	}
}

func TestHealthNegotiatesVersionWithoutOpeningWorkspace(t *testing.T) {
	request := httptest.NewRequest(http.MethodGet, "/v1/health", nil)
	request.Header.Set("Authorization", "Bearer secret")
	response := httptest.NewRecorder()
	New(Config{Token: "secret", KernelVersion: "0.1.0"}).ServeHTTP(response, request)

	if response.Code != http.StatusOK {
		t.Fatalf("expected %d, got %d", http.StatusOK, response.Code)
	}
	var result protocol.Success[protocol.Health]
	if err := json.NewDecoder(response.Body).Decode(&result); err != nil {
		t.Fatal(err)
	}
	if !result.OK || result.Data.ProtocolVersion != 1 || result.Data.WorkspaceOpen {
		t.Fatalf("unexpected response: %#v", result)
	}
	if len(result.Data.Capabilities) != 0 {
		t.Fatalf("unimplemented capabilities must not be advertised: %#v", result.Data.Capabilities)
	}
}

func TestHealthRejectsOtherMethods(t *testing.T) {
	request := httptest.NewRequest(http.MethodPost, "/v1/health", nil)
	request.Header.Set("Authorization", "Bearer secret")
	response := httptest.NewRecorder()
	New(Config{Token: "secret", KernelVersion: "test"}).ServeHTTP(response, request)

	if response.Code != http.StatusMethodNotAllowed {
		t.Fatalf("expected %d, got %d", http.StatusMethodNotAllowed, response.Code)
	}
}

func TestReadEndpointsRequireAnOpenWorkspace(t *testing.T) {
	request := httptest.NewRequest(http.MethodGet, "/v1/projects", nil)
	request.Header.Set("Authorization", "Bearer secret")
	response := httptest.NewRecorder()
	New(Config{Token: "secret", KernelVersion: "test"}).ServeHTTP(response, request)
	if response.Code != http.StatusConflict {
		t.Fatalf("expected %d, got %d", http.StatusConflict, response.Code)
	}
}

func TestOpenWorkspaceAdvertisesAndServesReadCapability(t *testing.T) {
	handler := New(Config{Token: "secret", KernelVersion: "test", Workspace: fakeWorkspace{}})
	healthRequest := httptest.NewRequest(http.MethodGet, "/v1/health", nil)
	healthRequest.Header.Set("Authorization", "Bearer secret")
	healthResponse := httptest.NewRecorder()
	handler.ServeHTTP(healthResponse, healthRequest)
	var health protocol.Success[protocol.Health]
	if err := json.NewDecoder(healthResponse.Body).Decode(&health); err != nil {
		t.Fatal(err)
	}
	if !health.Data.WorkspaceOpen || len(health.Data.Capabilities) != 1 || health.Data.Capabilities[0] != protocol.FeatureWorkspaceRead {
		t.Fatalf("unexpected capabilities: %#v", health.Data)
	}

	projectRequest := httptest.NewRequest(http.MethodGet, "/v1/projects?limit=10", nil).WithContext(context.Background())
	projectRequest.Header.Set("Authorization", "Bearer secret")
	projectResponse := httptest.NewRecorder()
	handler.ServeHTTP(projectResponse, projectRequest)
	if projectResponse.Code != http.StatusOK {
		t.Fatalf("expected %d, got %d", http.StatusOK, projectResponse.Code)
	}
	var projects protocol.Success[workspace.ProjectPage]
	if err := json.NewDecoder(projectResponse.Body).Decode(&projects); err != nil {
		t.Fatal(err)
	}
	if len(projects.Data.Items) != 1 || projects.Data.Items[0].ID != "project-1" {
		t.Fatalf("unexpected project page: %#v", projects)
	}
}

func TestRootCardQueryUsesPathKanbanAndBoundedRequest(t *testing.T) {
	handler := New(Config{Token: "secret", KernelVersion: "test", Workspace: fakeWorkspace{}})
	body := bytes.NewBufferString(`{"cursor":null,"limit":30,"statuses":["in_progress"],"cardTypes":["task"],"now":"2026-01-01T00:00:00Z"}`)
	request := httptest.NewRequest(http.MethodPost, "/v1/kanbans/kanban-1/root-cards/query", body)
	request.Header.Set("Authorization", "Bearer secret")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("expected %d, got %d: %s", http.StatusOK, response.Code, response.Body.String())
	}
	var result protocol.Success[workspace.CardPage]
	if err := json.NewDecoder(response.Body).Decode(&result); err != nil {
		t.Fatal(err)
	}
	if result.Data.KanbanID != "kanban-1" || len(result.Data.Cards) != 1 || result.Data.Cards[0].ID != "card-1" {
		t.Fatalf("unexpected card page: %#v", result.Data)
	}
}

func TestWritableWorkspaceAdvertisesAndServesMutationCommands(t *testing.T) {
	handler := New(Config{Token: "secret", KernelVersion: "test", Workspace: fakeWritableWorkspace{}})
	healthRequest := httptest.NewRequest(http.MethodGet, "/v1/health", nil)
	healthRequest.Header.Set("Authorization", "Bearer secret")
	healthResponse := httptest.NewRecorder()
	handler.ServeHTTP(healthResponse, healthRequest)
	var health protocol.Success[protocol.Health]
	if err := json.NewDecoder(healthResponse.Body).Decode(&health); err != nil {
		t.Fatal(err)
	}
	if len(health.Data.Capabilities) != 9 || health.Data.Capabilities[1] != protocol.FeatureTagWrite ||
		health.Data.Capabilities[2] != protocol.FeatureProjectWrite || health.Data.Capabilities[3] != protocol.FeatureKanbanWrite || health.Data.Capabilities[4] != protocol.FeatureCardWrite || health.Data.Capabilities[5] != protocol.FeatureHabitWrite || health.Data.Capabilities[6] != protocol.FeatureEvents || health.Data.Capabilities[7] != protocol.FeatureSync || health.Data.Capabilities[8] != protocol.FeatureNoteBlocks {
		t.Fatalf("unexpected write capabilities: %#v", health.Data.Capabilities)
	}
	body := bytes.NewBufferString(`{"commandId":"command-create-1","payload":{"id":"tag-1","title":"Tag","titleAutoGenerated":false,"parentId":null,"sort":1,"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z","deletedAt":null,"recordVersion":1,"syncRevision":0}}`)
	request := httptest.NewRequest(http.MethodPost, "/v1/tags", body)
	request.Header.Set("Authorization", "Bearer secret")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("expected tag command success, got %d: %s", response.Code, response.Body.String())
	}
}

func TestDispatchRejectsConflictingPathAndMalformedBody(t *testing.T) {
	handler := New(Config{Token: "secret", Workspace: fakeWorkspace{}})
	for _, body := range []string{
		`{"kanbanId":"other","limit":30}`,
		`{"limit":30}{}`,
		`{"unknown":true}`,
		`{"now":"` + string(bytes.Repeat([]byte("x"), 64*1024)) + `"}`,
	} {
		request := httptest.NewRequest(http.MethodPost, "/v1/kanbans/kanban-1/root-cards/query", bytes.NewBufferString(body))
		request.Header.Set("Authorization", "Bearer secret")
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != http.StatusBadRequest {
			t.Fatalf("unexpected response %d: %s", response.Code, response.Body.String())
		}
	}
}

func (fakeWorkspace) PrivacyAccess(workspace.PrivacyRequest) (workspace.PrivacyState, error) {
	return workspace.PrivacyState{}, workspace.ErrInvalidAppState
}

func (fakeWorkspace) FocusHistory(workspace.FocusHistoryQuery) ([]workspace.FocusJournalEntry, error) {
	return nil, nil
}

func (fakeWorkspace) CalendarPreviews(workspace.CalendarPreviewQuery) (workspace.CalendarForecast, error) {
	return workspace.CalendarForecast{}, nil
}
func (fakeWorkspace) NoteSearchFields([]string) (map[string]any, error) { return nil, nil }
