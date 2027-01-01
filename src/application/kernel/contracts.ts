import type { BoardCard, BoardCardPageCursor, BoardShell, FocusSession, FocusStatisticsSummary, Project, TaskStatisticsSummary } from '../../shared/types'
import type {
  KernelChangeEvent as GeneratedKernelChangeEvent,
  KernelEntityType as GeneratedKernelEntityType,
  KernelError as GeneratedKernelError,
  KernelErrorCode as GeneratedKernelErrorCode,
  KernelFeature as GeneratedKernelFeature,
  KernelHealth as GeneratedKernelHealth,
  CalendarCardQuery as GeneratedCalendarCardQuery,
  GlobalCardPage as GeneratedGlobalCardPage,
  OverdueCardQuery as GeneratedOverdueCardQuery,
  ScheduleCardQuery as GeneratedScheduleCardQuery,
  ImportantCardQuery as GeneratedImportantCardQuery,
  TagCardQuery as GeneratedTagCardQuery,
  ProjectStatusCardQuery as GeneratedProjectStatusCardQuery,
  SearchRequest as GeneratedSearchRequest,
  SearchPage as GeneratedSearchPage,
  HierarchySummary as GeneratedHierarchySummary,
  HierarchyStatistics as GeneratedHierarchyStatistics,
  KanbanStatistics as GeneratedKanbanStatistics,
  WorkspaceSummary as GeneratedWorkspaceSummary,
  DeletionImpact as GeneratedDeletionImpact,
  DataManagementPage as GeneratedDataManagementPage,
  ReferenceTarget as GeneratedReferenceTarget,
  CardReference as GeneratedCardReference,
  EntityBacklink as GeneratedEntityBacklink,
  ReferenceLocation as GeneratedReferenceLocation,
  NoteDocument as GeneratedNoteDocument,
  NoteDocumentMutationResult as GeneratedNoteDocumentMutationResult
} from './generated/v1'
export { KERNEL_PROTOCOL_VERSION, KERNEL_V1_OPERATIONS } from './generated/v1'

export type KernelFeature = GeneratedKernelFeature
export type KernelErrorCode = GeneratedKernelErrorCode
/** Safe localization data only. Never contains raw SQLite, OS, or stack wording. */
export type KernelError = GeneratedKernelError

export type KernelResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: KernelError }

export type KernelHealth = GeneratedKernelHealth
export type KernelNoteDocument = GeneratedNoteDocument
export type KernelNoteDocumentMutationResult = GeneratedNoteDocumentMutationResult
export type KernelCalendarCardQuery = GeneratedCalendarCardQuery
export type KernelGlobalCardPage = GeneratedGlobalCardPage
export type KernelOverdueCardQuery = GeneratedOverdueCardQuery
export type KernelScheduleCardQuery = GeneratedScheduleCardQuery
export type KernelImportantCardQuery = GeneratedImportantCardQuery
export type KernelTagCardQuery = GeneratedTagCardQuery
export type KernelProjectStatusCardQuery = GeneratedProjectStatusCardQuery
export type KernelSearchRequest = GeneratedSearchRequest
export type KernelSearchPage = GeneratedSearchPage
export type KernelHierarchySummary = GeneratedHierarchySummary
export type KernelHierarchyStatistics = GeneratedHierarchyStatistics
export type KernelKanbanStatistics = GeneratedKanbanStatistics
export type KernelWorkspaceSummary = GeneratedWorkspaceSummary
export type KernelDeletionImpact = GeneratedDeletionImpact
export type KernelDataManagementPage = GeneratedDataManagementPage
export type KernelReferenceTarget = GeneratedReferenceTarget
export type KernelCardReference = GeneratedCardReference
export type KernelEntityBacklink = GeneratedEntityBacklink
export type KernelReferenceLocation = GeneratedReferenceLocation

export interface KernelPage<T, TCursor> {
  items: T[]
  nextCursor: TCursor | null
}

export interface KernelProjectPageRequest {
  cursor: { sort: number; id: string } | null
  limit: number
  includeArchived?: boolean
}

export type KernelProjectPage = KernelPage<Project, { sort: number; id: string }>

export interface KernelKanbanShellsRequest {
  projectId: string
  includeArchived?: boolean
}

export interface KernelKanbanShells {
  projectId: string
  kanbans: BoardShell[]
}

export interface KernelCardPageRequest {
  kanbanId: string
  cursor: BoardCardPageCursor | null
  limit: number
  statuses: Array<'waiting' | 'staged' | 'in_progress' | 'done' | 'abandoned'>
  cardTypes: Array<'task' | 'note' | 'directory' | 'recurrence_rule'>
  now: string
}

export interface KernelCardPage {
  kanbanId: string
  cards: BoardCard[]
  rootCount: number
  nextCursor: BoardCardPageCursor | null
}

export interface KernelTaskStatisticsRequest {
  trend?: import('../../shared/types').TaskTrendRequest
  projectIds: string[]
  now: string
  todayStart: string
  weekStart: string
  monthStart: string
  yearStart: string
}

export type KernelTaskStatisticsSummary = TaskStatisticsSummary

export interface KernelFocusStatisticsRequest {
  distribution?: import('../../shared/types').FocusDistributionRange
  lockedProjectIds?: string[]
  includeJournals?: boolean
  projectIds: string[]
  todayStart: string
  weekStart: string
  monthStart: string
  yearStart: string
}

export type KernelFocusStatisticsSummary = FocusStatisticsSummary

export interface KernelFocusCreditResult {
  applied: boolean
  events: KernelChangeEvent[]
}

export type KernelFocusState = FocusSession

export interface KernelFocusStateResult {
  applied: boolean
  changed: boolean
}

export interface KernelFocusCompletion {
  paused?: boolean
  recordId: string
  cardId: string
  targetType: 'card' | 'board' | 'project' | 'global'
  endsAt: number
  durationMs: number
  completedAt: string
}

export interface KernelCommand<TPayload> {
  commandId: string
  expectedRecordVersion?: number
  payload: TPayload
}

export type KernelEntityType = GeneratedKernelEntityType
export type KernelChangeEvent = GeneratedKernelChangeEvent

export interface KernelWorkspaceCatalog { projects: Project[]; tags: KernelTag[] }

export interface KernelTag {
  id: string
  title: string
  titleAutoGenerated: boolean
  parentId: string | null
  sort: number
  createdAt: string
  updatedAt: string
  deletedAt: string | null
  recordVersion: number
  syncRevision: number
}

export interface KernelTagMutationResult {
  tag: KernelTag
  event: KernelChangeEvent | null
}

export interface KernelProjectMutationResult {
  project: Project
  event: KernelChangeEvent | null
}

export interface KernelKanbanMutationResult {
  kanban: BoardShell
  event: KernelChangeEvent | null
}

export type KernelWorkspaceBatch = import('../../shared/types').WorkspaceMutationBatch & {
  freeEdition?: boolean
  single?: boolean
  outline?: import('../../shared/types').CreateNotesCommand | import('../../shared/types').MoveNoteCommand
  manage?: import('../../shared/types/search').ManagedNoteTarget & { action: 'restore' | 'purge' }
  note?: { id: string; expectedVersion: number } & import('../../shared/types').NoteMetadataCommand
}
export type KernelWorkspaceResult = import('../../shared/types').WorkspaceMutationBatchResult & {
  fields: string[]
  notes: import('../../shared/types').NoteSnapshot[]
  sort: number
  changed: Array<{ id: string; version: number }>
  status: 'applied' | 'conflict' | 'invalid'
}

export interface KernelCardBatchMutationResult {
  hasMore?: boolean
  cards: BoardCard[]
  events: KernelChangeEvent[]
}
export interface KernelDueRecurrenceRule { id: string; recordVersion: number }

export interface KernelCardMutationResult {
  sourceNoteRevision?: number
  status: 'applied'
  card: BoardCard
  event: KernelChangeEvent | null
}

export interface KernelCardPosition {
  id: string
  boardId: string
  parentId: string | null
  sort: number
}

export interface KernelCardPositionMutationResult {
  status: 'applied'
  events: KernelChangeEvent[]
}

export interface KernelCardLifecycleMutationResult {
  status: 'applied'
  events: KernelChangeEvent[]
}
