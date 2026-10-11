#if canImport(CardexKernelContract)
import CardexKernelContract
#endif
import Foundation
#if os(iOS)
import UserNotifications
#endif

private extension Dictionary where Key == String, Value == JSONValue {
  func stringValue(for key: String) -> String? {
    guard case .string(let value) = self[key] else { return nil }
    return value
  }

  func intValue(for key: String) -> Int64 {
    guard case .number(let value) = self[key] else { return 0 }
    return Int64(value)
  }

  func optionalIntValue(for key: String) -> Int64? {
    guard case .number(let value) = self[key] else { return nil }
    return Int64(value)
  }

  func boolValue(for key: String) -> Bool {
    guard case .bool(let value) = self[key] else { return false }
    return value
  }
}

public struct IOSSyncStatus: Sendable {
  public let configured: Bool
  public let pendingUploadCount: Int64
  public let downloadedPendingCount: Int64
  public let unresolvedConflictCount: Int64
  public let retryingCount: Int64
  public let lastError: String?
  public let lastCheckedAt: String?
}

public struct IOSProjectStatistics: Sendable {
  public let statusCounts: StatusCounts
  public let focusMinutes: Double
  public let pomodoroCount: Double
}

public struct IOSVisitHistoryEntry: Codable, Sendable, Identifiable, Equatable {
  public let id: String
  public let label: String
  public let detail: String?
  public let visitedAt: Double
  public let page: String
  public let projectId: String?
  public let kanbanId: String?
  public let cardId: String?
}

public struct IOSCardDefaults: Sendable, Equatable {
  public var defaultStartTime = "08:00"
  public var defaultDueTime = "17:00"
  public var repeatDefaultStartTime = "08:00"
  public var repeatHourlyStartMinute: Int64 = 0
  public var repeatHourlyDurationMinutes: Int64 = 50
  public var repeatLongDurationHours: Int64 = 10
  public var repeatEarlyCompletionLimit: Int64 = 7
}

@MainActor
public final class CardexWorkspaceModel: ObservableObject {
  @Published public private(set) var projects: [Project] = []
  @Published public private(set) var kanbans: [KanbanShell] = []
  @Published public private(set) var cards: [BoardCard] = []
  @Published public var selectedProjectId: String?
  @Published public var selectedKanbanId: String?
  @Published public private(set) var selectedProjectHasNotes = false
  @Published public private(set) var loading = false
  @Published public private(set) var errorMessage: String?
  @Published public private(set) var focusState: IOSFocusState?
  @Published public private(set) var visitHistory: [IOSVisitHistoryEntry] = []
  @Published public private(set) var importantNotice: String?
  @Published public private(set) var remoteChangeVersion: UInt64 = 0
  @Published public private(set) var remotelyChangedKanbanIds: Set<String> = []
  @Published public private(set) var canUndo = false
  @Published public private(set) var canRedo = false
  @Published public private(set) var cardDefaults = IOSCardDefaults()
  @Published public var isPro = false
  public var onLocalMutation: (() async -> Void)?

  private let client: KernelClient
  private var projectCursor: ProjectCursor?
  private var cardCursor: CardPageCursor?
  private var loadedProjectId: String?
  private var loadedKanbanId: String?
  private var workspacePreferenceKey = ""
  private enum HistoryMutation {
    case card(label: String, cardId: String, before: [String: JSONValue], after: [String: JSONValue])
    case move(label: String, cardId: String, before: CardPosition, after: CardPosition)

    var label: String {
      switch self {
      case .card(let label, _, _, _), .move(let label, _, _, _): return label
      }
    }
  }
  private var undoMutations: [HistoryMutation] = []
  private var redoMutations: [HistoryMutation] = []
  private var applyingHistory = false

  public init(client: KernelClient) { self.client = client }

  public func open(workspacePath: String) async {
    loading = true
    errorMessage = nil
    do {
      try await client.open(workspacePath: workspacePath, writable: true)
      focusState = try await client.focusState()
      await reloadCardDefaults()
      workspacePreferenceKey = workspacePath
      undoMutations = []
      redoMutations = []
      updateHistoryAvailability()
      loadVisitHistory()
      projects = []
      projectCursor = nil
      loadedProjectId = nil
      loadedKanbanId = nil
      try await loadMoreProjects()
      let savedProject = UserDefaults.standard.string(forKey: preferenceKey("project"))
      if let target = savedProject.flatMap({ saved in projects.first(where: { $0.id == saved }) }) ?? projects.first {
        await selectProject(target.id)
      }
    } catch {
      errorMessage = Self.safeMessage(for: error)
    }
    loading = false
  }

  public func close() async {
    await client.close()
    projects = []
    kanbans = []
    cards = []
    selectedProjectId = nil
    selectedKanbanId = nil
    selectedProjectHasNotes = false
    focusState = nil
    cardDefaults = IOSCardDefaults()
    visitHistory = []
    undoMutations = []
    redoMutations = []
    updateHistoryAvailability()
    loadedProjectId = nil
    loadedKanbanId = nil
  }

  public func saveCardDefaults(_ value: IOSCardDefaults) async -> Bool {
    let normalized = Self.normalizedCardDefaults(value)
    do {
      let applied = try await client.patchAppState(key: "schedule_settings", patch: [
        "defaultStartTime": .string(normalized.defaultStartTime),
        "defaultDueTime": .string(normalized.defaultDueTime),
        "repeatDefaultStartTime": .string(normalized.repeatDefaultStartTime),
        "repeatHourlyStartMinute": .number(Double(normalized.repeatHourlyStartMinute)),
        "repeatHourlyDurationMinutes": .number(Double(normalized.repeatHourlyDurationMinutes)),
        "repeatLongDurationHours": .number(Double(normalized.repeatLongDurationHours)),
        "repeatEarlyCompletionLimit": .number(Double(normalized.repeatEarlyCompletionLimit))
      ])
      if applied {
        cardDefaults = normalized
        if let onLocalMutation { Task { await onLocalMutation() } }
      }
      return applied
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  private func reloadCardDefaults() async {
    do {
      let value = try await client.loadAppState(key: "schedule_settings")
      cardDefaults = Self.normalizedCardDefaults(IOSCardDefaults(
        defaultStartTime: value.stringValue(for: "defaultStartTime") ?? "08:00",
        defaultDueTime: value.stringValue(for: "defaultDueTime") ?? "17:00",
        repeatDefaultStartTime: value.stringValue(for: "repeatDefaultStartTime") ?? "08:00",
        repeatHourlyStartMinute: value.optionalIntValue(for: "repeatHourlyStartMinute") ?? 0,
        repeatHourlyDurationMinutes: value.optionalIntValue(for: "repeatHourlyDurationMinutes") ?? 50,
        repeatLongDurationHours: value.optionalIntValue(for: "repeatLongDurationHours") ?? 10,
        repeatEarlyCompletionLimit: value.optionalIntValue(for: "repeatEarlyCompletionLimit") ?? 7))
    } catch { cardDefaults = IOSCardDefaults() }
  }

  private static func normalizedCardDefaults(_ value: IOSCardDefaults) -> IOSCardDefaults {
    func time(_ candidate: String, fallback: String) -> String {
      candidate.range(of: #"^(?:[01]\d|2[0-3]):[0-5]\d$"#, options: .regularExpression) == nil
        ? fallback : candidate
    }
    return IOSCardDefaults(defaultStartTime: time(value.defaultStartTime, fallback: "08:00"),
      defaultDueTime: time(value.defaultDueTime, fallback: "17:00"),
      repeatDefaultStartTime: time(value.repeatDefaultStartTime, fallback: "08:00"),
      repeatHourlyStartMinute: min(59, max(0, value.repeatHourlyStartMinute)),
      repeatHourlyDurationMinutes: max(1, value.repeatHourlyDurationMinutes),
      repeatLongDurationHours: max(1, value.repeatLongDurationHours),
      repeatEarlyCompletionLimit: min(100, max(0, value.repeatEarlyCompletionLimit)))
  }

  public func loadMoreProjects() async throws {
    let page = try await client.listProjects(cursor: projectCursor, limit: 30)
    let known = Set(projects.map(\.id))
    projects.append(contentsOf: page.items.filter { !known.contains($0.id) })
    projectCursor = page.nextCursor
  }

  public func selectProject(_ id: String) async {
    guard loadedProjectId != id else { return }
    loadedProjectId = id
    loadedKanbanId = nil
    selectedProjectId = id
    if let project = projects.first(where: { $0.id == id }) {
      recordVisit(page: "projects", label: project.title, projectId: id)
    }
    UserDefaults.standard.set(id, forKey: preferenceKey("project"))
    selectedKanbanId = nil
    selectedProjectHasNotes = false
    cards = []
    cardCursor = nil
    do {
      kanbans = try await client.listKanbans(projectId: id).kanbans
      selectedProjectHasNotes = try await client.hasActiveProjectNotes(projectId: id)
      let savedKanban = UserDefaults.standard.string(forKey: preferenceKey("kanban.\(id)"))
      if let target = savedKanban.flatMap({ saved in kanbans.first(where: { $0.id == saved }) }) ?? kanbans.first {
        await selectKanban(target.id)
      }
    } catch {
      selectedProjectHasNotes = false
      errorMessage = Self.safeMessage(for: error)
    }
  }

  public func selectKanban(_ id: String) async {
    guard loadedKanbanId != id else { return }
    loadedKanbanId = id
    selectedKanbanId = id
    if let kanban = kanbans.first(where: { $0.id == id }) {
      let projectTitle = projects.first(where: { $0.id == selectedProjectId })?.title
      recordVisit(page: "projects", label: [projectTitle, kanban.id.lowercased().hasPrefix("__cardex_project_inbox__:") ? "收件箱" : kanban.title]
        .compactMap { $0 }.joined(separator: " > "), projectId: selectedProjectId, kanbanId: id)
    }
    if let projectId = selectedProjectId {
      UserDefaults.standard.set(id, forKey: preferenceKey("kanban.\(projectId)"))
    }
    cards = []
    cardCursor = nil
    await loadMoreCards()
  }

  public func refreshSelectedKanban() async {
    guard let id = selectedKanbanId else { return }
    loadedKanbanId = nil
    await selectKanban(id)
  }

  public func createProject(title: String) async -> Bool {
    let value = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty else { return false }
    guard isPro || projects.count < 3 else {
      errorMessage = "免费版每个工作空间最多创建 3 个项目。买断专业版后可解除限制。"
      return false
    }
    let now = Self.kernelTimestamp()
    let id = UUID().uuidString.lowercased()
    let project = Project(id: id, title: value, titleAutoGenerated: false,
      color: Self.palette[projects.count % Self.palette.count], sort: Double(projects.count),
      focusMinutes: 0, pomodoroCount: 0, createdAt: now, updatedAt: now,
      deletedAt: nil, archivedAt: nil, recordVersion: nil, syncRevision: nil)
    do {
      let created = try await client.createProject(commandId: UUID().uuidString.lowercased(), project: project).project
      let inbox = KanbanShell(id: "__cardex_project_inbox__:\(id)", projectId: id, status: "active",
        statusChangedAt: nil, title: "收件箱", titleAutoGenerated: true, color: "#aeb1b9", sort: -1,
        height: nil, executionMode: "parallel", focusMinutes: 0, pomodoroCount: 0,
        filter: Self.inboxFilter, cardCount: 0, rootCardCount: 0, recordVersion: nil,
        syncRevision: nil, createdAt: nil, updatedAt: nil, deletedAt: nil)
      _ = try await client.createKanban(commandId: UUID().uuidString.lowercased(), kanban: inbox)
      projects.append(created)
      await selectProject(created.id)
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func renameProject(_ project: Project, title: String) async -> Bool {
    let value = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty, let version = project.recordVersion else { return false }
    do {
      let updated = try await client.patchProject(commandId: UUID().uuidString.lowercased(),
        projectId: project.id, expectedRecordVersion: version,
        patch: ["title": .string(value), "titleAutoGenerated": .bool(false)]).project
      if let index = projects.firstIndex(where: { $0.id == project.id }) { projects[index] = updated }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func setProjectLifecycle(_ project: Project, archived: Bool) async -> Bool {
    guard let version = project.recordVersion else { return false }
    let now = Self.kernelTimestamp()
    let patch: [String: JSONValue] = archived
      ? ["archivedAt": .string(now), "deletedAt": .null]
      : ["archivedAt": .null, "deletedAt": .string(now)]
    do {
      _ = try await client.patchProject(commandId: UUID().uuidString.lowercased(),
        projectId: project.id, expectedRecordVersion: version, patch: patch)
      projects.removeAll { $0.id == project.id }
      if selectedProjectId == project.id {
        selectedProjectId = nil; selectedKanbanId = nil; kanbans = []; cards = []
        loadedProjectId = nil; loadedKanbanId = nil
        if let first = projects.first { await selectProject(first.id) }
      }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func createKanban(title: String) async -> Bool {
    let value = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty, let projectId = selectedProjectId else { return false }
    let ordinaryCount = kanbans.filter { !$0.id.hasPrefix("__cardex_project_inbox__:") }.count
    let kanban = KanbanShell(id: UUID().uuidString.lowercased(), projectId: projectId, status: "active",
      statusChangedAt: nil, title: value, titleAutoGenerated: false,
      color: Self.palette[ordinaryCount % Self.palette.count], sort: Double(ordinaryCount), height: nil,
      executionMode: "parallel", focusMinutes: 0, pomodoroCount: 0, filter: Self.defaultFilter,
      cardCount: 0, rootCardCount: 0, recordVersion: nil, syncRevision: nil,
      createdAt: nil, updatedAt: nil, deletedAt: nil)
    do {
      let created = try await client.createKanban(commandId: UUID().uuidString.lowercased(), kanban: kanban).kanban
      kanbans.append(created)
      await selectKanban(created.id)
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func renameKanban(_ kanban: KanbanShell, title: String) async -> Bool {
    let value = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty, let version = kanban.recordVersion,
          !kanban.id.hasPrefix("__cardex_project_inbox__:") else { return false }
    do {
      let updated = try await client.patchKanban(commandId: UUID().uuidString.lowercased(),
        kanbanId: kanban.id, expectedRecordVersion: version,
        patch: ["title": .string(value), "titleAutoGenerated": .bool(false)]).kanban
      if let index = kanbans.firstIndex(where: { $0.id == kanban.id }) { kanbans[index] = updated }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func setKanbanLifecycle(_ kanban: KanbanShell, deleted: Bool) async -> Bool {
    guard let version = kanban.recordVersion,
          !kanban.id.hasPrefix("__cardex_project_inbox__:") else { return false }
    let status = deleted ? "deleted" : "archived"
    do {
      _ = try await client.patchKanban(commandId: UUID().uuidString.lowercased(),
        kanbanId: kanban.id, expectedRecordVersion: version,
        patch: ["status": .string(status), "statusChangedAt": .string(Self.kernelTimestamp())])
      kanbans.removeAll { $0.id == kanban.id }
      if selectedKanbanId == kanban.id {
        selectedKanbanId = nil; cards = []; loadedKanbanId = nil
        if let first = kanbans.first { await selectKanban(first.id) }
      }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func moveKanban(_ kanbanId: String, before targetId: String) async -> Bool {
    guard kanbanId != targetId,
          !kanbanId.hasPrefix("__cardex_project_inbox__:"),
          !targetId.hasPrefix("__cardex_project_inbox__:"),
          let source = kanbans.first(where: { $0.id == kanbanId }),
          let version = source.recordVersion else { return false }
    var ordered = kanbans.filter { !$0.id.hasPrefix("__cardex_project_inbox__:") }
      .sorted { $0.sort == $1.sort ? $0.id < $1.id : $0.sort < $1.sort }
    ordered.removeAll { $0.id == kanbanId }
    guard let targetIndex = ordered.firstIndex(where: { $0.id == targetId }) else { return false }
    let nextSort = ordered[targetIndex].sort
    let previousSort = targetIndex > 0 ? ordered[targetIndex - 1].sort : nextSort - 2
    let newSort = (previousSort + nextSort) / 2
    do {
      let updated = try await client.patchKanban(commandId: UUID().uuidString.lowercased(),
        kanbanId: source.id, expectedRecordVersion: version, patch: ["sort": .number(newSort)]).kanban
      if let index = kanbans.firstIndex(where: { $0.id == source.id }) { kanbans[index] = updated }
      kanbans.sort { lhs, rhs in
        let lhsInbox = lhs.id.hasPrefix("__cardex_project_inbox__:")
        let rhsInbox = rhs.id.hasPrefix("__cardex_project_inbox__:")
        if lhsInbox != rhsInbox { return lhsInbox }
        return lhs.sort == rhs.sort ? lhs.id < rhs.id : lhs.sort < rhs.sort
      }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func loadMoreCards() async {
    guard let kanbanId = selectedKanbanId else { return }
    do {
      let page = try await client.listRootCards(request: CardPageRequest(kanbanId: kanbanId,
        cursor: cardCursor, limit: 40, statuses: ["waiting", "staged", "in_progress", "done", "abandoned"],
        cardTypes: ["task", "directory", "recurrence_rule", "note"], now: Self.kernelTimestamp()))
      let known = Set(cards.map(\.id))
      cards.append(contentsOf: page.cards.filter { !known.contains($0.id) })
      cardCursor = page.nextCursor
    } catch { errorMessage = Self.safeMessage(for: error) }
  }

  public func loadKanbanPage(_ kanbanId: String, cursor: CardPageCursor? = nil,
                             limit: Int64 = 40) async -> CardPage? {
    do {
      return try await client.listRootCards(request: CardPageRequest(kanbanId: kanbanId,
        cursor: cursor, limit: limit, statuses: Self.visibleStatuses,
        cardTypes: ["task", "directory", "recurrence_rule", "note"], now: Self.kernelTimestamp()))
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func addTask(title: String, content: String = "", status: CardStatus = .inProgress,
                      flagged: Bool = false, availableAt: String? = nil, dueAt: String? = nil,
                      directory: Bool = false, kanbanId destinationKanbanId: String? = nil) async -> Bool {
    let normalized = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let kanbanId = destinationKanbanId ?? selectedKanbanId, !normalized.isEmpty else { return false }
    guard await canCreateOrdinaryCard(in: kanbanId) else { return false }
    do {
      let card = try await client.createTaskCard(kanbanId: kanbanId, title: normalized, content: content)
      if kanbanId == selectedKanbanId { cards.insert(card, at: 0) }
      if status != .inProgress || flagged || availableAt != nil || dueAt != nil || directory {
        guard await updateCard(card.id, title: normalized, content: content, status: status,
          flagged: flagged, availableAt: availableAt, dueAt: dueAt, updateSchedule: true,
          directory: directory, sourceCard: card) else { return false }
      }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return false
    }
  }

  public func addTasks(_ entries: [(title: String, content: String)], kanbanId: String) async -> Int {
    var created = 0
    for entry in entries {
      guard await addTask(title: entry.title, content: entry.content, kanbanId: kanbanId) else { break }
      created += 1
    }
    return created
  }

  public func addRecurrenceRule(title: String, content: String, interval: Int64,
                                unit: RepeatUnit, start: Date,
                                kanbanId destinationKanbanId: String? = nil) async -> Bool {
    let normalized = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let kanbanId = destinationKanbanId ?? selectedKanbanId, !normalized.isEmpty else { return false }
    guard await canCreateOrdinaryCard(in: kanbanId) else { return false }
    let now = Self.kernelTimestamp()
    let weekday = Int64(Calendar.current.component(.weekday, from: start) - 1)
    let monthDay = Int64(Calendar.current.component(.day, from: start))
    let dueInterval: Int64 = unit == .minute ? 60
      : unit == .hour ? cardDefaults.repeatHourlyDurationMinutes : cardDefaults.repeatLongDurationHours
    let dueUnit: RepeatDueUnit = unit == .minute ? .second : unit == .hour ? .minute : .hour
    let card = BoardCard(id: UUID().uuidString.lowercased(), boardId: kanbanId, parentId: nil,
      title: normalized, titleAutoGenerated: false, content: content, kind: "task",
      cardType: .recurrenceRule, contentMode: "standard", executionStatus: .inProgress,
      lifecycleStatus: .normal, generatedByRuleId: nil, sourceNoteId: nil,
      sourceNoteBlockId: nil, sourceNoteMissing: false, noteArchivedAt: nil,
      status: .inProgress, flagged: false, dueAt: nil, triggerAt: nil, availableAt: nil,
      startedAt: nil, repeatEnabled: true, repeatPaused: false, repeatPausedAt: nil,
      repeatInstance: false, isDirectory: true, repeatInterval: max(1, interval), repeatUnit: unit,
      repeatStart: Self.kernelTimestamp(start), repeatWeekdays: unit == .week ? [weekday] : [],
      repeatMonthDays: unit == .month ? [monthDay] : [], repeatAutoAbandonEnabled: false,
      repeatAutoAbandonAfter: 1, repeatDueEnabled: true, repeatDueInterval: dueInterval,
      repeatDueUnit: dueUnit, repeatCycleInterval: nil, repeatCycleUnit: nil, tagIds: [],
      childMode: "serial", sort: -Date().timeIntervalSince1970, focusMinutes: 0,
      pomodoroCount: 0, statusBeforeDelete: nil, statusChangedAt: nil, createdAt: now,
      updatedAt: now, recordVersion: nil, syncRevision: nil, directChildCount: 0, referenceCount: 0,
      reminderCount: 0)
    do {
      let result = try await client.createCards(command: CreateCardsCommand(
        commandId: UUID().uuidString.lowercased(), payload: [card]))
      if let created = result.cards.first, kanbanId == selectedKanbanId { cards.insert(created, at: 0) }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func addNote(title: String, kanbanId: String) async -> BoardCard? {
    let normalized = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !normalized.isEmpty, await canCreateOrdinaryCard(in: kanbanId) else { return nil }
    let now = Self.kernelTimestamp()
    let card = BoardCard(id: UUID().uuidString.lowercased(), boardId: kanbanId, parentId: nil,
      title: normalized, titleAutoGenerated: false, content: "", kind: "note", cardType: .note,
      contentMode: "note", executionStatus: .inProgress, lifecycleStatus: .normal,
      generatedByRuleId: nil, sourceNoteId: nil, sourceNoteBlockId: nil, sourceNoteMissing: false,
      noteArchivedAt: nil, status: .inProgress, flagged: false,
      dueAt: nil, triggerAt: nil, availableAt: nil, startedAt: nil, repeatEnabled: false,
      repeatPaused: false, repeatPausedAt: nil, repeatInstance: false, isDirectory: false,
      repeatInterval: 1, repeatUnit: .day, repeatStart: nil, repeatWeekdays: [], repeatMonthDays: [],
      repeatAutoAbandonEnabled: false, repeatAutoAbandonAfter: 1, repeatDueEnabled: false,
      repeatDueInterval: 1, repeatDueUnit: .hour, repeatCycleInterval: nil, repeatCycleUnit: nil,
      tagIds: [], childMode: "parallel", sort: -Date().timeIntervalSince1970, focusMinutes: 0,
      pomodoroCount: 0, statusBeforeDelete: nil, statusChangedAt: nil, createdAt: now,
      updatedAt: now, recordVersion: nil, syncRevision: nil, directChildCount: 0, referenceCount: 0,
      reminderCount: 0)
    do {
      let result = try await client.createCards(command: CreateCardsCommand(
        commandId: UUID().uuidString.lowercased(), payload: [card]))
      guard let created = result.cards.first else { return nil }
      selectedProjectHasNotes = true
      if kanbanId == selectedKanbanId { cards.insert(created, at: 0) }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return created
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func loadNoteDocument(noteId: String) async -> NoteDocument? {
    do { return try await client.loadNoteDocument(noteId: noteId) }
    catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func savePlainNoteDocument(_ document: NoteDocument, text: String) async -> NoteDocument? {
    let existingIds: [String] = {
      guard case .array(let blocks) = document.document["blocks"] else { return [] }
      return blocks.compactMap { value in
        guard case .object(let block) = value,
              case .string(let type) = block["type"], type == "paragraph",
              case .string(let id) = block["id"] else { return nil }
        return id
      }
    }()
    let lines = text.components(separatedBy: "\n")
    let blocks: [JSONValue] = lines.enumerated().map { index, line in
      var block: [String: JSONValue] = [
        "id": .string(index < existingIds.count ? existingIds[index] : UUID().uuidString.lowercased()),
        "type": .string("paragraph")
      ]
      if !line.isEmpty {
        block["content"] = .array([.object(["type": .string("text"), "text": .string(line)])])
      }
      return .object(block)
    }
    let payload: [String: JSONValue] = [
      "version": .number(1), "documentId": .string(document.noteId), "blocks": .array(blocks)
    ]
    do {
      let result = try await client.saveNoteDocument(commandId: UUID().uuidString.lowercased(),
        noteId: document.noteId, expectedRevision: document.revision, document: payload)
      if let onLocalMutation { Task { await onLocalMutation() } }
      return result.document
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func saveNoteDocument(_ document: NoteDocument,
                               payload: [String: JSONValue]) async -> NoteDocument? {
    do {
      let result = try await client.saveNoteDocument(commandId: UUID().uuidString.lowercased(),
        noteId: document.noteId, expectedRevision: document.revision, document: payload)
      if let onLocalMutation { Task { await onLocalMutation() } }
      return result.document
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func updateCard(_ id: String, title: String, content: String,
                         status: CardStatus, flagged: Bool,
                         availableAt: String? = nil, dueAt: String? = nil,
                         updateSchedule: Bool = false,
                         directory: Bool? = nil,
                         tagIds: [String]? = nil,
                         sourceCard: BoardCard? = nil) async -> Bool {
    let index = cards.firstIndex(where: { $0.id == id })
    guard let current = index.map({ cards[$0] }) ?? sourceCard else { return false }
    let endingStatuses: Set<CardStatus> = [.done, .staged, .abandoned]
    if status != current.status,
       endingStatuses.contains(status),
       !endingStatuses.contains(current.status),
       !(await canEndRepeatInstanceEarly(current)) {
      return false
    }
    var patch: [String: JSONValue] = [:]
    let normalizedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !normalizedTitle.isEmpty else { return false }
    if normalizedTitle != current.title { patch["title"] = .string(normalizedTitle) }
    if content != current.content { patch["content"] = .string(content) }
    if flagged != current.flagged { patch["flagged"] = .bool(flagged) }
    if let tagIds, tagIds != current.tagIds {
      patch["tagIds"] = .array(tagIds.map(JSONValue.string))
    }
    if let directory, directory != current.isDirectory {
      patch["cardType"] = .string(directory ? CardType.directory.rawValue : CardType.task.rawValue)
      patch["kind"] = .string(directory ? "directory" : "task")
      patch["isDirectory"] = .bool(directory)
      if directory {
        patch["flagged"] = .bool(false)
        patch["availableAt"] = .null
        patch["dueAt"] = .null
        patch["triggerAt"] = .null
      }
    }
    if updateSchedule {
      if availableAt != current.availableAt { patch["availableAt"] = availableAt.map(JSONValue.string) ?? .null }
      if dueAt != current.dueAt { patch["dueAt"] = dueAt.map(JSONValue.string) ?? .null }
    }
    if status != current.status {
      patch["status"] = .string(status.rawValue)
      patch["executionStatus"] = .string(Self.executionStatus(for: status))
      patch["statusChangedAt"] = .string(ISO8601DateFormatter().string(from: Date()))
    }
    guard !patch.isEmpty else { return true }
    do {
      let result = try await client.patchCard(commandId: UUID().uuidString.lowercased(), cardId: id,
        expectedRecordVersion: current.recordVersion ?? 1, patch: patch)
      if let index { cards[index] = result.card }
      registerHistory(.card(label: "编辑卡片", cardId: id,
        before: Self.inversePatch(for: patch, card: current), after: patch))
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return false
    }
  }

  public func updateRecurrenceRule(_ card: BoardCard, title: String, content: String,
                                   status: CardStatus, flagged: Bool, tagIds: [String],
                                   interval: Int64, unit: RepeatUnit,
                                   start: Date, weekdays: [Int64], monthDays: [Int64],
                                   paused: Bool, dueEnabled: Bool, dueInterval: Int64,
                                   dueUnit: RepeatDueUnit, autoPause: Bool,
                                   autoPauseAfter: Int64) async -> Bool {
    guard card.cardType == .recurrenceRule || card.repeatEnabled else { return false }
    let now = Self.kernelTimestamp()
    let normalizedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !normalizedTitle.isEmpty else { return false }
    let patch: [String: JSONValue] = [
      "title": .string(normalizedTitle),
      "content": .string(content),
      "status": .string(status.rawValue),
      "executionStatus": .string(Self.executionStatus(for: status)),
      "flagged": .bool(flagged),
      "tagIds": .array(tagIds.map(JSONValue.string)),
      "repeatInterval": .number(Double(max(1, interval))),
      "repeatUnit": .string(unit.rawValue),
      "repeatStart": .string(Self.kernelTimestamp(start)),
      "repeatWeekdays": .array(weekdays.map { .number(Double($0)) }),
      "repeatMonthDays": .array(monthDays.map { .number(Double($0)) }),
      "repeatPaused": .bool(paused),
      "repeatPausedAt": paused ? .string(now) : .null,
      "repeatDueEnabled": .bool(dueEnabled),
      "repeatDueInterval": .number(Double(max(1, dueInterval))),
      "repeatDueUnit": .string(dueUnit.rawValue),
      "repeatAutoAbandonEnabled": .bool(autoPause),
      "repeatAutoAbandonAfter": .number(Double(max(1, autoPauseAfter)))
    ]
    do {
      let result = try await client.patchCard(commandId: UUID().uuidString.lowercased(),
        cardId: card.id, expectedRecordVersion: card.recordVersion ?? 1, patch: patch)
      if let index = cards.firstIndex(where: { $0.id == card.id }) { cards[index] = result.card }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func toggleCardCompletion(_ id: String, sourceCard: BoardCard? = nil) async {
    guard let card = cards.first(where: { $0.id == id }) ?? sourceCard else { return }
    let nextStatus: CardStatus = card.status == .done ? .inProgress : .done
    if await updateCard(id, title: card.title, content: card.content,
        status: nextStatus, flagged: card.flagged, sourceCard: card) {
      if nextStatus == .done { clearScheduledReminders(cardId: id) }
      else if let specs = try? await client.cardReminderSettings(cardId: id) {
        _ = await saveReminderSettings(cardId: id, title: card.title, specs: specs)
      }
    }
  }

  private func canEndRepeatInstanceEarly(_ card: BoardCard) async -> Bool {
    guard let triggerValue = card.triggerAt, let trigger = Self.parseKernelDate(triggerValue),
          trigger > Date(), let ruleId = card.generatedByRuleId ?? card.parentId else { return true }
    guard let rule = (try? await client.cardEntities(cardIds: [ruleId]))?.first,
          rule.cardType == .recurrenceRule || rule.repeatEnabled else { return true }
    let limit = Int(cardDefaults.repeatEarlyCompletionLimit)
    var count = 0
    var cursor: CardPageCursor?
    repeat {
      guard let page = try? await client.listChildCards(cardId: ruleId, cursor: cursor, limit: 100,
        statuses: ["staged", "done", "abandoned"], cardTypes: ["task"], now: Self.kernelTimestamp()) else {
        return false
      }
      count += page.cards.filter { child in
        guard child.id != card.id, let value = child.triggerAt,
              let date = Self.parseKernelDate(value) else { return false }
        return date > Date() && (child.status == .done || child.status == .staged || child.status == .abandoned)
      }.count
      if count >= limit {
        importantNotice = "重复卡片“\(rule.title.isEmpty ? "未命名" : rule.title)”最多允许提前结束 \(limit) 个未来实例。"
        return false
      }
      cursor = page.nextCursor
    } while cursor != nil
    return true
  }

  public func toggleCardFlagged(_ id: String, sourceCard: BoardCard? = nil) async -> Bool {
    guard let card = cards.first(where: { $0.id == id }) ?? sourceCard,
          card.cardType != .directory, !card.isDirectory else { return false }
    return await updateCard(id, title: card.title, content: card.content,
      status: card.status, flagged: !card.flagged, sourceCard: card)
  }

  public func deleteCard(_ id: String, sourceCard: BoardCard? = nil) async -> Bool {
    let index = cards.firstIndex(where: { $0.id == id })
    guard let card = index.map({ cards[$0] }) ?? sourceCard else { return false }
    let now = ISO8601DateFormatter().string(from: Date())
    do {
      _ = try await client.patchCard(commandId: UUID().uuidString.lowercased(), cardId: id,
        expectedRecordVersion: card.recordVersion ?? 1, patch: [
          "lifecycleStatus": .string(CardLifecycleStatus.deleted.rawValue),
          "status": .string(CardStatus.deleted.rawValue),
          "executionStatus": .string(CardExecutionStatus.paused.rawValue),
          "statusBeforeDelete": .string(card.status.rawValue),
          "statusChangedAt": .string(now)
        ])
      if let index { cards.remove(at: index) }
      registerHistory(.card(label: "删除卡片", cardId: id, before: [
        "lifecycleStatus": .string((card.lifecycleStatus ?? .normal).rawValue),
        "status": .string(card.status.rawValue),
        "executionStatus": .string((card.executionStatus ?? .inProgress).rawValue),
        "statusBeforeDelete": card.statusBeforeDelete.map(JSONValue.string) ?? .null
      ], after: [
        "lifecycleStatus": .string(CardLifecycleStatus.deleted.rawValue),
        "status": .string(CardStatus.deleted.rawValue),
        "executionStatus": .string(CardExecutionStatus.paused.rawValue),
        "statusBeforeDelete": .string(card.status.rawValue)
      ]))
      clearScheduledReminders(cardId: id)
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return false
    }
  }

  public func loadChildren(of cardId: String) async -> [BoardCard] {
    do {
      return try await client.listChildCards(cardId: cardId, cursor: nil, limit: 100,
        statuses: ["waiting", "staged", "in_progress", "done", "abandoned"],
        cardTypes: ["task", "directory", "recurrence_rule", "note"], now: Self.kernelTimestamp()).cards
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return []
    }
  }

  public func addChild(to parent: BoardCard, title: String) async -> BoardCard? {
    let normalized = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !normalized.isEmpty, await canCreateOrdinaryCard(in: parent.boardId) else { return nil }
    do {
      let child = try await client.createTaskCard(kanbanId: parent.boardId, title: normalized,
        parentId: parent.id)
      if let onLocalMutation { Task { await onLocalMutation() } }
      return child
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return nil
    }
  }

  public func addChildren(to parent: BoardCard,
                          entries: [(title: String, content: String)]) async -> Int {
    var created = 0
    for entry in entries {
      guard let child = await addChild(to: parent, title: entry.title) else { break }
      if !entry.content.isEmpty {
        guard await updateCard(child.id, title: child.title, content: entry.content,
          status: child.status, flagged: child.flagged, sourceCard: child) else { break }
      }
      created += 1
    }
    return created
  }

  private func canCreateOrdinaryCard(in kanbanId: String) async -> Bool {
    guard !isPro else { return true }
    let projectId = kanbans.first(where: { $0.id == kanbanId })?.projectId
      ?? (kanbanId.hasPrefix("__cardex_project_inbox__:")
        ? String(kanbanId.dropFirst("__cardex_project_inbox__:".count)) : nil)
    guard let projectId, !projectId.isEmpty else { return true }
    do {
      if try await client.projectQuotaCardCount(projectId: projectId) < 100 { return true }
      errorMessage = "免费版每个项目最多创建 100 张普通卡片。买断专业版后可解除限制。"
      return false
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return false
    }
  }

  public func moveCard(_ id: String, to kanbanId: String, sourceCard: BoardCard? = nil) async -> Bool {
    guard !kanbanId.isEmpty else { return false }
    let index = cards.firstIndex(where: { $0.id == id })
    let residentCard = index.map({ cards[$0] }) ?? sourceCard
    let card: BoardCard?
    if let residentCard { card = residentCard }
    else { card = await loadCardEntity(id) }
    guard let card else { return false }
    guard !card.repeatInstance, card.generatedByRuleId == nil else { return false }
    if card.boardId == kanbanId { return true }
    do {
      let destination = CardPosition(id: card.id, boardId: kanbanId, parentId: nil,
        sort: -Date().timeIntervalSince1970)
      _ = try await client.reorderCards(commandId: UUID().uuidString.lowercased(), positions: [destination])
      registerHistory(.move(label: "移动卡片", cardId: card.id,
        before: CardPosition(id: card.id, boardId: card.boardId, parentId: card.parentId, sort: card.sort),
        after: destination))
      if let index { cards.remove(at: index) }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return false
    }
  }

  public func undo() async {
    guard let mutation = undoMutations.popLast() else { return }
    if await applyHistory(mutation, forward: false) {
      redoMutations.append(mutation)
      importantNotice = "已撤销：\(mutation.label)"
    } else {
      undoMutations.append(mutation)
    }
    updateHistoryAvailability()
  }

  public func redo() async {
    guard let mutation = redoMutations.popLast() else { return }
    if await applyHistory(mutation, forward: true) {
      undoMutations.append(mutation)
      importantNotice = "已取消撤销：\(mutation.label)"
    } else {
      redoMutations.append(mutation)
    }
    updateHistoryAvailability()
  }

  public func dismissImportantNotice() { importantNotice = nil }

  public func locateCard(_ cardId: String) async -> BoardCard? {
    do {
      let raw = try await client.cardContext(cardId: cardId)
      guard case .object(let context) = raw else { return await loadCardEntity(cardId) }
      guard case .object(let board) = context["board"] else { return await loadCardEntity(cardId) }
      let projectId = board.stringValue(for: "projectId")
      let kanbanId = board.stringValue(for: "id")
      if let projectId, projectId != selectedProjectId { await selectProject(projectId) }
      if let kanbanId, kanbanId != selectedKanbanId { await selectKanban(kanbanId) }
      return try await client.cardEntities(cardIds: [cardId]).first
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return nil
    }
  }

  private func registerHistory(_ mutation: HistoryMutation) {
    guard !applyingHistory else { return }
    undoMutations.append(mutation)
    if undoMutations.count > 100 { undoMutations.removeFirst(undoMutations.count - 100) }
    redoMutations.removeAll()
    importantNotice = "已完成：\(mutation.label)"
    updateHistoryAvailability()
  }

  private func updateHistoryAvailability() {
    canUndo = !undoMutations.isEmpty
    canRedo = !redoMutations.isEmpty
  }

  private func applyHistory(_ mutation: HistoryMutation, forward: Bool) async -> Bool {
    applyingHistory = true
    defer { applyingHistory = false }
    do {
      switch mutation {
      case .card(_, let cardId, let before, let after):
        guard let current = try await client.cardEntities(cardIds: [cardId]).first else { return false }
        let result = try await client.patchCard(commandId: UUID().uuidString.lowercased(), cardId: cardId,
          expectedRecordVersion: current.recordVersion ?? 1, patch: forward ? after : before)
        if let index = cards.firstIndex(where: { $0.id == cardId }) { cards[index] = result.card }
        else if result.card.lifecycleStatus == .normal && result.card.status != .deleted,
                result.card.boardId == selectedKanbanId { cards.insert(result.card, at: 0) }
      case .move(_, let cardId, let before, let after):
        _ = try await client.reorderCards(commandId: UUID().uuidString.lowercased(),
          positions: [forward ? after : before])
        if let index = cards.firstIndex(where: { $0.id == cardId }),
           (forward ? after.boardId : before.boardId) != selectedKanbanId { cards.remove(at: index) }
      }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return false
    }
  }

  private static func inversePatch(for patch: [String: JSONValue], card: BoardCard) -> [String: JSONValue] {
    var result: [String: JSONValue] = [:]
    for key in patch.keys {
      switch key {
      case "title": result[key] = .string(card.title)
      case "content": result[key] = .string(card.content)
      case "flagged": result[key] = .bool(card.flagged)
      case "tagIds": result[key] = .array(card.tagIds.map(JSONValue.string))
      case "cardType": result[key] = .string((card.cardType ?? .task).rawValue)
      case "kind": result[key] = .string(card.kind)
      case "isDirectory": result[key] = .bool(card.isDirectory)
      case "availableAt": result[key] = card.availableAt.map(JSONValue.string) ?? .null
      case "dueAt": result[key] = card.dueAt.map(JSONValue.string) ?? .null
      case "triggerAt": result[key] = card.triggerAt.map(JSONValue.string) ?? .null
      case "status": result[key] = .string(card.status.rawValue)
      case "executionStatus": result[key] = .string((card.executionStatus ?? .inProgress).rawValue)
      case "statusChangedAt": result[key] = card.statusChangedAt.map(JSONValue.string) ?? .null
      default: break
      }
    }
    return result
  }

  public func loadSystemInboxPage(cursor: CardPageCursor? = nil, limit: Int64 = 40) async -> CardPage? {
    do {
      return try await client.listSystemInboxCards(request: InboxCardPageRequest(
        cursor: cursor, limit: limit, statuses: ["waiting", "staged", "in_progress", "done", "abandoned"],
        cardTypes: ["task", "directory", "recurrence_rule", "note"], now: Self.kernelTimestamp()))
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func loadImportantPage(cursor: GlobalCardPageCursor? = nil,
                                limit: Int64 = 40, projectIds: [String] = [],
                                statuses: [String] = ["waiting", "staged", "in_progress", "done", "abandoned"],
                                mergeRepeats: Bool = false) async -> GlobalCardPage? {
    do {
      return try await client.listImportantCards(request: ImportantCardQuery(projectIds: projectIds,
        statuses: statuses, mergeRepeats: mergeRepeats,
        now: Self.kernelTimestamp(), cursor: cursor, limit: limit))
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func loadTags() async -> [Tag] {
    do { return try await client.listTags() }
    catch { errorMessage = Self.safeMessage(for: error); return [] }
  }

  public func createTag(title: String, parentId: String?, sort: Double) async -> Bool {
    let value = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty else { return false }
    let now = Self.kernelTimestamp()
    let tag = Tag(id: UUID().uuidString.lowercased(), title: value, titleAutoGenerated: false,
      parentId: parentId, sort: sort, createdAt: now, updatedAt: now, deletedAt: nil,
      recordVersion: 1, syncRevision: 0)
    do {
      _ = try await client.createTag(commandId: UUID().uuidString.lowercased(), tag: tag)
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func renameTag(_ tag: Tag, title: String) async -> Bool {
    let value = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty else { return false }
    do {
      _ = try await client.patchTag(commandId: UUID().uuidString.lowercased(), tagId: tag.id,
        expectedRecordVersion: tag.recordVersion,
        patch: ["title": .string(value), "titleAutoGenerated": .bool(false)])
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func deleteTag(_ tag: Tag) async -> Bool {
    do {
      _ = try await client.patchTag(commandId: UUID().uuidString.lowercased(), tagId: tag.id,
        expectedRecordVersion: tag.recordVersion, patch: ["deletedAt": .string(Self.kernelTimestamp())])
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func loadTagCards(tagId: String, projectId: String? = nil,
                           statuses: [String] = ["waiting", "staged", "in_progress", "done", "abandoned"],
                           cursor: GlobalCardPageCursor? = nil,
                           limit: Int64 = 60) async -> GlobalCardPage? {
    do {
      return try await client.listTagCards(request: TagCardQuery(tagIds: [tagId],
        projectIds: projectId.map { [$0] } ?? [], statuses: statuses,
        now: Self.kernelTimestamp(), cursor: cursor, limit: limit))
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func loadCalendarPage(from start: Date, to end: Date,
                               projectIds: [String] = [],
                               statuses: [String] = ["waiting", "staged", "in_progress", "done", "abandoned"],
                               flaggedOnly: Bool = false,
                               cursor: GlobalCardPageCursor? = nil,
                               limit: Int64 = 60) async -> GlobalCardPage? {
    do {
      return try await client.listCalendarCards(request: CalendarCardQuery(projectIds: projectIds,
        statuses: statuses, flaggedOnly: flaggedOnly, now: Self.kernelTimestamp(),
        rangeStart: Self.kernelTimestamp(start), rangeEnd: Self.kernelTimestamp(end),
        cursor: cursor, limit: limit))
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func calendarCreationKanban(projectIds: [String]) async -> String {
    guard projectIds.count == 1, let projectId = projectIds.first else { return "__cardex_inbox__" }
    do {
      let shells = projectId == selectedProjectId ? kanbans : try await client.listKanbans(projectId: projectId).kanbans
      return shells.first(where: { $0.id.hasPrefix("__cardex_project_inbox__:") })?.id
        ?? shells.first?.id ?? "__cardex_inbox__"
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return "__cardex_inbox__"
    }
  }

  public func loadSchedulePage(projectIds: [String] = [],
                               statuses: [String] = ["waiting", "staged", "in_progress", "done", "abandoned"],
                               flaggedOnly: Bool = false, mergeRepeats: Bool = false,
                               cursor: GlobalCardPageCursor? = nil,
                               limit: Int64 = 60) async -> GlobalCardPage? {
    do {
      return try await client.listScheduleCards(request: ScheduleCardQuery(projectIds: projectIds,
        statuses: statuses, flaggedOnly: flaggedOnly, mergeRepeats: mergeRepeats,
        now: Self.kernelTimestamp(), anchorDate: Self.dayString(Date()), cursor: cursor, limit: limit))
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func loadOverduePage(projectIds: [String] = [],
                              statuses: [String] = ["waiting", "staged", "in_progress"],
                              flaggedOnly: Bool = false, mergeRepeats: Bool = false,
                              cursor: GlobalCardPageCursor? = nil,
                              limit: Int64 = 60) async -> GlobalCardPage? {
    do {
      return try await client.listOverdueCards(request: OverdueCardQuery(projectIds: projectIds,
        statuses: statuses, flaggedOnly: flaggedOnly, mergeRepeats: mergeRepeats,
        now: Self.kernelTimestamp(), cursor: cursor, limit: limit))
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func loadHabits() async -> HabitPage? {
    let calendar = Calendar.current
    let start = calendar.date(byAdding: .day, value: -30, to: Date()) ?? Date()
    let end = calendar.date(byAdding: .day, value: 1, to: Date()) ?? Date()
    do { return try await client.listHabits(start: Self.dayString(start), end: Self.dayString(end)) }
    catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func loadWorkspaceSummary() async -> WorkspaceSummary? {
    do { return try await client.workspaceSummary() }
    catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func loadProjectStatistics(projectId: String) async -> IOSProjectStatistics? {
    guard let project = projects.first(where: { $0.id == projectId }) else { return nil }
    do {
      let shells = projectId == selectedProjectId ? kanbans : try await client.listKanbans(projectId: projectId).kanbans
      let statistics = try await client.kanbanStatistics(kanbanIds: shells.map(\.id))
      let page = try await client.listProjectStatusCards(request: ProjectStatusCardQuery(projectId: projectId,
        now: Self.kernelTimestamp(), mergeWaitingRepeats: false, statuses: Self.visibleStatuses,
        cardTypes: ["task"], cursor: nil, limit: 1))
      let counts = page.statusCounts ?? StatusCounts(waiting: 0, staged: 0, in_progress: 0, done: 0, abandoned: 0)
      let ownMinutes = project.focusMinutes + shells.reduce(0) { $0 + $1.focusMinutes }
      let ownPomodoros = project.pomodoroCount + shells.reduce(0) { $0 + $1.pomodoroCount }
      let cardMinutes = statistics.values.reduce(0) { $0 + $1.cardFocusMinutes }
      let cardPomodoros = statistics.values.reduce(0) { $0 + $1.cardPomodoroCount }
      return IOSProjectStatistics(statusCounts: counts, focusMinutes: ownMinutes + cardMinutes,
        pomodoroCount: ownPomodoros + cardPomodoros)
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func loadProjectStatusCards(projectId: String,
                                     statuses: [String] = ["waiting", "staged", "in_progress", "done", "abandoned"],
                                     mergeWaitingRepeats: Bool = false,
                                     cursor: GlobalCardPageCursor? = nil,
                                     limit: Int64 = 60) async -> GlobalCardPage? {
    do {
      return try await client.listProjectStatusCards(request: ProjectStatusCardQuery(
        projectId: projectId, now: Self.kernelTimestamp(), mergeWaitingRepeats: mergeWaitingRepeats,
        statuses: statuses,
        cardTypes: ["task", "directory", "recurrence_rule", "note"], cursor: cursor, limit: limit))
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return nil
    }
  }

  public func loadProjectNotes(projectId: String,
                               cursor: GlobalCardPageCursor? = nil,
                               limit: Int64 = 60) async -> GlobalCardPage? {
    do {
      return try await client.listProjectStatusCards(request: ProjectStatusCardQuery(
        projectId: projectId, now: Self.kernelTimestamp(), mergeWaitingRepeats: false,
        statuses: Self.visibleStatuses, cardTypes: ["note"], cursor: cursor, limit: limit))
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return nil
    }
  }

  public func loadDataManagement(lifecycle: String, limit: Int = 60,
                                 locateType: String = "", locateId: String = "") async -> DataManagementPage? {
    do { return try await client.dataManagementPage(lifecycle: lifecycle, limit: limit,
      locateType: locateType, locateId: locateId) }
    catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func loadSyncConflicts() async -> IOSSyncConflictPage? {
    do { return try await client.syncConflicts(limit: 100) }
    catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func loadSyncStatus() async -> IOSSyncStatus? {
    do {
      guard case .object(let value) = try await client.syncStatus() else { return nil }
      return IOSSyncStatus(configured: value.boolValue(for: "configured"),
        pendingUploadCount: value.intValue(for: "pendingUploadCount"),
        downloadedPendingCount: value.intValue(for: "downloadedPendingCount"),
        unresolvedConflictCount: value.intValue(for: "unresolvedConflictCount"),
        retryingCount: value.intValue(for: "retryingCount"),
        lastError: value.stringValue(for: "lastError"),
        lastCheckedAt: value.stringValue(for: "lastCheckedAt"))
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func resolveSyncConflict(id: String, useRemote: Bool) async -> Bool {
    do {
      let change = try await client.resolveSyncConflict(id: id, resolution: useRemote ? "use_remote" : "keep_local")
      if let change { await applyRemoteChanges([change]) }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func restoreDeletedCard(_ id: String) async -> Bool {
    do {
      guard let card = try await client.cardEntities(cardIds: [id]).first else { return false }
      _ = try await client.restoreCard(commandId: UUID().uuidString.lowercased(), cardId: id,
        expectedRecordVersion: card.recordVersion ?? 1)
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func permanentlyDeleteCard(_ id: String) async -> Bool {
    do {
      guard let card = try await client.cardEntities(cardIds: [id]).first else { return false }
      _ = try await client.permanentlyDeleteCard(commandId: UUID().uuidString.lowercased(), cardId: id,
        expectedRecordVersion: card.recordVersion ?? 1)
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func restoreManagementRecord(_ record: DataManagementRecord) async -> Bool {
    do {
      switch record.type {
      case "project":
        _ = try await client.patchProject(commandId: UUID().uuidString.lowercased(), projectId: record.id,
          expectedRecordVersion: record.recordVersion, patch: ["archivedAt": .null, "deletedAt": .null])
      case "board":
        _ = try await client.patchKanban(commandId: UUID().uuidString.lowercased(), kanbanId: record.id,
          expectedRecordVersion: record.recordVersion,
          patch: ["status": .string("active"), "statusChangedAt": .null, "deletedAt": .null])
      case "card":
        _ = try await client.restoreCard(commandId: UUID().uuidString.lowercased(), cardId: record.id,
          expectedRecordVersion: record.recordVersion)
      case "tag":
        _ = try await client.patchTag(commandId: UUID().uuidString.lowercased(), tagId: record.id,
          expectedRecordVersion: record.recordVersion, patch: ["deletedAt": .null])
      case "habit":
        _ = try await client.restoreHabit(commandId: UUID().uuidString.lowercased(), habitId: record.id,
          expectedRecordVersion: record.recordVersion)
      default:
        errorMessage = "当前版本暂时无法恢复这个数据类型。"
        return false
      }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func permanentlyDeleteManagementRecord(_ record: DataManagementRecord) async -> Bool {
    do {
      switch record.type {
      case "project":
        _ = try await client.permanentlyDeleteProject(commandId: UUID().uuidString.lowercased(),
          projectId: record.id, expectedRecordVersion: record.recordVersion)
      case "board":
        _ = try await client.permanentlyDeleteKanban(commandId: UUID().uuidString.lowercased(),
          kanbanId: record.id, expectedRecordVersion: record.recordVersion)
      case "card":
        _ = try await client.permanentlyDeleteCard(commandId: UUID().uuidString.lowercased(),
          cardId: record.id, expectedRecordVersion: record.recordVersion)
      case "tag":
        _ = try await client.permanentlyDeleteTag(commandId: UUID().uuidString.lowercased(),
          tagId: record.id, expectedRecordVersion: record.recordVersion)
      case "habit":
        _ = try await client.permanentlyDeleteHabit(commandId: UUID().uuidString.lowercased(),
          habitId: record.id, expectedRecordVersion: record.recordVersion)
      default:
        errorMessage = "当前版本暂时无法永久删除这个数据类型。"
        return false
      }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func setHabitCompleted(_ habit: HabitWithStats, completed: Bool) async -> Bool {
    await setHabitCheckin(habit, value: completed ? habit.targetValue : 0, note: "")
  }

  public func setHabitCheckin(_ habit: HabitWithStats, value: Double, note: String) async -> Bool {
    do {
      _ = try await client.setHabitCheckin(commandId: UUID().uuidString.lowercased(), habitId: habit.id,
        date: Self.dayString(Date()), value: max(0, value), note: note)
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func createHabit(_ input: HabitInput) async -> Bool {
    do {
      _ = try await client.createHabit(commandId: UUID().uuidString.lowercased(), input: input)
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func updateHabit(_ habit: HabitWithStats, input: HabitInput) async -> Bool {
    do {
      _ = try await client.updateHabit(commandId: UUID().uuidString.lowercased(), habitId: habit.id,
        expectedRecordVersion: habit.recordVersion, input: input)
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func setHabitLifecycle(_ habit: HabitWithStats, archived: Bool) async -> Bool {
    do {
      _ = try await client.setHabitLifecycle(commandId: UUID().uuidString.lowercased(), habitId: habit.id,
        expectedRecordVersion: habit.recordVersion, archived: archived)
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func searchPage(_ query: String, cursor: SearchPageCursor? = nil,
                         limit: Int64 = 50) async -> SearchPage? {
    let value = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty else { return nil }
    do {
      return try await client.searchWorkspace(request: SearchRequest(query: value,
        filters: SearchFilters(resultTypes: ["project", "board", "card"], lifecycles: ["active", "archived", "deleted"],
          cardStatuses: ["waiting", "staged", "in_progress", "done", "abandoned"], flaggedOnly: false,
          mergeRepeats: false, projectId: nil), cursor: cursor, limit: limit, now: Self.kernelTimestamp()))
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func search(_ query: String) async -> [SearchResult] {
    await searchPage(query)?.results ?? []
  }

  public func loadCardEntity(_ id: String) async -> BoardCard? {
    do { return try await client.cardEntities(cardIds: [id]).first }
    catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func loadCardReferences(_ cardId: String) async -> [CardReference] {
    do { return try await client.cardReferences(cardId: cardId) }
    catch { errorMessage = Self.safeMessage(for: error); return [] }
  }

  public func loadBacklinks(targetType: String, targetId: String) async -> [EntityBacklink] {
    do { return try await client.backlinks(targetType: targetType, targetId: targetId) }
    catch { errorMessage = Self.safeMessage(for: error); return [] }
  }

  public func searchReferenceTargets(_ query: String) async -> [ReferenceTarget] {
    let value = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty else { return [] }
    do { return try await client.searchReferenceTargets(query: value, limit: 40) }
    catch { errorMessage = Self.safeMessage(for: error); return [] }
  }

  public func setCardReference(cardId: String, target: ReferenceTarget, add: Bool) async -> Bool {
    do {
      let applied = try await client.setCardReference(cardId: cardId,
        targetType: target.targetType, targetId: target.targetId, add: add)
      if applied, let onLocalMutation { Task { await onLocalMutation() } }
      return applied
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func resolveReferenceCard(targetType: String, targetId: String) async -> BoardCard? {
    do {
      guard let location = try await client.resolveReference(targetType: targetType, targetId: targetId),
            location.navigable else { return nil }
      return try await client.cardEntities(cardIds: [location.cardId]).first
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func loadWaitingReasons(_ card: BoardCard) async -> [String] {
    var reasons: [String] = []
    let availableAt = card.availableAt == nil ? nil : Self.parseKernelDate(card.availableAt!)
    if let availableAt, availableAt > Date() {
      let formatter = DateFormatter(); formatter.locale = Locale(identifier: "zh_CN")
      formatter.dateFormat = "yyyy年M月d日 HH:mm"
      reasons.append("将在 \(formatter.string(from: availableAt)) 开始")
    }
    do {
      let context = try await client.cardExecutionContext(cardId: card.id)
      if case .object(let root) = context,
         case .array(let dependencies) = root["unfinishedDependencies"] {
        for dependency in dependencies {
          guard case .object(let value) = dependency,
                case .string(let title) = value["title"] else { continue }
          reasons.append("依赖任务“\(title.isEmpty ? "未命名" : title)”尚未完成")
        }
      }
    } catch { errorMessage = Self.safeMessage(for: error) }
    return reasons
  }

  public var canLoadMoreProjects: Bool { projectCursor != nil }
  public var canLoadMoreCards: Bool { cardCursor != nil }
  public func dismissError() { errorMessage = nil }

  public func recordPageVisit(page: String, label: String) {
    recordVisit(page: page, label: label)
  }

  public func recordCardVisit(_ card: BoardCard) {
    let projectTitle = projects.first(where: { $0.id == selectedProjectId })?.title
    let kanbanTitle = kanbans.first(where: { $0.id == card.boardId }).map {
      $0.id.lowercased().hasPrefix("__cardex_project_inbox__:") ? "收件箱" : $0.title
    }
    recordVisit(page: "projects", label: [projectTitle, kanbanTitle, card.title.isEmpty ? "未命名" : card.title]
      .compactMap { $0 }.joined(separator: " > "), detail: card.cardType == .note ? "笔记" : "卡片",
      projectId: selectedProjectId, kanbanId: card.boardId, cardId: card.id)
  }

  public func clearVisitHistory() {
    visitHistory = []
    UserDefaults.standard.removeObject(forKey: preferenceKey("visit-history"))
  }

  public func loadRecentEvents() async -> [KernelChangeEvent] {
    do { return Array(try await client.recentEvents().reversed()) }
    catch { errorMessage = Self.safeMessage(for: error); return [] }
  }

  /// Refreshes only resident shells and the active kanban after remote changes.
  /// Global/page-local surfaces observe remoteChangeVersion and rerun their own bounded query.
  public func applyRemoteChanges(_ changes: [SyncEntityChange]) async {
    guard !changes.isEmpty else { return }
    do {
      let selectedProject = selectedProjectId
      let selectedKanban = selectedKanbanId
      let residentKanbanIds = Set(kanbans.map(\.id))
      let selectedCardIds = Set(cards.map(\.id))
      let cardDefaultsChanged = changes.contains {
        $0.entityType == "app_state" && $0.entityId == "schedule_settings"
      }
      let projectShellChanged = changes.contains { $0.entityType == "project" }
      let selectedProjectChanged = changes.contains {
        ($0.entityType == "project" && $0.entityId == selectedProject)
          || ($0.entityType == "board" && ($0.projectId == selectedProject || residentKanbanIds.contains($0.entityId)))
      }
      let selectedKanbanChanged = changes.contains {
        guard $0.entityType == "card" || $0.entityType == "reminder_settings" || $0.entityType == "note_document"
          || $0.entityType == "card_relation" else { return false }
        // A move event describes the card's new owner. Refresh the selected kanban for
        // every card change in its project as well, so a card moved out of the current
        // kanban does not remain visible until the next full reload.
        return $0.boardId == selectedKanban || $0.projectId == selectedProject
          || selectedCardIds.contains($0.entityId) || ($0.noteId.map(selectedCardIds.contains) ?? false)
      }
      var changedKanbanIds = Set(changes.compactMap(\.boardId))
      changedKanbanIds.formUnion(changes.compactMap { $0.entityType == "board" ? $0.entityId : nil })
      if selectedKanbanChanged, let selectedKanban { changedKanbanIds.insert(selectedKanban) }
      remotelyChangedKanbanIds = changedKanbanIds
      if projectShellChanged {
        try await reloadResidentProjects()
        if let selectedProject, !projects.contains(where: { $0.id == selectedProject }) {
          loadedProjectId = nil
          if let first = projects.first { await selectProject(first.id) }
          else {
            selectedProjectId = nil; selectedKanbanId = nil; kanbans = []; cards = []
          }
          remoteChangeVersion &+= 1
          return
        }
      }
      if selectedProjectChanged, let selectedProject {
        kanbans = try await client.listKanbans(projectId: selectedProject).kanbans
        selectedProjectHasNotes = try await client.hasActiveProjectNotes(projectId: selectedProject)
        if let selectedKanban, !kanbans.contains(where: { $0.id == selectedKanban }) {
          loadedKanbanId = nil
          if let first = kanbans.first { await selectKanban(first.id) }
          else { selectedKanbanId = nil; cards = []; cardCursor = nil }
        }
      }
      if selectedKanbanChanged { await refreshSelectedKanban() }
      if cardDefaultsChanged { await reloadCardDefaults() }
      await reconcileScheduledReminders(for: changes.compactMap {
        $0.entityType == "card" || $0.entityType == "reminder_settings" ? $0.entityId : nil
      })
      remoteChangeVersion &+= 1
    } catch {
      errorMessage = Self.safeMessage(for: error)
    }
  }

  private func reloadResidentProjects() async throws {
    let targetCount = max(projects.count, 30)
    var items: [Project] = []
    var cursor: ProjectCursor?
    repeat {
      let page = try await client.listProjects(cursor: cursor, limit: 30)
      items.append(contentsOf: page.items)
      cursor = page.nextCursor
    } while cursor != nil && items.count < targetCount
    projects = items
    projectCursor = cursor
  }

  private func recordVisit(page: String, label: String, detail: String? = nil,
                           projectId: String? = nil, kanbanId: String? = nil, cardId: String? = nil) {
    guard !workspacePreferenceKey.isEmpty, !label.isEmpty else { return }
    let id = [page, projectId ?? "", kanbanId ?? "", cardId ?? ""].joined(separator: ":")
    let entry = IOSVisitHistoryEntry(id: id, label: label, detail: detail,
      visitedAt: Date().timeIntervalSince1970, page: page, projectId: projectId,
      kanbanId: kanbanId, cardId: cardId)
    visitHistory = [entry] + visitHistory.filter { $0.id != id }
    if visitHistory.count > 200 { visitHistory.removeLast(visitHistory.count - 200) }
    if let data = try? JSONEncoder().encode(visitHistory) {
      UserDefaults.standard.set(data, forKey: preferenceKey("visit-history"))
    }
  }

  private func loadVisitHistory() {
    guard let data = UserDefaults.standard.data(forKey: preferenceKey("visit-history")),
          let entries = try? JSONDecoder().decode([IOSVisitHistoryEntry].self, from: data) else {
      visitHistory = []; return
    }
    visitHistory = Array(entries.prefix(200))
  }

  public func loadReminderSettings(cardId: String) async -> [IOSReminderSpec] {
    do { return try await client.cardReminderSettings(cardId: cardId) }
    catch { errorMessage = Self.safeMessage(for: error); return [] }
  }

  public func saveReminderSettings(cardId: String, title: String,
                                   specs: [IOSReminderSpec]) async -> Bool {
    do {
      let reminders = try await client.saveCardReminderSettings(cardId: cardId, specs: specs)
#if os(iOS)
      clearScheduledReminders(cardId: cardId)
      guard !reminders.isEmpty else { return true }
      let center = UNUserNotificationCenter.current()
      let allowed = try await center.requestAuthorization(options: [.alert, .sound, .badge])
      if !allowed {
        errorMessage = "提醒权限未开启，请在系统设置中允许通知。"
        return false
      }
      try await scheduleReminders(cardId: cardId, title: title, reminders: reminders, center: center)
#endif
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func clearScheduledReminders(cardId: String) {
#if os(iOS)
    let identifiers = ["start", "due"].flatMap { anchor in
      [0, 5, 10, 30, 60, 1440].map { Self.reminderIdentifier(cardId: cardId, anchor: anchor, offset: Int64($0)) }
    }
    UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: identifiers)
#endif
  }

  /// Rebuilds only notifications affected by remotely applied card changes. Notification
  /// authorization is never requested from background sync; an existing grant is required.
  private func reconcileScheduledReminders(for cardIds: [String]) async {
#if os(iOS)
    let ids = Array(Set(cardIds))
    guard !ids.isEmpty else { return }
    let center = UNUserNotificationCenter.current()
    let authorization = await center.notificationSettings().authorizationStatus
    guard authorization == .authorized || authorization == .provisional || authorization == .ephemeral else {
      return
    }
    let entities = (try? await client.cardEntities(cardIds: ids)) ?? []
    let cardsById = Dictionary(uniqueKeysWithValues: entities.map { ($0.id, $0) })
    for cardId in ids {
      clearScheduledReminders(cardId: cardId)
      guard let card = cardsById[cardId], card.lifecycleStatus == .normal,
            card.cardType == .task else { continue }
      guard let specs = try? await client.cardReminderSettings(cardId: cardId), !specs.isEmpty else { continue }
      let reminders = specs.compactMap { spec -> IOSReminder? in
        let source = spec.anchor == "start" ? card.availableAt : card.dueAt
        guard let source, let anchor = Self.parseKernelDate(source) else { return nil }
        let trigger = anchor.addingTimeInterval(-Double(spec.offsetMinutes) * 60)
        return IOSReminder(anchor: spec.anchor, offsetMinutes: spec.offsetMinutes,
          id: Self.reminderIdentifier(cardId: cardId, anchor: spec.anchor, offset: spec.offsetMinutes),
          cardId: cardId, triggerAt: ISO8601DateFormatter().string(from: trigger),
          status: trigger > Date() ? "pending" : "cancelled")
      }
      try? await scheduleReminders(cardId: cardId, title: card.title, reminders: reminders, center: center)
    }
#endif
  }

#if os(iOS)
  private func scheduleReminders(cardId: String, title: String, reminders: [IOSReminder],
                                 center: UNUserNotificationCenter) async throws {
    for reminder in reminders where reminder.status == "pending" {
      guard let date = Self.parseKernelDate(reminder.triggerAt), date > Date() else { continue }
      let content = UNMutableNotificationContent()
      content.title = title.isEmpty ? "未命名卡片" : title
      content.body = reminder.anchor == "start" ? "卡片开始时间已到" : "卡片截止时间提醒"
      content.sound = .default
      content.userInfo = ["cardId": cardId]
      let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, date.timeIntervalSinceNow), repeats: false)
      let request = UNNotificationRequest(identifier: Self.reminderIdentifier(cardId: cardId,
        anchor: reminder.anchor, offset: reminder.offsetMinutes), content: content, trigger: trigger)
      try await center.add(request)
    }
  }
#endif

  public func startFocus(targetId: String, targetType: String, durationMinutes: Int = 25) async {
    let now = Date().timeIntervalSince1970 * 1_000
    let duration = Double(max(1, durationMinutes)) * 60_000
    let state = IOSFocusState(cardId: targetId, targetType: targetType, startedAt: now,
      endsAt: now + duration, remainingMs: duration, durationMs: duration, running: true)
    await persistFocusState(state)
  }

  public func toggleFocusPause() async {
    guard let current = focusState else { return }
    let now = Date().timeIntervalSince1970 * 1_000
    let remaining = current.running ? max(0, current.endsAt - now) : current.remainingMs
    let state = IOSFocusState(cardId: current.cardId, targetType: current.targetType,
      startedAt: current.startedAt, endsAt: current.running ? current.endsAt : now + remaining,
      remainingMs: remaining, durationMs: current.durationMs, running: !current.running)
    await persistFocusState(state)
  }

  public func cancelFocus() async { await persistFocusState(nil) }

  public func completeFocus() async {
    guard let current = focusState else { return }
    do {
      let completion = IOSFocusCompletion(cardId: current.cardId, targetType: current.targetType,
        endsAt: current.endsAt, durationMs: current.durationMs, completedAt: Self.kernelTimestamp())
      let result = try await client.completeFocus(commandId: UUID().uuidString.lowercased(), completion: completion)
      if result.applied {
        focusState = nil
        if let onLocalMutation { Task { await onLocalMutation() } }
      }
    } catch { errorMessage = Self.safeMessage(for: error) }
  }

  public func finishFocusIfNeeded(at date: Date = Date()) async {
    guard let current = focusState, current.running,
          current.endsAt <= date.timeIntervalSince1970 * 1_000 else { return }
    await completeFocus()
  }

  public func focusTargetTitle(_ state: IOSFocusState) -> String {
    switch state.targetType {
    case "project": return projects.first(where: { $0.id == state.cardId })?.title ?? "项目"
    case "board":
      guard let kanban = kanbans.first(where: { $0.id == state.cardId }) else { return "看板" }
      return kanban.id.lowercased().hasPrefix("__cardex_project_inbox__:") ? "收件箱" : kanban.title
    default: return cards.first(where: { $0.id == state.cardId })?.title ?? "卡片"
    }
  }

  private func persistFocusState(_ state: IOSFocusState?) async {
    do {
      _ = try await client.saveFocusState(commandId: UUID().uuidString.lowercased(), state: state)
      focusState = state
    } catch { errorMessage = Self.safeMessage(for: error) }
  }

  private static let visibleStatuses = ["waiting", "staged", "in_progress", "done", "abandoned"]
  private static let palette = ["#4f9688", "#668fbb", "#a07eb5", "#c48765", "#6f9b67", "#b47878"]
  private static let defaultFilter = CardFilter(waiting: true, staged: true, in_progress: true,
    done: false, abandoned: false, deleted: false)
  private static let inboxFilter = CardFilter(waiting: true, staged: true, in_progress: true,
    done: false, abandoned: false, deleted: false)

  private static func kernelTimestamp(_ date: Date = Date()) -> String {
    ISO8601DateFormatter().string(from: date)
  }

  private static func parseKernelDate(_ value: String) -> Date? {
    let precise = ISO8601DateFormatter()
    precise.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return precise.date(from: value) ?? ISO8601DateFormatter().date(from: value)
  }

  private static func dayString(_ date: Date) -> String {
    let formatter = DateFormatter()
    formatter.calendar = Calendar(identifier: .gregorian)
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.timeZone = .current
    formatter.dateFormat = "yyyy-MM-dd"
    return formatter.string(from: date)
  }

  private static func reminderIdentifier(cardId: String, anchor: String, offset: Int64) -> String {
    "cardex.reminder.\(cardId).\(anchor).\(offset)"
  }

  private func preferenceKey(_ suffix: String) -> String {
    "cardex.ios.navigation.\(workspacePreferenceKey).\(suffix)"
  }

  private static func executionStatus(for status: CardStatus) -> String {
    switch status {
    case .staged: return CardExecutionStatus.staged.rawValue
    case .inProgress: return CardExecutionStatus.inProgress.rawValue
    case .done: return CardExecutionStatus.done.rawValue
    case .abandoned: return CardExecutionStatus.paused.rawValue
    case .deleted: return CardExecutionStatus.paused.rawValue
    }
  }

  private static func safeMessage(for error: Error) -> String {
    if let remote = error as? KernelRemoteError {
      if remote.error.messageKey == "kernel.error.unsupportedOperation" {
        return "手机中的应用内核与界面版本不一致，请删除旧版本后重新编译安装。"
      }
      switch remote.error.code {
      case .invalidRequest:
        return "工作空间请求格式不正确，请更新应用后重试。"
      case .workspaceNotOpen:
        return "工作空间尚未打开，请重新选择工作空间。"
      case .notFound:
        return "这个项目、看板或卡片已不存在，请刷新后重试。"
      case .conflict:
        return "数据已在其他设备上发生变化，请同步后重试。"
      default:
        return "工作空间暂时无法完成这个操作，请刷新后重试。"
      }
    }
    return "无法打开或读取工作空间，请确认文件仍然可访问。"
  }
}
