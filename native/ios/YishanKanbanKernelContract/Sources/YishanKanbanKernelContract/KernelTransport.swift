import Foundation

// Only fixed stage/operation names enter the device-local ring. Never record payloads.
public final class InteractionMetrics: @unchecked Sendable {
  public static let shared = InteractionMetrics()
  public struct Sample: Sendable {
    public let stage: String
    public let operation: String
    public let milliseconds: Double
    public let started: UInt64
  }
  private let lock = NSLock()
  private var samples: [Sample] = []
  private var sequence = 0
  public init() {}
  public static var now: UInt64 { DispatchTime.now().uptimeNanoseconds }
  public func record(_ stage: StaticString, _ start: UInt64, operation: KernelOperation? = nil) {
    let ms = Double(Self.now &- start) / 1_000_000
    lock.lock()
    defer { lock.unlock() }
    sequence &+= 1
    guard ms >= 16 || sequence % 32 == 0 || stage.description.hasPrefix("ui.") else { return }
    if samples.count == 128 { samples.removeFirst() }
    samples.append(Sample(stage: stage.description, operation: operation?.rawValue ?? "", milliseconds: ms, started: start))
  }
  public func snapshot() -> [Sample] {
    lock.lock()
    defer { lock.unlock() }
    return samples
  }
}

public func newKernelCommandID() -> String {
  UUID().uuidString.lowercased() + ":yc1:" + String(Int64(Date().timeIntervalSince1970 * 1000))
}

public protocol KernelTransport: Sendable {
  func open(workspacePath: String, writable: Bool) async throws
  func close() async
  func call(operation: String, request: Data) async throws -> Data
}

public enum KernelTransportError: Error, Equatable {
  case invalidUTF8
  case unavailable
}

public struct KernelTagChange: Codable, Sendable {
  public let add: [String]
  public let remove: [String]
  public let status: String?
}

private struct TagMoveRequest: Encodable, Sendable {
  struct Node: Encodable, Sendable { let id: String; let parentId: String? }
  let categories: [String]
  let targets: [String?]
  let current: [String]
  let tags: [Node]
  let mappings: [String: String]
}

public actor KernelClient {
  private var workspaceEpoch: UInt64 = 0
  private var openedFile: WorkspaceFile?
  private var verifiedIdentity: SyncIdentity?

  private struct WorkspaceFile: Equatable {
    let path: String
    let volume, inode: UInt64
    init?(_ path: String) {
      guard let attributes = try? FileManager.default.attributesOfItem(atPath: path),
            attributes[.type] as? FileAttributeType == .typeRegular,
            let volume = attributes[.systemNumber] as? NSNumber,
            let inode = attributes[.systemFileNumber] as? NSNumber else { return nil }
      self.path = path
      self.volume = volume.uint64Value
      self.inode = inode.uint64Value
    }
  }

  public func syncRecovery(allowed: @escaping @Sendable (String) async -> Bool) -> SyncRecovery? {
    guard let identity = verifiedIdentity, openedFile != nil else { return nil }
    return SyncRecovery(client: self, epoch: workspaceEpoch, identity: identity, allowed: allowed)
  }

  private func reopenForSync(_ recovery: SyncRecovery, epoch: UInt64) async throws {
    let expected = recovery.identity
    guard recovery.client === self, recovery.epoch == epoch, let file = openedFile,
          try await recovery.claim(), !Task.isCancelled, epoch == workspaceEpoch else { throw CancellationError() }
    guard WorkspaceFile(file.path) == file else { throw KernelTransportError.unavailable }
    try await transport.open(workspacePath: file.path, writable: true)
    guard workspaceEpoch == epoch else { throw CancellationError() }
    let actual: SyncIdentity = try await call(operation: .syncIdentity, request: EmptyRequest(), recover: false)
    guard actual.workspaceId == expected.workspaceId, actual.replicaId == expected.replicaId,
          actual.v2Generation == expected.v2Generation, WorkspaceFile(file.path) == file else {
      if workspaceEpoch == epoch { await close() }
      throw KernelTransportError.unavailable
    }
    guard await recovery.allowed(expected.workspaceId),
          workspaceEpoch == epoch, !Task.isCancelled else { throw CancellationError() }
  }

  public func planTagMove(categories: [String], targets: [String?], current: [String],
                          tags: [Tag], mappings: [String: String]) async throws -> KernelTagChange {
    let request = TagMoveRequest(categories: categories, targets: targets, current: current,
      tags: tags.map { .init(id: $0.id, parentId: $0.parentId) }, mappings: mappings)
    return try await call(operation: .planTagMove, request: request)
  }


  private let transport: any KernelTransport
  private let encoder = JSONEncoder()
  private let decoder = JSONDecoder()

  public init(transport: any KernelTransport) { self.transport = transport }

  public func open(workspacePath: String, writable: Bool) async throws {
    workspaceEpoch &+= 1
    let epoch = workspaceEpoch
    openedFile = nil
    verifiedIdentity = nil
    try await transport.open(workspacePath: workspacePath, writable: writable)
    if epoch == workspaceEpoch && writable { openedFile = WorkspaceFile(workspacePath) }
  }

  public func close() async {
    workspaceEpoch &+= 1
    openedFile = nil
    verifiedIdentity = nil
    await transport.close()
  }

  #if YISHAN_SMOKE && targetEnvironment(simulator)
  // Fault injection only in the disposable simulator build. Keep the client
  // binding so the next sync gets the real workspace_not_open response.
  func dropEmbeddedSessionForTest() async { await transport.close() }
  #endif

  public func health() async throws -> KernelHealth {
    try await call(operation: .health, request: EmptyRequest())
  }

  public func listProjects(cursor: ProjectCursor? = nil, limit: Int64 = 30,
                           includeArchived: Bool = false) async throws -> ProjectPage {
    try await call(operation: .listProjects, request: ProjectListRequest(
      cursor: cursor, limit: limit, includeArchived: includeArchived))
  }

  public func listKanbans(projectId: String) async throws -> KanbanShells {
    try await call(operation: .listKanbans, request: KanbanListRequest(projectId: projectId))
  }

  public func listRootCards(request: CardPageRequest) async throws -> CardPage {
    try await call(operation: .listRootCards, request: request)
  }

  public func listSystemInboxCards(request: InboxCardPageRequest) async throws -> CardPage {
    try await call(operation: .inboxCardsList, request: request)
  }

  public struct CalendarForecast: Codable, Sendable {
    public let items: [BoardCard]
    public let limited: Bool
  }

  public func noteSearchFields(_ ids: [String]) async throws -> [String:JSONValue] {
    struct Query: Encodable { let ids: [String]; let searchFields: Bool }
    return try await call(operation: .noteSnapshots, request: Query(ids: ids, searchFields: true))
  }

  public func previewTriggers(start: String, unit: String, interval: Int, weekdays: [Int64],
    monthDays: [Int64], policy: String?, after: Date = Date()) async throws -> [String] {
    struct Draft: Encodable {
      let start, unit: String
      let interval: Int
      let weekdays, monthDays: [Int64]
      let policy: String?
    }
    struct Query: Encodable { let draft: Draft; let from, until, mode, zone: String }
    struct Response: Codable, Sendable { let next: [String]? }
    let formatter = ISO8601DateFormatter()
    let request = Query(draft: Draft(start: start, unit: unit, interval: interval, weekdays: weekdays,
      monthDays: monthDays, policy: policy), from: formatter.string(from: after),
      until: formatter.string(from: after.addingTimeInterval(60)), mode: "draft", zone: TimeZone.current.identifier)
    let response: Response = try await call(operation: .calendarPreviews, request: request)
    return response.next ?? []
  }

  public func calendarPreviews(ruleIds: [String], from: String, until: String, mode: String,
                               zone: TimeZone = .current) async throws -> CalendarForecast {
    struct Request: Encodable {
      let ruleIds: [String]
      let from, until, mode, zone: String
    }
    return try await call(operation: .calendarPreviews,
      request: Request(ruleIds: ruleIds, from: from, until: until, mode: mode, zone: zone.identifier))
  }

  public func listCalendarCards(request: CalendarCardQuery) async throws -> GlobalCardPage {
    try await call(operation: .listCalendarCards, request: request)
  }

  public func listScheduleCards(request: ScheduleCardQuery) async throws -> GlobalCardPage {
    try await call(operation: .listScheduleCards, request: request)
  }

  public func listOverdueCards(request: OverdueCardQuery) async throws -> GlobalCardPage {
    try await call(operation: .listOverdueCards, request: request)
  }
  public func listImportantCards(request: ImportantCardQuery) async throws -> GlobalCardPage { try await call(operation: .listImportantCards, request: request) }
  public func listNowCards(request: NowCardQuery) async throws -> NowCardPage { try await call(operation: .listNowCards, request: request) }
  public func listTagCards(request: TagCardQuery) async throws -> GlobalCardPage { try await call(operation: .listTagCards, request: request) }
  public func countTagCards(request: TagCardQuery) async throws -> Int64 {
    let result: CountResult = try await call(operation: .countTagCards, request: request); return result.count
  }
  public func listTags() async throws -> [Tag] { try await call(operation: .listTags, request: EmptyKernelRequest()) }
  public func listProjectStatusCards(request: ProjectStatusCardQuery) async throws -> GlobalCardPage {
    try await call(operation: .listProjectStatusCards, request: request)
  }
  public func searchWorkspace(request: SearchRequest) async throws -> SearchPage {
    try await call(operation: .searchWorkspace, request: request)
  }
  public func listChildCards(cardId: String, cursor: CardPageCursor?, limit: Int, statuses: [String], cardTypes: [String], now: String) async throws -> CardPage {
    try await call(operation: .listChildCards, request: ChildCardsRequest(cardId: cardId, cursor: cursor, limit: limit,
      query: ChildCardsFilter(independentChildren: !cardTypes.contains("note"), statuses: statuses, cardTypes: cardTypes, now: now)))
  }
  public func hierarchySummary(cardId: String) async throws -> HierarchySummary {
    try await call(operation: .cardHierarchySummary, request: EntityIdRequest(cardId: cardId))
  }
  public func hierarchyStatistics(cardIds: [String], now: String) async throws -> [String: HierarchyStatistics] {
    try await call(operation: .cardHierarchyStatistics, request: HierarchyStatisticsRequest(cardIds: cardIds, now: now))
  }
  public struct TaskTotals: Codable, Sendable {
    public let overdue, important, todayCompletedCards: Int64
  }
  public struct HabitTotals: Codable, Sendable {
    public struct Period: Codable, Sendable { public let completed, planned: Int64 }
    public let today: Period
  }
  private struct PeriodQuery: Encodable {
    let projectIds: [String]
    let now, today: String?
    let todayStart, weekStart, monthStart, yearStart: String
  }
  public func taskReport(projectIds: [String], lockedProjectIds: [String], now: String,
                         windows: [String], bounds: [String], scope: String, metric: String = "",
                         bucket: String = "", groupId: String = "", dimension: String = "",
                         before: IOSTaskReport.Cursor? = nil) async throws -> IOSTaskReport {
    struct Trend: Encodable {
      let taskScope, metric, bucket, groupId, dimension: String
      let bounds: [String]
      let before: IOSTaskReport.Cursor?
    }
    struct Query: Encodable {
      let projectIds, lockedProjectIds: [String]
      let now, todayStart, weekStart, monthStart, yearStart: String
      let trend: Trend
    }
    guard windows.count == 4 else { throw KernelTransportError.unavailable }
    return try await call(operation: .taskStatistics, request: Query(projectIds: projectIds,
      lockedProjectIds: lockedProjectIds, now: now, todayStart: windows[0], weekStart: windows[1],
      monthStart: windows[2], yearStart: windows[3], trend: Trend(taskScope: scope, metric: metric,
        bucket: bucket, groupId: groupId, dimension: dimension, bounds: bounds, before: before)))
  }

  public func taskStatistics(projectId: String, now: String, start: String,
                             week: String, month: String, year: String) async throws -> TaskTotals {
    try await call(operation: .taskStatistics, request: PeriodQuery(projectIds: [projectId],
      now: now, today: nil, todayStart: start, weekStart: week, monthStart: month, yearStart: year))
  }
  public struct PeriodHabits: Codable, Sendable {
    public let habitCount: Int
    public let today, week: HabitTotals.Period
    public var completed: Int64 { week.completed - today.completed }
    public var planned: Int64 { week.planned - today.planned }
  }

  public func periodHabits(projectIds: [String], lockedProjectIds: [String], today: String,
                           start: String, end: String) async throws -> PeriodHabits {
    struct Query: Encodable {
      let projectIds, lockedProjectIds: [String]
      let today, todayStart, weekStart, monthStart, yearStart: String
    }
    return try await call(operation: .habitStatistics, request: Query(projectIds: projectIds,
      lockedProjectIds: lockedProjectIds, today: today, todayStart: end,
      weekStart: start, monthStart: start, yearStart: start))
  }

  public func habitStatistics(projectId: String, today: String,
                              week: String, month: String, year: String) async throws -> HabitTotals {
    try await call(operation: .habitStatistics, request: PeriodQuery(projectIds: [projectId],
      now: nil, today: today, todayStart: today, weekStart: week, monthStart: month, yearStart: year))
  }

  public struct UnassignedFocus: Codable, Sendable, Identifiable {
    public let id, completedAt: String
    public let minutes: Double
  }
  public func latestUnassignedFocus() async throws -> UnassignedFocus? {
    struct Request: Encodable { let globalOnly: Bool }
    struct Summary: Codable, Sendable { let latest: UnassignedFocus? }
    let summary: Summary = try await call(operation: .focusStatistics, request: Request(globalOnly: true))
    return summary.latest
  }

  public func assignFocus(recordId: String, projectId: String) async throws {
    struct Assignment: Encodable { let commandId, recordId, targetType, targetId: String }
    struct Result: Codable, Sendable { let id, targetId: String }
    let result: Result = try await call(operation: .assignFocus, request: Assignment(
      commandId: newKernelCommandID(), recordId: recordId, targetType: "project", targetId: projectId))
    guard result.id == recordId, result.targetId == projectId else { throw KernelTransportError.unavailable }
  }

  public func periodFocus(projectIds: [String], lockedProjectIds: [String], end: String,
                          start: String, previous: String, earlier: String) async throws -> IOSPeriodFocus {
    struct Query: Encodable {
      let projectIds, lockedProjectIds: [String]
      let todayStart, weekStart, monthStart, yearStart: String
    }
    return try await call(operation: .focusStatistics, request: Query(projectIds: projectIds,
      lockedProjectIds: lockedProjectIds, todayStart: end, weekStart: start,
      monthStart: previous, yearStart: earlier))
  }

  public func focusBreakdown(projectIds: [String], lockedProjectIds: [String],
                             start: String, end: String) async throws -> IOSFocusBreakdown {
    struct Period: Encodable { let start, end: String }
    struct Query: Encodable {
      let projectIds, lockedProjectIds: [String]
      let todayStart, weekStart, monthStart, yearStart: String
      let distribution: Period
    }
    return try await call(operation: .focusStatistics, request: Query(projectIds: projectIds,
      lockedProjectIds: lockedProjectIds, todayStart: start, weekStart: start, monthStart: start,
      yearStart: start, distribution: Period(start: start, end: end)))
  }

  public func projectFocusTotals(_ projectId: String) async throws -> IOSFocusTotals {
    struct Query: Encodable {
      let projectIds: [String]
      let todayStart, weekStart, monthStart, yearStart: String
    }
    let now = ISO8601DateFormatter().string(from: Date())
    return try await call(operation: .focusStatistics, request: Query(projectIds: [projectId],
      todayStart: now, weekStart: now, monthStart: now, yearStart: now))
  }

  public func kanbanStatistics(kanbanIds: [String]) async throws -> [String: KanbanStatistics] {
    try await call(operation: .kanbanStatistics, request: KanbanStatisticsRequest(boardIds: kanbanIds))
  }
  public func hasActiveProjectNotes(projectId: String) async throws -> Bool {
    let result: ExistsResult = try await call(operation: .hasActiveProjectNotes, request: ProjectIdRequest(projectId: projectId)); return result.exists
  }
  public func workspaceSummary() async throws -> WorkspaceSummary {
    try await call(operation: .workspaceSummary, request: EmptyKernelRequest())
  }
  public func deletionImpact(type: String, id: String, mergeInto: String? = nil) async throws -> DeletionImpact {
    try await call(operation: .deletionImpact, request: DeletionImpactRequest(type: type, id: id, mergeInto: mergeInto))
  }
  public func dataManagementPage(lifecycle: String, limit: Int, locateType: String = "", locateId: String = "",
                                 after: DataManagementRecord? = nil) async throws -> DataManagementPage {
    let cursor = after.map { ManagementCursor(changedAt: $0.changedAt, id: $0.id, type: $0.type) }
    return try await call(operation: .dataManagementPage, request: DataManagementPageRequest(
      lifecycle: lifecycle, limit: limit, locateType: locateType, locateId: locateId, after: cursor))
  }
  public func cardEntities(cardIds: [String]) async throws -> [BoardCard] { try await call(operation: .cardEntities, request: CardIdsRequest(cardIds: cardIds)) }
  public func projectCardPath(_ id: String) async throws -> ProjectCardPath? {
    try await call(operation: .projectCardPath, request: EntityIdRequest(cardId: id))
  }

  public func cardContext(cardId: String) async throws -> JSONValue { try await call(operation: .cardContext, request: EntityIdRequest(cardId: cardId)) }
  public func cardExecutionContext(cardId: String) async throws -> JSONValue { try await call(operation: .cardExecutionContext, request: EntityIdRequest(cardId: cardId)) }
  public func cardExecutionContexts<T: Decodable & Sendable>(cardIds: [String], as: T.Type) async throws -> [String:T] {
    try await call(operation: .cardExecutionContexts, request: CardIdsRequest(cardIds: cardIds))
  }
  public func cardExecutionContexts(cardIds: [String]) async throws -> JSONValue { try await call(operation: .cardExecutionContexts, request: CardIdsRequest(cardIds: cardIds)) }
  public func syncConflicts(limit: Int = 50) async throws -> IOSSyncConflictPage { try await call(operation: .syncConflicts, request: LimitRequest(limit: limit)) }
  public func syncStatus() async throws -> JSONValue { try await call(operation: .syncStatus, request: EmptyKernelRequest()) }
  public func resolveSyncConflict(id: String, resolution: String) async throws -> SyncEntityChange? {
    try await call(operation: .resolveSyncConflict, request: SyncConflictResolutionRequest(id: id, resolution: resolution))
  }
  public func searchReferenceTargets(query: String, limit: Int) async throws -> [ReferenceTarget] { try await call(operation: .searchReferenceTargets, request: ReferenceSearchRequest(query: query, limit: limit)) }
  public func backlinks(targetType: String, targetId: String) async throws -> [EntityBacklink] { try await call(operation: .listBacklinks, request: ReferenceTargetRequest(targetType: targetType, targetId: targetId)) }
  public func cardReferences(cardId: String) async throws -> [CardReference] { try await call(operation: .listCardReferences, request: EntityIdRequest(cardId: cardId)) }
  public func resolveReference(targetType: String, targetId: String) async throws -> ReferenceLocation? { try await call(operation: .resolveReference, request: ReferenceTargetRequest(targetType: targetType, targetId: targetId)) }
  public func setCardReference(cardId: String, targetType: String, targetId: String, add: Bool, kind: String? = nil) async throws -> Bool { let result: AppliedResponse = try await call(operation: .setCardReference, request: SetReferenceRequest(cardId: cardId, targetType: targetType, targetId: targetId, add: add, kind: kind)); return result.applied }
  public struct ProjectPrivacy: Codable, Sendable {
    public let configured, unlocked: Bool
    public let pending: Bool?
    public let privateProjectIds: [String]
  }
  private struct AccessRequest: Encodable {
    let action: String
    let password, projectId: String?
    let isPrivate: Bool?
  }
  public func privacyAccess(action: String, password: String? = nil,
                            projectId: String? = nil, isPrivate: Bool? = nil) async throws -> ProjectPrivacy {
    if action != "state" { workspaceEpoch &+= 1 }
    return try await call(operation: .privacyAccess, request: AccessRequest(action: action,
      password: password, projectId: projectId, isPrivate: isPrivate))
  }

  public func loadAppState(key: String) async throws -> [String: JSONValue] { try await call(operation: .loadAppState, request: AppStateGetRequest(key: key)) }
  public func patchAppState(key: String, patch: [String: JSONValue],
                            expected: [String: JSONValue]? = nil) async throws -> Bool {
    let request = AppStatePatchRequest(key: key, patch: patch, expected: expected)
    let result: AppliedResponse = try await call(operation: .patchAppState, request: request)
    return result.applied
  }

  public func recentEvents(limit: Int = 200) async throws -> [KernelChangeEvent] {
    let cursor: EventCursorResponse = try await call(operation: .eventCursor, request: EmptyKernelRequest())
    return try await call(operation: .listEvents,
      request: EventListRequest(after: max(0, cursor.sequence - Int64(limit)), limit: limit))
  }

  public func focusChoices(kind: String, parent: String, offset: Int) async throws -> [IOSFocusChoice] {
    try await call(operation: .focusChoices, request: FocusChoiceRequest(kind: kind, parent: parent, offset: offset))
  }

  public func focusState() async throws -> IOSFocusState? {
    try await call(operation: .focusStateGet, request: EmptyKernelRequest())
  }

  public func saveFocusState(commandId: String, state: IOSFocusState?) async throws -> IOSFocusStateResult {
    try await call(operation: .saveFocusState, request: FocusStateSaveRequest(commandId: commandId, payload: state))
  }

  public func completeFocus(commandId: String, completion: IOSFocusCompletion) async throws -> IOSFocusCreditResult {
    try await call(operation: .completeFocus, request: FocusCompletionRequest(commandId: commandId, payload: completion))
  }

  public func cardReminderSettings(cardId: String) async throws -> [IOSReminderSpec] {
    try await call(operation: .getCardReminders, request: ReminderCardRequest(cardId: cardId))
  }

  public func saveCardReminderSettings(cardId: String, specs: [IOSReminderSpec]) async throws -> [IOSReminder] {
    try await call(operation: .saveCardReminders, request: ReminderSaveRequest(cardId: cardId, payload: specs))
  }

  public func planReminders(cardIds: [String], now: String) async throws -> [IOSPendingReminder] {
    struct Query: Encodable { let cardIds: [String]; let now, zone: String }
    return try await call(operation: .planReminders,
      request: Query(cardIds: cardIds, now: now, zone: TimeZone.current.identifier))
  }

  public func pendingReminders(limit: Int = 64) async throws -> [IOSPendingReminder] {
    try await call(operation: .remindersPendingList, request: LimitRequest(limit: limit))
  }

  public func delayReminder(_ input: IOSReminderActivityInput) async throws -> Bool {
    struct Delay: Encodable { let id, triggerAt, occurredAt: String; let minutes: Int }
    return try await call(operation: .delayReminder, request: Delay(id: input.reminderId,
      triggerAt: input.scheduledAt, occurredAt: input.occurredAt, minutes: 10))
  }

  public func recordReminderActivity(_ input: IOSReminderActivityInput) async throws -> IOSReminderActivity {
    try await call(operation: .remindersActivityRecord, request: input)
  }

  public func reminderActivity(limit: Int = 100) async throws -> IOSReminderActivityPage {
    try await call(operation: .remindersActivityList, request: LimitRequest(limit: limit))
  }

  public func markReminderActivityRead() async throws -> Bool {
    let result: AppliedResponse = try await call(operation: .remindersActivityRead, request: EmptyKernelRequest())
    return result.applied
  }

  public func clearReminderActivity() async throws -> Bool {
    let result: AppliedResponse = try await call(operation: .remindersActivityClear, request: EmptyKernelRequest())
    return result.applied
  }

  public struct VersionedCardPatch: Codable, Sendable {
    public let cardId: String
    public let expectedVersion: Int64
    public let patch: [String: JSONValue]
    public init(cardId: String, expectedVersion: Int64, patch: [String: JSONValue]) {
      self.cardId = cardId
      self.expectedVersion = expectedVersion
      self.patch = patch
    }
  }

  public func patchCardsAtomically(_ patches: [VersionedCardPatch]) async throws -> CardBatchMutationResult {
    struct Payload: Encodable { let patches: [VersionedCardPatch] }
    struct Request: Encodable { let commandId: String; let payload: Payload }
    return try await call(operation: .mutateCards, request: Request(
      commandId: newKernelCommandID(), payload: Payload(patches: patches)))
  }

  public func replayCardGroup(_ patches: [VersionedCardPatch], noteRevision: Int64? = nil, boundVersions: [String: Int64]? = nil, requireLeafTasks: Bool = true) async throws -> ([BoardCard], [String: Int64]?) {
    struct Changes: Encodable {
      let requireLeafTasks: Bool
      let createdNoteRevision: Int64?
      let boundVersions: [String: Int64]?
      let creates: [BoardCard] = []
      let patches: [VersionedCardPatch]
    }
    struct Payload: Encodable { let cards: Changes }
    struct Request: Encodable { let commandId: String; let payload: Payload }
    struct Receipt: Codable, Sendable { let status: String; let cards: [BoardCard]; let boundVersions: [String: Int64]? }
    let payload = Payload(cards: Changes(requireLeafTasks: requireLeafTasks && noteRevision == nil, createdNoteRevision: noteRevision, boundVersions: boundVersions, patches: patches))
    let result: Receipt = try await call(operation: .mutateWorkspace,
      request: Request(commandId: newKernelCommandID(), payload: payload))
    guard result.status == "applied", result.cards.map(\.id) == patches.map(\.cardId) else {
      throw KernelTransportError.unavailable
    }
    return (result.cards, result.boundVersions)
  }

  public func createCards(command: CreateCardsCommand) async throws -> CardBatchMutationResult {
    try await call(operation: .createCards, request: command)
  }

  public func createProjectWithInbox(commandId: String, project: Project, inbox: KanbanShell, freeEdition: Bool,
                                     initialViews: JSONValue) async throws -> Project {
    struct SettingsPatch: Encodable {
      let key: String
      let patch: [String: JSONValue]
    }
    struct Payload: Encodable {
      let freeEdition: Bool
      let appStates: [SettingsPatch]
      let projectCreates: [Project]
      let boardCreates: [KanbanShell]
      let cards: [String: [String]]
    }
    struct Request: Encodable { let commandId: String; let payload: Payload }
    struct Receipt: Codable, Sendable { let createdProjects: [Project]; let boardIds: [String] }
    let payload = Payload(freeEdition: freeEdition,
      appStates: [SettingsPatch(key: "tag_view_settings", patch: [project.id: initialViews])],
      projectCreates: [project], boardCreates: [inbox], cards: ["creates": [], "patches": []])
    let result: Receipt = try await call(operation: .mutateWorkspace,
      request: Request(commandId: commandId, payload: payload))
    guard let saved = result.createdProjects.first, saved.id == project.id,
          result.boardIds.contains(inbox.id) else { throw KernelTransportError.unavailable }
    return saved
  }

  public func createProject(commandId: String, project: Project) async throws -> ProjectMutationResult {
    try await call(operation: .createProject, request: ProjectCreateRequest(commandId: commandId, payload: project))
  }

  public func patchProject(commandId: String, projectId: String, expectedRecordVersion: Int64,
                           patch: [String: JSONValue], freeEdition: Bool = false, requireUnused: Bool = false) async throws -> ProjectMutationResult {
    try await call(operation: .patchProject, request: ProjectPatchRequest(requireUnused: requireUnused ? true : nil, freeEdition: freeEdition, commandId: commandId,
      projectId: projectId, expectedRecordVersion: expectedRecordVersion, payload: patch))
  }

  public func permanentlyDeleteProject(commandId: String, projectId: String,
                                        expectedRecordVersion: Int64) async throws -> ProjectMutationResult {
    try await call(operation: .deleteProject, request: ProjectDeleteRequest(commandId: commandId,
      projectId: projectId, expectedRecordVersion: expectedRecordVersion))
  }

  public func createKanban(freeEdition: Bool = false, commandId: String, kanban: KanbanShell) async throws -> KanbanMutationResult {
    try await call(operation: .createKanban, request: KanbanCreateRequest(freeEdition: freeEdition, commandId: commandId, payload: kanban))
  }

  public func patchKanban(freeEdition: Bool = false, commandId: String, kanbanId: String, expectedRecordVersion: Int64,
                          patch: [String: JSONValue]) async throws -> KanbanMutationResult {
    try await call(operation: .patchKanban, request: KanbanPatchRequest(freeEdition: freeEdition, commandId: commandId,
      kanbanId: kanbanId, expectedRecordVersion: expectedRecordVersion, payload: patch))
  }

  public func permanentlyDeleteKanban(commandId: String, kanbanId: String,
                                       expectedRecordVersion: Int64) async throws -> KanbanMutationResult {
    try await call(operation: .deleteKanban, request: KanbanDeleteRequest(commandId: commandId,
      kanbanId: kanbanId, expectedRecordVersion: expectedRecordVersion))
  }

  public func patchCard(commandId: String, cardId: String, expectedRecordVersion: Int64,
                        patch: [String: JSONValue]) async throws -> CardMutationResult {
    try await call(operation: .patchCard, request: CardPatchRequest(commandId: commandId,
      cardId: cardId, expectedRecordVersion: expectedRecordVersion, payload: patch))
  }

  public func permanentlyDeleteCard(commandId: String, cardId: String,
                                     expectedRecordVersion: Int64) async throws -> CardLifecycleMutationResult {
    try await call(operation: .deleteCard, request: CardVersionRequest(commandId: commandId,
      cardId: cardId, expectedRecordVersion: expectedRecordVersion))
  }

  public func restoreCard(commandId: String, cardId: String,
                          expectedRecordVersion: Int64) async throws -> CardLifecycleMutationResult {
    try await call(operation: .restoreCard, request: CardVersionRequest(commandId: commandId,
      cardId: cardId, expectedRecordVersion: expectedRecordVersion))
  }

  public func reorderCards(commandId: String, positions: [CardPosition]) async throws -> CardPositionMutationResult {
    try await call(operation: .reorderCards, request: CardReorderRequest(commandId: commandId, payload: positions))
  }

  public struct DueRule: Codable, Sendable {
    public let id: String
    public let recordVersion: Int64
  }

  public func listDueRecurrence(at: String, after: String, limit: Int) async throws -> [DueRule] {
    struct Query: Encodable { let at, after: String; let limit: Int }
    let epoch = workspaceEpoch
    let rules: [DueRule] = try await call(operation: .listDueRecurrence, request: Query(at: at, after: after, limit: limit))
    guard workspaceEpoch == epoch else { throw CancellationError() }
    return rules
  }

  public func validateSyncImage(_ data: Data, name: String) async throws -> Bool {
    // The native byte bridge also works during bootstrap, before opening a workspace.
    #if canImport(Mobilebridge)
    return MobilebridgeValidateSyncImage(name, data)
    #else
    struct Input: Encodable { let name: String; let data: Data }
    return try await call(operation: .validateSyncImage, request: Input(name: name, data: data))
    #endif
  }

  public func expandRecurrence(commandId: String, cardId: String, expectedRecordVersion: Int64,
                               at: String, maxChanges: Int64? = nil) async throws -> CardBatchMutationResult {
    try await call(operation: .expandRecurrence, request: RecurrenceExpansionRequest(commandId: commandId,
      cardId: cardId, at: at, expectedRecordVersion: expectedRecordVersion, maxChanges: maxChanges))
  }

  public func createTag(commandId: String, tag: Tag) async throws -> TagMutationResult {
    try await call(operation: .createTag, request: TagCreateRequest(commandId: commandId, payload: tag))
  }

  public func patchTag(commandId: String, tagId: String, expectedRecordVersion: Int64,
                       patch: [String: JSONValue], requireUnused: Bool = false) async throws -> TagMutationResult {
    try await call(operation: .patchTag, request: TagPatchRequest(requireUnused: requireUnused ? true : nil, commandId: commandId,
      tagId: tagId, expectedRecordVersion: expectedRecordVersion, payload: patch))
  }
  public func permanentlyDeleteTag(commandId: String, tagId: String,
                                   expectedRecordVersion: Int64) async throws -> TagMutationResult {
    try await call(operation: .deleteTag, request: TagDeleteRequest(commandId: commandId,
      tagId: tagId, expectedRecordVersion: expectedRecordVersion))
  }

  public func createTaskCard(kanbanId: String, title: String, content: String = "",
                             parentId: String? = nil, status: CardStatus = .inProgress,
                             tagIds: [String] = [], flagged: Bool = false, availableAt: String? = nil,
                             dueAt: String? = nil, directory: Bool = false) async throws -> BoardCard {
    let card = Self.taskCard(kanbanId: kanbanId, title: title, content: content,
      parentId: parentId, status: status, tagIds: tagIds, sort: 0,
      flagged: flagged, availableAt: availableAt, dueAt: dueAt, directory: directory)
    let saved = try await createSiblings(commandId: newKernelCommandID(), cards: [card], ordered: true)
    guard let created = saved.first else { throw KernelTransportError.unavailable }
    return created
  }

  public func createOrderedTasks(commandId: String = newKernelCommandID(),
                                 kanbanId: String, parentId: String?, after: Double?,
                                 entries: [(title: String, content: String)]) async throws -> [BoardCard] {
    // The first transaction selects the sibling boundary. Continuations stay
    // inside the gap between its last rank and the next existing sibling.
    var rank = after ?? 0
    let cards = entries.map { entry in
      rank = max(rank.nextUp, rank + 0.000001)
      return Self.taskCard(kanbanId: kanbanId, title: entry.title, content: entry.content,
        parentId: parentId, status: .inProgress, tagIds: [], sort: after == nil ? 0 : rank)
    }
    return try await createSiblings(commandId: commandId, cards: cards, ordered: after == nil)
  }

  private func createSiblings(commandId: String, cards: [BoardCard], ordered: Bool) async throws -> [BoardCard] {
    struct Changes: Encodable {
      let orderedCreates: Bool
      let creates: [BoardCard]
      let patches: [String] = []
    }
    struct Payload: Encodable { let cards: Changes }
    struct Request: Encodable { let commandId: String; let payload: Payload }
    struct Receipt: Codable, Sendable { let status: String; let cards: [BoardCard] }
    let payload = Payload(cards: Changes(orderedCreates: ordered, creates: cards))
    let result: Receipt = try await call(operation: .mutateWorkspace, request: Request(commandId: commandId, payload: payload))
    guard result.status == "applied", result.cards.map(\.id) == cards.map(\.id) else { throw KernelTransportError.unavailable }
    return result.cards
  }

  @discardableResult public func createNotes(commandId: String, boardId: String, parentId: String?,
                          entries: [(title: String, content: String)], documents: [String: [String: JSONValue]]? = nil) async throws -> [String: Int64]? {
    struct Entry: Encodable { let id: String; let title: String; let text: String }
    struct Outline: Encodable { let boardId: String; let parentId: String?; let entries: [Entry]; let documents: [String: [String: JSONValue]]? }
    struct Payload: Encodable { let outline: Outline; let cards = ["creates": [String](), "patches": [String]()] }
    struct Request: Encodable { let commandId: String; let payload: Payload }
    struct Receipt: Codable, Sendable { let status: String; let boundVersions: [String: Int64]? }
    let drafts = entries.enumerated().map { index, entry in
      Entry(id: commandId + "-" + String(index), title: entry.title, text: entry.content)
    }
    let outline = Outline(boardId: boardId, parentId: parentId, entries: drafts, documents: documents)
    let result: Receipt = try await call(operation: .mutateWorkspace,
      request: Request(commandId: commandId, payload: Payload(outline: outline)))
    guard result.status == "applied" else { throw KernelTransportError.unavailable }
    return result.boundVersions
  }

  private static func taskCard(kanbanId: String, title: String, content: String, parentId: String?,
                               status: CardStatus, tagIds: [String], sort: Double,
                               flagged: Bool = false, availableAt: String? = nil, dueAt: String? = nil,
                               directory: Bool = false) -> BoardCard {
    let now = ISO8601DateFormatter().string(from: Date())
    let executionStatus: CardExecutionStatus = switch status {
    case .staged: .staged
    case .inProgress: .inProgress
    case .done: .done
    case .abandoned, .deleted: .paused
    }
    return BoardCard(id: UUID().uuidString.lowercased(), boardId: kanbanId, parentId: parentId,
      title: title, titleAutoGenerated: false, content: content, kind: "task", cardType: directory ? .directory : .task,
      contentMode: "standard", executionStatus: executionStatus, lifecycleStatus: .normal,
      generatedByRuleId: nil, sourceNoteId: nil, sourceNoteBlockId: nil, sourceNoteMissing: false,
      noteArchivedAt: nil, status: status, flagged: !directory && flagged,
      dueAt: directory ? nil : dueAt, triggerAt: nil, availableAt: directory ? nil : availableAt,
      startedAt: nil, repeatEnabled: false,
      repeatPaused: false, repeatPausedAt: nil, repeatInstance: false, isDirectory: directory,
      repeatInterval: 1, repeatUnit: .day, repeatStart: nil, repeatPolicy: nil, repeatWeekdays: [], repeatMonthDays: [],
      repeatAutoAbandonEnabled: false, repeatAutoAbandonAfter: 1, repeatDueEnabled: false,
      repeatDueInterval: 1, repeatDueUnit: .hour, repeatCycleInterval: nil, repeatCycleUnit: nil,
      tagIds: Array(Set(tagIds)).sorted(), childMode: "parallel", sort: sort, focusMinutes: 0,
      pomodoroCount: 0, statusBeforeDelete: nil,
      statusChangedAt: status == .inProgress ? nil : now, createdAt: now,
      updatedAt: now, recordVersion: nil, syncRevision: nil, directChildCount: 0, referenceCount: 0,
      reminderCount: 0)
  }

  public func syncIdentity() async throws -> SyncIdentity {
    let identity: SyncIdentity = try await call(operation: .syncIdentity, request: EmptyRequest())
    verifiedIdentity = identity
    return identity
  }

  public func adoptSyncReplica(_ replicaId: String, pullCursor: String? = nil) async throws {
    let _: AppliedResponse = try await call(operation: .syncAdoptReplica,
      request: AdoptReplicaRequest(replicaId: replicaId, pullCursor: pullCursor))
  }

  public func seedSyncBaseline(limit: Int) async throws -> Bool {
    try await call(operation: .seedSyncBaseline, request: LimitRequest(limit: limit))
  }

  public struct Publication: Codable, Sendable {
    public let checkpointId, deviceId, createdAt: String
    public let through: [String: Int64]
    public var chunkCount = 0, entityCount = 0
    public init(deviceId: String, through: [String: Int64]) {
      self.deviceId = deviceId
      self.through = through
      checkpointId = UUID().uuidString.lowercased()
      createdAt = ISO8601DateFormatter().string(from: Date())
    }
  }
  public struct PublicationPage: Codable, Sendable {
    public struct Cursor: Codable, Sendable { public let phase, lastId: String }
    public struct Objects: Codable, Sendable { public let chunk, manifest, latest: String? }
    public let deferred: Bool?
    public let objects: Objects?
    public let rows: [JSONValue]
    public let nextCursor: Cursor?
  }
  private struct PublicationRequest: Encodable {
    let workspaceId, phase, lastId: String
    let limit: Int
    let publication: Publication
  }
  public func checkpointPage(workspaceId: String, cursor: PublicationPage.Cursor?, publication: Publication) async throws -> PublicationPage {
    try await call(operation: .syncCheckpointPage, request: PublicationRequest(workspaceId: workspaceId,
      phase: cursor?.phase ?? "project", lastId: cursor?.lastId ?? "", limit: 100, publication: publication))
  }

  public nonisolated func exportCheckpoint(path: String, workspaceId: String, destination: String) async throws {
#if canImport(Mobilebridge)
    try await Task.detached(priority: .utility) {
      var error: NSError?
      guard MobilebridgeExportCheckpoint(path, workspaceId, destination, &error) else {
        throw error ?? NSError(domain: "Checkpoint", code: 1)
      }
    }.value
#else
    throw KernelTransportError.unavailable
#endif
  }

  public nonisolated func bootstrapImageNames(path: String, workspaceId: String) async throws -> [String] {
#if canImport(Mobilebridge)
    return try await Task.detached(priority: .utility) {
      var error: NSError?
      let raw = MobilebridgeBootstrapImageNames(path, workspaceId, &error)
      if let error { throw error }
      return try JSONDecoder().decode([String].self, from: Data(raw.utf8))
    }.value
#else
    throw KernelTransportError.unavailable
#endif
  }

  public func pendingSyncOperations(limit: Int64 = 100) async throws -> [SyncOperation] {
    try await call(operation: .claimSyncOperations, request: SyncOutboxRequest(limit: limit))
  }

  public func acknowledgeSyncOperation(id: String, revision: Int64) async throws {
    let _: AppliedResponse = try await call(operation: .ackSyncOutbox, request: SyncAckRequest(operationId: id, revision: revision))
  }

  public func deferSyncOperation(id: String, message: String) async throws {
    let _: AppliedResponse = try await call(operation: .deferSyncOutbox, request: SyncDeferRequest(operationId: id, message: message))
  }

  public func syncCursor() async throws -> String? {
    let response: SyncCursorResponse = try await call(operation: .syncCursor, request: EmptyRequest())
    return response.cursor
  }

  public func stageRemoteSyncBatch(_ batch: SyncPullBatch) async throws {
    let _: AppliedResponse = try await call(operation: .stageSyncInbox, request: batch)
  }

  public func applyStagedCoreSync(limit: Int64 = 100) async throws -> SyncApplyResult {
    try await call(operation: .applyCoreSyncInbox, request: SyncApplyRequest(limit: limit))
  }

  public func recordSyncRuntimeStatus(message: String?) async throws {
    let _: AppliedResponse = try await call(operation: .syncRuntimeStatus, request: SyncStatusRequest(message: message))
  }

  public func listHabits(start: String, end: String, statisticsRange: String = "all",
                         statisticsEnd: String? = nil, habitId: String? = nil) async throws -> HabitPage {
    try await call(operation: .listHabits, request: HabitPageRequest(start: start, end: end,
      statisticsRange: statisticsRange, statisticsEnd: statisticsEnd ?? end, habitId: habitId))
  }

  public func createHabit(freeEdition: Bool = false, commandId: String, input: HabitInput) async throws -> HabitMutationResult {
    try await call(operation: .createHabit, request: HabitCreateRequest(freeEdition: freeEdition, commandId: commandId, payload: input))
  }

  public func updateHabit(freeEdition: Bool = false, commandId: String, habitId: String, expectedRecordVersion: Int64,
                          input: HabitInput) async throws -> HabitMutationResult {
    try await call(operation: .updateHabit, request: HabitUpdateRequest(freeEdition: freeEdition, commandId: commandId, habitId: habitId,
      expectedRecordVersion: expectedRecordVersion, payload: input))
  }

  public func setHabitLifecycle(freeEdition: Bool = false, commandId: String, habitId: String, expectedRecordVersion: Int64,
                                archived: Bool) async throws -> HabitMutationResult {
    try await call(operation: .setHabitLifecycle, request: HabitLifecycleRequest(freeEdition: freeEdition, commandId: commandId,
      habitId: habitId, expectedRecordVersion: expectedRecordVersion, archived: archived))
  }
  public func restoreHabit(freeEdition: Bool = false, commandId: String, habitId: String,
                           expectedRecordVersion: Int64) async throws -> HabitMutationResult {
    try await call(operation: .restoreHabit, request: HabitDeleteRequest(freeEdition: freeEdition, commandId: commandId,
      habitId: habitId, expectedRecordVersion: expectedRecordVersion))
  }
  public func permanentlyDeleteHabit(commandId: String, habitId: String,
                                      expectedRecordVersion: Int64) async throws -> HabitMutationResult {
    try await call(operation: .deleteHabit, request: HabitDeleteRequest(commandId: commandId,
      habitId: habitId, expectedRecordVersion: expectedRecordVersion))
  }

  public struct CheckinState: Codable, Sendable, Equatable {
    public let value: Double
    public let note: String
    public let target: Double

    public init(_ record: HabitCheckin?, target: Double) {
      value = record?.value ?? 0
      note = record?.note ?? ""
      self.target = record?.targetAtCheckin ?? target
    }
  }

  public func setHabitCheckin(commandId: String, habitId: String, date: String, value: Double,
                              note: String, expected: CheckinState? = nil) async throws -> HabitCheckinMutationResult {
    try await call(operation: .setHabitCheckin, request: HabitCheckinRequest(commandId: commandId,
      habitId: habitId, date: date, value: value, note: note, expected: expected))
  }

  public func loadNoteDocument(noteId: String) async throws -> NoteDocument {
    try await call(operation: .getNoteDocument, request: NoteDocumentLookupRequest(noteId: noteId))
  }

  public struct FocusHistorySummary: Codable, Sendable {
    public let minutes, legacyMinutes: Double
    public let sessions, activeDays: Int
    public var average: Double { sessions == 0 ? 0 : max(0, minutes - legacyMinutes) / Double(sessions) }
  }

  public struct FocusEntry: Codable, Identifiable, Sendable {
    public let summary: FocusHistorySummary?
    public let legacy: Bool?
    public let id, completedAt, targetType, journal, title: String
    public let minutes: Double
  }

  public func focusHistory(projectIds: [String], boardId: String, kind: String,
                           start: String, end: String, after: FocusEntry?,
                           lockedProjectIds: [String] = [], unassignedOnly: Bool = false, cardId: String? = nil, includeLegacy: Bool = false) async throws -> [FocusEntry] {
    struct Request: Encodable {
      let projectIds: [String]
      let lockedProjectIds: [String]
      let unassignedOnly: Bool
      let withSummary, includeLegacy: Bool
      let cardId: String?
      let boardId, kind, start, end, before, beforeId: String
    }
    return try await call(operation: .focusHistory, request: Request(projectIds: projectIds,
      lockedProjectIds: lockedProjectIds, unassignedOnly: unassignedOnly, withSummary: after == nil, includeLegacy: includeLegacy, cardId: cardId,
      boardId: boardId, kind: kind, start: start, end: end,
      before: after?.completedAt ?? "", beforeId: after?.id ?? ""))
  }

  public struct VersionPreview: Codable, Identifiable, Sendable {
    public let markdown: String?
    public let pinned: Bool?
    public let id: String
    public let createdAt: String
    public let name: String?
    public let plainText: String
    public let sourceRevision: Int64
    public let kind: String?

    public var displayName: String {
      if kind == "protection", name == "Before sync" { return "同步前保护" }
      if kind == "protection", name == "Before restore" { return "恢复前备份" }
      if let title = name?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty { return title }
      switch kind {
      case "protection": return "恢复前备份"
      case "manual": return "手动保存"
      case "auto", "automatic": return "自动保存"
      default: return "版本 " + String(sourceRevision)
      }
    }
  }

  public struct NoteTaskGroup: Codable, Sendable {
    public let noteId, title: String
    public let descendantCount, completedDescendantCount, overdueDescendantCount: Int64
  }

  public func noteTaskGroups(boardId: String, now: String) async throws -> [NoteTaskGroup] {
    struct Query: Encodable { let boardId, now: String }
    return try await call(operation: .noteTaskGroups, request: Query(boardId: boardId, now: now))
  }

  public struct HistoryCursor: Codable, Sendable { public let id, createdAt: String }
  public struct HistoryPage: Codable, Sendable {
    public let items: [VersionPreview]
    public let nextCursor: HistoryCursor?
    public let changed: Bool
  }
  public func noteHistory(noteId: String, action: String = "list", id: String? = nil,
                          name: String? = nil, pinned: Bool? = nil, cursor: HistoryCursor? = nil) async throws -> HistoryPage {
    struct Query: Encodable {
      let action, noteId: String
      let id, name: String?
      let pinned: Bool?
      let cursor: HistoryCursor?
      let limit: Int
    }
    return try await call(operation: .noteHistory, request: Query(action: action,
      noteId: noteId, id: id, name: name, pinned: pinned, cursor: cursor, limit: 30))
  }

  public func saveNoteDocument(commandId: String, noteId: String, expectedRevision: Int64,
                               document: [String: JSONValue], restoreVersionId: String? = nil, editorBase: [String: JSONValue]? = nil) async throws -> NoteDocumentMutationResult {
    let changes = EditorTodoChanges(base: editorBase, document: document)
    return try await call(operation: .saveNoteDocument, request: MobileNoteDocumentSaveRequest(commandId: commandId,
      noteId: noteId, expectedRevision: expectedRevision, document: document, restoreVersionId: restoreVersionId,
      reconcileTodos: editorBase != nil, newTodos: changes.newTodos, removedBoundTasks: changes.removed))
  }

  public func exchangeSyncV2(generation: String, workspaceId: String, results: [SyncV2Object]) async throws -> SyncV2Step {
    try await call(operation: .exchangeSyncV2, request: SyncV2Exchange(generation: generation, workspaceId: workspaceId, results: results))
  }

  private struct ReadResult<T: Decodable>: Decodable {
    let ok: Bool
    let data: T
  }

  private func call<Request: Encodable, Value: Decodable & Sendable>(operation: KernelOperation,
      request: Request, recover: Bool = true) async throws -> Value {
    let epoch = workspaceEpoch
    let payload = try encoder.encode(request)
    let sent = InteractionMetrics.now
    defer { InteractionMetrics.shared.record("client", sent, operation: operation) }
    let response = try await transport.call(operation: operation.rawValue, request: payload)
    guard epoch == workspaceEpoch else { throw CancellationError() }
    if let failure = try? decoder.decode(KernelFailure.self, from: response), !failure.ok {
      #if YISHAN_LIVE_TIMING
      LiveTiming.shared.log("failure " + operation.rawValue)
      #endif
      // The embedded bridge rejects this code before dispatch. Never replay
      // an ambiguous write, a conflict, or a cancelled read.
      if recover, failure.error.code == .workspaceNotOpen, let recovery = KernelWork.syncRecovery {
        try await reopenForSync(recovery, epoch: epoch)
        return try await call(operation: operation, request: request, recover: false)
      }
      throw KernelRemoteError(error: failure.error)
    }
    do { return try decoder.decode(ReadResult<Value>.self, from: response).data }
    catch {
      #if YISHAN_LIVE_TIMING
      LiveTiming.shared.log("decode " + operation.rawValue)
      if let issue = error as? DecodingError {
        switch issue {
        case .keyNotFound(let key, _): LiveTiming.shared.log("missing " + key.stringValue)
        case .typeMismatch(_, let ctx), .valueNotFound(_, let ctx), .dataCorrupted(let ctx):
          let key = ctx.codingPath.last?.stringValue ?? "-"
          if key.count < 26 && key.allSatisfy({ $0.isLetter }) { LiveTiming.shared.log("field " + key) }
        default: break
        }
      }
      #endif
      throw error
    }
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
  public let sessionId: String?
  public let untimed: Bool?
  public let pausedSessions: [IOSFocusState]?
  public let elapsedMs: Double?
  public func clockMs(at date: Date) -> Double {
    let now = date.timeIntervalSince1970 * 1000
    if let elapsedMs { return elapsedMs + (running ? max(0, now - startedAt) : 0) }
    return running ? max(0, endsAt - now) : remainingMs
  }

  public let cardId: String
  public let targetType: String
  public let startedAt: Double
  public let endsAt: Double
  public let remainingMs: Double
  public let durationMs: Double
  public let running: Bool

  public init(cardId: String, targetType: String, startedAt: Double, endsAt: Double,
              remainingMs: Double, durationMs: Double, running: Bool, elapsedMs: Double? = nil, pausedSessions: [IOSFocusState]? = nil, untimed: Bool? = nil, sessionId: String? = nil) {
    self.sessionId = sessionId
    self.untimed = untimed == true ? true : nil
    self.pausedSessions = pausedSessions?.isEmpty == false ? pausedSessions : nil
    self.elapsedMs = elapsedMs
    self.cardId = cardId; self.targetType = targetType; self.startedAt = startedAt
    self.endsAt = endsAt; self.remainingMs = remainingMs; self.durationMs = durationMs
    self.running = running
  }
}

public struct IOSFocusStateResult: Codable, Sendable {
  public let applied: Bool
  public let changed: Bool
}

public struct IOSTaskReport: Codable, Sendable {
  public struct Cursor: Codable, Sendable {
    public let at, id: String
  }
  public struct Row: Codable, Sendable, Identifiable {
    public let id, at, title, project, board: String
    public let createdAt, dueAt: String?
    public let generated: Bool
  }
  public struct Day: Codable, Sendable {
    public let index, created, completed, generated: Int
  }
  public struct Group: Codable, Sendable {
    public let kind, id, title, project: String
    public let count: Int
  }
  public struct Review: Codable, Sendable {
    public let counts: [String: Int]
    public let meanMinutes, medianMinutes: Double
  }
  public struct Comparison: Codable, Sendable, Identifiable {
    public let id, title: String
    public let created, completed, started, important, overdue: Int
  }
  public struct Backlog: Codable, Sendable {
    public let counts: [String: Int]
    public let groups: [Group]
  }
  public struct Trend: Codable, Sendable {
    public let supportsDetails: Bool?
    public let days: [Day]?
    public let items: [Row]?
    public let next: Cursor?
    public let backlog: Backlog?
    public let groups: [Comparison]?
    public let review: Review?
  }
  public let started, important, overdue, importantOverdue, totalCompletedCards: Int
  public let todayCompletedCards, weekCompletedCards, monthCompletedCards, yearCompletedCards: Int
  public let trend: Trend
}

public struct IOSPeriodFocus: Codable, Sendable {
  public let todayMinutes, weekMinutes, monthMinutes, yearMinutes: Double
  public let todaySessions, weekSessions, monthSessions, yearSessions: Int

  public func period(_ index: Int) -> (minutes: Double, sessions: Int)? {
    guard (0..<3).contains(index) else { return nil }
    let minutes = [todayMinutes, weekMinutes, monthMinutes, yearMinutes]
    let sessions = [todaySessions, weekSessions, monthSessions, yearSessions]
    return (minutes[index+1] - minutes[index], sessions[index+1] - sessions[index])
  }
}

public struct IOSFocusBreakdown: Codable, Sendable {
  public struct Day: Codable, Sendable {
    public let date: String
    public let minutes: Double
    public let sessions: Int
  }
  public struct Project: Codable, Sendable {
    public let projectId, title: String
    public let minutes: Double
    public let sessions: Int
  }
  public let days: [Day]?
  public let projectTotals: [Project]?
}

public struct IOSFocusTotals: Codable, Sendable {
  public let totalMinutes: Double
  public let totalSessions: Int
}

public struct IOSFocusChoice: Codable, Sendable, Identifiable {
  public let id: String
  public let title: String
}

public struct IOSFocusAllocation: Codable, Sendable {
  public let type: String
  public let id: String
  public init(type: String, id: String) { self.type = type; self.id = id }
}

private struct FocusChoiceRequest: Codable, Sendable {
  let kind: String
  let parent: String
  let offset: Int
}

public struct IOSFocusCompletion: Codable, Sendable {
  public let paused: Bool?
  public let journal: String?
  public let allocation: IOSFocusAllocation?
  public let recordId: String
  public let cardId: String
  public let targetType: String
  public let endsAt: Double
  public let durationMs: Double
  public let completedAt: String

  public init(recordId: String, cardId: String, targetType: String, endsAt: Double, durationMs: Double, completedAt: String, allocation: IOSFocusAllocation? = nil, journal: String? = nil, paused: Bool? = nil) {
    self.paused = paused
    self.journal = journal
    self.allocation = allocation
    self.recordId = recordId; self.cardId = cardId; self.targetType = targetType; self.endsAt = endsAt
    self.durationMs = durationMs; self.completedAt = completedAt
  }
}

public struct IOSFocusCreditResult: Codable, Sendable {
  public let applied: Bool
  public let belowMinimum: Bool?
}

public struct IOSReminderSpec: Codable, Sendable, Hashable {
  public let anchor: String
  public let offsetMinutes: Int64
  public let at: String?
  public init(anchor: String, offsetMinutes: Int64, at: String? = nil) {
    self.anchor = anchor; self.offsetMinutes = offsetMinutes; self.at = at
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
private struct ChildCardsFilter: Codable { let independentChildren: Bool; let statuses: [String]; let cardTypes: [String]; let now: String }
private struct ChildCardsRequest: Codable { let cardId: String; let cursor: CardPageCursor?; let limit: Int; let query: ChildCardsFilter }
private struct EntityIdRequest: Codable { let cardId: String }
private struct HierarchyStatisticsRequest: Codable { let cardIds: [String]; let now: String }
private struct KanbanStatisticsRequest: Codable { let boardIds: [String] }
private struct ProjectIdRequest: Codable { let projectId: String }
private struct ExistsResult: Codable { let exists: Bool }
private struct DeletionImpactRequest: Codable { let type: String; let id: String; let mergeInto: String? }
private struct ManagementCursor: Encodable { let changedAt: String; let id: String; let type: String }
private struct DataManagementPageRequest: Encodable {
  let lifecycle: String
  let limit: Int
  let locateType: String
  let locateId: String
  let after: ManagementCursor?
}
private struct CardIdsRequest: Codable { let cardIds: [String] }
private struct LimitRequest: Codable { let limit: Int }
private struct SyncConflictResolutionRequest: Codable { let id: String; let resolution: String }
private struct ReferenceSearchRequest: Codable { let query: String; let limit: Int }
private struct ReferenceTargetRequest: Codable { let targetType: String; let targetId: String }
private struct SetReferenceRequest: Codable { let cardId: String; let targetType: String; let targetId: String; let add: Bool; let kind: String?; var commandId = newKernelCommandID() }
private struct AppStateGetRequest: Codable { let key: String }
private struct AppStatePatchRequest: Codable {
  let key: String
  let patch: [String: JSONValue]
  let expected: [String: JSONValue]?
  var commandId = newKernelCommandID()
}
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
private struct ProjectPatchRequest: Codable, Sendable { let requireUnused: Bool?; let freeEdition: Bool; let commandId: String; let projectId: String; let expectedRecordVersion: Int64; let payload: [String: JSONValue] }
private struct ProjectDeleteRequest: Codable, Sendable { let commandId: String; let projectId: String; let expectedRecordVersion: Int64 }
private struct KanbanCreateRequest: Codable, Sendable { var freeEdition: Bool? = nil; let commandId: String; let payload: KanbanShell }
private struct KanbanPatchRequest: Codable, Sendable { var freeEdition: Bool? = nil; let commandId: String; let kanbanId: String; let expectedRecordVersion: Int64; let payload: [String: JSONValue] }
private struct KanbanDeleteRequest: Codable, Sendable { let commandId: String; let kanbanId: String; let expectedRecordVersion: Int64 }
private struct CardPatchRequest: Codable, Sendable { let commandId: String; let cardId: String; let expectedRecordVersion: Int64; let payload: [String: JSONValue] }
private struct CardVersionRequest: Codable, Sendable { let commandId: String; let cardId: String; let expectedRecordVersion: Int64 }
private struct CardReorderRequest: Codable, Sendable { let commandId: String; let payload: [CardPosition] }
private struct TagCreateRequest: Codable, Sendable { let commandId: String; let payload: Tag }
private struct TagPatchRequest: Codable, Sendable { let requireUnused: Bool?; let commandId: String; let tagId: String; let expectedRecordVersion: Int64; let payload: [String: JSONValue] }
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
  let habitId: String?
}
private struct HabitCreateRequest: Codable, Sendable { var freeEdition: Bool? = nil; let commandId: String; let payload: HabitInput }
private struct HabitUpdateRequest: Codable, Sendable { var freeEdition: Bool? = nil; let commandId: String; let habitId: String; let expectedRecordVersion: Int64; let payload: HabitInput }
private struct HabitLifecycleRequest: Codable, Sendable { var freeEdition: Bool? = nil; let commandId: String; let habitId: String; let expectedRecordVersion: Int64; let archived: Bool }
private struct HabitDeleteRequest: Codable, Sendable { var freeEdition: Bool? = nil; let commandId: String; let habitId: String; let expectedRecordVersion: Int64 }
private struct HabitCheckinRequest: Codable, Sendable {
  let commandId, habitId, date: String
  let value: Double
  let note: String
  let expected: KernelClient.CheckinState?
}
private struct NoteDocumentLookupRequest: Codable, Sendable { let noteId: String }
struct EditorTodoChanges {
  var newTodos: [String: String] = [:]
  var removed: [[String: String]] = []

  init(base: [String: JSONValue]?, document: [String: JSONValue]) {
    guard let base else { return }
    var remaining = Set<String>()
    func bindings(_ root: [String: JSONValue]) -> [String: String] {
      var result: [String: String] = [:]
      func visit(_ items: JSONValue?) {
        guard case .array(let blocks) = items else { return }
        for case .object(let block) in blocks {
          if case .string("task_list_item") = block["type"], case .string(let id) = block["id"] {
            remaining.insert(id)
          }
          if case .string("task_list_item") = block["type"], case .string(let id) = block["id"],
             case .object(let props) = block["props"], case .string(let task) = props["boundTaskId"] {
            if case .string("manual") = props["bindingState"] { /* reference only */ } else { result[id] = task }
          }
          visit(block["children"])
        }
      }
      visit(root["blocks"])
      return result
    }
    let before = bindings(base)
    remaining.removeAll()
    let after = bindings(document)
    for (id, task) in after where before[id] == nil && task.hasPrefix("todo-") { newTodos[id] = task }
    for (id, task) in before where !remaining.contains(id) { removed.append(["blockId": id, "taskId": task]) }
  }
}

private struct MobileNoteDocumentSaveRequest: Codable, Sendable {
  let commandId: String; let noteId: String; let expectedRevision: Int64; let document: [String: JSONValue]
  let restoreVersionId: String?
  let reconcileTodos: Bool
  let newTodos: [String: String]
  let removedBoundTasks: [[String: String]]
}

#if YISHAN_LIVE_TIMING
// No payloads, identities, page content or credentials in the timing report.
final class LiveTiming: @unchecked Sendable {
  static let shared = LiveTiming()
  private let lock = NSLock()
  private var lines = [String]()
  private let start = ProcessInfo.processInfo.systemUptime
  var ms: Int { Int((ProcessInfo.processInfo.systemUptime - start) * 1000) }
  func log(_ line: String) {
    lock.lock(); defer { lock.unlock() }
    if lines.count < 25000 { lines.append("\(ms) \(line)") }
  }
  func flush() {
    lock.lock(); let copy = lines; lock.unlock()
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("live-perf.txt")
    try? Data(copy.joined(separator: "\n").utf8).write(to: url, options: [.atomic, .completeFileProtection])
  }
}
#endif

// Inherited by child tasks. Explicit actions default to the interactive lane.
public actor SyncRecovery {
  fileprivate let client: KernelClient
  fileprivate let epoch: UInt64
  fileprivate let identity: SyncIdentity
  fileprivate let allowed: @Sendable (String) async -> Bool
  private var used = false

  fileprivate init(client: KernelClient, epoch: UInt64, identity: SyncIdentity,
                   allowed: @escaping @Sendable (String) async -> Bool) {
    self.client = client
    self.epoch = epoch
    self.identity = identity
    self.allowed = allowed
  }

  fileprivate func claim() async throws -> Bool {
    guard !used else { throw KernelTransportError.unavailable }
    used = true
    return await allowed(identity.workspaceId)
  }
}

public enum KernelWork {
  @TaskLocal public static var syncRecovery: SyncRecovery?
  @TaskLocal public static var maintenance = false
}

struct KernelAdmission {
  // Only page reads with cancellation-aware callers may be dropped.
  static func discardable(_ operation: String) -> Bool {
    switch KernelOperation(rawValue: operation) {
    case .listCalendarCards, .listScheduleCards, .listOverdueCards,
         .listProjectStatusCards, .listImportantCards, .searchWorkspace: return true
    default: return false
    }
  }

  private var burst = 0
  // A read can pass only automatic work, never a pending user write or session boundary.
  mutating func next(_ lanes: [Lane]) -> Int {
    if burst < 6, lanes.first == .maintenance,
       let index = lanes.firstIndex(where: { $0 != .maintenance }), lanes[index] == .read {
      burst += 1
      return index
    }
    burst = 0
    return 0
  }
  enum Lane { case read, maintenance, barrier }
}

#if canImport(Mobilebridge)
import Mobilebridge

public actor EmbeddedKernelTransport: KernelTransport {
  private let worker: MobileWorker
  private let snapshotWorker: MobileWorker
  private let shortWorker: MobileWorker
  private var shortBusy = false
  private var permitsSnapshot = false
  private var exchanging = false
  private var snapshotBusy = false
  private var busy = false
  private var policy = KernelAdmission()
  private var waiting: [(KernelAdmission.Lane, CheckedContinuation<Void, Never>)] = []

  public init() {
    let bridge = SharedMobileService()
    worker = MobileWorker(bridge)
    snapshotWorker = MobileWorker(bridge)
    shortWorker = MobileWorker(bridge)
  }

  private func enter(_ lane: KernelAdmission.Lane) async {
    if !busy { busy = true; return }
    await withCheckedContinuation { waiting.append((lane, $0)) }
  }

  private func leave() {
    // Keep the admission barrier until all calls have left Go.
    guard !shortBusy && !snapshotBusy && !permitsSnapshot else { return }
    guard !waiting.isEmpty else { busy = false; return }
    let i = policy.next(waiting.map { $0.0 })
    waiting.remove(at: i).1.resume()
  }

  public func open(workspacePath: String, writable: Bool) async throws {
    await enter(.barrier)
    defer { leave() }
    try await worker.open(workspacePath: workspacePath, writable: writable)
  }

  public func close() async {
    await enter(.barrier)
    defer { leave() }
    await worker.close()
  }

  public func call(operation: String, request: Data) async throws -> Data {
    let queuedAt = InteractionMetrics.now
    let discardable = KernelAdmission.discardable(operation) && !KernelWork.maintenance
    if discardable { try Task.checkCancellation() }
    let read = operation.hasSuffix(".list") || operation == "search.query"
    #if YISHAN_LIVE_TIMING
    let meter = LiveTiming.shared
    let start = meter.ms
    #endif
    let kind = KernelOperation(rawValue: operation)
    // Background page reads own a snapshot too. Allow interactive reads to
    // overlap them, but never admit maintenance ahead of a waiting barrier.
    let snapshotPage = KernelAdmission.discardable(operation) || kind == .listRootCards || kind == .taskStatistics
    let page = !KernelWork.maintenance && snapshotPage
    let shortRead = kind == .cardExecutionContext || kind == .cardExecutionContexts || kind == .syncIdentity || kind == .syncStatus || kind == .cardEntities
    // Reserve a short-read worker even if two long queries overlap.
    // Only the snapshot worker may run an exchange alongside a read.
    // A queued barrier always closes admission to additional work.
    let available = permitsSnapshot && waiting.isEmpty
    let short = available && shortRead && !shortBusy
    let overlap = available && !snapshotBusy && (page || (kind == .exchangeSyncV2 && !exchanging))
    if short {
      shortBusy = true
    } else if overlap {
      snapshotBusy = true
    } else {
      await enter(KernelWork.maintenance ? .maintenance : ((read || page) ? .read : .barrier))
      exchanging = kind == .exchangeSyncV2
      permitsSnapshot = exchanging || snapshotPage || kind == .calendarPreviews
    }
    defer {
      if short { shortBusy = false }
      else if overlap { snapshotBusy = false }
      else { permitsSnapshot = false; exchanging = false }
      leave()
    }
    InteractionMetrics.shared.record("queue", queuedAt, operation: kind)
    let executing = InteractionMetrics.now
    defer { InteractionMetrics.shared.record("bridge", executing, operation: kind) }
    #if YISHAN_LIVE_TIMING
    let admitted = meter.ms
    if discardable && Task.isCancelled { meter.log("dropped " + operation) }
    defer { meter.log("call \(operation) \(admitted - start) \(meter.ms - admitted)") }
    #endif
    if discardable { try Task.checkCancellation() }
    let selected = short ? shortWorker : (overlap ? snapshotWorker : worker)
    return try await selected.call(operation: operation, request: request)
  }
}

// Cancel is concurrency-safe in Go and scoped to this one read.
private final class PageCancellation: @unchecked Sendable {
  let token: MobilebridgePageRead
  init(_ token: MobilebridgePageRead) { self.token = token }
}

// Keep synchronous gomobile work off the admission actor and the UI actor.
private final class SharedMobileService: @unchecked Sendable {
  // Go serializes writers and protects the repository lifetime with an RWMutex.
  let service = MobilebridgeCreateService()!
}

private actor MobileWorker: KernelTransport {
  private let bridge: SharedMobileService
  private var service: MobilebridgeService { bridge.service }
  init(_ bridge: SharedMobileService) { self.bridge = bridge }

  public func open(workspacePath: String, writable: Bool) async throws {
    let response = service.open(workspacePath, writable: writable)
    guard response.contains("\"ok\":true") else { throw KernelTransportError.unavailable }
  }

  public func close() async { _ = service.close() }

  public func call(operation: String, request: Data) async throws -> Data {
    guard let input = String(data: request, encoding: .utf8) else { throw KernelTransportError.invalidUTF8 }
    let output: String
    if KernelAdmission.discardable(operation), !KernelWork.maintenance,
       let token = service.newPageRead() {
      let read = PageCancellation(token)
      output = await withTaskCancellationHandler {
        read.token.run(operation, requestJSON: input)
      } onCancel: {
        read.token.cancel()
      }
      try Task.checkCancellation()
    } else {
      output = service.call(operation, requestJSON: input)
    }
    guard let data = output.data(using: .utf8) else { throw KernelTransportError.invalidUTF8 }
    return data
  }
}
#endif

private struct SyncV2Exchange: Codable, Sendable {
  let generation: String
  let workspaceId: String
  let results: [SyncV2Object]
}
public struct SyncV2Object: Codable, Sendable {
  public let kind: String
  public let key: String
  public var keys: [String]?
  public var body: Data?
}
public struct SyncV2Step: Codable, Sendable {
  public let action: SyncV2Object?
  public let completion: String?
}

public enum WorkspaceOrigin {
  public static func label(_ id: String, name: String, device: String?, among rows: [(String, String)]) -> String {
    func key(_ value: String) -> String {
      value.precomposedStringWithCompatibilityMapping.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ").lowercased()
    }
    let current = key(name)
    let ids = rows.filter { key($0.1) == current }.map { $0.0 }
    guard ids.contains(where: { $0 != id }) else { return name }
    let cleaned = (device ?? "").components(separatedBy: CharacterSet.controlCharacters).joined()
    let source = String(cleaned.trimmingCharacters(in: .whitespacesAndNewlines).prefix(64))
    return name + " — " + (source.isEmpty ? "" : source + " · ") + code(id, among: ids)
  }

  public static func code(_ id: String, among ids: [String]) -> String {
    func compact(_ value: String) -> String {
      guard value == value.lowercased(), UUID(uuidString: value) != nil else { return value }
      return value.replacingOccurrences(of: "-", with: "")
    }
    let value = compact(id)
    let others = ids.filter { $0 != id }.map(compact)
    if others.contains(value) { return id }
    var length = 6
    while length < value.count && others.contains(where: { $0.hasPrefix(value.prefix(length)) }) {
      length += 1
    }
    return String(value.prefix(length))
  }
}
