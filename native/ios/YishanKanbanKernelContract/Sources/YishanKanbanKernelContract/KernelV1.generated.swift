// Generated from contracts/kernel/v1/schema.json. Do not edit.
import Foundation

public let kernelProtocolVersion: Int = 1

public enum KernelOperation: String, Sendable {
  case health = "health"
  case listProjects = "projects.list"
  case createProject = "projects.create"
  case patchProject = "projects.patch"
  case deleteProject = "projects.delete"
  case listKanbans = "kanbans.list"
  case createKanban = "kanbans.create"
  case patchKanban = "kanbans.patch"
  case deleteKanban = "kanbans.delete"
  case listRootCards = "cards.root.list"
  case listCalendarCards = "calendar.cards.list"
  case listScheduleCards = "schedule.cards.list"
  case listOverdueCards = "overdue.cards.list"
  case listImportantCards = "important.cards.list"
  case listNowCards = "now.cards.list"
  case listTagCards = "tags.cards.list"
  case countTagCards = "tags.cards.count"
  case listTags = "tags.list"
  case listProjectStatusCards = "project-status.cards.list"
  case searchWorkspace = "search.query"
  case listChildCards = "cards.children.list"
  case cardHierarchySummary = "cards.hierarchy.summary"
  case cardHierarchyStatistics = "cards.hierarchy.statistics"
  case kanbanStatistics = "kanbans.statistics"
  case hasActiveProjectNotes = "projects.has-active-notes"
  case delayReminder = "reminders.delay"
  case noteTaskGroups = "notes.task-groups"
  case workspaceCatalog = "workspace.catalog"
  case workspaceSummary = "workspace.summary"
  case deletionImpact = "data-management.deletion-impact"
  case dataManagementPage = "data-management.list"
  case cardEntities = "cards.entities.list"
  case projectCardPath = "cards.project-path"
  case cardContext = "cards.context.get"
  case cardExecutionContext = "cards.execution-context.get"
  case cardExecutionContexts = "cards.execution-contexts.list"
  case syncConflicts = "sync.conflicts.list"
  case syncStatus = "sync.status"
  case resolveSyncConflict = "sync.conflicts.resolve"
  case searchReferenceTargets = "references.targets.search"
  case listBacklinks = "references.backlinks.list"
  case listCardReferences = "references.card.list"
  case resolveReference = "references.resolve"
  case setCardReference = "references.card.set"
  case privacyAccess = "privacy.access"
  case loadAppState = "app-state.get"
  case patchAppState = "app-state.patch"
  case createCards = "cards.create"
  case noteSnapshots = "notes.metadata"
  case mutateWorkspace = "workspace.mutate"
  case mutateCards = "cards.mutate"
  case patchCard = "cards.patch"
  case deleteCard = "cards.delete"
  case restoreCard = "cards.restore"
  case reorderCards = "cards.reorder"
  case expandRecurrence = "cards.expand-recurrence"
  case listDueRecurrence = "recurrence.due"
  case createTag = "tags.create"
  case patchTag = "tags.patch"
  case deleteTag = "tags.delete"
  case taskStatistics = "statistics.tasks"
  case focusStatistics = "statistics.focus"
  case assignFocus = "focus.assign"
  case planTagMove = "tags.move.plan"
  case planReminders = "reminders.plan"
  case recordFocus = "focus.record"
  case saveFocusState = "focus.state.save"
  case completeFocus = "focus.complete"
  case listEvents = "events.list"
  case eventCursor = "events.cursor"
  case syncIdentity = "sync.identity"
  case seedSyncBaseline = "sync.baseline"
  case validateSyncImage = "sync.image.validate"
  case syncCheckpointPage = "sync.checkpoint"
  case noteHistory = "notes.history"
  case exchangeSyncV2 = "sync.v2.exchange"
  case claimSyncOperations = "sync.claim"
  case syncOutbox = "sync.outbox"
  case ackSyncOutbox = "sync.ack"
  case deferSyncOutbox = "sync.defer"
  case syncCursor = "sync.cursor"
  case stageSyncInbox = "sync.stage"
  case applyCoreSyncInbox = "sync.apply-core"
  case syncRuntimeStatus = "sync.runtime-status"
  case listHabits = "habits.list"
  case habitStatistics = "statistics.habits"
  case getCardReminders = "reminders.card.get"
  case saveCardReminders = "reminders.card.save"
  case createHabit = "habits.create"
  case updateHabit = "habits.update"
  case setHabitLifecycle = "habits.lifecycle"
  case restoreHabit = "habits.restore"
  case deleteHabit = "habits.delete"
  case setHabitCheckin = "habits.checkin"
  case getNoteDocument = "notes.document.get"
  case saveNoteDocument = "notes.document.save"
  case calendarPreviews = "calendar.previews"
  case focusHistory = "focus.history"
  case focusChoices = "focus.choices"
  case focusStateGet = "focus.state.get"
  case inboxCardsList = "inbox.cards.list"
  case remindersActivityClear = "reminders.activity.clear"
  case remindersActivityList = "reminders.activity.list"
  case remindersActivityRead = "reminders.activity.read"
  case remindersActivityRecord = "reminders.activity.record"
  case remindersPendingList = "reminders.pending.list"
  case syncAdoptReplica = "sync.adopt-replica"
}

public indirect enum JSONValue: Codable, Sendable {
  case string(String), number(Double), bool(Bool), object([String: JSONValue]), array([JSONValue]), null
  public init(from decoder: Decoder) throws {
    let container = try decoder.singleValueContainer()
    if container.decodeNil() { self = .null }
    else if let value = try? container.decode(Bool.self) { self = .bool(value) }
    else if let value = try? container.decode(Double.self) { self = .number(value) }
    else if let value = try? container.decode(String.self) { self = .string(value) }
    else if let value = try? container.decode([String: JSONValue].self) { self = .object(value) }
    else { self = .array(try container.decode([JSONValue].self)) }
  }
  public func encode(to encoder: Encoder) throws {
    var container = encoder.singleValueContainer()
    switch self {
    case .string(let value): try container.encode(value)
    case .number(let value): try container.encode(value)
    case .bool(let value): try container.encode(value)
    case .object(let value): try container.encode(value)
    case .array(let value): try container.encode(value)
    case .null: try container.encodeNil()
    }
  }
}

public enum KernelFeature: String, Codable, Sendable {
  case workspaceShellRead = "workspace.shell_read"
  case workspaceRead = "workspace.read"
  case workspaceWrite = "workspace.write"
  case tagWrite = "tag.write"
  case projectWrite = "project.write"
  case kanbanWrite = "kanban.write"
  case cardWrite = "card.write"
  case habitWrite = "habit.write"
  case events = "events"
  case sync = "sync"
  case noteBlocks = "note_blocks"
}

public enum KernelErrorCode: String, Codable, Sendable {
  case invalidRequest = "invalid_request"
  case unauthorized = "unauthorized"
  case unsupportedProtocol = "unsupported_protocol"
  case workspaceNotOpen = "workspace_not_open"
  case workspaceMissing = "workspace_missing"
  case workspaceUnavailable = "workspace_unavailable"
  case notFound = "not_found"
  case conflict = "conflict"
  case validationFailed = "validation_failed"
  case internalError = "internal_error"
}

public enum KernelEntityType: String, Codable, Sendable {
  case project = "project"
  case kanban = "kanban"
  case card = "card"
  case noteDocument = "note_document"
  case tag = "tag"
  case habit = "habit"
  case habitCheckin = "habit_checkin"
  case focusRecord = "focus_record"
  case appState = "app_state"
}

public struct NoteDocument: Codable, Sendable {
  public let noteId: String
  public let format: String
  public let schemaVersion: Int64
  public let document: [String: JSONValue]
  public let markdownProjection: String
  public let plainTextProjection: String
  public let revision: Int64
  public let updatedAt: String
  public let recordVersion: Int64
  public let syncRevision: Int64
  public init(noteId: String, format: String, schemaVersion: Int64, document: [String: JSONValue], markdownProjection: String, plainTextProjection: String, revision: Int64, updatedAt: String, recordVersion: Int64, syncRevision: Int64) {
    self.noteId = noteId
    self.format = format
    self.schemaVersion = schemaVersion
    self.document = document
    self.markdownProjection = markdownProjection
    self.plainTextProjection = plainTextProjection
    self.revision = revision
    self.updatedAt = updatedAt
    self.recordVersion = recordVersion
    self.syncRevision = syncRevision
  }
}

public struct SaveNoteDocumentRequest: Codable, Sendable {
  public let commandId: String
  public let expectedRevision: Int64
  public let document: [String: JSONValue]
  public init(commandId: String, expectedRevision: Int64, document: [String: JSONValue]) {
    self.commandId = commandId
    self.expectedRevision = expectedRevision
    self.document = document
  }
}

public struct NoteDocumentMutationResult: Codable, Sendable {
  public let updatedBoundTasks: [BoardCard]?
  public let deletedBoundTasks: [BoardCard]?
  public let document: NoteDocument
  public let event: KernelChangeEvent?
  public init(updatedBoundTasks: [BoardCard]?, deletedBoundTasks: [BoardCard]?, document: NoteDocument, event: KernelChangeEvent?) {
    self.updatedBoundTasks = updatedBoundTasks
    self.deletedBoundTasks = deletedBoundTasks
    self.document = document
    self.event = event
  }
}

public struct HabitInput: Codable, Sendable {
  public let title: String
  public let kind: String
  public let targetValue: Double
  public let unit: String
  public let color: String
  public let weekdays: [Int64]
  public let monthDays: [Int64]
  public let startDate: String
  public let endDate: String?
  public let projectId: String?
  public init(title: String, kind: String, targetValue: Double, unit: String, color: String, weekdays: [Int64], monthDays: [Int64], startDate: String, endDate: String?, projectId: String?) {
    self.title = title
    self.kind = kind
    self.targetValue = targetValue
    self.unit = unit
    self.color = color
    self.weekdays = weekdays
    self.monthDays = monthDays
    self.startDate = startDate
    self.endDate = endDate
    self.projectId = projectId
  }
}

public struct Habit: Codable, Sendable {
  public let id: String
  public let title: String
  public let kind: String
  public let targetValue: Double
  public let unit: String
  public let color: String
  public let weekdays: [Int64]
  public let monthDays: [Int64]
  public let startDate: String
  public let endDate: String?
  public let projectId: String?
  public let archivedAt: String?
  public let deletedAt: String?
  public let createdAt: String
  public let updatedAt: String
  public let recordVersion: Int64
  public let syncRevision: Int64
  public init(id: String, title: String, kind: String, targetValue: Double, unit: String, color: String, weekdays: [Int64], monthDays: [Int64], startDate: String, endDate: String?, projectId: String?, archivedAt: String?, deletedAt: String?, createdAt: String, updatedAt: String, recordVersion: Int64, syncRevision: Int64) {
    self.id = id
    self.title = title
    self.kind = kind
    self.targetValue = targetValue
    self.unit = unit
    self.color = color
    self.weekdays = weekdays
    self.monthDays = monthDays
    self.startDate = startDate
    self.endDate = endDate
    self.projectId = projectId
    self.archivedAt = archivedAt
    self.deletedAt = deletedAt
    self.createdAt = createdAt
    self.updatedAt = updatedAt
    self.recordVersion = recordVersion
    self.syncRevision = syncRevision
  }
}

public struct HabitWithStats: Codable, Sendable {
  public let id: String
  public let title: String
  public let kind: String
  public let targetValue: Double
  public let unit: String
  public let color: String
  public let weekdays: [Int64]
  public let monthDays: [Int64]
  public let startDate: String
  public let endDate: String?
  public let projectId: String?
  public let archivedAt: String?
  public let deletedAt: String?
  public let createdAt: String
  public let updatedAt: String
  public let recordVersion: Int64
  public let syncRevision: Int64
  public let currentStreak: Int64
  public let longestStreak: Int64
  public let completionRate30: Double
  public let statisticsPlannedDays: Int64
  public let statisticsCompletedDays: Int64
  public let statisticsCompletionRate: Double
  public let statisticsTotalValue: Double
  public let statisticsAverageValue: Double
  public init(id: String, title: String, kind: String, targetValue: Double, unit: String, color: String, weekdays: [Int64], monthDays: [Int64], startDate: String, endDate: String?, projectId: String?, archivedAt: String?, deletedAt: String?, createdAt: String, updatedAt: String, recordVersion: Int64, syncRevision: Int64, currentStreak: Int64, longestStreak: Int64, completionRate30: Double, statisticsPlannedDays: Int64, statisticsCompletedDays: Int64, statisticsCompletionRate: Double, statisticsTotalValue: Double, statisticsAverageValue: Double) {
    self.id = id
    self.title = title
    self.kind = kind
    self.targetValue = targetValue
    self.unit = unit
    self.color = color
    self.weekdays = weekdays
    self.monthDays = monthDays
    self.startDate = startDate
    self.endDate = endDate
    self.projectId = projectId
    self.archivedAt = archivedAt
    self.deletedAt = deletedAt
    self.createdAt = createdAt
    self.updatedAt = updatedAt
    self.recordVersion = recordVersion
    self.syncRevision = syncRevision
    self.currentStreak = currentStreak
    self.longestStreak = longestStreak
    self.completionRate30 = completionRate30
    self.statisticsPlannedDays = statisticsPlannedDays
    self.statisticsCompletedDays = statisticsCompletedDays
    self.statisticsCompletionRate = statisticsCompletionRate
    self.statisticsTotalValue = statisticsTotalValue
    self.statisticsAverageValue = statisticsAverageValue
  }
}

public struct HabitCheckin: Codable, Sendable {
  public let habitId: String
  public let date: String
  public let value: Double
  public let targetAtCheckin: Double?
  public let completed: Bool
  public let note: String
  public let completedAt: String?
  public let updatedAt: String
  public let recordVersion: Int64
  public let syncRevision: Int64
  public init(habitId: String, date: String, value: Double, targetAtCheckin: Double?, completed: Bool, note: String, completedAt: String?, updatedAt: String, recordVersion: Int64, syncRevision: Int64) {
    self.habitId = habitId
    self.date = date
    self.value = value
    self.targetAtCheckin = targetAtCheckin
    self.completed = completed
    self.note = note
    self.completedAt = completedAt
    self.updatedAt = updatedAt
    self.recordVersion = recordVersion
    self.syncRevision = syncRevision
  }
}

public struct HabitPage: Codable, Sendable {
  public let habits: [HabitWithStats]
  public let checkins: [HabitCheckin]
  public init(habits: [HabitWithStats], checkins: [HabitCheckin]) {
    self.habits = habits
    self.checkins = checkins
  }
}

public struct HabitMutationResult: Codable, Sendable {
  public let habit: Habit
  public let event: KernelChangeEvent?
  public init(habit: Habit, event: KernelChangeEvent?) {
    self.habit = habit
    self.event = event
  }
}

public struct HabitCheckinMutationResult: Codable, Sendable {
  public let checkin: HabitCheckin
  public let event: KernelChangeEvent?
  public init(checkin: HabitCheckin, event: KernelChangeEvent?) {
    self.checkin = checkin
    self.event = event
  }
}

public struct SyncIdentity: Codable, Sendable {
  public let workspaceId: String
  public let replicaId: String
  public let workspaceName: String?
  public let v2Generation: String?
  public init(workspaceId: String, replicaId: String, workspaceName: String?, v2Generation: String?) {
    self.workspaceId = workspaceId
    self.replicaId = replicaId
    self.workspaceName = workspaceName
    self.v2Generation = v2Generation
  }
}

public struct SyncOperation: Codable, Sendable {
  public let operationId: String
  public let entityType: String
  public let entityId: String
  public let operation: String
  public let payload: [String: JSONValue]
  public let baseRevision: Int64
  public let entityVersion: Int64
  public let deviceId: String
  public let retryCount: Int64
  public init(operationId: String, entityType: String, entityId: String, operation: String, payload: [String: JSONValue], baseRevision: Int64, entityVersion: Int64, deviceId: String, retryCount: Int64) {
    self.operationId = operationId
    self.entityType = entityType
    self.entityId = entityId
    self.operation = operation
    self.payload = payload
    self.baseRevision = baseRevision
    self.entityVersion = entityVersion
    self.deviceId = deviceId
    self.retryCount = retryCount
  }
}

public struct RemoteSyncChange: Codable, Sendable {
  public let changeId: String
  public let revision: Int64
  public let entityType: String
  public let entityId: String
  public let operation: String
  public let payload: [String: JSONValue]
  public let deviceId: String
  public let changedAt: String
  public let baseRevision: Int64
  public let entityVersion: Int64
  public init(changeId: String, revision: Int64, entityType: String, entityId: String, operation: String, payload: [String: JSONValue], deviceId: String, changedAt: String, baseRevision: Int64, entityVersion: Int64) {
    self.changeId = changeId
    self.revision = revision
    self.entityType = entityType
    self.entityId = entityId
    self.operation = operation
    self.payload = payload
    self.deviceId = deviceId
    self.changedAt = changedAt
    self.baseRevision = baseRevision
    self.entityVersion = entityVersion
  }
}

public struct SyncPullBatch: Codable, Sendable {
  public let changes: [RemoteSyncChange]
  public let nextCursor: String?
  public let hasMore: Bool
  public init(changes: [RemoteSyncChange], nextCursor: String?, hasMore: Bool) {
    self.changes = changes
    self.nextCursor = nextCursor
    self.hasMore = hasMore
  }
}

public struct SyncEntityChange: Codable, Sendable {
  public let entityType: String
  public let entityId: String
  public let operation: String
  public let boardId: String?
  public let projectId: String?
  public let noteId: String?
  public init(entityType: String, entityId: String, operation: String, boardId: String?, projectId: String?, noteId: String?) {
    self.entityType = entityType
    self.entityId = entityId
    self.operation = operation
    self.boardId = boardId
    self.projectId = projectId
    self.noteId = noteId
  }
}

public struct SyncApplyResult: Codable, Sendable {
  public let applied: Int64
  public let conflicts: Int64
  public let changes: [SyncEntityChange]
  public let remaining: Bool
  public init(applied: Int64, conflicts: Int64, changes: [SyncEntityChange], remaining: Bool) {
    self.applied = applied
    self.conflicts = conflicts
    self.changes = changes
    self.remaining = remaining
  }
}

public struct KernelError: Codable, Sendable {
  public let code: KernelErrorCode
  public let messageKey: String
  public let parameters: [String: JSONValue]?
  public let retryable: Bool
  public init(code: KernelErrorCode, messageKey: String, parameters: [String: JSONValue]?, retryable: Bool) {
    self.code = code
    self.messageKey = messageKey
    self.parameters = parameters
    self.retryable = retryable
  }
}

public struct KernelHealth: Codable, Sendable {
  public let protocolVersion: Int64
  public let kernelVersion: String
  public let schemaVersion: Int64
  public let capabilities: [KernelFeature]
  public let workspaceOpen: Bool
  public init(protocolVersion: Int64, kernelVersion: String, schemaVersion: Int64, capabilities: [KernelFeature], workspaceOpen: Bool) {
    self.protocolVersion = protocolVersion
    self.kernelVersion = kernelVersion
    self.schemaVersion = schemaVersion
    self.capabilities = capabilities
    self.workspaceOpen = workspaceOpen
  }
}

public struct KernelChangeEvent: Codable, Sendable {
  public let sequence: Int64
  public let eventId: String
  public let commandId: String?
  public let entityType: KernelEntityType
  public let entityId: String
  public let operation: String
  public let projectId: String?
  public let kanbanId: String?
  public let changedFields: [String]
  public let occurredAt: String
  public init(sequence: Int64, eventId: String, commandId: String?, entityType: KernelEntityType, entityId: String, operation: String, projectId: String?, kanbanId: String?, changedFields: [String], occurredAt: String) {
    self.sequence = sequence
    self.eventId = eventId
    self.commandId = commandId
    self.entityType = entityType
    self.entityId = entityId
    self.operation = operation
    self.projectId = projectId
    self.kanbanId = kanbanId
    self.changedFields = changedFields
    self.occurredAt = occurredAt
  }
}

public struct ProjectCursor: Codable, Sendable {
  public let sort: Double
  public let id: String
  public init(sort: Double, id: String) {
    self.sort = sort
    self.id = id
  }
}

public struct Project: Codable, Sendable {
  public let id: String
  public let title: String
  public let titleAutoGenerated: Bool
  public let color: String
  public let sort: Double
  public let focusMinutes: Double
  public let pomodoroCount: Double
  public let createdAt: String
  public let updatedAt: String
  public let deletedAt: String?
  public let archivedAt: String?
  public let recordVersion: Int64?
  public let syncRevision: Int64?
  public init(id: String, title: String, titleAutoGenerated: Bool, color: String, sort: Double, focusMinutes: Double, pomodoroCount: Double, createdAt: String, updatedAt: String, deletedAt: String?, archivedAt: String?, recordVersion: Int64?, syncRevision: Int64?) {
    self.id = id
    self.title = title
    self.titleAutoGenerated = titleAutoGenerated
    self.color = color
    self.sort = sort
    self.focusMinutes = focusMinutes
    self.pomodoroCount = pomodoroCount
    self.createdAt = createdAt
    self.updatedAt = updatedAt
    self.deletedAt = deletedAt
    self.archivedAt = archivedAt
    self.recordVersion = recordVersion
    self.syncRevision = syncRevision
  }
}

public struct ProjectPage: Codable, Sendable {
  public let items: [Project]
  public let nextCursor: ProjectCursor?
  public init(items: [Project], nextCursor: ProjectCursor?) {
    self.items = items
    self.nextCursor = nextCursor
  }
}

public struct ProjectMutationResult: Codable, Sendable {
  public let project: Project
  public let event: KernelChangeEvent?
  public init(project: Project, event: KernelChangeEvent?) {
    self.project = project
    self.event = event
  }
}

public struct CardFilter: Codable, Sendable {
  public let waiting: Bool
  public let staged: Bool
  public let in_progress: Bool
  public let done: Bool
  public let abandoned: Bool
  public let deleted: Bool
  public init(waiting: Bool, staged: Bool, in_progress: Bool, done: Bool, abandoned: Bool, deleted: Bool) {
    self.waiting = waiting
    self.staged = staged
    self.in_progress = in_progress
    self.done = done
    self.abandoned = abandoned
    self.deleted = deleted
  }
}

public struct KanbanShell: Codable, Sendable {
  public let id: String
  public let projectId: String
  public let status: String
  public let statusChangedAt: String?
  public let title: String
  public let titleAutoGenerated: Bool
  public let color: String
  public let sort: Double
  public let height: Int64?
  public let executionMode: String
  public let focusMinutes: Double
  public let pomodoroCount: Double
  public let filter: CardFilter
  public let cardCount: Int64
  public let rootCardCount: Int64
  public let recordVersion: Int64?
  public let syncRevision: Int64?
  public let createdAt: String?
  public let updatedAt: String?
  public let deletedAt: String?
  public init(id: String, projectId: String, status: String, statusChangedAt: String?, title: String, titleAutoGenerated: Bool, color: String, sort: Double, height: Int64?, executionMode: String, focusMinutes: Double, pomodoroCount: Double, filter: CardFilter, cardCount: Int64, rootCardCount: Int64, recordVersion: Int64?, syncRevision: Int64?, createdAt: String?, updatedAt: String?, deletedAt: String?) {
    self.id = id
    self.projectId = projectId
    self.status = status
    self.statusChangedAt = statusChangedAt
    self.title = title
    self.titleAutoGenerated = titleAutoGenerated
    self.color = color
    self.sort = sort
    self.height = height
    self.executionMode = executionMode
    self.focusMinutes = focusMinutes
    self.pomodoroCount = pomodoroCount
    self.filter = filter
    self.cardCount = cardCount
    self.rootCardCount = rootCardCount
    self.recordVersion = recordVersion
    self.syncRevision = syncRevision
    self.createdAt = createdAt
    self.updatedAt = updatedAt
    self.deletedAt = deletedAt
  }
}

public struct KanbanShells: Codable, Sendable {
  public let projectId: String
  public let kanbans: [KanbanShell]
  public init(projectId: String, kanbans: [KanbanShell]) {
    self.projectId = projectId
    self.kanbans = kanbans
  }
}

public struct KanbanMutationResult: Codable, Sendable {
  public let kanban: KanbanShell
  public let event: KernelChangeEvent?
  public init(kanban: KanbanShell, event: KernelChangeEvent?) {
    self.kanban = kanban
    self.event = event
  }
}

public struct CardPageCursor: Codable, Sendable {
  public let sort: Double
  public let id: String
  public init(sort: Double, id: String) {
    self.sort = sort
    self.id = id
  }
}

public enum CardStatus: String, Codable, Sendable {
  case staged = "staged"
  case inProgress = "in_progress"
  case done = "done"
  case abandoned = "abandoned"
  case deleted = "deleted"
}

public enum CardExecutionStatus: String, Codable, Sendable {
  case staged = "staged"
  case inProgress = "in_progress"
  case done = "done"
  case paused = "paused"
}

public enum CardLifecycleStatus: String, Codable, Sendable {
  case normal = "normal"
  case archived = "archived"
  case deleted = "deleted"
}

public enum CardType: String, Codable, Sendable {
  case task = "task"
  case note = "note"
  case directory = "directory"
  case recurrenceRule = "recurrence_rule"
}

public enum RepeatUnit: String, Codable, Sendable {
  case minute = "minute"
  case hour = "hour"
  case day = "day"
  case week = "week"
  case month = "month"
}

public enum RepeatDueUnit: String, Codable, Sendable {
  case second = "second"
  case minute = "minute"
  case hour = "hour"
  case day = "day"
  case week = "week"
  case month = "month"
}

public struct BoardCard: Codable, Sendable {
  public let id: String
  public let boardId: String
  public let parentId: String?
  public let title: String
  public let titleAutoGenerated: Bool
  public let content: String
  public let kind: String
  public let cardType: CardType?
  public let contentMode: String?
  public let executionStatus: CardExecutionStatus?
  public let lifecycleStatus: CardLifecycleStatus?
  public let generatedByRuleId: String?
  public let sourceNoteId: String?
  public let sourceNoteBlockId: String?
  public let sourceNoteMissing: Bool?
  public let noteArchivedAt: String?
  public let status: CardStatus
  public let flagged: Bool
  public let dueAt: String?
  public let triggerAt: String?
  public let availableAt: String?
  public let startedAt: String?
  public let repeatEnabled: Bool
  public let repeatPaused: Bool
  public let repeatPausedAt: String?
  public let repeatInstance: Bool
  public let instanceOverrides: [String]?
  public let isDirectory: Bool
  public let repeatInterval: Int64
  public let repeatUnit: RepeatUnit
  public let repeatStart: String?
  public let repeatPolicy: String?
  public let repeatWeekdays: [Int64]
  public let repeatMonthDays: [Int64]
  public let repeatAutoAbandonEnabled: Bool
  public let repeatAutoAbandonAfter: Int64
  public let repeatDueEnabled: Bool
  public let repeatDueInterval: Int64
  public let repeatDueUnit: RepeatDueUnit
  public let repeatCycleInterval: Int64?
  public let repeatCycleUnit: RepeatUnit?
  public let tagIds: [String]
  public let childMode: String
  public let sort: Double
  public let focusMinutes: Double
  public let pomodoroCount: Double
  public let statusBeforeDelete: String?
  public let statusChangedAt: String?
  public let createdAt: String
  public let updatedAt: String
  public let recordVersion: Int64?
  public let syncRevision: Int64?
  public let directChildCount: Int64?
  public let referenceCount: Int64?
  public let reminderCount: Int64?
  public init(id: String, boardId: String, parentId: String?, title: String, titleAutoGenerated: Bool, content: String, kind: String, cardType: CardType?, contentMode: String?, executionStatus: CardExecutionStatus?, lifecycleStatus: CardLifecycleStatus?, generatedByRuleId: String?, sourceNoteId: String?, sourceNoteBlockId: String?, sourceNoteMissing: Bool?, noteArchivedAt: String?, status: CardStatus, flagged: Bool, dueAt: String?, triggerAt: String?, availableAt: String?, startedAt: String?, repeatEnabled: Bool, repeatPaused: Bool, repeatPausedAt: String?, repeatInstance: Bool, instanceOverrides: [String]? = nil, isDirectory: Bool, repeatInterval: Int64, repeatUnit: RepeatUnit, repeatStart: String?, repeatPolicy: String?, repeatWeekdays: [Int64], repeatMonthDays: [Int64], repeatAutoAbandonEnabled: Bool, repeatAutoAbandonAfter: Int64, repeatDueEnabled: Bool, repeatDueInterval: Int64, repeatDueUnit: RepeatDueUnit, repeatCycleInterval: Int64?, repeatCycleUnit: RepeatUnit?, tagIds: [String], childMode: String, sort: Double, focusMinutes: Double, pomodoroCount: Double, statusBeforeDelete: String?, statusChangedAt: String?, createdAt: String, updatedAt: String, recordVersion: Int64?, syncRevision: Int64?, directChildCount: Int64?, referenceCount: Int64?, reminderCount: Int64?) {
    self.id = id
    self.boardId = boardId
    self.parentId = parentId
    self.title = title
    self.titleAutoGenerated = titleAutoGenerated
    self.content = content
    self.kind = kind
    self.cardType = cardType
    self.contentMode = contentMode
    self.executionStatus = executionStatus
    self.lifecycleStatus = lifecycleStatus
    self.generatedByRuleId = generatedByRuleId
    self.sourceNoteId = sourceNoteId
    self.sourceNoteBlockId = sourceNoteBlockId
    self.sourceNoteMissing = sourceNoteMissing
    self.noteArchivedAt = noteArchivedAt
    self.status = status
    self.flagged = flagged
    self.dueAt = dueAt
    self.triggerAt = triggerAt
    self.availableAt = availableAt
    self.startedAt = startedAt
    self.repeatEnabled = repeatEnabled
    self.repeatPaused = repeatPaused
    self.repeatPausedAt = repeatPausedAt
    self.repeatInstance = repeatInstance
    self.instanceOverrides = instanceOverrides
    self.isDirectory = isDirectory
    self.repeatInterval = repeatInterval
    self.repeatUnit = repeatUnit
    self.repeatStart = repeatStart
    self.repeatPolicy = repeatPolicy
    self.repeatWeekdays = repeatWeekdays
    self.repeatMonthDays = repeatMonthDays
    self.repeatAutoAbandonEnabled = repeatAutoAbandonEnabled
    self.repeatAutoAbandonAfter = repeatAutoAbandonAfter
    self.repeatDueEnabled = repeatDueEnabled
    self.repeatDueInterval = repeatDueInterval
    self.repeatDueUnit = repeatDueUnit
    self.repeatCycleInterval = repeatCycleInterval
    self.repeatCycleUnit = repeatCycleUnit
    self.tagIds = tagIds
    self.childMode = childMode
    self.sort = sort
    self.focusMinutes = focusMinutes
    self.pomodoroCount = pomodoroCount
    self.statusBeforeDelete = statusBeforeDelete
    self.statusChangedAt = statusChangedAt
    self.createdAt = createdAt
    self.updatedAt = updatedAt
    self.recordVersion = recordVersion
    self.syncRevision = syncRevision
    self.directChildCount = directChildCount
    self.referenceCount = referenceCount
    self.reminderCount = reminderCount
  }
}

public struct CardPage: Codable, Sendable {
  public let kanbanId: String
  public let cards: [BoardCard]
  public let rootCount: Int64
  public let nextCursor: CardPageCursor?
  public init(kanbanId: String, cards: [BoardCard], rootCount: Int64, nextCursor: CardPageCursor?) {
    self.kanbanId = kanbanId
    self.cards = cards
    self.rootCount = rootCount
    self.nextCursor = nextCursor
  }
}

public struct GlobalCardPageCursor: Codable, Sendable {
  public let time: String
  public let id: String
  public init(time: String, id: String) {
    self.time = time
    self.id = id
  }
}

public struct GlobalCardPage: Codable, Sendable {
  public let cards: [BoardCard]
  public let boards: [KanbanShell]
  public let total: Int64
  public let nextCursor: GlobalCardPageCursor?
  public let statusCounts: StatusCounts?
  public let tagSetCounts: [TagSetCount]?
  public let calendarTriggerRuns: [String: JSONValue]?
  public let calendarSlotCounts: [String: JSONValue]?
  public let calendarDayCounts: [String: JSONValue]?
  public init(cards: [BoardCard], boards: [KanbanShell], total: Int64, nextCursor: GlobalCardPageCursor?, statusCounts: StatusCounts?, tagSetCounts: [TagSetCount]?, calendarTriggerRuns: [String: JSONValue]?, calendarSlotCounts: [String: JSONValue]?, calendarDayCounts: [String: JSONValue]?) {
    self.cards = cards
    self.boards = boards
    self.total = total
    self.nextCursor = nextCursor
    self.statusCounts = statusCounts
    self.tagSetCounts = tagSetCounts
    self.calendarTriggerRuns = calendarTriggerRuns
    self.calendarSlotCounts = calendarSlotCounts
    self.calendarDayCounts = calendarDayCounts
  }
}

public struct TagSetCount: Codable, Sendable {
  public let tagIds: [String]
  public let count: Int64
  public init(tagIds: [String], count: Int64) {
    self.tagIds = tagIds
    self.count = count
  }
}

public struct StatusCounts: Codable, Sendable {
  public let waiting: Int64
  public let staged: Int64
  public let in_progress: Int64
  public let done: Int64
  public let abandoned: Int64
  public init(waiting: Int64, staged: Int64, in_progress: Int64, done: Int64, abandoned: Int64) {
    self.waiting = waiting
    self.staged = staged
    self.in_progress = in_progress
    self.done = done
    self.abandoned = abandoned
  }
}

public struct CalendarCardQuery: Codable, Sendable {
  public let projectIds: [String]
  public let statuses: [String]
  public let flaggedOnly: Bool
  public let now: String
  public let unscheduled: Bool?
  public let backlogSearch: String?
  public let excludeRepeats: Bool?
  public let slotMode: String?
  public let slotLimit: Int64?
  public let detailSlot: String?
  public let rangeStart: String
  public let rangeEnd: String
  public let cursor: GlobalCardPageCursor?
  public let limit: Int64
  public init(projectIds: [String], statuses: [String], flaggedOnly: Bool, now: String, unscheduled: Bool?, backlogSearch: String?, excludeRepeats: Bool?, slotMode: String?, slotLimit: Int64?, detailSlot: String?, rangeStart: String, rangeEnd: String, cursor: GlobalCardPageCursor?, limit: Int64) {
    self.projectIds = projectIds
    self.statuses = statuses
    self.flaggedOnly = flaggedOnly
    self.now = now
    self.unscheduled = unscheduled
    self.backlogSearch = backlogSearch
    self.excludeRepeats = excludeRepeats
    self.slotMode = slotMode
    self.slotLimit = slotLimit
    self.detailSlot = detailSlot
    self.rangeStart = rangeStart
    self.rangeEnd = rangeEnd
    self.cursor = cursor
    self.limit = limit
  }
}

public struct ScheduleCardQuery: Codable, Sendable {
  public let projectIds: [String]
  public let statuses: [String]
  public let flaggedOnly: Bool
  public let mergeRepeats: Bool
  public let now: String
  public let anchorDate: String?
  public let cursor: GlobalCardPageCursor?
  public let limit: Int64
  public init(projectIds: [String], statuses: [String], flaggedOnly: Bool, mergeRepeats: Bool, now: String, anchorDate: String?, cursor: GlobalCardPageCursor?, limit: Int64) {
    self.projectIds = projectIds
    self.statuses = statuses
    self.flaggedOnly = flaggedOnly
    self.mergeRepeats = mergeRepeats
    self.now = now
    self.anchorDate = anchorDate
    self.cursor = cursor
    self.limit = limit
  }
}

public struct OverdueCardQuery: Codable, Sendable {
  public let projectIds: [String]
  public let statuses: [String]
  public let flaggedOnly: Bool
  public let mergeRepeats: Bool
  public let now: String
  public let dueFrom: String?
  public let dueThrough: String?
  public let cursor: GlobalCardPageCursor?
  public let limit: Int64
  public init(projectIds: [String], statuses: [String], flaggedOnly: Bool, mergeRepeats: Bool, now: String, dueFrom: String?, dueThrough: String?, cursor: GlobalCardPageCursor?, limit: Int64) {
    self.projectIds = projectIds
    self.statuses = statuses
    self.flaggedOnly = flaggedOnly
    self.mergeRepeats = mergeRepeats
    self.now = now
    self.dueFrom = dueFrom
    self.dueThrough = dueThrough
    self.cursor = cursor
    self.limit = limit
  }
}

public struct ImportantCardQuery: Codable, Sendable {
  public let projectIds: [String]
  public let statuses: [String]
  public let mergeRepeats: Bool
  public let now: String
  public let cursor: GlobalCardPageCursor?
  public let limit: Int64
  public init(projectIds: [String], statuses: [String], mergeRepeats: Bool, now: String, cursor: GlobalCardPageCursor?, limit: Int64) {
    self.projectIds = projectIds
    self.statuses = statuses
    self.mergeRepeats = mergeRepeats
    self.now = now
    self.cursor = cursor
    self.limit = limit
  }
}

public struct NowAction: Codable, Sendable {
  public let kind: String
  public let cardId: String
  public init(kind: String, cardId: String) {
    self.kind = kind
    self.cardId = cardId
  }
}

public struct NowCardQuery: Codable, Sendable {
  public let projectIds: [String]
  public let now: String
  public let focusCardId: String?
  public let todayCardIds: [String]
  public let skippedCardIds: [String]?
  public let smartVisible: Bool?
  public let rotate: Bool?
  public let batchAction: NowAction?
  public let limit: Int64
  public init(projectIds: [String], now: String, focusCardId: String?, todayCardIds: [String], skippedCardIds: [String]?, smartVisible: Bool?, rotate: Bool?, batchAction: NowAction?, limit: Int64) {
    self.projectIds = projectIds
    self.now = now
    self.focusCardId = focusCardId
    self.todayCardIds = todayCardIds
    self.skippedCardIds = skippedCardIds
    self.smartVisible = smartVisible
    self.rotate = rotate
    self.batchAction = batchAction
    self.limit = limit
  }
}

public struct NowCandidate: Codable, Sendable {
  public let cardId: String
  public let queue: String
  public let signals: [String]
  public let unblocksTaskCount: Int64
  public let recentlyFocusedAt: String?
  public init(cardId: String, queue: String, signals: [String], unblocksTaskCount: Int64, recentlyFocusedAt: String?) {
    self.cardId = cardId
    self.queue = queue
    self.signals = signals
    self.unblocksTaskCount = unblocksTaskCount
    self.recentlyFocusedAt = recentlyFocusedAt
  }
}

public struct NowCardPage: Codable, Sendable {
  public let smartIds: [String]?
  public let hasBatchSkips: Bool?
  public let cards: [BoardCard]
  public let boards: [KanbanShell]
  public let candidates: [NowCandidate]
  public let recentNoteIds: [String]
  public let total: Int64
  public let nextCursor: GlobalCardPageCursor?
  public init(smartIds: [String]?, hasBatchSkips: Bool?, cards: [BoardCard], boards: [KanbanShell], candidates: [NowCandidate], recentNoteIds: [String], total: Int64, nextCursor: GlobalCardPageCursor?) {
    self.smartIds = smartIds
    self.hasBatchSkips = hasBatchSkips
    self.cards = cards
    self.boards = boards
    self.candidates = candidates
    self.recentNoteIds = recentNoteIds
    self.total = total
    self.nextCursor = nextCursor
  }
}

public struct TagCardQuery: Codable, Sendable {
  public let tagIds: [String]
  public let projectIds: [String]
  public let tagGroups: [[String]]?
  public let includeTagSetCounts: Bool?
  public let taggedOnly: Bool?
  public let untagged: Bool?
  public let excludedTagGroups: [[String]]?
  public let statuses: [String]
  public let matchAll: Bool?
  public let now: String
  public let cursor: GlobalCardPageCursor?
  public let limit: Int64
  public init(tagIds: [String], projectIds: [String], tagGroups: [[String]]?, includeTagSetCounts: Bool?, taggedOnly: Bool?, untagged: Bool?, excludedTagGroups: [[String]]?, statuses: [String], matchAll: Bool?, now: String, cursor: GlobalCardPageCursor?, limit: Int64) {
    self.tagIds = tagIds
    self.projectIds = projectIds
    self.tagGroups = tagGroups
    self.includeTagSetCounts = includeTagSetCounts
    self.taggedOnly = taggedOnly
    self.untagged = untagged
    self.excludedTagGroups = excludedTagGroups
    self.statuses = statuses
    self.matchAll = matchAll
    self.now = now
    self.cursor = cursor
    self.limit = limit
  }
}

public struct ProjectStatusCardQuery: Codable, Sendable {
  public let projectId: String
  public let now: String
  public let mergeWaitingRepeats: Bool
  public let includeTagSetCounts: Bool?
  public let statuses: [String]?
  public let cardTypes: [String]?
  public let cursor: GlobalCardPageCursor?
  public let limit: Int64
  public init(projectId: String, now: String, mergeWaitingRepeats: Bool, includeTagSetCounts: Bool?, statuses: [String]?, cardTypes: [String]?, cursor: GlobalCardPageCursor?, limit: Int64) {
    self.projectId = projectId
    self.now = now
    self.mergeWaitingRepeats = mergeWaitingRepeats
    self.includeTagSetCounts = includeTagSetCounts
    self.statuses = statuses
    self.cardTypes = cardTypes
    self.cursor = cursor
    self.limit = limit
  }
}

public struct SearchFilters: Codable, Sendable {
  public let cardScope: String?
  public let sortBy: String?
  public let dateField: String?
  public let dateFrom: String?
  public let dateUntil: String?
  public let tagIds: [String]?
  public let kanbanId: String?
  public let folderId: String?
  public let noteTag: String?
  public let projectIds: [String]?
  public let resultTypes: [String]
  public let lifecycles: [String]
  public let cardStatuses: [String]
  public let flaggedOnly: Bool
  public let mergeRepeats: Bool
  public let projectId: String?
  public init(cardScope: String?, sortBy: String?, dateField: String?, dateFrom: String?, dateUntil: String?, tagIds: [String]?, kanbanId: String?, folderId: String?, noteTag: String?, projectIds: [String]?, resultTypes: [String], lifecycles: [String], cardStatuses: [String], flaggedOnly: Bool, mergeRepeats: Bool, projectId: String?) {
    self.cardScope = cardScope
    self.sortBy = sortBy
    self.dateField = dateField
    self.dateFrom = dateFrom
    self.dateUntil = dateUntil
    self.tagIds = tagIds
    self.kanbanId = kanbanId
    self.folderId = folderId
    self.noteTag = noteTag
    self.projectIds = projectIds
    self.resultTypes = resultTypes
    self.lifecycles = lifecycles
    self.cardStatuses = cardStatuses
    self.flaggedOnly = flaggedOnly
    self.mergeRepeats = mergeRepeats
    self.projectId = projectId
  }
}

public struct SearchPageCursor: Codable, Sendable {
  public let project: GlobalCardPageCursor?
  public let board: GlobalCardPageCursor?
  public let card: GlobalCardPageCursor?
  public init(project: GlobalCardPageCursor?, board: GlobalCardPageCursor?, card: GlobalCardPageCursor?) {
    self.project = project
    self.board = board
    self.card = card
  }
}

public struct SearchRequest: Codable, Sendable {
  public let query: String
  public let filters: SearchFilters
  public let cursor: SearchPageCursor?
  public let limit: Int64
  public let now: String
  public init(query: String, filters: SearchFilters, cursor: SearchPageCursor?, limit: Int64, now: String) {
    self.query = query
    self.filters = filters
    self.cursor = cursor
    self.limit = limit
    self.now = now
  }
}

public struct SearchResult: Codable, Sendable {
  public let locationPath: String?
  public let blockIds: [String]?
  public let blockExcerpts: [String]?
  public let id: String
  public let type: String
  public let title: String
  public let titleAutoGenerated: Bool?
  public let content: String
  public let lifecycle: String
  public let projectId: String?
  public let boardId: String?
  public let cardStatus: String?
  public let cardKind: String?
  public let updatedAt: String?
  public let navigable: Bool
  public init(locationPath: String?, blockIds: [String]?, blockExcerpts: [String]?, id: String, type: String, title: String, titleAutoGenerated: Bool?, content: String, lifecycle: String, projectId: String?, boardId: String?, cardStatus: String?, cardKind: String?, updatedAt: String?, navigable: Bool) {
    self.locationPath = locationPath
    self.blockIds = blockIds
    self.blockExcerpts = blockExcerpts
    self.id = id
    self.type = type
    self.title = title
    self.titleAutoGenerated = titleAutoGenerated
    self.content = content
    self.lifecycle = lifecycle
    self.projectId = projectId
    self.boardId = boardId
    self.cardStatus = cardStatus
    self.cardKind = cardKind
    self.updatedAt = updatedAt
    self.navigable = navigable
  }
}

public struct SearchFacet: Codable, Sendable {
  public let kind: String
  public let id: String
  public let title: String
  public let projectId: String
  public let boardId: String
  public init(kind: String, id: String, title: String, projectId: String, boardId: String) {
    self.kind = kind
    self.id = id
    self.title = title
    self.projectId = projectId
    self.boardId = boardId
  }
}

public struct SearchPage: Codable, Sendable {
  public let facets: [SearchFacet]?
  public let results: [SearchResult]
  public let total: Int64
  public let nextCursor: SearchPageCursor?
  public init(facets: [SearchFacet]?, results: [SearchResult], total: Int64, nextCursor: SearchPageCursor?) {
    self.facets = facets
    self.results = results
    self.total = total
    self.nextCursor = nextCursor
  }
}

public struct HierarchySummary: Codable, Sendable {
  public let directChildCount: Int64
  public let unfinishedDirectChildCount: Int64
  public let descendantCount: Int64
  public let unfinishedDescendantCount: Int64
  public init(directChildCount: Int64, unfinishedDirectChildCount: Int64, descendantCount: Int64, unfinishedDescendantCount: Int64) {
    self.directChildCount = directChildCount
    self.unfinishedDirectChildCount = unfinishedDirectChildCount
    self.descendantCount = descendantCount
    self.unfinishedDescendantCount = unfinishedDescendantCount
  }
}

public struct HierarchyStatistics: Codable, Sendable {
  public let directChildCount: Int64
  public let descendantCount: Int64
  public let completedDescendantCount: Int64
  public let overdueDescendantCount: Int64
  public init(directChildCount: Int64, descendantCount: Int64, completedDescendantCount: Int64, overdueDescendantCount: Int64) {
    self.directChildCount = directChildCount
    self.descendantCount = descendantCount
    self.completedDescendantCount = completedDescendantCount
    self.overdueDescendantCount = overdueDescendantCount
  }
}

public struct KanbanStatistics: Codable, Sendable {
  public let cardCount: Int64
  public let noteCardCount: Int64
  public let cardFocusMinutes: Double
  public let cardPomodoroCount: Double
  public init(cardCount: Int64, noteCardCount: Int64, cardFocusMinutes: Double, cardPomodoroCount: Double) {
    self.cardCount = cardCount
    self.noteCardCount = noteCardCount
    self.cardFocusMinutes = cardFocusMinutes
    self.cardPomodoroCount = cardPomodoroCount
  }
}

public struct WorkspaceSummary: Codable, Sendable {
  public let projectCount: Int64
  public let boardCount: Int64
  public let cardCount: Int64
  public init(projectCount: Int64, boardCount: Int64, cardCount: Int64) {
    self.projectCount = projectCount
    self.boardCount = boardCount
    self.cardCount = cardCount
  }
}

public struct DeletionImpact: Codable, Sendable {
  public let boardCount: Int64
  public let boardNames: [String]
  public let totalCardCount: Int64
  public let uniqueCardCount: Int64
  public let mergeConflictCount: Int64?
  public let mergeApproval: String?
  public init(boardCount: Int64, boardNames: [String], totalCardCount: Int64, uniqueCardCount: Int64, mergeConflictCount: Int64?, mergeApproval: String?) {
    self.boardCount = boardCount
    self.boardNames = boardNames
    self.totalCardCount = totalCardCount
    self.uniqueCardCount = uniqueCardCount
    self.mergeConflictCount = mergeConflictCount
    self.mergeApproval = mergeApproval
  }
}

public struct DataManagementRecord: Codable, Sendable {
  public let id: String
  public let type: String
  public let title: String
  public let titleAutoGenerated: Bool
  public let lifecycle: String
  public let changedAt: String
  public let recordVersion: Int64
  public let projectId: String?
  public let projectName: String
  public let projectNameAutoGenerated: Bool
  public let projectLifecycle: String
  public let boardId: String?
  public let boardName: String
  public let boardNameAutoGenerated: Bool
  public let boardLifecycle: String
  public let parentTitle: String
  public let parentDeleted: Bool
  public init(id: String, type: String, title: String, titleAutoGenerated: Bool, lifecycle: String, changedAt: String, recordVersion: Int64, projectId: String?, projectName: String, projectNameAutoGenerated: Bool, projectLifecycle: String, boardId: String?, boardName: String, boardNameAutoGenerated: Bool, boardLifecycle: String, parentTitle: String, parentDeleted: Bool) {
    self.id = id
    self.type = type
    self.title = title
    self.titleAutoGenerated = titleAutoGenerated
    self.lifecycle = lifecycle
    self.changedAt = changedAt
    self.recordVersion = recordVersion
    self.projectId = projectId
    self.projectName = projectName
    self.projectNameAutoGenerated = projectNameAutoGenerated
    self.projectLifecycle = projectLifecycle
    self.boardId = boardId
    self.boardName = boardName
    self.boardNameAutoGenerated = boardNameAutoGenerated
    self.boardLifecycle = boardLifecycle
    self.parentTitle = parentTitle
    self.parentDeleted = parentDeleted
  }
}

public struct DataManagementPage: Codable, Sendable {
  public let records: [DataManagementRecord]
  public let total: Int64
  public let located: DataManagementRecord?
  public init(records: [DataManagementRecord], total: Int64, located: DataManagementRecord?) {
    self.records = records
    self.total = total
    self.located = located
  }
}

public struct ReferenceTarget: Codable, Sendable {
  public let targetType: String
  public let targetId: String
  public let noteId: String?
  public let title: String
  public let path: String?
  public let preview: String
  public init(targetType: String, targetId: String, noteId: String?, title: String, path: String?, preview: String) {
    self.targetType = targetType
    self.targetId = targetId
    self.noteId = noteId
    self.title = title
    self.path = path
    self.preview = preview
  }
}

public struct CardReference: Codable, Sendable {
  public let targetType: String
  public let targetId: String
  public let noteId: String?
  public let title: String
  public let preview: String
  public let cardId: String
  public let kind: String
  public init(targetType: String, targetId: String, noteId: String?, title: String, preview: String, cardId: String, kind: String) {
    self.targetType = targetType
    self.targetId = targetId
    self.noteId = noteId
    self.title = title
    self.preview = preview
    self.cardId = cardId
    self.kind = kind
  }
}

public struct EntityBacklink: Codable, Sendable {
  public let sourceType: String
  public let sourceId: String
  public let sourceNoteId: String?
  public let targetType: String
  public let targetId: String
  public let kind: String
  public let sourceTitle: String
  public let sourcePreview: String
  public init(sourceType: String, sourceId: String, sourceNoteId: String?, targetType: String, targetId: String, kind: String, sourceTitle: String, sourcePreview: String) {
    self.sourceType = sourceType
    self.sourceId = sourceId
    self.sourceNoteId = sourceNoteId
    self.targetType = targetType
    self.targetId = targetId
    self.kind = kind
    self.sourceTitle = sourceTitle
    self.sourcePreview = sourcePreview
  }
}

public struct ReferenceLocation: Codable, Sendable {
  public let targetType: String
  public let targetId: String
  public let cardId: String
  public let noteId: String?
  public let blockId: String?
  public let title: String
  public let content: String
  public let projectId: String?
  public let boardId: String
  public let cardKind: String
  public let lifecycle: String
  public let navigable: Bool
  public init(targetType: String, targetId: String, cardId: String, noteId: String?, blockId: String?, title: String, content: String, projectId: String?, boardId: String, cardKind: String, lifecycle: String, navigable: Bool) {
    self.targetType = targetType
    self.targetId = targetId
    self.cardId = cardId
    self.noteId = noteId
    self.blockId = blockId
    self.title = title
    self.content = content
    self.projectId = projectId
    self.boardId = boardId
    self.cardKind = cardKind
    self.lifecycle = lifecycle
    self.navigable = navigable
  }
}

public struct CountResult: Codable, Sendable {
  public let count: Int64
  public init(count: Int64) {
    self.count = count
  }
}

public struct CreateCardsCommand: Codable, Sendable {
  public let commandId: String
  public let payload: [BoardCard]
  public init(commandId: String, payload: [BoardCard]) {
    self.commandId = commandId
    self.payload = payload
  }
}

public struct RecurrenceExpansionRequest: Codable, Sendable {
  public let commandId: String
  public let cardId: String
  public let at: String
  public let expectedRecordVersion: Int64
  public let maxChanges: Int64?
  public init(commandId: String, cardId: String, at: String, expectedRecordVersion: Int64, maxChanges: Int64?) {
    self.commandId = commandId
    self.cardId = cardId
    self.at = at
    self.expectedRecordVersion = expectedRecordVersion
    self.maxChanges = maxChanges
  }
}

public struct CardBatchMutationResult: Codable, Sendable {
  public let hasMore: Bool?
  public let cards: [BoardCard]
  public let events: [KernelChangeEvent]
  public init(hasMore: Bool?, cards: [BoardCard], events: [KernelChangeEvent]) {
    self.hasMore = hasMore
    self.cards = cards
    self.events = events
  }
}

public struct CardMutationResult: Codable, Sendable {
  public let sourceNoteRevision: Int64?
  public let status: String
  public let card: BoardCard
  public let event: KernelChangeEvent?
  public init(sourceNoteRevision: Int64?, status: String, card: BoardCard, event: KernelChangeEvent?) {
    self.sourceNoteRevision = sourceNoteRevision
    self.status = status
    self.card = card
    self.event = event
  }
}

public struct CardPosition: Codable, Sendable {
  public let id: String
  public let boardId: String
  public let parentId: String?
  public let sort: Double
  public init(id: String, boardId: String, parentId: String?, sort: Double) {
    self.id = id
    self.boardId = boardId
    self.parentId = parentId
    self.sort = sort
  }
}

public struct CardPositionMutationResult: Codable, Sendable {
  public let status: String
  public let events: [KernelChangeEvent]
  public init(status: String, events: [KernelChangeEvent]) {
    self.status = status
    self.events = events
  }
}

public struct CardLifecycleMutationResult: Codable, Sendable {
  public let status: String
  public let events: [KernelChangeEvent]
  public init(status: String, events: [KernelChangeEvent]) {
    self.status = status
    self.events = events
  }
}

public struct ProjectCardPath: Codable, Sendable {
  public let projectId: String
  public let projectTitle: String
  public let boardId: String
  public let boardTitle: String
  public let cardId: String
  public let titles: [String]
  public init(projectId: String, projectTitle: String, boardId: String, boardTitle: String, cardId: String, titles: [String]) {
    self.projectId = projectId
    self.projectTitle = projectTitle
    self.boardId = boardId
    self.boardTitle = boardTitle
    self.cardId = cardId
    self.titles = titles
  }
}

public struct Tag: Codable, Sendable {
  public let id: String
  public let title: String
  public let titleAutoGenerated: Bool
  public let parentId: String?
  public let sort: Double
  public let createdAt: String
  public let updatedAt: String
  public let deletedAt: String?
  public let recordVersion: Int64
  public let syncRevision: Int64
  public init(id: String, title: String, titleAutoGenerated: Bool, parentId: String?, sort: Double, createdAt: String, updatedAt: String, deletedAt: String?, recordVersion: Int64, syncRevision: Int64) {
    self.id = id
    self.title = title
    self.titleAutoGenerated = titleAutoGenerated
    self.parentId = parentId
    self.sort = sort
    self.createdAt = createdAt
    self.updatedAt = updatedAt
    self.deletedAt = deletedAt
    self.recordVersion = recordVersion
    self.syncRevision = syncRevision
  }
}

public struct TagMutationResult: Codable, Sendable {
  public let tag: Tag
  public let event: KernelChangeEvent?
  public init(tag: Tag, event: KernelChangeEvent?) {
    self.tag = tag
    self.event = event
  }
}

public struct CardPageRequest: Codable, Sendable {
  public let independentChildren: Bool?
  public let kanbanId: String
  public let cursor: CardPageCursor?
  public let limit: Int64
  public let statuses: [String]
  public let cardTypes: [String]
  public let now: String
  public init(independentChildren: Bool?, kanbanId: String, cursor: CardPageCursor?, limit: Int64, statuses: [String], cardTypes: [String], now: String) {
    self.independentChildren = independentChildren
    self.kanbanId = kanbanId
    self.cursor = cursor
    self.limit = limit
    self.statuses = statuses
    self.cardTypes = cardTypes
    self.now = now
  }
}

public struct InboxCardPageRequest: Codable, Sendable {
  public let cursor: CardPageCursor?
  public let limit: Int64
  public let statuses: [String]
  public let cardTypes: [String]
  public let now: String
  public init(cursor: CardPageCursor?, limit: Int64, statuses: [String], cardTypes: [String], now: String) {
    self.cursor = cursor
    self.limit = limit
    self.statuses = statuses
    self.cardTypes = cardTypes
    self.now = now
  }
}

public struct KernelSuccess<Value: Codable & Sendable>: Codable, Sendable { public let ok: Bool; public let data: Value }
public struct KernelFailure: Codable, Sendable { public let ok: Bool; public let error: KernelError }

public enum WorkspacePolicy {
  public static let schemaVersion = 6
  public static let sharedPreferences = ["inbox_settings","important_settings","focus","tag_preferences","focus_settings","schedule_settings","note_task_destination","assignment_destinations","page_filter_settings","tag_view_settings","project_privacy_access"]
}
