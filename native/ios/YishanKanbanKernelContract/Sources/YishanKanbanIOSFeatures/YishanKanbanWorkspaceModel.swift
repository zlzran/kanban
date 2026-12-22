#if canImport(YishanKanbanKernelContract)
import YishanKanbanKernelContract
#endif
import Foundation
#if os(iOS)
import UserNotifications
#endif

enum WorkspaceTime {
  static func parse(_ value: String, zone: TimeZone = .current) -> Date? {
    if value.hasSuffix("Z") || value.dropFirst(10).contains(where: { $0 == "+" || $0 == "-" }) {
      let formatter = ISO8601DateFormatter()
      if value.contains(".") { formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds] }
      return formatter.date(from: value)
    }
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.calendar = Calendar(identifier: .gregorian)
    formatter.timeZone = zone
    formatter.isLenient = false
    formatter.dateFormat = value.count == 16 ? "yyyy-MM-dd'T'HH:mm" :
      (value.contains(".") ? "yyyy-MM-dd'T'HH:mm:ss.SSS" : "yyyy-MM-dd'T'HH:mm:ss")
    return formatter.date(from: value)
  }

  static func encode(_ date: Date, original: String?, zone: TimeZone = .current) -> String {
    if let original {
      if let parsed = parse(original, zone: zone), abs(parsed.timeIntervalSince(date)) < 0.0001 { return original }
      if !original.hasSuffix("Z") && !original.dropFirst(10).contains(where: { $0 == "+" || $0 == "-" }) {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = zone
        formatter.dateFormat = "yyyy-MM-dd'T'HH:mm:ss"
        return formatter.string(from: date)
      }
    }
    return ISO8601DateFormatter().string(from: date)
  }
}

extension BoardCard {
  var planningStart: String? { availableAt ?? (repeatInstance ? triggerAt : nil) }
}

enum IOSCardNavigationDestination: Equatable {
  case card
  case note(projectId: String, noteId: String)

  static func resolve(card: BoardCard, projectId: String?) -> Self {
    guard card.cardType == .note, let projectId, !projectId.isEmpty else { return .card }
    return .note(projectId: projectId, noteId: card.id)
  }
}

enum IOSCardReferencePolicy {
  static func showsReadOnlySection(referenceCount: Int, backlinkCount: Int) -> Bool {
    referenceCount > 0 || backlinkCount > 0
  }
}

enum IOSCardActionPolicy {
  static func canToggleImportance(_ card: BoardCard) -> Bool {
    card.cardType != .directory && !card.isDirectory && card.cardType != .recurrenceRule
  }

  static func canStartFocus(_ card: BoardCard) -> Bool {
    card.cardType == .task && !card.isDirectory
  }
}

enum PlanningListMode: String, CaseIterable {
  case today, week, month, schedule, overdue

  var title: String {
    switch self {
    case .today: return "今天"
    case .week: return "本周"
    case .month: return "本月"
    case .schedule: return "日程"
    case .overdue: return "过期"
    }
  }

  var symbol: String {
    switch self {
    case .today: return "sun.max"
    case .week: return "calendar.badge.clock"
    case .month: return "calendar"
    case .schedule: return "list.bullet.rectangle"
    case .overdue: return "exclamationmark.circle"
    }
  }

  func range(anchor: Date = Date()) -> DateInterval? {
    let calendar = Calendar.current
    switch self {
    case .today:
      let start = calendar.startOfDay(for: anchor)
      return DateInterval(start: start,
        end: calendar.date(byAdding: .day, value: 1, to: start) ?? anchor)
    case .week:
      return calendar.dateInterval(of: .weekOfYear, for: anchor)
    case .month:
      return calendar.dateInterval(of: .month, for: anchor)
    case .schedule, .overdue:
      return nil
    }
  }
}

public enum IOSHabitStatisticsRange: String, CaseIterable, Identifiable {
  case all, sevenDays = "7d", thirtyDays = "30d", ninetyDays = "90d", oneYear = "1y"

  public var id: String { rawValue }
  public var title: String {
    switch self {
    case .all: return "历史累计"
    case .sevenDays: return "近7天"
    case .thirtyDays: return "近30天"
    case .ninetyDays: return "近90天"
    case .oneYear: return "近1年"
    }
  }

  public func summary(for habit: HabitWithStats) -> String {
    let rate = Int((habit.statisticsCompletionRate * 100).rounded())
    let progress = "完成 \(habit.statisticsCompletedDays)/\(habit.statisticsPlannedDays)天 · \(rate)%"
    guard habit.kind != "boolean" else { return progress }
    let unit = habit.kind == "count" ? (habit.unit.isEmpty ? "次" : habit.unit) : habit.unit
    return "\(progress) · 总计 \(Self.number(habit.statisticsTotalValue))\(unit) · 日均 \(Self.number(habit.statisticsAverageValue))\(unit)"
  }

  private static func number(_ value: Double) -> String {
    value.rounded() == value ? String(Int(value)) : String(format: "%.1f", value)
  }
}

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

  func stringArrayValue(for key: String) -> [String] {
    guard case .array(let values) = self[key] else { return [] }
    return values.compactMap { if case .string(let value) = $0 { return value }; return nil }
  }

  func stringDictionaryValue(for key: String) -> [String: String] {
    guard case .object(let values) = self[key] else { return [:] }
    return values.reduce(into: [:]) { result, entry in
      if case .string(let value) = entry.value { result[entry.key] = value }
    }
  }
}

// Stored only on this device. Reorders and refreshes never consume a deferred position.
struct TodaySuggestions: Codable {
  var day = ""
  var ids: [String] = []
  var remaining: [String: Int] = [:]
  var seen: [String] = []
  var urgent: [String] = []

  mutating func update(day: String, ranked: [String], important: [String], rotate: Bool,
                       skip: String? = nil, distance: Int = Int.random(in: 6...30)) {
    if self.day != day { self = TodaySuggestions(day: day) }
    if let skip { remaining[skip] = distance }
    let eligible = Set(ranked)
    let previous = Set(ids)
    var slots: [String?] = (0..<6).map { i in
      guard !rotate, i < ids.count, eligible.contains(ids[i]), remaining[ids[i]] == nil else { return nil }
      return ids[i]
    }
    let fresh = important.filter { !urgent.contains($0) && eligible.contains($0) && remaining[$0] == nil }
    let pool = fresh + ranked.filter { !seen.contains($0) } + ranked.filter { !previous.contains($0) } + ranked
    if !rotate, !slots.contains(nil), fresh.contains(where: { !slots.contains($0) }),
       let index = slots.lastIndex(where: { !important.contains($0 ?? "") }) {
      slots[index] = nil
    }
    for index in slots.indices where slots[index] == nil {
      let due = ranked.first { (remaining[$0] ?? Int.max) <= 1 && !slots.contains($0) }
      guard let id = due ?? pool.first(where: { remaining[$0] == nil && !slots.contains($0) }) else { continue }
      slots[index] = id
      remaining.removeValue(forKey: id)
      if !previous.contains(id) {
        for key in Array(remaining.keys) { remaining[key] = max(1, (remaining[key] ?? 1) - 1) }
      }
    }
    ids = slots.compactMap { $0 }
    seen = Array((seen.filter { !ids.contains($0) } + ids).suffix(500))
    urgent = important
  }
}

public struct IOSNowPreferences: Sendable {
  public var date: String?
  public var cardIds: [String]
  public var skippedUntil: [String: String]
  public init(date: String? = nil, cardIds: [String] = [], skippedUntil: [String: String] = [:]) {
    self.date = date; self.cardIds = cardIds; self.skippedUntil = skippedUntil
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

public struct IOSCompletionPrompt: Identifiable, Sendable, Equatable {
  public enum Kind: Sendable, Equatable {
    case unfinishedDescendants
    case completeParent
  }

  public let id = UUID()
  public let kind: Kind
  public let cardTitle: String
  public let relatedTitle: String?
  public let unfinishedCount: Int64
}

public enum IOSWaitingDecision: Sendable, Equatable {
  case startNow
  case completeAnyway
  case cancel
}

public struct IOSWaitingPrompt: Identifiable, Sendable, Equatable {
  public let id = UUID()
  public let cardTitle: String
  public let reasons: [String]
}

public struct IOSRecurrenceInstanceDetails: Sendable, Equatable {
  public let rulePath: String
  public let triggerAt: String?
}

struct IOSCardExecutionSnapshot {
  let kanban: KanbanShell
  let cards: [BoardCard]
  let unfinishedDependencies: [IOSUnfinishedDependency]
}

struct IOSUnfinishedDependency: Equatable {
  let title: String
  let repeatInstance: Bool
  let generatedByRuleId: String?
  let triggerAt: String?
  let repeatCycleUnit: RepeatUnit?
}

struct IOSStartNowPlan {
  let timeCardIds: [String]
  let positions: [CardPosition]
  var changedTime: Bool { !timeCardIds.isEmpty }
  var changedOrder: Bool { !positions.isEmpty }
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

public struct IOSProjectTagView: Codable, Sendable, Identifiable, Equatable {
  public let id: String
  public let title: String
  public let titleAutoGenerated: Bool?
  public let pinned: Bool?
  public let categoryTagIds: [String]
  public let statuses: [String: Bool]
  public let mergeRepeats: Bool?
  public let statusMappings: [String: String]?
  public let boardHeights: [String: Double]?
  public let boardOrder: [String]?
}

public struct IOSProjectTagViewSettings: Codable, Sendable, Equatable {
  public let activeViewId: String?
  public let projectInboxVisible: Bool?
  public let taskViewPinned: Bool?
  public let statusViewPinned: Bool?
  public let notesViewPinned: Bool?
  public let notesShowArchived: Bool?
  public let notesHideEmptyContainers: Bool?
  public let views: [IOSProjectTagView]
  public let statusViewBoardOrder: [String]?
  public let statusViewBoardHeights: [String: Double]?
  public let statusViewWaitingMergeRepeats: Bool?
}

@MainActor
public final class YishanKanbanWorkspaceModel: ObservableObject {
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
  @Published public private(set) var reminderActivity: [IOSReminderActivity] = []
  @Published public private(set) var unreadReminderCount: Int64 = 0
  @Published public private(set) var reminderAuthorization = "unknown"
  @Published public private(set) var importantNotice: String?
  @Published public private(set) var completionPrompt: IOSCompletionPrompt?
  @Published public private(set) var waitingPrompt: IOSWaitingPrompt?
  @Published public private(set) var waitingReasonsByCardId: [String: [String]] = [:]
  @Published public private(set) var recurrenceDetailsByCardId: [String: IOSRecurrenceInstanceDetails] = [:]
  @Published public private(set) var remoteChangeVersion: UInt64 = 0
  @Published public private(set) var remotelyChangedKanbanIds: Set<String> = []
  @Published public private(set) var canUndo = false
  @Published public private(set) var canRedo = false
  @Published public private(set) var cardDefaults = IOSCardDefaults()
  @Published public private(set) var projectTagViewSettings: [String: IOSProjectTagViewSettings] = [:]
  @Published public var isPro = false
  public var onLocalMutation: (() async -> Void)?
  private var completionPromptContinuation: CheckedContinuation<Bool, Never>?
  private var waitingPromptContinuation: CheckedContinuation<IOSWaitingDecision, Never>?
  private var waitingReasonVersions: [String: Int64] = [:]
  private var pendingWaitingReasonCards: [String: BoardCard] = [:]
  private var waitingReasonBatchTask: Task<Void, Never>?
  private var workspaceCacheGeneration: UInt64 = 0

  private let client: KernelClient
  private var activeWorkspaceId: String?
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
    resetWorkspaceScopedCaches()
    do {
      try await client.open(workspacePath: workspacePath, writable: true)
      activeWorkspaceId = (try? await client.syncIdentity())?.workspaceId
      focusState = try await client.focusState()
      await reloadCardDefaults()
      await reloadProjectTagViewSettings()
      workspacePreferenceKey = workspacePath
      undoMutations = []
      redoMutations = []
      updateHistoryAvailability()
      loadVisitHistory()
      await reloadReminderActivity()
      await reloadReminderAuthorization()
      await replenishPendingReminders()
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
    resolveCompletionPrompt(confirmed: false)
    resolveWaitingPrompt(.cancel)
    resetWorkspaceScopedCaches()
    await client.close()
    activeWorkspaceId = nil
    projects = []
    kanbans = []
    cards = []
    selectedProjectId = nil
    selectedKanbanId = nil
    selectedProjectHasNotes = false
    focusState = nil
    cardDefaults = IOSCardDefaults()
    projectTagViewSettings = [:]
    visitHistory = []
    reminderActivity = []
    unreadReminderCount = 0
    reminderAuthorization = "unknown"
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

  private func reloadProjectTagViewSettings() async {
    do {
      let value = try await client.loadAppState(key: "tag_view_settings")
      let data = try JSONEncoder().encode(JSONValue.object(value))
      projectTagViewSettings = try JSONDecoder().decode(
        [String: IOSProjectTagViewSettings].self, from: data)
    } catch {
      projectTagViewSettings = [:]
    }
  }

  public func saveProjectTagViews(projectId: String, views: [IOSProjectTagView]) async -> Bool {
    let previous = projectTagViewSettings[projectId]
    let validActiveViewId: String? = {
      guard let activeViewId = previous?.activeViewId else { return nil }
      if activeViewId == "__status_view__" || activeViewId == "__notes_view__" { return activeViewId }
      return views.contains(where: { $0.id == activeViewId }) ? activeViewId : nil
    }()
    let next = IOSProjectTagViewSettings(
      activeViewId: validActiveViewId,
      projectInboxVisible: previous?.projectInboxVisible,
      taskViewPinned: previous?.taskViewPinned,
      statusViewPinned: previous?.statusViewPinned,
      notesViewPinned: previous?.notesViewPinned,
      notesShowArchived: previous?.notesShowArchived,
      notesHideEmptyContainers: previous?.notesHideEmptyContainers,
      views: views,
      statusViewBoardOrder: previous?.statusViewBoardOrder,
      statusViewBoardHeights: previous?.statusViewBoardHeights,
      statusViewWaitingMergeRepeats: previous?.statusViewWaitingMergeRepeats)
    return await saveProjectTagViewSettings(projectId: projectId, settings: next)
  }

  public func saveProjectActiveView(projectId: String, activeViewId: String?) async -> Bool {
    let previous = projectTagViewSettings[projectId]
    let next = IOSProjectTagViewSettings(
      activeViewId: activeViewId,
      projectInboxVisible: previous?.projectInboxVisible,
      taskViewPinned: previous?.taskViewPinned,
      statusViewPinned: previous?.statusViewPinned,
      notesViewPinned: previous?.notesViewPinned,
      notesShowArchived: previous?.notesShowArchived,
      notesHideEmptyContainers: previous?.notesHideEmptyContainers,
      views: previous?.views ?? [],
      statusViewBoardOrder: previous?.statusViewBoardOrder,
      statusViewBoardHeights: previous?.statusViewBoardHeights,
      statusViewWaitingMergeRepeats: previous?.statusViewWaitingMergeRepeats)
    return await saveProjectTagViewSettings(projectId: projectId, settings: next)
  }

  public func saveProjectViewPins(projectId: String, task: Bool, status: Bool, notes: Bool) async -> Bool {
    guard task || status || notes else { return false }
    let previous = projectTagViewSettings[projectId]
    var activeViewId = previous?.activeViewId
    if activeViewId == nil, !task { activeViewId = status ? "__status_view__" : "__notes_view__" }
    if activeViewId == "__status_view__", !status { activeViewId = task ? nil : "__notes_view__" }
    if activeViewId == "__notes_view__", !notes { activeViewId = task ? nil : "__status_view__" }
    let next = IOSProjectTagViewSettings(
      activeViewId: activeViewId,
      projectInboxVisible: previous?.projectInboxVisible,
      taskViewPinned: task,
      statusViewPinned: status,
      notesViewPinned: notes,
      notesShowArchived: previous?.notesShowArchived,
      notesHideEmptyContainers: previous?.notesHideEmptyContainers,
      views: previous?.views ?? [],
      statusViewBoardOrder: previous?.statusViewBoardOrder,
      statusViewBoardHeights: previous?.statusViewBoardHeights,
      statusViewWaitingMergeRepeats: previous?.statusViewWaitingMergeRepeats)
    return await saveProjectTagViewSettings(projectId: projectId, settings: next)
  }

  public func saveProjectStatusViewMergeRepeats(projectId: String, enabled: Bool) async -> Bool {
    let previous = projectTagViewSettings[projectId]
    let next = IOSProjectTagViewSettings(
      activeViewId: previous?.activeViewId,
      projectInboxVisible: previous?.projectInboxVisible,
      taskViewPinned: previous?.taskViewPinned,
      statusViewPinned: previous?.statusViewPinned,
      notesViewPinned: previous?.notesViewPinned,
      notesShowArchived: previous?.notesShowArchived,
      notesHideEmptyContainers: previous?.notesHideEmptyContainers,
      views: previous?.views ?? [],
      statusViewBoardOrder: previous?.statusViewBoardOrder,
      statusViewBoardHeights: previous?.statusViewBoardHeights,
      statusViewWaitingMergeRepeats: enabled)
    return await saveProjectTagViewSettings(projectId: projectId, settings: next)
  }

  public func saveProjectInboxVisibility(projectId: String, visible: Bool) async -> Bool {
    let previous = projectTagViewSettings[projectId]
    let next = IOSProjectTagViewSettings(
      activeViewId: previous?.activeViewId,
      projectInboxVisible: visible,
      taskViewPinned: previous?.taskViewPinned,
      statusViewPinned: previous?.statusViewPinned,
      notesViewPinned: previous?.notesViewPinned,
      notesShowArchived: previous?.notesShowArchived,
      notesHideEmptyContainers: previous?.notesHideEmptyContainers,
      views: previous?.views ?? [],
      statusViewBoardOrder: previous?.statusViewBoardOrder,
      statusViewBoardHeights: previous?.statusViewBoardHeights,
      statusViewWaitingMergeRepeats: previous?.statusViewWaitingMergeRepeats)
    return await saveProjectTagViewSettings(projectId: projectId, settings: next)
  }

  public func saveProjectNotesHideEmptyContainers(projectId: String, hidden: Bool) async -> Bool {
    let previous = projectTagViewSettings[projectId]
    let next = IOSProjectTagViewSettings(
      activeViewId: previous?.activeViewId,
      projectInboxVisible: previous?.projectInboxVisible,
      taskViewPinned: previous?.taskViewPinned,
      statusViewPinned: previous?.statusViewPinned,
      notesViewPinned: previous?.notesViewPinned,
      notesShowArchived: previous?.notesShowArchived,
      notesHideEmptyContainers: hidden,
      views: previous?.views ?? [],
      statusViewBoardOrder: previous?.statusViewBoardOrder,
      statusViewBoardHeights: previous?.statusViewBoardHeights,
      statusViewWaitingMergeRepeats: previous?.statusViewWaitingMergeRepeats)
    return await saveProjectTagViewSettings(projectId: projectId, settings: next)
  }

  private func saveProjectTagViewSettings(
    projectId: String, settings: IOSProjectTagViewSettings
  ) async -> Bool {
    do {
      let data = try JSONEncoder().encode(settings)
      let value = try JSONDecoder().decode(JSONValue.self, from: data)
      let applied = try await client.patchAppState(key: "tag_view_settings", patch: [projectId: value])
      if applied {
        projectTagViewSettings[projectId] = settings
        if let onLocalMutation { Task { await onLocalMutation() } }
      }
      return applied
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return false
    }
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
      recordVisit(page: "projects", label: [projectTitle, kanban.id.lowercased().hasPrefix("__yishankanban_project_inbox__:") ? "收件箱" : kanban.title]
        .compactMap { $0 }.joined(separator: " > "), projectId: selectedProjectId, kanbanId: id)
    }
    if let projectId = selectedProjectId {
      UserDefaults.standard.set(id, forKey: preferenceKey("kanban.\(projectId)"))
    }
    cards = []
    cardCursor = nil
    await loadMoreCards()
  }

  public func clearKanbanSelection() {
    loadedKanbanId = nil
    selectedKanbanId = nil
    cards = []
    cardCursor = nil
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
      let inbox = KanbanShell(id: "__yishankanban_project_inbox__:\(id)", projectId: id, status: "active",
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
    let ordinaryCount = kanbans.filter { !$0.id.hasPrefix("__yishankanban_project_inbox__:") }.count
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
          !kanban.id.hasPrefix("__yishankanban_project_inbox__:") else { return false }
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
          !kanban.id.hasPrefix("__yishankanban_project_inbox__:") else { return false }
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
          !kanbanId.hasPrefix("__yishankanban_project_inbox__:"),
          !targetId.hasPrefix("__yishankanban_project_inbox__:"),
          let source = kanbans.first(where: { $0.id == kanbanId }),
          let version = source.recordVersion else { return false }
    var ordered = kanbans.filter { !$0.id.hasPrefix("__yishankanban_project_inbox__:") }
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
        let lhsInbox = lhs.id.hasPrefix("__yishankanban_project_inbox__:")
        let rhsInbox = rhs.id.hasPrefix("__yishankanban_project_inbox__:")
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
      await refreshCardCounts()
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return false
    }
  }

  public func addTaskInTagCombination(title: String, content: String = "", projectId: String,
                                      tagIds: [String], status: CardStatus) async -> Bool {
    let normalized = title.trimmingCharacters(in: .whitespacesAndNewlines)
    let kanbanId = "__yishankanban_project_inbox__:\(projectId)"
    guard !normalized.isEmpty, await canCreateOrdinaryCard(in: kanbanId) else { return false }
    do {
      _ = try await client.createTaskCard(kanbanId: kanbanId, title: normalized, content: content,
        status: status, tagIds: tagIds)
      await refreshCardCounts()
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
      await refreshCardCounts()
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func addNote(title: String, kanbanId: String, parentId: String? = nil) async -> BoardCard? {
    let normalized = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !normalized.isEmpty, await canCreateOrdinaryCard(in: kanbanId) else { return nil }
    let now = Self.kernelTimestamp()
    let card = BoardCard(id: UUID().uuidString.lowercased(), boardId: kanbanId, parentId: parentId,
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
      await refreshCardCounts()
      if let onLocalMutation { Task { await onLocalMutation() } }
      return created
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func addDirectory(title: String, kanbanId: String, parentId: String? = nil) async -> BoardCard? {
    let normalized = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !normalized.isEmpty, await canCreateOrdinaryCard(in: kanbanId) else { return nil }
    let now = Self.kernelTimestamp()
    let card = BoardCard(id: UUID().uuidString.lowercased(), boardId: kanbanId, parentId: parentId,
      title: normalized, titleAutoGenerated: false, content: "", kind: "task", cardType: .directory,
      contentMode: "standard", executionStatus: .inProgress, lifecycleStatus: .normal,
      generatedByRuleId: nil, sourceNoteId: nil, sourceNoteBlockId: nil, sourceNoteMissing: false,
      noteArchivedAt: nil, status: .inProgress, flagged: false,
      dueAt: nil, triggerAt: nil, availableAt: nil, startedAt: nil, repeatEnabled: false,
      repeatPaused: false, repeatPausedAt: nil, repeatInstance: false, isDirectory: true,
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
      if kanbanId == selectedKanbanId { cards.insert(created, at: 0) }
      await refreshCardCounts()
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
                         sourceCard: BoardCard? = nil,
                         bypassCompletionWorkflow: Bool = false) async -> Bool {
    let index = cards.firstIndex(where: { $0.id == id })
    guard let initial = index.map({ cards[$0] }) ?? sourceCard else { return false }
    if Self.requiresCompletionWorkflow(from: initial.status, to: status,
                                       bypass: bypassCompletionWorkflow) {
      guard await toggleCardCompletion(id, sourceCard: initial) else { return false }
      guard let completed = await loadAuthoritativeCard(id) else { return false }
      return await updateCard(id, title: title, content: content, status: status,
        flagged: flagged, availableAt: availableAt, dueAt: dueAt,
        updateSchedule: updateSchedule, directory: directory, tagIds: tagIds,
        sourceCard: completed, bypassCompletionWorkflow: true)
    }
    let current = initial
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
      patch.merge(Self.cardStatusPatch(status,
        changedAt: ISO8601DateFormatter().string(from: Date()))) { _, new in new }
    }
    guard !patch.isEmpty else { return true }
    do {
      let result = try await client.patchCard(commandId: UUID().uuidString.lowercased(), cardId: id,
        expectedRecordVersion: current.recordVersion ?? 1, patch: patch)
      if let index { cards[index] = result.card }
      registerHistory(.card(label: "编辑卡片", cardId: id,
        before: Self.inversePatch(for: patch, card: current), after: patch))
      if current.status != .done, result.card.status == .done {
        importantNotice = Self.cardCompletionNotice(title: result.card.title)
      }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch {
      await handleCardMutationError(error, cardId: id)
      return false
    }
  }

  static func cardStatusPatch(_ status: CardStatus, changedAt: String) -> [String: JSONValue] {
    [
      "status": .string(status.rawValue),
      "executionStatus": .string(Self.executionStatus(for: status)),
      // Kernel status mutations are an atomic compatibility tuple. Omitting the
      // lifecycle field makes an otherwise valid completion request malformed.
      "lifecycleStatus": .string(CardLifecycleStatus.normal.rawValue),
      "statusChangedAt": .string(changedAt)
    ]
  }

  static func requiresCompletionWorkflow(from current: CardStatus, to target: CardStatus,
                                         bypass: Bool = false) -> Bool {
    !bypass && current != .done && target == .done
  }

  static func cardCompletionNotice(title: String) -> String {
    let normalized = title.trimmingCharacters(in: .whitespacesAndNewlines)
    return "“\(normalized.isEmpty ? "未命名" : normalized)”卡片已完成"
  }

  public func updateRecurrenceRule(_ card: BoardCard, title: String, content: String,
                                   status: CardStatus, flagged: Bool, tagIds: [String],
                                   interval: Int64, unit: RepeatUnit,
                                   start: Date, weekdays: [Int64], monthDays: [Int64],
                                   paused: Bool, dueEnabled: Bool, dueInterval: Int64,
                                   dueUnit: RepeatDueUnit, autoPause: Bool,
                                   autoPauseAfter: Int64,
                                   bypassCompletionWorkflow: Bool = false) async -> Bool {
    guard card.cardType == .recurrenceRule || card.repeatEnabled else { return false }
    guard let current = await loadAuthoritativeCard(card.id, fallback: card) else { return false }
    if Self.requiresCompletionWorkflow(from: current.status, to: status,
                                       bypass: bypassCompletionWorkflow) {
      guard await toggleCardCompletion(current.id, sourceCard: current) else { return false }
      guard let completed = await loadAuthoritativeCard(current.id) else { return false }
      return await updateRecurrenceRule(completed, title: title, content: content,
        status: status, flagged: flagged, tagIds: tagIds, interval: interval, unit: unit,
        start: start, weekdays: weekdays, monthDays: monthDays, paused: paused,
        dueEnabled: dueEnabled, dueInterval: dueInterval, dueUnit: dueUnit,
        autoPause: autoPause, autoPauseAfter: autoPauseAfter,
        bypassCompletionWorkflow: true)
    }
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
      "repeatStart": .string(WorkspaceTime.encode(start, original: card.repeatStart)),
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
        cardId: card.id, expectedRecordVersion: current.recordVersion ?? 1, patch: patch)
      if let index = cards.firstIndex(where: { $0.id == card.id }) { cards[index] = result.card }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { await handleCardMutationError(error, cardId: card.id); return false }
  }

  @discardableResult
  public func toggleCardCompletion(_ id: String, sourceCard: BoardCard? = nil,
                                   bypassWaitingPrompt: Bool = false) async -> Bool {
    guard completionPrompt == nil, waitingPrompt == nil else { return false }
    let fallback = cards.first(where: { $0.id == id }) ?? sourceCard
    guard let card = await loadAuthoritativeCard(id, fallback: fallback) else { return false }
    let nextStatus: CardStatus = card.status == .done ? .inProgress : .done
    var parentCompletionCandidate: BoardCard?

    if nextStatus == .done {
      do {
        let executionSnapshot = try await loadExecutionSnapshot(cardId: card.id)
        let blockers = Self.waitingReasons(cardId: card.id, snapshot: executionSnapshot, now: Date())
        if !bypassWaitingPrompt, !blockers.isEmpty {
          let decision = await requestWaitingDecision(IOSWaitingPrompt(
            cardTitle: card.title, reasons: blockers))
          if decision == .startNow { return await startCardNow(card) }
          guard decision == .completeAnyway else { return false }
        }
        let summary = try await client.hierarchySummary(cardId: card.id)
        if Self.requiresDescendantCompletionConfirmation(summary) {
          let confirmed = await requestCompletionConfirmation(IOSCompletionPrompt(
            kind: .unfinishedDescendants,
            cardTitle: card.title,
            relatedTitle: nil,
            unfinishedCount: summary.unfinishedDescendantCount))
          guard confirmed else { return false }
        }
        if let parentId = card.parentId,
           let parent = try await client.cardEntities(cardIds: [parentId]).first,
           parent.cardType == .task, parent.status != .done, parent.status != .deleted {
          let parentSummary = try await client.hierarchySummary(cardId: parent.id)
          if Self.shouldOfferParentCompletion(parentSummary) {
            parentCompletionCandidate = parent
          }
        }
      } catch {
        errorMessage = "暂时无法确认全部子卡片状态，请重试。"
        return false
      }
    }

    guard await updateCard(id, title: card.title, content: card.content,
      status: nextStatus, flagged: card.flagged, sourceCard: card,
      bypassCompletionWorkflow: true) else { return false }

    if nextStatus == .done {
      clearScheduledReminders(cardId: id)
      if let parent = parentCompletionCandidate {
        let completeParent = await requestCompletionConfirmation(IOSCompletionPrompt(
          kind: .completeParent,
          cardTitle: card.title,
          relatedTitle: parent.title,
          unfinishedCount: 0))
        if completeParent,
           await updateCard(parent.id, title: parent.title, content: parent.content,
             status: .done, flagged: parent.flagged, sourceCard: parent,
             bypassCompletionWorkflow: true) {
          clearScheduledReminders(cardId: parent.id)
        }
      }
    } else if let specs = try? await client.cardReminderSettings(cardId: id) {
      _ = await saveReminderSettings(cardId: id, title: card.title, specs: specs)
    }
    return true
  }

  static func requiresDescendantCompletionConfirmation(_ summary: HierarchySummary) -> Bool {
    summary.unfinishedDescendantCount > 0
  }

  static func shouldOfferParentCompletion(_ summary: HierarchySummary) -> Bool {
    summary.unfinishedDescendantCount == 1
  }

  public func resolveCompletionPrompt(confirmed: Bool) {
    let continuation = completionPromptContinuation
    completionPromptContinuation = nil
    completionPrompt = nil
    continuation?.resume(returning: confirmed)
  }

  public func resolveWaitingPrompt(_ decision: IOSWaitingDecision) {
    let continuation = waitingPromptContinuation
    waitingPromptContinuation = nil
    waitingPrompt = nil
    continuation?.resume(returning: decision)
  }

  private func requestCompletionConfirmation(_ prompt: IOSCompletionPrompt) async -> Bool {
    guard completionPromptContinuation == nil else { return false }
    return await withCheckedContinuation { continuation in
      completionPrompt = prompt
      completionPromptContinuation = continuation
    }
  }

  private func requestWaitingDecision(_ prompt: IOSWaitingPrompt) async -> IOSWaitingDecision {
    guard waitingPromptContinuation == nil else { return .cancel }
    return await withCheckedContinuation { continuation in
      waitingPrompt = prompt
      waitingPromptContinuation = continuation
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
    let fallback = cards.first(where: { $0.id == id }) ?? sourceCard
    guard let card = await loadAuthoritativeCard(id, fallback: fallback),
          card.cardType != .directory, !card.isDirectory else { return false }
    return await updateCard(id, title: card.title, content: card.content,
      status: card.status, flagged: !card.flagged, sourceCard: card)
  }

  public func deleteCard(_ id: String, sourceCard: BoardCard? = nil) async -> Bool {
    let index = cards.firstIndex(where: { $0.id == id })
    let fallback = index.map({ cards[$0] }) ?? sourceCard
    guard let card = await loadAuthoritativeCard(id, fallback: fallback) else { return false }
    let now = ISO8601DateFormatter().string(from: Date())
    do {
      _ = try await client.patchCard(commandId: UUID().uuidString.lowercased(), cardId: id,
        expectedRecordVersion: card.recordVersion ?? 1, patch: [
          "lifecycleStatus": .string(CardLifecycleStatus.deleted.rawValue),
          "status": .string(CardStatus.deleted.rawValue),
          "executionStatus": .string((card.executionStatus ?? .inProgress).rawValue),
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
        "executionStatus": .string((card.executionStatus ?? .inProgress).rawValue),
        "statusBeforeDelete": .string(card.status.rawValue)
      ]))
      clearScheduledReminders(cardId: id)
      await refreshCardCounts()
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch {
      await handleCardMutationError(error, cardId: id)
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
      await refreshCardCounts()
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
      ?? (kanbanId.hasPrefix("__yishankanban_project_inbox__:")
        ? String(kanbanId.dropFirst("__yishankanban_project_inbox__:".count)) : nil)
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

  public func moveCard(_ id: String, to kanbanId: String, parentId: String? = nil,
                       sort requestedSort: Double? = nil,
                       sourceCard: BoardCard? = nil) async -> Bool {
    guard !kanbanId.isEmpty else { return false }
    let index = cards.firstIndex(where: { $0.id == id })
    let fallback = index.map({ cards[$0] }) ?? sourceCard
    guard let card = await loadAuthoritativeCard(id, fallback: fallback) else { return false }
    guard !card.repeatInstance, card.generatedByRuleId == nil else { return false }
    if card.boardId == kanbanId && card.parentId == parentId
        && (requestedSort == nil || requestedSort == card.sort) { return true }
    do {
      let destination = CardPosition(id: card.id, boardId: kanbanId, parentId: parentId,
        sort: requestedSort ?? -Date().timeIntervalSince1970)
      _ = try await client.reorderCards(commandId: UUID().uuidString.lowercased(), positions: [destination])
      registerHistory(.move(label: "移动卡片", cardId: card.id,
        before: CardPosition(id: card.id, boardId: card.boardId, parentId: card.parentId, sort: card.sort),
        after: destination))
      if let index { cards.remove(at: index) }
      await refreshCardCounts()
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
    updateHistoryAvailability()
  }

  /// Query-backed iOS surfaces keep bounded card snapshots. Before a mutation
  /// that changes status, lifecycle, recurrence, or hierarchy, refresh exactly
  /// that row so an older page cannot submit an obsolete record version or
  /// restore stale structural fields. This mirrors the authoritative-read rule
  /// used by the macOS renderer without hydrating unrelated cards.
  func loadAuthoritativeCard(_ id: String, fallback: BoardCard? = nil) async -> BoardCard? {
    do {
      guard let card = try await client.cardEntities(cardIds: [id]).first else {
        errorMessage = "这张卡片已不存在，请刷新后重试。"
        return nil
      }
      if let index = cards.firstIndex(where: { $0.id == id }) { cards[index] = card }
      return card
    } catch {
      // A fallback identifies the intended entity, but must never be submitted
      // after the authoritative read failed: its version may already be stale.
      _ = fallback
      errorMessage = "暂时无法读取卡片最新内容，请重试。"
      return nil
    }
  }

  private func handleCardMutationError(_ error: Error, cardId: String) async {
    guard let remote = error as? KernelRemoteError, remote.error.code == .conflict else {
      errorMessage = Self.safeMessage(for: error)
      return
    }
    // A remote sync or another surface won the optimistic write. Reconcile only
    // the affected entity so the next attempt starts from the current record
    // version without disturbing the rest of the visible page.
    if let latest = (try? await client.cardEntities(cardIds: [cardId]))?.first {
      if let index = cards.firstIndex(where: { $0.id == cardId }) { cards[index] = latest }
      errorMessage = "这张卡片已在其他位置更新，已重新载入最新内容，请再次操作。"
    } else {
      errorMessage = "这张卡片已发生变化，请刷新后重试。"
    }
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

  public func loadNowPage(projectIds: [String] = [], focusCardId: String? = nil,
                          todayCardIds: [String] = [], skipped: [String] = [], limit: Int64 = 30) async -> NowCardPage? {
    do {
      return try await client.listNowCards(request: NowCardQuery(projectIds: projectIds,
        now: Self.kernelTimestamp(), focusCardId: focusCardId,
        todayCardIds: Array(todayCardIds.prefix(100)), skippedCardIds: skipped, limit: limit))
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  func notifyTodayLimit() { importantNotice = "今天已选满 100 条任务，请先移出一条。" }

  func todaySuggestionsKey() -> String {
    "yishankanban.local.today." + (activeWorkspaceId ?? workspacePreferenceKey)
  }

  func todaySuggestions() -> TodaySuggestions {
    guard let data = UserDefaults.standard.data(forKey: todaySuggestionsKey()),
          let value = try? JSONDecoder().decode(TodaySuggestions.self, from: data) else { return TodaySuggestions() }
    return value
  }

  func saveSuggestions(_ value: TodaySuggestions) {
    if let data = try? JSONEncoder().encode(value) { UserDefaults.standard.set(data, forKey: todaySuggestionsKey()) }
  }

  private func refreshCardCounts() async {
    guard let project = selectedProjectId else { return }
    let workspace = activeWorkspaceId
    guard let shells = try? await client.listKanbans(projectId: project).kanbans,
          project == selectedProjectId, workspace == activeWorkspaceId else { return }
    kanbans = shells
  }

  public func loadNowPreferences() async -> IOSNowPreferences {
    do {
      let value = try await client.loadAppState(key: "page_filter_settings")
      return IOSNowPreferences(date: value.stringValue(for: "nowTodayDate"),
        cardIds: Array(value.stringArrayValue(for: "nowTodayCardIds").prefix(100)),
        skippedUntil: value.stringDictionaryValue(for: "nowSkippedUntil"))
    } catch { return IOSNowPreferences() }
  }

  public func saveNowPreferences(_ value: IOSNowPreferences) async -> Bool {
    do {
      let applied = try await client.patchAppState(key: "page_filter_settings", patch: [
        "nowTodayDate": value.date.map(JSONValue.string) ?? .null,
        "nowTodayCardIds": .array(Array(value.cardIds.prefix(100)).map(JSONValue.string)),
        "nowSkippedUntil": .object(value.skippedUntil.mapValues(JSONValue.string))
      ])
      if applied, let onLocalMutation { Task { await onLocalMutation() } }
      return applied
    } catch { errorMessage = Self.safeMessage(for: error); return false }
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
        projectIds: projectId.map { [$0] } ?? [], tagGroups: nil, excludedTagGroups: nil,
        statuses: statuses, matchAll: false,
        now: Self.kernelTimestamp(), cursor: cursor, limit: limit))
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func loadTagCombinationCards(tagGroups: [[String]], excludedTagGroups: [[String]],
                                      projectId: String,
                                      statuses: [String], cursor: GlobalCardPageCursor? = nil,
                                      limit: Int64 = 60) async -> GlobalCardPage? {
    guard !tagGroups.isEmpty || !excludedTagGroups.isEmpty else { return nil }
    do {
      return try await client.listTagCards(request: TagCardQuery(tagIds: [],
        projectIds: [projectId], tagGroups: tagGroups, excludedTagGroups: excludedTagGroups,
        statuses: statuses, matchAll: false,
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
    guard projectIds.count == 1, let projectId = projectIds.first else { return "__yishankanban_inbox__" }
    do {
      let shells = projectId == selectedProjectId ? kanbans : try await client.listKanbans(projectId: projectId).kanbans
      return shells.first(where: { $0.id.hasPrefix("__yishankanban_project_inbox__:") })?.id
        ?? shells.first?.id ?? "__yishankanban_inbox__"
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return "__yishankanban_inbox__"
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

  public func loadHabits(statisticsRange: IOSHabitStatisticsRange = .all,
                         statisticsEnd: Date = Date()) async -> HabitPage? {
    let calendar = Calendar.current
    let start = calendar.date(byAdding: .day, value: -30, to: Date()) ?? Date()
    let end = calendar.date(byAdding: .day, value: 1, to: Date()) ?? Date()
    do {
      return try await client.listHabits(start: Self.dayString(start), end: Self.dayString(end),
        statisticsRange: statisticsRange.rawValue, statisticsEnd: Self.dayString(statisticsEnd))
    }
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
        statuses: Self.visibleStatuses, cardTypes: ["note", "directory"], cursor: cursor, limit: limit))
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

  public func loadDeletionImpact(type: String, id: String) async -> DeletionImpact? {
    do { return try await client.deletionImpact(type: type, id: id) }
    catch {
      errorMessage = "暂时无法确认删除范围，请重试。"
      return nil
    }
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
    do {
      return Self.waitingReasons(cardId: card.id,
        snapshot: try await loadExecutionSnapshot(cardId: card.id), now: Date())
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return []
    }
  }

  public func enqueueWaitingReasonLoad(for card: BoardCard) {
    let version = card.recordVersion ?? 0
    if waitingReasonVersions[card.id] == version { return }
    pendingWaitingReasonCards[card.id] = card
    scheduleWaitingReasonBatch()
  }

  private func scheduleWaitingReasonBatch() {
    waitingReasonBatchTask?.cancel()
    let generation = workspaceCacheGeneration
    waitingReasonBatchTask = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(20))
      guard !Task.isCancelled else { return }
      await self?.flushWaitingReasonLoads(generation: generation)
    }
  }

  private func flushWaitingReasonLoads(generation: UInt64) async {
    guard generation == workspaceCacheGeneration else { return }
    let requestedIds = Self.boundedExecutionContextCardIds(Array(pendingWaitingReasonCards.keys))
    let requested = Dictionary(uniqueKeysWithValues: requestedIds.compactMap { id in
      pendingWaitingReasonCards.removeValue(forKey: id).map { (id, $0) }
    })
    guard !requested.isEmpty else { return }
    defer {
      if generation == workspaceCacheGeneration, !pendingWaitingReasonCards.isEmpty {
        scheduleWaitingReasonBatch()
      }
    }
    do {
      let value = try await client.cardExecutionContexts(cardIds: Array(requested.keys))
      guard generation == workspaceCacheGeneration else { return }
      guard case .object(let contexts) = value else {
        throw NSError(domain: "YishanKanbanIOS", code: 1,
          userInfo: [NSLocalizedDescriptionKey: "卡片执行信息格式不正确"])
      }
      let now = Date()
      for (id, card) in requested {
        let reasons: [String]
        if let contextValue = contexts[id] {
          let snapshot = try Self.executionSnapshot(from: contextValue)
          reasons = Self.waitingReasons(cardId: id, snapshot: snapshot, now: now)
          if let details = Self.recurrenceDetails(card: card, snapshot: snapshot, projects: projects) {
            recurrenceDetailsByCardId[id] = details
          } else {
            recurrenceDetailsByCardId.removeValue(forKey: id)
          }
        } else {
          reasons = []
          recurrenceDetailsByCardId.removeValue(forKey: id)
        }
        waitingReasonsByCardId[id] = reasons
        waitingReasonVersions[id] = card.recordVersion ?? 0
      }
    } catch {
      errorMessage = Self.safeMessage(for: error)
    }
  }

  static func boundedExecutionContextCardIds(_ ids: [String]) -> [String] {
    Array(ids.sorted().prefix(120))
  }

  func resetWorkspaceScopedCaches() {
    workspaceCacheGeneration &+= 1
    waitingReasonBatchTask?.cancel()
    waitingReasonBatchTask = nil
    pendingWaitingReasonCards.removeAll()
    waitingReasonVersions.removeAll()
    waitingReasonsByCardId.removeAll()
    recurrenceDetailsByCardId.removeAll()
    remotelyChangedKanbanIds.removeAll()
    remoteChangeVersion &+= 1
    importantNotice = nil
  }

  func workspaceScopedCacheCounts() -> (waiting: Int, recurrence: Int, pending: Int, generation: UInt64) {
    (waitingReasonsByCardId.count, recurrenceDetailsByCardId.count,
      pendingWaitingReasonCards.count, workspaceCacheGeneration)
  }

  public func startCardNow(_ card: BoardCard) async -> Bool {
    do {
      let snapshot = try await loadExecutionSnapshot(cardId: card.id)
      let plan = Self.startNowPlan(cardId: card.id, snapshot: snapshot, now: Date())
      let availableAt = Self.kernelTimestamp(Date().addingTimeInterval(-60))
      var updatedCards: [String: BoardCard] = [:]
      for id in plan.timeCardIds {
        guard let source = snapshot.cards.first(where: { $0.id == id }) else { continue }
        let result = try await client.patchCard(commandId: UUID().uuidString.lowercased(),
          cardId: id, expectedRecordVersion: source.recordVersion ?? 1,
          patch: ["availableAt": .string(availableAt)])
        updatedCards[id] = result.card
      }
      if !plan.positions.isEmpty {
        _ = try await client.reorderCards(commandId: UUID().uuidString.lowercased(),
          positions: plan.positions)
      }
      for (id, updated) in updatedCards {
        if let index = cards.firstIndex(where: { $0.id == id }) { cards[index] = updated }
      }
      if plan.changedTime && plan.changedOrder {
        importantNotice = "已将开始时间改为当前时间前一分钟，并移到顺序队列第一位。"
      } else if plan.changedTime {
        importantNotice = "已将开始时间改为当前时间前一分钟。"
      } else if plan.changedOrder {
        importantNotice = "已将卡片移到顺序队列第一位。"
      } else if !snapshot.unfinishedDependencies.isEmpty {
        importantNotice = "当前依赖无法通过调整时间或顺序解除，请先处理依赖任务。"
      } else {
        importantNotice = "卡片已可以执行。"
      }
      if (plan.changedTime || plan.changedOrder), let onLocalMutation {
        Task { await onLocalMutation() }
      }
      return true
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return false
    }
  }

  private func loadExecutionSnapshot(cardId: String) async throws -> IOSCardExecutionSnapshot {
    try Self.executionSnapshot(from: await client.cardExecutionContext(cardId: cardId))
  }

  private static func executionSnapshot(from context: JSONValue) throws -> IOSCardExecutionSnapshot {
    guard case .object(let root) = context,
          case .object(let boardValue) = root["board"],
          case .array(let cardValues) = boardValue["cards"] else {
      throw NSError(domain: "YishanKanbanIOS", code: 1,
        userInfo: [NSLocalizedDescriptionKey: "卡片执行信息格式不正确"])
    }
    let kanban: KanbanShell = try decodeJSONValue(.object(boardValue))
    let contextCards: [BoardCard] = try cardValues.map { try decodeJSONValue($0) }
    let dependencies: [IOSUnfinishedDependency]
    if case .array(let values) = root["unfinishedDependencies"] {
      dependencies = values.compactMap { value -> IOSUnfinishedDependency? in
        guard case .object(let object) = value,
              case .string(let title) = object["title"] else { return nil }
        let repeatInstance = if case .bool(let value) = object["repeatInstance"] { value } else { false }
        let generatedByRuleId: String? = if case .string(let value) = object["generatedByRuleId"] { value } else { nil }
        let triggerAt: String? = if case .string(let value) = object["triggerAt"] { value } else { nil }
        let repeatCycleUnit: RepeatUnit? = if case .string(let value) = object["repeatCycleUnit"] {
          RepeatUnit(rawValue: value)
        } else { nil }
        return IOSUnfinishedDependency(title: title.isEmpty ? "未命名" : title,
          repeatInstance: repeatInstance, generatedByRuleId: generatedByRuleId,
          triggerAt: triggerAt, repeatCycleUnit: repeatCycleUnit)
      }
    } else {
      dependencies = []
    }
    return IOSCardExecutionSnapshot(kanban: kanban, cards: contextCards,
      unfinishedDependencies: dependencies)
  }

  static func waitingReasons(cardId: String, snapshot: IOSCardExecutionSnapshot,
                             now: Date) -> [String] {
    let cardsById = Dictionary(uniqueKeysWithValues: snapshot.cards.map { ($0.id, $0) })
    let chain = ancestorChain(cardId: cardId, cardsById: cardsById)
    var reasons: [String] = []
    for (index, item) in chain.enumerated() {
      let displayTitle = item.title.isEmpty ? "未命名" : item.title
      if let value = item.availableAt, let date = parseKernelDate(value), date > now {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "zh_CN")
        formatter.dateFormat = "yyyy年M月d日 HH:mm"
        reasons.append(index == 0
          ? "将在 \(formatter.string(from: date)) 开始"
          : "上级卡片“\(displayTitle)”将在 \(formatter.string(from: date)) 开始")
      }
      if index > 0 {
        if item.status == .staged { reasons.append("上级卡片“\(displayTitle)”尚未开始") }
        if item.status == .abandoned { reasons.append("上级卡片“\(displayTitle)”已暂停") }
        if item.status == .done { reasons.append("上级卡片“\(displayTitle)”已完成") }
      }
      let parent = item.parentId.flatMap { cardsById[$0] }
      let sequential = parent?.childMode == "serial"
        || (parent == nil && snapshot.kanban.executionMode == "serial")
      if sequential {
        let siblings = snapshot.cards.filter {
          $0.parentId == item.parentId && ($0.lifecycleStatus ?? .normal) == .normal
            && $0.status != .staged && $0.status != .done
            && $0.status != .abandoned && $0.status != .deleted
        }.sorted { $0.sort == $1.sort ? $0.id < $1.id : $0.sort < $1.sort }
        if let first = siblings.first, first.id != item.id {
          reasons.append("顺序队列需先完成\(recurrenceBlockerLabel(card: first))")
        }
      }
    }
    reasons.append(contentsOf: snapshot.unfinishedDependencies.map {
      "依赖任务\(recurrenceBlockerLabel(dependency: $0))尚未完成"
    })
    var seen = Set<String>()
    return reasons.filter { seen.insert($0).inserted }
  }

  static func recurrenceInstanceId(card: BoardCard) -> String? {
    recurrenceInstanceId(triggerAt: card.triggerAt ?? card.dueAt,
      cycleUnit: card.repeatCycleUnit ?? card.repeatUnit)
  }

  private static func recurrenceInstanceId(triggerAt: String?, cycleUnit: RepeatUnit?) -> String? {
    guard let triggerAt, let date = parseKernelDate(triggerAt) else { return nil }
    let components = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: date)
    guard let year = components.year, let month = components.month else { return nil }
    switch cycleUnit ?? .day {
    case .month:
      return String(format: "%04d%02d", year, month)
    case .week, .day:
      guard let day = components.day else { return nil }
      return String(format: "%04d%02d%02d", year, month, day)
    case .hour:
      guard let day = components.day, let hour = components.hour else { return nil }
      return String(format: "%04d%02d%02d%02d", year, month, day, hour)
    case .minute:
      guard let day = components.day, let hour = components.hour,
            let minute = components.minute else { return nil }
      return String(format: "%04d%02d%02d%02d%02d", year, month, day, hour, minute)
    }
  }

  private static func recurrenceBlockerLabel(card: BoardCard) -> String {
    let title = card.title.isEmpty ? "未命名" : card.title
    guard card.repeatInstance || card.generatedByRuleId != nil else { return "“\(title)”" }
    guard let instanceId = recurrenceInstanceId(card: card) else {
      return "重复任务实例“\(title)”"
    }
    return "重复任务实例“\(title)”（\(instanceId)）"
  }

  private static func recurrenceBlockerLabel(dependency: IOSUnfinishedDependency) -> String {
    guard dependency.repeatInstance || dependency.generatedByRuleId != nil else {
      return "“\(dependency.title)”"
    }
    guard let instanceId = recurrenceInstanceId(triggerAt: dependency.triggerAt,
      cycleUnit: dependency.repeatCycleUnit) else {
      return "重复任务实例“\(dependency.title)”"
    }
    return "重复任务实例“\(dependency.title)”（\(instanceId)）"
  }

  static func recurrenceDetails(card: BoardCard, snapshot: IOSCardExecutionSnapshot,
                                projects: [Project]) -> IOSRecurrenceInstanceDetails? {
    guard card.repeatInstance || card.generatedByRuleId != nil,
          let ruleId = card.generatedByRuleId ?? card.parentId,
          let rule = snapshot.cards.first(where: { $0.id == ruleId }) else { return nil }
    let projectTitle = projects.first(where: { $0.id == snapshot.kanban.projectId })?.title
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let kanbanTitle = snapshot.kanban.title.trimmingCharacters(in: .whitespacesAndNewlines)
    let ruleTitle = rule.title.trimmingCharacters(in: .whitespacesAndNewlines)
    let components = [projectTitle?.isEmpty == false ? projectTitle! : "未命名项目",
      kanbanTitle.isEmpty ? "未命名看板" : kanbanTitle,
      ruleTitle.isEmpty ? "未命名规则" : ruleTitle]
    return IOSRecurrenceInstanceDetails(rulePath: components.joined(separator: " / "),
      triggerAt: card.triggerAt ?? card.dueAt)
  }

  static func startNowPlan(cardId: String, snapshot: IOSCardExecutionSnapshot,
                           now: Date) -> IOSStartNowPlan {
    let cardsById = Dictionary(uniqueKeysWithValues: snapshot.cards.map { ($0.id, $0) })
    let chain = ancestorChain(cardId: cardId, cardsById: cardsById)
    var timeCardIds: [String] = []
    var positions: [CardPosition] = []
    for item in chain {
      if let value = item.availableAt, let date = parseKernelDate(value), date > now {
        timeCardIds.append(item.id)
      }
      guard !item.repeatInstance, item.generatedByRuleId == nil else { continue }
      let parent = item.parentId.flatMap { cardsById[$0] }
      let sequential = parent?.childMode == "serial"
        || (parent == nil && snapshot.kanban.executionMode == "serial")
      guard sequential else { continue }
      let siblings = snapshot.cards.filter {
        $0.parentId == item.parentId && ($0.lifecycleStatus ?? .normal) == .normal
          && $0.status != .staged && $0.status != .done
          && $0.status != .abandoned && $0.status != .deleted
      }.sorted { $0.sort == $1.sort ? $0.id < $1.id : $0.sort < $1.sort }
      guard let first = siblings.first, first.id != item.id else { continue }
      positions.append(CardPosition(id: item.id, boardId: item.boardId,
        parentId: item.parentId, sort: first.sort - 1))
    }
    return IOSStartNowPlan(timeCardIds: timeCardIds, positions: positions)
  }

  private static func ancestorChain(cardId: String,
                                    cardsById: [String: BoardCard]) -> [BoardCard] {
    var result: [BoardCard] = []
    var currentId: String? = cardId
    var visited = Set<String>()
    while let id = currentId, visited.insert(id).inserted, let card = cardsById[id] {
      result.append(card)
      currentId = card.parentId
    }
    return result
  }

  private static func decodeJSONValue<T: Decodable>(_ value: JSONValue) throws -> T {
    try JSONDecoder().decode(T.self, from: JSONEncoder().encode(value))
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
      $0.id.lowercased().hasPrefix("__yishankanban_project_inbox__:") ? "收件箱" : $0.title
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
      let tagViewSettingsChanged = changes.contains {
        $0.entityType == "app_state" && $0.entityId == "tag_view_settings"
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
      let countsChanged = changes.contains { change in
        change.entityType == "card" && (change.projectId == selectedProject ||
          change.boardId.map(residentKanbanIds.contains) == true || selectedCardIds.contains(change.entityId))
      }
      if selectedProjectChanged || countsChanged, let selectedProject {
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
      if tagViewSettingsChanged { await reloadProjectTagViewSettings() }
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

  public func reloadReminderActivity() async {
    do {
      let page = try await client.reminderActivity(limit: 100)
      reminderActivity = page.items
      unreadReminderCount = page.unreadCount
    } catch {
      errorMessage = Self.safeMessage(for: error)
    }
  }

  public func reloadReminderAuthorization() async {
#if os(iOS)
    let status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    reminderAuthorization = switch status {
    case .notDetermined: "not_determined"
    case .denied: "denied"
    case .authorized: "authorized"
    case .provisional: "provisional"
    case .ephemeral: "ephemeral"
    @unknown default: "unknown"
    }
#endif
  }

  public func requestReminderAuthorization() async {
#if os(iOS)
    do {
      _ = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
      await reloadReminderAuthorization()
    } catch {
      errorMessage = "无法启用提醒通知，请在系统设置中重试。"
    }
#endif
  }

  @discardableResult
  public func recordReminderActivity(_ input: IOSReminderActivityInput) async -> Bool {
    do {
      _ = try await client.recordReminderActivity(input)
      await reloadReminderActivity()
      return true
    } catch {
      // A notification can be acted on while the workspace is still restoring.
      // The notification itself remains available in Notification Center; do not
      // replace the current screen with an internal persistence error.
      return false
    }
  }

  public func markReminderActivityRead() async {
    do {
      _ = try await client.markReminderActivityRead()
      unreadReminderCount = 0
      let readAt = ISO8601DateFormatter().string(from: Date())
      reminderActivity = reminderActivity.map { item in
        IOSReminderActivity(id: item.id, reminderId: item.reminderId, cardId: item.cardId,
          projectId: item.projectId, title: item.title, anchor: item.anchor,
          scheduledAt: item.scheduledAt, occurredAt: item.occurredAt, kind: item.kind,
          readAt: item.readAt ?? readAt)
      }
    } catch { errorMessage = Self.safeMessage(for: error) }
  }

  public func clearReminderActivity() async {
    do {
      _ = try await client.clearReminderActivity()
      reminderActivity = []
      unreadReminderCount = 0
    } catch { errorMessage = Self.safeMessage(for: error) }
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
      await reloadReminderAuthorization()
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

  /// Rebuilds this workspace's nearest native notifications after launch or foregrounding.
  /// Pending requests belonging to other workspaces are preserved within iOS's app-wide limit.
  public func replenishPendingReminders() async {
#if os(iOS)
    guard let workspaceId = activeWorkspaceId, !workspaceId.isEmpty else { return }
    let center = UNUserNotificationCenter.current()
    let authorization = await center.notificationSettings().authorizationStatus
    guard authorization == .authorized || authorization == .provisional || authorization == .ephemeral else {
      return
    }
    let existing = await center.pendingNotificationRequests()
    let owned = existing.filter { ($0.content.userInfo["workspaceId"] as? String) == workspaceId }
    if !owned.isEmpty {
      center.removePendingNotificationRequests(withIdentifiers: owned.map(\.identifier))
    }
    let preservedCount = existing.count - owned.count
    let available = max(0, 64 - preservedCount)
    guard available > 0, let reminders = try? await client.pendingReminders(limit: available) else { return }
    for item in reminders {
      try? await scheduleReminders(cardId: item.cardId, title: item.title,
        reminders: [IOSReminder(anchor: item.anchor, offsetMinutes: item.offsetMinutes,
          id: item.id, cardId: item.cardId, triggerAt: item.triggerAt, status: item.status)], center: center)
    }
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
            card.cardType == .task, card.executionStatus != .done else { continue }
      guard let specs = try? await client.cardReminderSettings(cardId: cardId), !specs.isEmpty else { continue }
      let reminders = specs.compactMap { spec -> IOSReminder? in
        let source = spec.anchor == "start"
          ? (card.availableAt ?? (card.generatedByRuleId == nil ? nil : card.triggerAt))
          : card.dueAt
        guard let source, let anchor = Self.parseKernelDate(source) else { return nil }
        let trigger = anchor.addingTimeInterval(-Double(spec.offsetMinutes) * 60)
        return IOSReminder(anchor: spec.anchor, offsetMinutes: spec.offsetMinutes,
          id: Self.reminderIdentifier(cardId: cardId, anchor: spec.anchor, offset: spec.offsetMinutes),
          cardId: cardId, triggerAt: ISO8601DateFormatter().string(from: trigger),
          status: trigger > Date() ? "pending" : "cancelled")
      }
      for reminder in reminders where reminder.status == "cancelled" {
        _ = try? await client.recordReminderActivity(IOSReminderActivityInput(
          reminderId: reminder.id, cardId: cardId,
          title: card.title.isEmpty ? "未命名卡片" : card.title,
          anchor: reminder.anchor, scheduledAt: reminder.triggerAt,
          occurredAt: ISO8601DateFormatter().string(from: Date()), kind: "missed"))
      }
      try? await scheduleReminders(cardId: cardId, title: card.title, reminders: reminders, center: center)
    }
    await reloadReminderActivity()
#endif
  }

#if os(iOS)
  private func scheduleReminders(cardId: String, title: String, reminders: [IOSReminder],
                                 center: UNUserNotificationCenter) async throws {
    for reminder in reminders where reminder.status == "pending" {
      guard let date = Self.parseKernelDate(reminder.triggerAt), date > Date() else { continue }
      let content = UNMutableNotificationContent()
      content.title = title.isEmpty ? "未命名卡片" : title
      content.body = Self.reminderBody(anchor: reminder.anchor, offsetMinutes: reminder.offsetMinutes)
      content.sound = .default
      content.categoryIdentifier = "YISHANKANBAN_CARD_REMINDER"
      content.userInfo = [
        "reminderId": reminder.id,
        "cardId": cardId,
        "title": content.title,
        "anchor": reminder.anchor,
        "scheduledAt": reminder.triggerAt,
        "workspaceId": activeWorkspaceId ?? ""
      ]
      let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, date.timeIntervalSinceNow), repeats: false)
      let request = UNNotificationRequest(identifier: Self.reminderIdentifier(cardId: cardId,
        anchor: reminder.anchor, offset: reminder.offsetMinutes), content: content, trigger: trigger)
      try await center.add(request)
    }
  }

  private static func reminderBody(anchor: String, offsetMinutes: Int64) -> String {
    guard offsetMinutes > 0 else {
      return anchor == "start" ? "卡片开始时间已到" : "卡片截止时间已到"
    }
    let interval: String
    if offsetMinutes == 1440 { interval = "1 天" }
    else if offsetMinutes >= 60 { interval = "\(offsetMinutes / 60) 小时" }
    else { interval = "\(offsetMinutes) 分钟" }
    return anchor == "start" ? "卡片将在 \(interval)后开始" : "卡片将在 \(interval)后截止"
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
      let completion = IOSFocusCompletion(recordId: UUID().uuidString.lowercased(), cardId: current.cardId, targetType: current.targetType,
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
    case "global": return "全局专注"
    case "project": return projects.first(where: { $0.id == state.cardId })?.title ?? "项目"
    case "board":
      guard let kanban = kanbans.first(where: { $0.id == state.cardId }) else { return "看板" }
      return kanban.id.lowercased().hasPrefix("__yishankanban_project_inbox__:") ? "收件箱" : kanban.title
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
    return WorkspaceTime.parse(value)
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
    "yishankanban.reminder.\(cardId).\(anchor).\(offset)"
  }

  private func preferenceKey(_ suffix: String) -> String {
    "yishankanban.ios.navigation.\(workspacePreferenceKey).\(suffix)"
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
