// Generated from contracts/kernel/v1/schema.json. Do not edit.
export const KERNEL_PROTOCOL_VERSION = 1 as const

export const KERNEL_V1_OPERATIONS = [
  {
    "id": "health",
    "method": "GET",
    "path": "/v1/health",
    "mobile": "health"
  },
  {
    "id": "listProjects",
    "method": "GET",
    "path": "/v1/projects",
    "mobile": "projects.list"
  },
  {
    "id": "createProject",
    "method": "POST",
    "path": "/v1/projects",
    "mobile": "projects.create"
  },
  {
    "id": "patchProject",
    "method": "PATCH",
    "path": "/v1/projects/{projectId}",
    "mobile": "projects.patch"
  },
  {
    "id": "deleteProject",
    "method": "DELETE",
    "path": "/v1/projects/{projectId}",
    "mobile": "projects.delete"
  },
  {
    "id": "listKanbans",
    "method": "GET",
    "path": "/v1/projects/{projectId}/kanbans",
    "mobile": "kanbans.list"
  },
  {
    "id": "createKanban",
    "method": "POST",
    "path": "/v1/kanbans",
    "mobile": "kanbans.create"
  },
  {
    "id": "patchKanban",
    "method": "PATCH",
    "path": "/v1/kanbans/{kanbanId}",
    "mobile": "kanbans.patch"
  },
  {
    "id": "deleteKanban",
    "method": "DELETE",
    "path": "/v1/kanbans/{kanbanId}",
    "mobile": "kanbans.delete"
  },
  {
    "id": "listRootCards",
    "method": "POST",
    "path": "/v1/kanbans/{kanbanId}/root-cards/query",
    "mobile": "cards.root.list"
  },
  {
    "id": "listCalendarCards",
    "method": "POST",
    "path": "/v1/calendar/cards/query",
    "mobile": "calendar.cards.list"
  },
  {
    "id": "listScheduleCards",
    "method": "POST",
    "path": "/v1/schedule/cards/query",
    "mobile": "schedule.cards.list"
  },
  {
    "id": "listOverdueCards",
    "method": "POST",
    "path": "/v1/overdue/cards/query",
    "mobile": "overdue.cards.list"
  },
  {
    "id": "listImportantCards",
    "method": "POST",
    "path": "/v1/important/cards/query",
    "mobile": "important.cards.list"
  },
  {
    "id": "listNowCards",
    "method": "POST",
    "path": "/v1/now/cards/query",
    "mobile": "now.cards.list"
  },
  {
    "id": "listTagCards",
    "method": "POST",
    "path": "/v1/tags/cards/query",
    "mobile": "tags.cards.list"
  },
  {
    "id": "countTagCards",
    "method": "POST",
    "path": "/v1/tags/cards/count",
    "mobile": "tags.cards.count"
  },
  {
    "id": "listTags",
    "method": "GET",
    "path": "/v1/tags",
    "mobile": "tags.list"
  },
  {
    "id": "listProjectStatusCards",
    "method": "POST",
    "path": "/v1/projects/status-cards/query",
    "mobile": "project-status.cards.list"
  },
  {
    "id": "searchWorkspace",
    "method": "POST",
    "path": "/v1/search/query",
    "mobile": "search.query"
  },
  {
    "id": "listChildCards",
    "method": "POST",
    "path": "/v1/cards/{cardId}/children/query",
    "mobile": "cards.children.list"
  },
  {
    "id": "cardHierarchySummary",
    "method": "GET",
    "path": "/v1/cards/{cardId}/hierarchy-summary",
    "mobile": "cards.hierarchy.summary"
  },
  {
    "id": "cardHierarchyStatistics",
    "method": "POST",
    "path": "/v1/cards/hierarchy-statistics/query",
    "mobile": "cards.hierarchy.statistics"
  },
  {
    "id": "kanbanStatistics",
    "method": "POST",
    "path": "/v1/kanbans/statistics/query",
    "mobile": "kanbans.statistics"
  },
  {
    "id": "hasActiveProjectNotes",
    "method": "GET",
    "path": "/v1/projects/{projectId}/has-active-notes",
    "mobile": "projects.has-active-notes"
  },
  {
    "id": "delayReminder",
    "method": "POST",
    "path": "/v1/reminders/delay",
    "mobile": "reminders.delay"
  },
  {
    "id": "noteTaskGroups",
    "method": "POST",
    "path": "/v1/notes/task-groups",
    "mobile": "notes.task-groups"
  },
  {
    "id": "workspaceCatalog",
    "method": "GET",
    "path": "/v1/workspace/catalog",
    "mobile": "workspace.catalog"
  },
  {
    "id": "workspaceSummary",
    "method": "GET",
    "path": "/v1/workspace/summary",
    "mobile": "workspace.summary"
  },
  {
    "id": "deletionImpact",
    "method": "POST",
    "path": "/v1/data-management/deletion-impact/query",
    "mobile": "data-management.deletion-impact"
  },
  {
    "id": "dataManagementPage",
    "method": "POST",
    "path": "/v1/data-management/query",
    "mobile": "data-management.list"
  },
  {
    "id": "cardEntities",
    "method": "POST",
    "path": "/v1/cards/entities/query",
    "mobile": "cards.entities.list"
  },
  {
    "id": "projectCardPath",
    "method": "GET",
    "path": "/v1/cards/{cardId}/project-path",
    "mobile": "cards.project-path"
  },
  {
    "id": "cardContext",
    "method": "GET",
    "path": "/v1/cards/{cardId}/context",
    "mobile": "cards.context.get"
  },
  {
    "id": "cardExecutionContext",
    "method": "GET",
    "path": "/v1/cards/{cardId}/execution-context",
    "mobile": "cards.execution-context.get"
  },
  {
    "id": "cardExecutionContexts",
    "method": "POST",
    "path": "/v1/cards/execution-contexts/query",
    "mobile": "cards.execution-contexts.list"
  },
  {
    "id": "syncConflicts",
    "method": "GET",
    "path": "/v1/sync/conflicts",
    "mobile": "sync.conflicts.list"
  },
  {
    "id": "syncStatus",
    "method": "GET",
    "path": "/v1/sync/status",
    "mobile": "sync.status"
  },
  {
    "id": "resolveSyncConflict",
    "method": "POST",
    "path": "/v1/sync/conflicts/{conflictId}/resolve",
    "mobile": "sync.conflicts.resolve"
  },
  {
    "id": "searchReferenceTargets",
    "method": "POST",
    "path": "/v1/references/targets/query",
    "mobile": "references.targets.search"
  },
  {
    "id": "listBacklinks",
    "method": "POST",
    "path": "/v1/references/backlinks/query",
    "mobile": "references.backlinks.list"
  },
  {
    "id": "listCardReferences",
    "method": "GET",
    "path": "/v1/cards/{cardId}/references",
    "mobile": "references.card.list"
  },
  {
    "id": "resolveReference",
    "method": "POST",
    "path": "/v1/references/resolve",
    "mobile": "references.resolve"
  },
  {
    "id": "setCardReference",
    "method": "POST",
    "path": "/v1/cards/{cardId}/references",
    "mobile": "references.card.set"
  },
  {
    "id": "privacyAccess",
    "method": "POST",
    "path": "/v1/privacy/access",
    "mobile": "privacy.access"
  },
  {
    "id": "loadAppState",
    "method": "GET",
    "path": "/v1/app-state/{key}",
    "mobile": "app-state.get"
  },
  {
    "id": "patchAppState",
    "method": "PATCH",
    "path": "/v1/app-state/{key}",
    "mobile": "app-state.patch"
  },
  {
    "id": "createCards",
    "method": "POST",
    "path": "/v1/cards/batch",
    "mobile": "cards.create"
  },
  {
    "id": "noteSnapshots",
    "method": "POST",
    "path": "/v1/notes/metadata",
    "mobile": "notes.metadata"
  },
  {
    "id": "mutateWorkspace",
    "method": "POST",
    "path": "/v1/workspace/mutations",
    "mobile": "workspace.mutate"
  },
  {
    "id": "mutateCards",
    "method": "POST",
    "path": "/v1/cards/mutations",
    "mobile": "cards.mutate"
  },
  {
    "id": "patchCard",
    "method": "PATCH",
    "path": "/v1/cards/{cardId}",
    "mobile": "cards.patch"
  },
  {
    "id": "deleteCard",
    "method": "DELETE",
    "path": "/v1/cards/{cardId}",
    "mobile": "cards.delete"
  },
  {
    "id": "restoreCard",
    "method": "POST",
    "path": "/v1/cards/{cardId}/restore",
    "mobile": "cards.restore"
  },
  {
    "id": "reorderCards",
    "method": "POST",
    "path": "/v1/cards/reorder",
    "mobile": "cards.reorder"
  },
  {
    "id": "expandRecurrence",
    "method": "POST",
    "path": "/v1/cards/{cardId}/expand-recurrence",
    "mobile": "cards.expand-recurrence"
  },
  {
    "id": "listDueRecurrence",
    "method": "GET",
    "path": "/v1/recurrence/due",
    "mobile": "recurrence.due"
  },
  {
    "id": "createTag",
    "method": "POST",
    "path": "/v1/tags",
    "mobile": "tags.create"
  },
  {
    "id": "patchTag",
    "method": "PATCH",
    "path": "/v1/tags/{tagId}",
    "mobile": "tags.patch"
  },
  {
    "id": "deleteTag",
    "method": "DELETE",
    "path": "/v1/tags/{tagId}",
    "mobile": "tags.delete"
  },
  {
    "id": "taskStatistics",
    "method": "POST",
    "path": "/v1/statistics/tasks/query",
    "mobile": "statistics.tasks"
  },
  {
    "id": "focusStatistics",
    "method": "POST",
    "path": "/v1/statistics/focus/query",
    "mobile": "statistics.focus"
  },
  {
    "id": "assignFocus",
    "method": "POST",
    "path": "/v1/focus-records/assign",
    "mobile": "focus.assign"
  },
  {
    "id": "planTagMove",
    "method": "POST",
    "path": "/v1/tags/move/plan",
    "mobile": "tags.move.plan"
  },
  {
    "id": "planReminders",
    "method": "POST",
    "path": "/v1/reminders/plan",
    "mobile": "reminders.plan"
  },
  {
    "id": "recordFocus",
    "method": "POST",
    "path": "/v1/focus-records",
    "mobile": "focus.record"
  },
  {
    "id": "saveFocusState",
    "method": "POST",
    "path": "/v1/focus-state",
    "mobile": "focus.state.save"
  },
  {
    "id": "completeFocus",
    "method": "POST",
    "path": "/v1/focus-sessions/complete",
    "mobile": "focus.complete"
  },
  {
    "id": "listEvents",
    "method": "GET",
    "path": "/v1/events",
    "mobile": "events.list"
  },
  {
    "id": "eventCursor",
    "method": "GET",
    "path": "/v1/events/cursor",
    "mobile": "events.cursor"
  },
  {
    "id": "syncIdentity",
    "method": "GET",
    "path": "/v1/sync/identity",
    "mobile": "sync.identity"
  },
  {
    "id": "seedSyncBaseline",
    "method": "POST",
    "path": "/v1/sync/baseline",
    "mobile": "sync.baseline"
  },
  {
    "id": "validateSyncImage",
    "method": "POST",
    "path": "/v1/sync/image",
    "mobile": "sync.image.validate"
  },
  {
    "id": "syncCheckpointPage",
    "method": "POST",
    "path": "/v1/sync/checkpoint",
    "mobile": "sync.checkpoint"
  },
  {
    "id": "noteHistory",
    "method": "POST",
    "path": "/v1/notes/history",
    "mobile": "notes.history"
  },
  {
    "id": "exchangeSyncV2",
    "method": "POST",
    "path": "/v1/sync/v2/exchange",
    "mobile": "sync.v2.exchange"
  },
  {
    "id": "claimSyncOperations",
    "method": "POST",
    "path": "/v1/sync/claim",
    "mobile": "sync.claim"
  },
  {
    "id": "syncOutbox",
    "method": "GET",
    "path": "/v1/sync/outbox",
    "mobile": "sync.outbox"
  },
  {
    "id": "ackSyncOutbox",
    "method": "POST",
    "path": "/v1/sync/outbox/{operationId}/ack",
    "mobile": "sync.ack"
  },
  {
    "id": "deferSyncOutbox",
    "method": "POST",
    "path": "/v1/sync/outbox/{operationId}/defer",
    "mobile": "sync.defer"
  },
  {
    "id": "syncCursor",
    "method": "GET",
    "path": "/v1/sync/cursor",
    "mobile": "sync.cursor"
  },
  {
    "id": "stageSyncInbox",
    "method": "POST",
    "path": "/v1/sync/inbox/stage",
    "mobile": "sync.stage"
  },
  {
    "id": "applyCoreSyncInbox",
    "method": "POST",
    "path": "/v1/sync/inbox/apply-core",
    "mobile": "sync.apply-core"
  },
  {
    "id": "syncRuntimeStatus",
    "method": "POST",
    "path": "/v1/sync/runtime-status",
    "mobile": "sync.runtime-status"
  },
  {
    "id": "listHabits",
    "method": "GET",
    "path": "/v1/habits",
    "mobile": "habits.list"
  },
  {
    "id": "habitStatistics",
    "method": "POST",
    "path": "/v1/statistics/habits/query",
    "mobile": "statistics.habits"
  },
  {
    "id": "getCardReminders",
    "method": "GET",
    "path": "/v1/cards/{cardId}/reminders",
    "mobile": "reminders.card.get"
  },
  {
    "id": "saveCardReminders",
    "method": "PUT",
    "path": "/v1/cards/{cardId}/reminders",
    "mobile": "reminders.card.save"
  },
  {
    "id": "createHabit",
    "method": "POST",
    "path": "/v1/habits",
    "mobile": "habits.create"
  },
  {
    "id": "updateHabit",
    "method": "PUT",
    "path": "/v1/habits/{habitId}",
    "mobile": "habits.update"
  },
  {
    "id": "setHabitLifecycle",
    "method": "POST",
    "path": "/v1/habits/{habitId}/lifecycle",
    "mobile": "habits.lifecycle"
  },
  {
    "id": "restoreHabit",
    "method": "POST",
    "path": "/v1/habits/{habitId}/restore",
    "mobile": "habits.restore"
  },
  {
    "id": "deleteHabit",
    "method": "DELETE",
    "path": "/v1/habits/{habitId}",
    "mobile": "habits.delete"
  },
  {
    "id": "setHabitCheckin",
    "method": "PUT",
    "path": "/v1/habits/{habitId}/checkins/{date}",
    "mobile": "habits.checkin"
  },
  {
    "id": "getNoteDocument",
    "method": "GET",
    "path": "/v1/notes/{noteId}/document",
    "mobile": "notes.document.get"
  },
  {
    "id": "saveNoteDocument",
    "method": "PUT",
    "path": "/v1/notes/{noteId}/document",
    "mobile": "notes.document.save"
  }
] as const

export type KernelV1OperationId = typeof KERNEL_V1_OPERATIONS[number]["id"]

export type KernelFeature = "workspace.shell_read" | "workspace.read" | "workspace.write" | "tag.write" | "project.write" | "kanban.write" | "card.write" | "habit.write" | "events" | "sync" | "note_blocks"

export type KernelErrorCode = "invalid_request" | "unauthorized" | "unsupported_protocol" | "workspace_not_open" | "workspace_missing" | "workspace_unavailable" | "not_found" | "conflict" | "validation_failed" | "internal_error"

export type KernelEntityType = "project" | "kanban" | "card" | "note_document" | "tag" | "habit" | "habit_checkin" | "focus_record" | "app_state"

export interface NoteDocument { "noteId": string; "format": string; "schemaVersion": number; "document": Record<string, unknown>; "markdownProjection": string; "plainTextProjection": string; "revision": number; "updatedAt": string; "recordVersion": number; "syncRevision": number }

export interface SaveNoteDocumentRequest { "commandId": string; "expectedRevision": number; "document": Record<string, unknown> }

export interface NoteDocumentMutationResult { "updatedBoundTasks"?: BoardCard[]; "deletedBoundTasks"?: BoardCard[]; "document": NoteDocument; "event": KernelChangeEvent | null }

export interface HabitInput { "title": string; "kind": "boolean" | "count" | "duration"; "targetValue": number; "unit": string; "color": string; "weekdays": number[]; "monthDays": number[]; "startDate": string; "endDate"?: string | null; "projectId"?: string | null }

export interface Habit { "id": string; "title": string; "kind": "boolean" | "count" | "duration"; "targetValue": number; "unit": string; "color": string; "weekdays": number[]; "monthDays": number[]; "startDate": string; "endDate": string | null; "projectId": string | null; "archivedAt": string | null; "deletedAt"?: string | null; "createdAt": string; "updatedAt": string; "recordVersion": number; "syncRevision": number }

export interface HabitWithStats { "id": string; "title": string; "kind": "boolean" | "count" | "duration"; "targetValue": number; "unit": string; "color": string; "weekdays": number[]; "monthDays": number[]; "startDate": string; "endDate": string | null; "projectId": string | null; "archivedAt": string | null; "deletedAt"?: string | null; "createdAt": string; "updatedAt": string; "recordVersion": number; "syncRevision": number; "currentStreak": number; "longestStreak": number; "completionRate30": number; "statisticsPlannedDays": number; "statisticsCompletedDays": number; "statisticsCompletionRate": number; "statisticsTotalValue": number; "statisticsAverageValue": number }

export interface HabitCheckin { "habitId": string; "date": string; "value": number; "targetAtCheckin": number | null; "completed": boolean; "note": string; "completedAt": string | null; "updatedAt": string; "recordVersion": number; "syncRevision": number }

export interface HabitPage { "habits": HabitWithStats[]; "checkins": HabitCheckin[] }

export interface HabitMutationResult { "habit": Habit; "event": KernelChangeEvent | null }

export interface HabitCheckinMutationResult { "checkin": HabitCheckin; "event": KernelChangeEvent | null }

export interface SyncIdentity { "workspaceId": string; "replicaId": string; "workspaceName"?: string | null; "v2Generation"?: string | null }

export interface SyncOperation { "operationId": string; "entityType": string; "entityId": string; "operation": string; "payload": Record<string, unknown>; "baseRevision": number; "entityVersion": number; "deviceId": string; "retryCount": number }

export interface RemoteSyncChange { "changeId": string; "revision": number; "entityType": string; "entityId": string; "operation": string; "payload": Record<string, unknown>; "deviceId": string; "changedAt": string; "baseRevision": number; "entityVersion": number }

export interface SyncPullBatch { "changes": RemoteSyncChange[]; "nextCursor": string | null; "hasMore": boolean }

export interface SyncEntityChange { "entityType": string; "entityId": string; "operation": string; "boardId"?: string | null; "projectId"?: string | null; "noteId"?: string | null }

export interface SyncApplyResult { "applied": number; "conflicts": number; "changes": SyncEntityChange[]; "remaining": boolean }

export interface KernelError { "code": KernelErrorCode; "messageKey": string; "parameters"?: Record<string, unknown>; "retryable": boolean }

export interface KernelHealth { "protocolVersion": number; "kernelVersion": string; "schemaVersion": number; "capabilities": KernelFeature[]; "workspaceOpen": boolean }

export interface KernelChangeEvent { "sequence": number; "eventId": string; "commandId": string | null; "entityType": KernelEntityType; "entityId": string; "operation": "created" | "updated" | "deleted"; "projectId": string | null; "kanbanId": string | null; "changedFields": string[]; "occurredAt": string }

export interface ProjectCursor { "sort": number; "id": string }

export interface Project { "id": string; "title": string; "titleAutoGenerated": boolean; "color": string; "sort": number; "focusMinutes": number; "pomodoroCount": number; "createdAt": string; "updatedAt": string; "deletedAt": string | null; "archivedAt": string | null; "recordVersion"?: number; "syncRevision"?: number }

export interface ProjectPage { "items": Project[]; "nextCursor": ProjectCursor | null }

export interface ProjectMutationResult { "project": Project; "event": KernelChangeEvent | null }

export interface CardFilter { "waiting": boolean; "staged": boolean; "in_progress": boolean; "done": boolean; "abandoned": boolean; "deleted": boolean }

export interface KanbanShell { "id": string; "projectId": string; "status": "active" | "archived" | "deleted"; "statusChangedAt": string | null; "title": string; "titleAutoGenerated": boolean; "color": string; "sort": number; "height": number | null; "executionMode": "parallel" | "serial"; "focusMinutes": number; "pomodoroCount": number; "filter": CardFilter; "cardCount": number; "rootCardCount": number; "recordVersion"?: number; "syncRevision"?: number; "createdAt"?: string; "updatedAt"?: string; "deletedAt"?: string | null }

export interface KanbanShells { "projectId": string; "kanbans": KanbanShell[] }

export interface KanbanMutationResult { "kanban": KanbanShell; "event": KernelChangeEvent | null }

export interface CardPageCursor { "sort": number; "id": string }

export type CardStatus = "staged" | "in_progress" | "done" | "abandoned" | "deleted"

export type CardExecutionStatus = "staged" | "in_progress" | "done" | "paused"

export type CardLifecycleStatus = "normal" | "archived" | "deleted"

export type CardType = "task" | "note" | "directory" | "recurrence_rule"

export type RepeatUnit = "minute" | "hour" | "day" | "week" | "month"

export type RepeatDueUnit = "second" | "minute" | "hour" | "day" | "week" | "month"

export interface BoardCard { "id": string; "boardId": string; "parentId": string | null; "title": string; "titleAutoGenerated": boolean; "content": string; "kind": "task" | "note"; "cardType"?: CardType; "contentMode"?: "standard" | "note"; "executionStatus"?: CardExecutionStatus; "lifecycleStatus"?: CardLifecycleStatus; "generatedByRuleId"?: string | null; "sourceNoteId"?: string | null; "sourceNoteBlockId"?: string | null; "sourceNoteMissing"?: boolean; "noteArchivedAt": string | null; "status": CardStatus; "flagged": boolean; "dueAt": string | null; "triggerAt": string | null; "availableAt": string | null; "startedAt": string | null; "repeatEnabled": boolean; "repeatPaused": boolean; "repeatPausedAt": string | null; "repeatInstance": boolean; "instanceOverrides"?: string[]; "isDirectory": boolean; "repeatInterval": number; "repeatUnit": RepeatUnit; "repeatStart": string | null; "repeatPolicy"?: string | null; "repeatWeekdays": number[]; "repeatMonthDays": number[]; "repeatAutoAbandonEnabled": boolean; "repeatAutoAbandonAfter": number; "repeatDueEnabled": boolean; "repeatDueInterval": number; "repeatDueUnit": RepeatDueUnit; "repeatCycleInterval": number | null; "repeatCycleUnit": RepeatUnit | null; "tagIds": string[]; "childMode": "parallel" | "serial"; "sort": number; "focusMinutes": number; "pomodoroCount": number; "statusBeforeDelete": "staged" | "in_progress" | "done" | "abandoned" | null; "statusChangedAt": string | null; "createdAt": string; "updatedAt": string; "recordVersion"?: number; "syncRevision"?: number; "directChildCount"?: number; "referenceCount"?: number; "reminderCount"?: number }

export interface CardPage { "kanbanId": string; "cards": BoardCard[]; "rootCount": number; "nextCursor": CardPageCursor | null }

export interface GlobalCardPageCursor { "time": string; "id": string }

export interface GlobalCardPage { "cards": BoardCard[]; "boards": KanbanShell[]; "total": number; "nextCursor": GlobalCardPageCursor | null; "statusCounts"?: StatusCounts; "tagSetCounts"?: TagSetCount[]; "calendarTriggerRuns"?: Record<string, unknown>; "calendarSlotCounts"?: Record<string, unknown>; "calendarDayCounts"?: Record<string, unknown> }

export interface TagSetCount { "tagIds": string[]; "count": number }

export interface StatusCounts { "waiting": number; "staged": number; "in_progress": number; "done": number; "abandoned": number }

export interface CalendarCardQuery { "projectIds": string[]; "statuses": ("waiting" | "staged" | "in_progress" | "done" | "abandoned")[]; "flaggedOnly": boolean; "now": string; "unscheduled"?: boolean; "backlogSearch"?: string; "excludeRepeats"?: boolean; "slotMode"?: string; "slotLimit"?: number; "detailSlot"?: string; "rangeStart": string; "rangeEnd": string; "cursor": GlobalCardPageCursor | null; "limit": number }

export interface ScheduleCardQuery { "projectIds": string[]; "statuses": ("waiting" | "staged" | "in_progress" | "done" | "abandoned")[]; "flaggedOnly": boolean; "mergeRepeats": boolean; "now": string; "anchorDate"?: string; "cursor": GlobalCardPageCursor | null; "limit": number }

export interface OverdueCardQuery { "projectIds": string[]; "statuses": ("waiting" | "staged" | "in_progress" | "done" | "abandoned")[]; "flaggedOnly": boolean; "mergeRepeats": boolean; "now": string; "dueFrom"?: string; "dueThrough"?: string; "cursor": GlobalCardPageCursor | null; "limit": number }

export interface ImportantCardQuery { "projectIds": string[]; "statuses": ("waiting" | "staged" | "in_progress" | "done" | "abandoned")[]; "mergeRepeats": boolean; "now": string; "cursor": GlobalCardPageCursor | null; "limit": number }

export interface NowAction { "kind": "skip" | "undo" | "reset"; "cardId": string }

export interface NowCardQuery { "projectIds": string[]; "now": string; "focusCardId"?: string | null; "activeFocusCardIds"?: string[]; "todayCardIds": string[]; "skippedCardIds"?: string[]; "smartVisible"?: boolean; "rotate"?: boolean; "batchAction"?: NowAction; "limit": number }

export interface NowCandidate { "cardId": string; "queue": "smart" | "focused_unfinished" | "quadrant_1" | "quadrant_2" | "quadrant_3" | "backlog"; "signals": ("overdue" | "due_24h" | "due_3d" | "stale_important" | "flagged" | "focused" | "recent_focus" | "in_progress" | "unblocks_tasks" | "backlog" | "ready")[]; "unblocksTaskCount": number; "recentlyFocusedAt": string | null }

export interface NowCardPage { "smartIds"?: string[]; "hasBatchSkips"?: boolean; "cards": BoardCard[]; "boards": KanbanShell[]; "candidates": NowCandidate[]; "recentNoteIds": string[]; "total": number; "nextCursor": GlobalCardPageCursor | null }

export interface TagCardQuery { "tagIds": string[]; "projectIds": string[]; "tagGroups"?: string[][]; "includeTagSetCounts"?: boolean; "taggedOnly"?: boolean; "untagged"?: boolean; "excludedTagGroups"?: string[][]; "statuses": ("waiting" | "staged" | "in_progress" | "done" | "abandoned")[]; "matchAll"?: boolean; "now": string; "cursor": GlobalCardPageCursor | null; "limit": number }

export interface ProjectStatusCardQuery { "projectId": string; "now": string; "mergeWaitingRepeats": boolean; "includeTagSetCounts"?: boolean; "statuses"?: ("waiting" | "staged" | "in_progress" | "done" | "abandoned")[]; "cardTypes"?: ("task" | "directory" | "recurrence_rule")[]; "cursor": GlobalCardPageCursor | null; "limit": number }

export interface SearchFilters { "cardScope"?: string; "sortBy"?: string; "dateField"?: string; "dateFrom"?: string; "dateUntil"?: string; "tagIds"?: string[]; "kanbanId"?: string; "folderId"?: string; "noteTag"?: string; "projectIds"?: string[]; "resultTypes": ("project" | "board" | "card")[]; "lifecycles": ("active" | "archived" | "deleted")[]; "cardStatuses": ("waiting" | "in_progress" | "staged" | "done" | "abandoned")[]; "flaggedOnly": boolean; "mergeRepeats": boolean; "projectId": string | null }

export interface SearchPageCursor { "project": GlobalCardPageCursor | null; "board": GlobalCardPageCursor | null; "card": GlobalCardPageCursor | null }

export interface SearchRequest { "query": string; "filters": SearchFilters; "cursor": SearchPageCursor | null; "limit": number; "now": string }

export interface SearchResult { "locationPath"?: string; "blockIds"?: string[]; "blockExcerpts"?: string[]; "id": string; "type": "project" | "board" | "card"; "title": string; "titleAutoGenerated"?: boolean; "content": string; "lifecycle": "active" | "archived" | "deleted"; "projectId": string | null; "boardId": string | null; "cardStatus": "waiting" | "in_progress" | "staged" | "done" | "abandoned" | null; "cardKind": "task" | "note" | null; "updatedAt": string | null; "navigable": boolean }

export interface SearchFacet { "kind": string; "id": string; "title": string; "projectId": string; "boardId": string }

export interface SearchPage { "facets"?: SearchFacet[]; "results": SearchResult[]; "total": number; "nextCursor": SearchPageCursor | null }

export interface HierarchySummary { "directChildCount": number; "unfinishedDirectChildCount": number; "descendantCount": number; "unfinishedDescendantCount": number }

export interface HierarchyStatistics { "directChildCount": number; "descendantCount": number; "completedDescendantCount": number; "overdueDescendantCount": number }

export interface KanbanStatistics { "cardCount": number; "noteCardCount": number; "cardFocusMinutes": number; "cardPomodoroCount": number }

export interface WorkspaceSummary { "projectCount": number; "boardCount": number; "cardCount": number }

export interface DeletionImpact { "boardCount": number; "boardNames": string[]; "totalCardCount": number; "uniqueCardCount": number; "mergeConflictCount"?: number; "mergeApproval"?: string }

export interface DataManagementRecord { "id": string; "type": "project" | "board" | "card" | "habit" | "tag"; "title": string; "titleAutoGenerated": boolean; "lifecycle": "archived" | "deleted"; "changedAt": string; "recordVersion": number; "projectId": string | null; "projectName": string; "projectNameAutoGenerated": boolean; "projectLifecycle": "active" | "archived" | "deleted"; "boardId": string | null; "boardName": string; "boardNameAutoGenerated": boolean; "boardLifecycle": "active" | "archived" | "deleted"; "parentTitle": string; "parentDeleted": boolean }

export interface DataManagementPage { "records": DataManagementRecord[]; "total": number; "located": DataManagementRecord | null }

export interface ReferenceTarget { "targetType": "note" | "note_block" | "card"; "targetId": string; "noteId": string | null; "title": string; "path"?: string; "preview": string }

export interface CardReference { "targetType": "note" | "note_block" | "card"; "targetId": string; "noteId": string | null; "title": string; "preview": string; "cardId": string; "kind": "inline" | "embed" | "task_binding" | "supporting_note" | "outcome_note" | "related" }

export interface EntityBacklink { "sourceType": "note_block" | "card"; "sourceId": string; "sourceNoteId": string | null; "targetType": "note" | "note_block" | "card"; "targetId": string; "kind": "inline" | "embed" | "task_binding" | "supporting_note" | "outcome_note" | "related"; "sourceTitle": string; "sourcePreview": string }

export interface ReferenceLocation { "targetType": "note" | "note_block" | "card"; "targetId": string; "cardId": string; "noteId": string | null; "blockId": string | null; "title": string; "content": string; "projectId": string | null; "boardId": string; "cardKind": "task" | "note"; "lifecycle": "active" | "archived" | "deleted"; "navigable": boolean }

export interface CountResult { "count": number }

export interface CreateCardsCommand { "commandId": string; "payload": BoardCard[] }

export interface RecurrenceExpansionRequest { "commandId": string; "cardId": string; "at": string; "expectedRecordVersion": number; "maxChanges"?: number }

export interface CardBatchMutationResult { "hasMore"?: boolean; "cards": BoardCard[]; "events": KernelChangeEvent[] }

export interface CardMutationResult { "sourceNoteRevision"?: number; "status": string; "card": BoardCard; "event": KernelChangeEvent | null }

export interface CardPosition { "id": string; "boardId": string; "parentId": string | null; "sort": number }

export interface CardPositionMutationResult { "status": string; "events": KernelChangeEvent[] }

export interface CardLifecycleMutationResult { "status": string; "events": KernelChangeEvent[] }

export interface LocationAncestor { "id": string; "title": string; "completed": boolean }

export interface ProjectCardPath { "projectId": string; "projectTitle": string; "boardId": string; "boardTitle": string; "cardId": string; "titles": string[]; "revealAncestors"?: LocationAncestor[] }

export interface Tag { "id": string; "title": string; "titleAutoGenerated": boolean; "parentId": string | null; "sort": number; "createdAt": string; "updatedAt": string; "deletedAt": string | null; "recordVersion": number; "syncRevision": number }

export interface TagMutationResult { "tag": Tag; "event": KernelChangeEvent | null }

export interface CardPageRequest { "independentChildren"?: boolean; "kanbanId": string; "cursor": CardPageCursor | null; "limit": number; "statuses": ("waiting" | "staged" | "in_progress" | "done" | "abandoned")[]; "cardTypes": ("task" | "note" | "directory" | "recurrence_rule")[]; "now": string }

export interface InboxCardPageRequest { "cursor": CardPageCursor | null; "limit": number; "statuses": ("waiting" | "staged" | "in_progress" | "done" | "abandoned")[]; "cardTypes": ("task" | "note" | "directory" | "recurrence_rule")[]; "now": string }


export const localPageFields = ["pageFocusTargets","collapsedCardIds","childDisplaySettings","nowBoardOrder","nowBoardHeights","settingsLocation","selectedTagId","sidebarOrder","sidebarPinned","search","scheduleTab","calendarView","habitView","habitStatisticsRange","projectFocusEnabled","projectFocusIds","focusedProjectFilters","calendarProjectIds","scheduleProjectIds","overdueProjectIds","statisticsProjectIds","habitProjectIds","importantProjectIds","tagProjectIds","calendarFilter","scheduleFilter","overdueFilter","tagFilter","calendarFlaggedOnly","scheduleFlaggedOnly","overdueFlaggedOnly","overdueRange","mergeRepeats"] as const

export const workspaceSchemaVersion = 6
export const sharedPreferenceKeys = ["inbox_settings","important_settings","focus","tag_preferences","focus_settings","schedule_settings","note_task_destination","assignment_destinations","page_filter_settings","tag_view_settings","project_privacy_access"] as const
