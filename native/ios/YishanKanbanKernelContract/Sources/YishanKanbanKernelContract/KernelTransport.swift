import Foundation

public protocol KernelTransport: Sendable {
  func open(workspacePath: String, writable: Bool) async throws
  func close() async
  func call(operation: String, request: Data) async throws -> Data
}

public enum KernelTransportError: Error, Equatable {
  case invalidUTF8
  case unavailable
}

public actor KernelClient {
  private let transport: any KernelTransport
  private let encoder = JSONEncoder()
  private let decoder = JSONDecoder()

  public init(transport: any KernelTransport) { self.transport = transport }

  public func open(workspacePath: String, writable: Bool) async throws {
    try await transport.open(workspacePath: workspacePath, writable: writable)
  }

  public func close() async { await transport.close() }

  public func health() async throws -> KernelHealth {
    try await call(operation: "health", request: EmptyRequest())
  }

  public func listProjects(cursor: ProjectCursor? = nil, limit: Int64 = 30,
                           includeArchived: Bool = false) async throws -> ProjectPage {
    try await call(operation: "projects.list", request: ProjectListRequest(
      cursor: cursor, limit: limit, includeArchived: includeArchived))
  }

  public func listKanbans(projectId: String) async throws -> KanbanShells {
    try await call(operation: "kanbans.list", request: KanbanListRequest(projectId: projectId))
  }

  public func listRootCards(request: CardPageRequest) async throws -> CardPage {
    try await call(operation: "cards.root.list", request: request)
  }

  public func listSystemInboxCards(request: InboxCardPageRequest) async throws -> CardPage {
    try await call(operation: "inbox.cards.list", request: request)
  }

  public func listCalendarCards(request: CalendarCardQuery) async throws -> GlobalCardPage {
    try await call(operation: "calendar.cards.list", request: request)
  }

  public func listScheduleCards(request: ScheduleCardQuery) async throws -> GlobalCardPage {
    try await call(operation: "schedule.cards.list", request: request)
  }

  public func listOverdueCards(request: OverdueCardQuery) async throws -> GlobalCardPage {
    try await call(operation: "overdue.cards.list", request: request)
  }
  public func listImportantCards(request: ImportantCardQuery) async throws -> GlobalCardPage { try await call(operation: "important.cards.list", request: request) }
  public func listNowCards(request: NowCardQuery) async throws -> NowCardPage { try await call(operation: "now.cards.list", request: request) }
  public func listTagCards(request: TagCardQuery) async throws -> GlobalCardPage { try await call(operation: "tags.cards.list", request: request) }
  public func countTagCards(request: TagCardQuery) async throws -> Int64 {
    let result: CountResult = try await call(operation: "tags.cards.count", request: request); return result.count
  }
  public func listTags() async throws -> [Tag] { try await call(operation: "tags.list", request: EmptyKernelRequest()) }
  public func listProjectStatusCards(request: ProjectStatusCardQuery) async throws -> GlobalCardPage {
    try await call(operation: "project-status.cards.list", request: request)
  }
  public func searchWorkspace(request: SearchRequest) async throws -> SearchPage {
    try await call(operation: "search.query", request: request)
  }
  public func listChildCards(cardId: String, cursor: CardPageCursor?, limit: Int, statuses: [String], cardTypes: [String], now: String) async throws -> CardPage {
    try await call(operation: "cards.children.list", request: ChildCardsRequest(cardId: cardId, cursor: cursor, limit: limit,
      query: ChildCardsFilter(statuses: statuses, cardTypes: cardTypes, now: now)))
  }
  public func hierarchySummary(cardId: String) async throws -> HierarchySummary {
    try await call(operation: "cards.hierarchy.summary", request: EntityIdRequest(cardId: cardId))
  }
  public func hierarchyStatistics(cardIds: [String], now: String) async throws -> [String: HierarchyStatistics] {
    try await call(operation: "cards.hierarchy.statistics", request: HierarchyStatisticsRequest(cardIds: cardIds, now: now))
  }
  public func kanbanStatistics(kanbanIds: [String]) async throws -> [String: KanbanStatistics] {
    try await call(operation: "kanbans.statistics", request: KanbanStatisticsRequest(boardIds: kanbanIds))
  }
  public func hasActiveProjectNotes(projectId: String) async throws -> Bool {
    let result: ExistsResult = try await call(operation: "projects.has-active-notes", request: ProjectIdRequest(projectId: projectId)); return result.exists
  }
  public func workspaceSummary() async throws -> WorkspaceSummary {
    try await call(operation: "workspace.summary", request: EmptyKernelRequest())
  }
  public func projectQuotaCardCount(projectId: String) async throws -> Int64 {
    let result: CountResult = try await call(operation: "projects.quota-card-count",
      request: ProjectIdRequest(projectId: projectId))
    return result.count
  }
  public func deletionImpact(type: String, id: String) async throws -> DeletionImpact {
    try await call(operation: "data-management.deletion-impact", request: DeletionImpactRequest(type: type, id: id))
  }
  public func dataManagementPage(lifecycle: String, limit: Int, locateType: String = "", locateId: String = "") async throws -> DataManagementPage {
    try await call(operation: "data-management.list", request: DataManagementPageRequest(lifecycle: lifecycle, limit: limit, locateType: locateType, locateId: locateId))
  }
  public func cardEntities(cardIds: [String]) async throws -> [BoardCard] { try await call(operation: "cards.entities.list", request: CardIdsRequest(cardIds: cardIds)) }
  public func cardContext(cardId: String) async throws -> JSONValue { try await call(operation: "cards.context.get", request: EntityIdRequest(cardId: cardId)) }
  public func cardExecutionContext(cardId: String) async throws -> JSONValue { try await call(operation: "cards.execution-context.get", request: EntityIdRequest(cardId: cardId)) }
  public func cardExecutionContexts(cardIds: [String]) async throws -> JSONValue { try await call(operation: "cards.execution-contexts.list", request: CardIdsRequest(cardIds: cardIds)) }
  public func syncConflicts(limit: Int = 50) async throws -> IOSSyncConflictPage { try await call(operation: "sync.conflicts.list", request: LimitRequest(limit: limit)) }
  public func syncStatus() async throws -> JSONValue { try await call(operation: "sync.status", request: EmptyKernelRequest()) }
  public func resolveSyncConflict(id: String, resolution: String) async throws -> SyncEntityChange? {
    try await call(operation: "sync.conflicts.resolve", request: SyncConflictResolutionRequest(id: id, resolution: resolution))
  }
  public func searchReferenceTargets(query: String, limit: Int) async throws -> [ReferenceTarget] { try await call(operation: "references.targets.search", request: ReferenceSearchRequest(query: query, limit: limit)) }
  public func backlinks(targetType: String, targetId: String) async throws -> [EntityBacklink] { try await call(operation: "references.backlinks.list", request: ReferenceTargetRequest(targetType: targetType, targetId: targetId)) }
  public func cardReferences(cardId: String) async throws -> [CardReference] { try await call(operation: "references.card.list", request: EntityIdRequest(cardId: cardId)) }
  public func resolveReference(targetType: String, targetId: String) async throws -> ReferenceLocation? { try await call(operation: "references.resolve", request: ReferenceTargetRequest(targetType: targetType, targetId: targetId)) }
  public func setCardReference(cardId: String, targetType: String, targetId: String, add: Bool) async throws -> Bool { let result: AppliedResponse = try await call(operation: "references.card.set", request: SetReferenceRequest(cardId: cardId, targetType: targetType, targetId: targetId, add: add)); return result.applied }
  public func loadAppState(key: String) async throws -> [String: JSONValue] { try await call(operation: "app-state.get", request: AppStateGetRequest(key: key)) }
  public func patchAppState(key: String, patch: [String: JSONValue]) async throws -> Bool { let result: AppliedResponse = try await call(operation: "app-state.patch", request: AppStatePatchRequest(key: key, patch: patch)); return result.applied }

  public func recentEvents(limit: Int = 200) async throws -> [KernelChangeEvent] {
    let cursor: EventCursorResponse = try await call(operation: "events.cursor", request: EmptyKernelRequest())
    return try await call(operation: "events.list",
      request: EventListRequest(after: max(0, cursor.sequence - Int64(limit)), limit: limit))
  }

  public func focusState() async throws -> IOSFocusState? {
    try await call(operation: "focus.state.get", request: EmptyKernelRequest())
  }

  public func saveFocusState(commandId: String, state: IOSFocusState?) async throws -> IOSFocusStateResult {
    try await call(operation: "focus.state.save", request: FocusStateSaveRequest(commandId: commandId, payload: state))
  }

  public func completeFocus(commandId: String, completion: IOSFocusCompletion) async throws -> IOSFocusCreditResult {
    try await call(operation: "focus.complete", request: FocusCompletionRequest(commandId: commandId, payload: completion))
  }

  public func cardReminderSettings(cardId: String) async throws -> [IOSReminderSpec] {
    try await call(operation: "reminders.card.get", request: ReminderCardRequest(cardId: cardId))
  }

  public func saveCardReminderSettings(cardId: String, specs: [IOSReminderSpec]) async throws -> [IOSReminder] {
    try await call(operation: "reminders.card.save", request: ReminderSaveRequest(cardId: cardId, payload: specs))
  }

  public func pendingReminders(limit: Int = 64) async throws -> [IOSPendingReminder] {
    try await call(operation: "reminders.pending.list", request: LimitRequest(limit: limit))
  }

  public func recordReminderActivity(_ input: IOSReminderActivityInput) async throws -> IOSReminderActivity {
    try await call(operation: "reminders.activity.record", request: input)
  }

  public func reminderActivity(limit: Int = 100) async throws -> IOSReminderActivityPage {
    try await call(operation: "reminders.activity.list", request: LimitRequest(limit: limit))
  }

  public func markReminderActivityRead() async throws -> Bool {
    let result: AppliedResponse = try await call(operation: "reminders.activity.read", request: EmptyKernelRequest())
    return result.applied
  }

  public func clearReminderActivity() async throws -> Bool {
    let result: AppliedResponse = try await call(operation: "reminders.activity.clear", request: EmptyKernelRequest())
    return result.applied
  }

  public func createCards(command: CreateCardsCommand) async throws -> CardBatchMutationResult {
    try await call(operation: "cards.create", request: command)
  }

  public func createProject(commandId: String, project: Project) async throws -> ProjectMutationResult {
    try await call(operation: "projects.create", request: ProjectCreateRequest(commandId: commandId, payload: project))
  }

  public func patchProject(commandId: String, projectId: String, expectedRecordVersion: Int64,
                           patch: [String: JSONValue]) async throws -> ProjectMutationResult {
    try await call(operation: "projects.patch", request: ProjectPatchRequest(commandId: commandId,
      projectId: projectId, expectedRecordVersion: expectedRecordVersion, payload: patch))
  }

  public func permanentlyDeleteProject(commandId: String, projectId: String,
                                        expectedRecordVersion: Int64) async throws -> ProjectMutationResult {
    try await call(operation: "projects.delete", request: ProjectDeleteRequest(commandId: commandId,
      projectId: projectId, expectedRecordVersion: expectedRecordVersion))
  }

  public func createKanban(commandId: String, kanban: KanbanShell) async throws -> KanbanMutationResult {
    try await call(operation: "kanbans.create", request: KanbanCreateRequest(commandId: commandId, payload: kanban))
  }

  public func patchKanban(commandId: String, kanbanId: String, expectedRecordVersion: Int64,
                          patch: [String: JSONValue]) async throws -> KanbanMutationResult {
    try await call(operation: "kanbans.patch", request: KanbanPatchRequest(commandId: commandId,
      kanbanId: kanbanId, expectedRecordVersion: expectedRecordVersion, payload: patch))
  }

  public func permanentlyDeleteKanban(commandId: String, kanbanId: String,
                                       expectedRecordVersion: Int64) async throws -> KanbanMutationResult {
    try await call(operation: "kanbans.delete", request: KanbanDeleteRequest(commandId: commandId,
      kanbanId: kanbanId, expectedRecordVersion: expectedRecordVersion))
  }

  public func patchCard(commandId: String, cardId: String, expectedRecordVersion: Int64,
                        patch: [String: JSONValue]) async throws -> CardMutationResult {
    try await call(operation: "cards.patch", request: CardPatchRequest(commandId: commandId,
      cardId: cardId, expectedRecordVersion: expectedRecordVersion, payload: patch))
  }

  public func permanentlyDeleteCard(commandId: String, cardId: String,
                                     expectedRecordVersion: Int64) async throws -> CardLifecycleMutationResult {
    try await call(operation: "cards.delete", request: CardVersionRequest(commandId: commandId,
      cardId: cardId, expectedRecordVersion: expectedRecordVersion))
  }

  public func restoreCard(commandId: String, cardId: String,
                          expectedRecordVersion: Int64) async throws -> CardLifecycleMutationResult {
    try await call(operation: "cards.restore", request: CardVersionRequest(commandId: commandId,
      cardId: cardId, expectedRecordVersion: expectedRecordVersion))
  }

  public func reorderCards(commandId: String, positions: [CardPosition]) async throws -> CardPositionMutationResult {
    try await call(operation: "cards.reorder", request: CardReorderRequest(commandId: commandId, payload: positions))
  }

  public func expandRecurrence(commandId: String, cardId: String, expectedRecordVersion: Int64,
                               at: String) async throws -> CardBatchMutationResult {
    try await call(operation: "cards.expand-recurrence", request: RecurrenceExpansionRequest(commandId: commandId,
      cardId: cardId, at: at, expectedRecordVersion: expectedRecordVersion))
  }

  public func createTag(commandId: String, tag: Tag) async throws -> TagMutationResult {
    try await call(operation: "tags.create", request: TagCreateRequest(commandId: commandId, payload: tag))
  }

  public func patchTag(commandId: String, tagId: String, expectedRecordVersion: Int64,
                       patch: [String: JSONValue]) async throws -> TagMutationResult {
    try await call(operation: "tags.patch", request: TagPatchRequest(commandId: commandId,
      tagId: tagId, expectedRecordVersion: expectedRecordVersion, payload: patch))
  }
  public func permanentlyDeleteTag(commandId: String, tagId: String,
                                   expectedRecordVersion: Int64) async throws -> TagMutationResult {
    try await call(operation: "tags.delete", request: TagDeleteRequest(commandId: commandId,
      tagId: tagId, expectedRecordVersion: expectedRecordVersion))
  }

  public func createTaskCard(kanbanId: String, title: String, content: String = "",
                             parentId: String? = nil, status: CardStatus = .inProgress,
                             tagIds: [String] = []) async throws -> BoardCard {
    let now = ISO8601DateFormatter().string(from: Date())
    let executionStatus: CardExecutionStatus = switch status {
    case .staged: .staged
    case .inProgress: .inProgress
    case .done: .done
    case .abandoned, .deleted: .paused
    }
    let card = BoardCard(id: UUID().uuidString.lowercased(), boardId: kanbanId, parentId: parentId,
      title: title, titleAutoGenerated: false, content: content, kind: "task", cardType: .task,
      contentMode: "plain", executionStatus: executionStatus, lifecycleStatus: .normal,
      generatedByRuleId: nil, sourceNoteId: nil, sourceNoteBlockId: nil, sourceNoteMissing: false,
      noteArchivedAt: nil, status: status, flagged: false,
      dueAt: nil, triggerAt: nil, availableAt: nil, startedAt: nil, repeatEnabled: false,
      repeatPaused: false, repeatPausedAt: nil, repeatInstance: false, isDirectory: false,
      repeatInterval: 1, repeatUnit: .day, repeatStart: nil, repeatWeekdays: [], repeatMonthDays: [],
      repeatAutoAbandonEnabled: false, repeatAutoAbandonAfter: 1, repeatDueEnabled: false,
      repeatDueInterval: 1, repeatDueUnit: .hour, repeatCycleInterval: nil, repeatCycleUnit: nil,
      tagIds: Array(Set(tagIds)).sorted(), childMode: "parallel", sort: -Date().timeIntervalSince1970, focusMinutes: 0,
      pomodoroCount: 0, statusBeforeDelete: nil,
      statusChangedAt: status == .inProgress ? nil : now, createdAt: now,
      updatedAt: now, recordVersion: nil, syncRevision: nil, directChildCount: 0, referenceCount: 0,
      reminderCount: 0)
    let result = try await createCards(command: CreateCardsCommand(commandId: UUID().uuidString.lowercased(), payload: [card]))
    guard let created = result.cards.first else { throw KernelTransportError.unavailable }
    return created
  }

  public func syncIdentity() async throws -> SyncIdentity {
    try await call(operation: "sync.identity", request: EmptyRequest())
  }

  public func adoptSyncReplica(_ replicaId: String, pullCursor: String? = nil) async throws {
    let _: AppliedResponse = try await call(operation: "sync.adopt-replica",
      request: AdoptReplicaRequest(replicaId: replicaId, pullCursor: pullCursor))
  }

  public func pendingSyncOperations(limit: Int64 = 100) async throws -> [SyncOperation] {
    try await call(operation: "sync.outbox", request: SyncOutboxRequest(limit: limit))
  }

  public func acknowledgeSyncOperation(id: String, revision: Int64) async throws {
    let _: AppliedResponse = try await call(operation: "sync.ack", request: SyncAckRequest(operationId: id, revision: revision))
  }

  public func deferSyncOperation(id: String, message: String) async throws {
    let _: AppliedResponse = try await call(operation: "sync.defer", request: SyncDeferRequest(operationId: id, message: message))
  }

  public func syncCursor() async throws -> String? {
    let response: SyncCursorResponse = try await call(operation: "sync.cursor", request: EmptyRequest())
    return response.cursor
  }

  public func stageRemoteSyncBatch(_ batch: SyncPullBatch) async throws {
    let _: AppliedResponse = try await call(operation: "sync.stage", request: batch)
  }

  public func applyStagedCoreSync(limit: Int64 = 100) async throws -> SyncApplyResult {
    try await call(operation: "sync.apply-core", request: SyncApplyRequest(limit: limit))
  }

  public func recordSyncRuntimeStatus(message: String?) async throws {
    let _: AppliedResponse = try await call(operation: "sync.runtime-status", request: SyncStatusRequest(message: message))
  }

  public func listHabits(start: String, end: String, statisticsRange: String = "all",
                         statisticsEnd: String? = nil) async throws -> HabitPage {
    try await call(operation: "habits.list", request: HabitPageRequest(start: start, end: end,
      statisticsRange: statisticsRange, statisticsEnd: statisticsEnd ?? end))
  }

  public func createHabit(commandId: String, input: HabitInput) async throws -> HabitMutationResult {
    try await call(operation: "habits.create", request: HabitCreateRequest(commandId: commandId, payload: input))
  }

  public func updateHabit(commandId: String, habitId: String, expectedRecordVersion: Int64,
                          input: HabitInput) async throws -> HabitMutationResult {
    try await call(operation: "habits.update", request: HabitUpdateRequest(commandId: commandId, habitId: habitId,
      expectedRecordVersion: expectedRecordVersion, payload: input))
  }

  public func setHabitLifecycle(commandId: String, habitId: String, expectedRecordVersion: Int64,
                                archived: Bool) async throws -> HabitMutationResult {
    try await call(operation: "habits.lifecycle", request: HabitLifecycleRequest(commandId: commandId,
      habitId: habitId, expectedRecordVersion: expectedRecordVersion, archived: archived))
  }
  public func restoreHabit(commandId: String, habitId: String,
                           expectedRecordVersion: Int64) async throws -> HabitMutationResult {
    try await call(operation: "habits.restore", request: HabitDeleteRequest(commandId: commandId,
      habitId: habitId, expectedRecordVersion: expectedRecordVersion))
  }
  public func permanentlyDeleteHabit(commandId: String, habitId: String,
                                      expectedRecordVersion: Int64) async throws -> HabitMutationResult {
    try await call(operation: "habits.delete", request: HabitDeleteRequest(commandId: commandId,
      habitId: habitId, expectedRecordVersion: expectedRecordVersion))
  }

  public func setHabitCheckin(commandId: String, habitId: String, date: String, value: Double,
                              note: String) async throws -> HabitCheckinMutationResult {
    try await call(operation: "habits.checkin", request: HabitCheckinRequest(commandId: commandId,
      habitId: habitId, date: date, value: value, note: note))
  }

  public func loadNoteDocument(noteId: String) async throws -> NoteDocument {
    try await call(operation: "notes.document.get", request: NoteDocumentLookupRequest(noteId: noteId))
  }

  public func saveNoteDocument(commandId: String, noteId: String, expectedRevision: Int64,
                               document: [String: JSONValue]) async throws -> NoteDocumentMutationResult {
    try await call(operation: "notes.document.save", request: MobileNoteDocumentSaveRequest(commandId: commandId,
      noteId: noteId, expectedRevision: expectedRevision, document: document))
  }

  private func call<Request: Encodable, Value: Codable & Sendable>(operation: String,
      request: Request) async throws -> Value {
    let payload = try encoder.encode(request)
    let response = try await transport.call(operation: operation, request: payload)
    if let failure = try? decoder.decode(KernelFailure.self, from: response), !failure.ok {
      throw KernelRemoteError(error: failure.error)
    }
    return try decoder.decode(KernelSuccess<Value>.self, from: response).data
  }
}

public struct IOSSyncConflictItem: Codable, Sendable {
  public let id: String
  public let entityType: String
  public let entityId: String
  public let entityTitle: String
  public let conflictingFields: [String]
  public let localPreview: String?
  public let remotePreview: String?
  public let createdAt: String
}

public struct IOSSyncConflictPage: Codable, Sendable {
  public let items: [IOSSyncConflictItem]
  public let total: Int64
}

public struct IOSFocusState: Codable, Sendable, Equatable {
  public let cardId: String
  public let targetType: String
  public let startedAt: Double
  public let endsAt: Double
  public let remainingMs: Double
  public let durationMs: Double
  public let running: Bool

  public init(cardId: String, targetType: String, startedAt: Double, endsAt: Double,
              remainingMs: Double, durationMs: Double, running: Bool) {
    self.cardId = cardId; self.targetType = targetType; self.startedAt = startedAt
    self.endsAt = endsAt; self.remainingMs = remainingMs; self.durationMs = durationMs
    self.running = running
  }
}

public struct IOSFocusStateResult: Codable, Sendable {
  public let applied: Bool
  public let changed: Bool
}

public struct IOSFocusCompletion: Codable, Sendable {
  public let recordId: String
  public let cardId: String
  public let targetType: String
  public let endsAt: Double
  public let durationMs: Double
  public let completedAt: String

  public init(recordId: String, cardId: String, targetType: String, endsAt: Double, durationMs: Double, completedAt: String) {
    self.recordId = recordId; self.cardId = cardId; self.targetType = targetType; self.endsAt = endsAt
    self.durationMs = durationMs; self.completedAt = completedAt
  }
}

public struct IOSFocusCreditResult: Codable, Sendable { public let applied: Bool }

public struct IOSReminderSpec: Codable, Sendable, Hashable {
  public let anchor: String
  public let offsetMinutes: Int64
  public init(anchor: String, offsetMinutes: Int64) {
    self.anchor = anchor; self.offsetMinutes = offsetMinutes
  }
}

public struct IOSReminder: Codable, Sendable {
  public let anchor: String
  public let offsetMinutes: Int64
  public let id: String
  public let cardId: String
  public let triggerAt: String
  public let status: String
  public init(anchor: String, offsetMinutes: Int64, id: String, cardId: String,
              triggerAt: String, status: String) {
    self.anchor = anchor; self.offsetMinutes = offsetMinutes; self.id = id
    self.cardId = cardId; self.triggerAt = triggerAt; self.status = status
  }
}

public struct IOSPendingReminder: Codable, Sendable {
  public let anchor: String
  public let offsetMinutes: Int64
  public let id: String
  public let cardId: String
  public let triggerAt: String
  public let status: String
  public let title: String
}

public struct IOSReminderActivityInput: Codable, Sendable {
  public let reminderId: String
  public let cardId: String
  public let title: String
  public let anchor: String
  public let scheduledAt: String
  public let occurredAt: String
  public let kind: String
  public init(reminderId: String, cardId: String, title: String, anchor: String,
              scheduledAt: String, occurredAt: String, kind: String) {
    self.reminderId = reminderId; self.cardId = cardId; self.title = title; self.anchor = anchor
    self.scheduledAt = scheduledAt; self.occurredAt = occurredAt; self.kind = kind
  }
}

public struct IOSReminderActivity: Codable, Sendable, Identifiable {
  public let id: String
  public let reminderId: String
  public let cardId: String
  public let projectId: String?
  public let title: String
  public let anchor: String
  public let scheduledAt: String
  public let occurredAt: String
  public let kind: String
  public let readAt: String?
  public init(id: String, reminderId: String, cardId: String, projectId: String?, title: String,
              anchor: String, scheduledAt: String, occurredAt: String, kind: String, readAt: String?) {
    self.id = id; self.reminderId = reminderId; self.cardId = cardId; self.projectId = projectId
    self.title = title; self.anchor = anchor; self.scheduledAt = scheduledAt
    self.occurredAt = occurredAt; self.kind = kind; self.readAt = readAt
  }
}

public struct IOSReminderActivityPage: Codable, Sendable {
  public let items: [IOSReminderActivity]
  public let unreadCount: Int64
}

private struct EmptyKernelRequest: Codable {}
private struct ChildCardsFilter: Codable { let statuses: [String]; let cardTypes: [String]; let now: String }
private struct ChildCardsRequest: Codable { let cardId: String; let cursor: CardPageCursor?; let limit: Int; let query: ChildCardsFilter }
private struct EntityIdRequest: Codable { let cardId: String }
private struct HierarchyStatisticsRequest: Codable { let cardIds: [String]; let now: String }
private struct KanbanStatisticsRequest: Codable { let boardIds: [String] }
private struct ProjectIdRequest: Codable { let projectId: String }
private struct ExistsResult: Codable { let exists: Bool }
private struct DeletionImpactRequest: Codable { let type: String; let id: String }
private struct DataManagementPageRequest: Codable { let lifecycle: String; let limit: Int; let locateType: String; let locateId: String }
private struct CardIdsRequest: Codable { let cardIds: [String] }
private struct LimitRequest: Codable { let limit: Int }
private struct SyncConflictResolutionRequest: Codable { let id: String; let resolution: String }
private struct ReferenceSearchRequest: Codable { let query: String; let limit: Int }
private struct ReferenceTargetRequest: Codable { let targetType: String; let targetId: String }
private struct SetReferenceRequest: Codable { let cardId: String; let targetType: String; let targetId: String; let add: Bool }
private struct AppStateGetRequest: Codable { let key: String }
private struct AppStatePatchRequest: Codable { let key: String; let patch: [String: JSONValue] }
private struct EventListRequest: Codable { let after: Int64; let limit: Int }
private struct EventCursorResponse: Codable { let sequence: Int64 }
private struct FocusStateSaveRequest: Codable { let commandId: String; let payload: IOSFocusState? }
private struct FocusCompletionRequest: Codable { let commandId: String; let payload: IOSFocusCompletion }
private struct ReminderCardRequest: Codable { let cardId: String }
private struct ReminderSaveRequest: Codable { let cardId: String; let payload: [IOSReminderSpec] }

public struct KernelRemoteError: Error, Sendable { public let error: KernelError }
private struct EmptyRequest: Codable, Sendable {}
private struct ProjectListRequest: Codable, Sendable {
  let cursor: ProjectCursor?
  let limit: Int64
  let includeArchived: Bool
}
private struct KanbanListRequest: Codable, Sendable { let projectId: String }
private struct ProjectCreateRequest: Codable, Sendable { let commandId: String; let payload: Project }
private struct ProjectPatchRequest: Codable, Sendable { let commandId: String; let projectId: String; let expectedRecordVersion: Int64; let payload: [String: JSONValue] }
private struct ProjectDeleteRequest: Codable, Sendable { let commandId: String; let projectId: String; let expectedRecordVersion: Int64 }
private struct KanbanCreateRequest: Codable, Sendable { let commandId: String; let payload: KanbanShell }
private struct KanbanPatchRequest: Codable, Sendable { let commandId: String; let kanbanId: String; let expectedRecordVersion: Int64; let payload: [String: JSONValue] }
private struct KanbanDeleteRequest: Codable, Sendable { let commandId: String; let kanbanId: String; let expectedRecordVersion: Int64 }
private struct CardPatchRequest: Codable, Sendable { let commandId: String; let cardId: String; let expectedRecordVersion: Int64; let payload: [String: JSONValue] }
private struct CardVersionRequest: Codable, Sendable { let commandId: String; let cardId: String; let expectedRecordVersion: Int64 }
private struct CardReorderRequest: Codable, Sendable { let commandId: String; let payload: [CardPosition] }
private struct RecurrenceExpansionRequest: Codable, Sendable { let commandId: String; let cardId: String; let at: String; let expectedRecordVersion: Int64 }
private struct TagCreateRequest: Codable, Sendable { let commandId: String; let payload: Tag }
private struct TagPatchRequest: Codable, Sendable { let commandId: String; let tagId: String; let expectedRecordVersion: Int64; let payload: [String: JSONValue] }
private struct TagDeleteRequest: Codable, Sendable { let commandId: String; let tagId: String; let expectedRecordVersion: Int64 }
private struct AppliedResponse: Codable, Sendable { let applied: Bool }
private struct SyncOutboxRequest: Codable, Sendable { let limit: Int64 }
private struct AdoptReplicaRequest: Codable, Sendable { let replicaId: String; let pullCursor: String? }
private struct SyncAckRequest: Codable, Sendable { let operationId: String; let revision: Int64 }
private struct SyncDeferRequest: Codable, Sendable { let operationId: String; let message: String }
private struct SyncCursorResponse: Codable, Sendable { let cursor: String? }
private struct SyncApplyRequest: Codable, Sendable { let limit: Int64 }
private struct SyncStatusRequest: Codable, Sendable { let message: String? }
private struct HabitPageRequest: Codable, Sendable {
  let start: String
  let end: String
  let statisticsRange: String
  let statisticsEnd: String
}
private struct HabitCreateRequest: Codable, Sendable { let commandId: String; let payload: HabitInput }
private struct HabitUpdateRequest: Codable, Sendable { let commandId: String; let habitId: String; let expectedRecordVersion: Int64; let payload: HabitInput }
private struct HabitLifecycleRequest: Codable, Sendable { let commandId: String; let habitId: String; let expectedRecordVersion: Int64; let archived: Bool }
private struct HabitDeleteRequest: Codable, Sendable { let commandId: String; let habitId: String; let expectedRecordVersion: Int64 }
private struct HabitCheckinRequest: Codable, Sendable { let commandId: String; let habitId: String; let date: String; let value: Double; let note: String }
private struct NoteDocumentLookupRequest: Codable, Sendable { let noteId: String }
private struct MobileNoteDocumentSaveRequest: Codable, Sendable {
  let commandId: String; let noteId: String; let expectedRevision: Int64; let document: [String: JSONValue]
}

#if canImport(Mobilebridge)
import Mobilebridge

public actor EmbeddedKernelTransport: KernelTransport {
  private let service = MobilebridgeCreateService()!

  public init() {}

  public func open(workspacePath: String, writable: Bool) async throws {
    let response = service.open(workspacePath, writable: writable)
    guard response.contains("\"ok\":true") else { throw KernelTransportError.unavailable }
  }

  public func close() async { _ = service.close() }

  public func call(operation: String, request: Data) async throws -> Data {
    guard let input = String(data: request, encoding: .utf8) else { throw KernelTransportError.invalidUTF8 }
    let output = service.call(operation, requestJSON: input)
    guard let data = output.data(using: .utf8) else { throw KernelTransportError.invalidUTF8 }
    return data
  }
}
#endif
