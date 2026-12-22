import type { Board, BoardCardPageCursor } from './board'
import type { CardTag, ProjectTagViewSettings } from './tag'
import type {
  DisplaySettings,
  FocusSettings,
  InboxSettings,
  ScheduleSettings
} from './display'
import type { BoardCard, BoardFilter, FocusRecord, FocusSession } from './card'
import type { Project } from './project'
import type { ShortcutSettings } from './shortcut'
import type { ThemeSettings } from './theme'
import type { SearchFilterSettings } from './search'

export type BoardParentDisplay =
  | 'all'
  | 'waiting'
  | 'in_progress'
  | 'staged'
  | 'done'
  | 'abandoned'

export interface PageFocusTarget {
  type: 'board' | 'card'
  id: string
}

export interface NotesOutlineFolds {
  collapsedBoardIds: string[]
  collapsedNoteIds: string[]
  expandedNoteIds: string[]
}

export type AppView = 'boards' | 'inbox' | 'now' | 'flagged' | 'overdue' | 'habits' | 'tags' | 'statistics' | 'settings'

export interface VisitHistoryDestination {
  key: string
  label: string
  detail?: string
  visitedAt: number
  view: AppView
  projectId?: string
  projectViewId?: string | null
  noteId?: string
  scheduleTab?: 'calendar' | 'schedule' | 'overdue'
  calendarView?: 'today' | 'week' | 'month'
  calendarDate?: string
  selectedTagId?: string | null
  settingsLocation?: {
    tab: 'data' | 'display' | 'shortcuts' | 'card' | 'system'
    dataTab?: 'archived' | 'deleted'
  }
}

export interface PageFilterSettings {
  sidebarOrder: SidebarItemId[]
  sidebarPinned: SidebarItemId[]
  projectFocusEnabled: boolean
  projectFocusIds: string[]
  focusedProjectFilters: Record<string, string[]>
  pageFocusTargets: Record<string, PageFocusTarget>
  collapsedCardIds: string[]
  /** Card ids suppressed from Now until the stored ISO timestamp. */
  nowSkippedUntil: Record<string, string>
  /** User-curated daily commitment list. The date is local calendar time. */
  nowTodayDate: string | null
  nowTodayCardIds: string[]
  /** User order for movable Today-page kanbans. The fixed Today kanban is excluded. */
  nowBoardOrder: string[]
  /** User-resized maximum heights for Today-page virtual kanbans. */
  nowBoardHeights: Record<string, number>
  nowPrimaryCardId: string | null
  nowPrimaryExpiresAt: string | null
  habitView: 'week' | 'month'
  habitStatisticsRange: import('./habit').HabitStatisticsRange
  settingsLocation: {
    tab: 'data' | 'display' | 'shortcuts' | 'card' | 'system'
    dataTab?: 'archived' | 'deleted'
  }
  scheduleTab: 'calendar' | 'schedule' | 'overdue'
  calendarView: 'today' | 'week' | 'month'
  calendarProjectIds: string[]
  scheduleProjectIds: string[]
  overdueProjectIds: string[]
  statisticsProjectIds: string[]
  habitProjectIds: string[]
  calendarFilter: BoardFilter
  scheduleFilter: BoardFilter
  overdueFilter: BoardFilter
  calendarFlaggedOnly: boolean
  scheduleFlaggedOnly: boolean
  overdueFlaggedOnly: boolean
  importantProjectIds: string[]
  selectedTagId: string | null
  tagProjectIds: string[]
  tagFilter: BoardFilter
  childDisplaySettings: Record<string, BoardFilter>
  mergeRepeats: {
    important: boolean
    overdue: boolean
    tags: boolean
    calendar: boolean
    schedule: boolean
  }
  search: SearchFilterSettings
}

export type SidebarItemId = 'boards' | 'inbox' | 'now' | 'overdue' | 'habits' | 'tags' | 'statistics'

export interface BoardState {
  version: 1
  /** Projects whose kanbans/cards remain in SQLite until an archive-aware surface needs them. */
  deferredProjectIds?: string[]
  /** Active projects that are loaded after first paint or immediately when selected. */
  backgroundProjectIds?: string[]
  /** Kanbans in the startup project that follow the first visible batch. */
  deferredBoardIds?: string[]
  /** Runtime-only cursor for kanbans whose next root-card page remains in SQLite. */
  boardPageCursors?: Record<string, BoardCardPageCursor | null>
  /** Runtime-only ids whose resident cards are a paged window, not a complete kanban. */
  pagedBoardIds?: string[]
  /** Runtime-only authoritative active-card counts from persisted kanban metadata. */
  boardCardCounts?: Record<string, number>
  /** Runtime-only marker used to keep lazy hydration out of the autosave mutation path. */
  deferredHydrationVersion?: number
  /** Runtime-only marker for mutations already persisted through a narrow IPC operation. */
  incrementalPersistenceVersion?: number
  projects: Project[]
  tags: CardTag[]
  boards: Board[]
  focus: FocusSession | null
  focusRecords: FocusRecord[]
  lastProjectId: string | null
  lastView:
    | 'boards'
    | 'inbox'
    | 'now'
    | 'flagged'
    | 'overdue'
    | 'habits'
    | 'tags'
    | 'statistics'
    | 'settings'
  boardDisplaySettings: Record<string, BoardParentDisplay>
  tagViewSettings: Record<string, ProjectTagViewSettings>
  themeSettings: ThemeSettings
  displaySettings: DisplaySettings
  inboxSettings: InboxSettings
  importantSettings: InboxSettings
  pageFilterSettings: PageFilterSettings
  focusSettings: FocusSettings
  scheduleSettings: ScheduleSettings
  shortcuts: ShortcutSettings
  /** Last successful destination used when converting selected note text to tasks. */
  noteTaskDestination?: { projectId: string; boardId: string }
  /** Last explicit assignment destination. System inbox is independent; other
   * entries are keyed by the card's owning project. */
  assignmentDestinations?: {
    systemInbox?: { projectId: string; boardId: string }
    projects: Record<string, string>
  }
  /** Workspace-local navigation history, newest first. */
  visitHistory?: VisitHistoryDestination[]
}

export interface ProjectPrivacyState {
  configured: boolean
  unlocked: boolean
  privateProjectIds: string[]
  securityQuestionIds: ProjectPrivacySecurityQuestionId[]
  needsSecurityQuestions: boolean
}

export type ProjectPrivacySecurityQuestionId = 'first_school' | 'childhood_nickname' | 'first_pet' | 'favorite_teacher' | 'childhood_street' | 'memorable_city'

export interface ProjectPrivacySecurityAnswer {
  questionId: ProjectPrivacySecurityQuestionId
  answer: string
}

export interface WorkspaceSummary {
  id: string
  name: string
  nameAutoGenerated: boolean
  path: string
  createdAt: string
  lastOpenedAt: string
  current: boolean
}

export interface DatabaseInfo {
  path: string
  defaultPath: string
  defaultWorkspaceDirectory: string
  workspaceDirectory: string
  customized: boolean
  workspaceId: string
  workspaceName: string
  workspaces: WorkspaceSummary[]
  lastBackupAt: string | null
}

export interface DatabaseSwitchResult {
  info: DatabaseInfo
  state: BoardState
}

export interface WorkspaceSnapshotInfo {
  id: string
  name: string
  createdAt: string
  databaseSha256: string
  databaseBytes: number
  assetCount: number
}

export interface SystemInfo {
  appVersion: string
  electronVersion: string
  nodeVersion: string
  platform: NodeJS.Platform
  arch: string
}

export interface PurchaseStatus {
  productId: string
  isPro: boolean
  available: boolean
  canMakePayments: boolean
  state: 'free' | 'purchasing' | 'restoring' | 'pro' | 'unavailable' | 'error'
  localizedTitle: string | null
  formattedPrice: string | null
  error: string | null
}

export interface ElectronApi {
  getSystemInfo: () => Promise<SystemInfo>
  onPrepareClose: (callback: (requestId: number) => void) => () => void
  completeCloseFlush: (requestId: number, saved: boolean) => Promise<boolean>
  setDockIcon: (dataUrl: string) => Promise<boolean>
  setDockFocusState: (state: 'none' | 'running' | 'paused', language: 'zh-CN' | 'en') => Promise<boolean>
  setStatusBarFocus: (
    focus: BoardState['focus'],
    language: 'zh-CN' | 'en',
    settings: { dockTimerEnabled: boolean; statusBarTimerEnabled: boolean }
  ) => Promise<boolean>
  onFocusTick: (callback: (timestamp: number) => void) => () => void
  onFocusCompleted: (callback: (focus: NonNullable<BoardState['focus']> & { completedAt: string; recordId: string }) => void) => () => void
  onDockFocusAction: (callback: (action: 'pause' | 'resume') => void) => () => void
  startShortcutCapture: () => Promise<boolean>
  cancelShortcutCapture: () => Promise<boolean>
  setInboxShortcut: (accelerator: string) => Promise<{ success: boolean; error?: string }>
  quickAddInbox: (title: string, content: string) => Promise<import('./card').BoardCard>
  closeQuickInbox: () => Promise<boolean>
  onQuickInboxAdded: (callback: (card: import('./card').BoardCard) => void) => () => void
  onReminderOpenCard: (callback: (cardId: string) => void) => () => void
  onReminderActivityChanged: (callback: () => void) => () => void
  onEntitiesChanged: (callback: (changes: RemoteEntityChange[], localMutation?: boolean) => void) => () => void
  onSyncStateChanged: (callback: (state: import('./sync').SyncRuntimeState) => void) => () => void
  getSyncRuntimeState: () => Promise<import('./sync').SyncRuntimeState>
  loadSyncStatus: () => Promise<import('./sync').SyncStatusSummary>
  getSyncConnection: () => Promise<import('./sync').SyncConnectionInfo>
  configureS3Sync: (settings: import('./sync').S3SyncSettings) => Promise<import('./sync').SyncConnectionInfo>
  configureICloudSync: () => Promise<import('./sync').SyncConnectionInfo>
  listRemoteSyncWorkspaces: () => Promise<import('./sync').RemoteSyncWorkspace[]>
  importRemoteSyncWorkspace: (workspaceId: string) => Promise<string>
  deleteRemoteSyncWorkspace: (workspaceId: string) => Promise<boolean>
  loadWorkspaceSyncSettings: () => Promise<import('./sync').WorkspaceSyncSetting[]>
  setWorkspaceSyncEnabled: (workspaceId: string, enabled: boolean) => Promise<boolean>
  requestSyncNow: () => Promise<boolean>
  disconnectSyncConnection: () => Promise<import('./sync').SyncConnectionInfo>
  loadSyncConflicts: (limit: number) => Promise<import('./sync').SyncConflictPage>
  resolveSyncConflict: (id: string, resolution: 'keep_local' | 'use_remote') => Promise<boolean>
  loadBoards: () => Promise<unknown>
  saveVisitHistory: (history: VisitHistoryDestination[]) => Promise<boolean>
  loadProjectBoardShells: (projectId: string) => Promise<import('./board').BoardShell[]>
  loadBoardCardPage: (boardId: string, cursor?: import('./board').BoardCardPageCursor | null, limit?: number, query?: import('./board').BoardCardPageQuery) => Promise<import('./board').BoardCardPage>
  loadCardChildren: (parentId: string, cursor?: import('./board').BoardCardPageCursor | null, limit?: number, query?: import('./board').BoardCardPageQuery) => Promise<import('./board').BoardCardPage>
  loadNoteTaskGroups: (boardId: string, now: string) => Promise<import('./board').NoteTaskGroup[]>
  loadNoteTaskGroupCards: (noteId: string, boardId: string, cursor?: import('./board').BoardCardPageCursor | null, limit?: number, query?: import('./board').BoardCardPageQuery) => Promise<import('./board').NoteTaskGroupPage>
  searchWorkspace: (query: string, filters: import('./search').SearchFilterSettings, cursor: import('./search').SearchPageCursor | null, limit: number) => Promise<import('./search').SearchPage>
  loadCardContext: (cardId: string) => Promise<import('./board').CardLoadContext | null>
  loadCardExecutionContext: (cardId: string) => Promise<import('./board').CardExecutionContext | null>
  loadCardExecutionContexts: (cardIds: string[]) => Promise<Record<string, import('./board').CardExecutionContext>>
  loadCardEntities: (cardIds: string[]) => Promise<import('./card').BoardCard[]>
  loadCardHierarchySummary: (cardId: string) => Promise<import('./board').CardHierarchySummary>
  loadCardHierarchyStatistics: (cardIds: string[], now: string) => Promise<Record<string, import('./board').CardHierarchyStatistics>>
  loadBoardStatistics: (boardIds: string[]) => Promise<Record<string, import('./board').BoardStatistics>>
  hasActiveProjectNotes: (projectId: string) => Promise<boolean>
  loadWorkspaceSummary: () => Promise<import('./search').ActiveWorkspaceCounts>
  loadDataManagementPage: (lifecycle: 'archived' | 'deleted', limit: number, locate?: { type: 'project' | 'board' | 'card' | 'tag'; id: string } | null) => Promise<import('./search').DataManagementPage>
  loadPermanentDeletionImpact: (type: 'project' | 'board' | 'card' | 'habit' | 'tag', id: string) => Promise<import('./search').PermanentDeletionImpact>
  loadFocusStatistics: (projectIds: string[], todayStart: string, weekStart: string, monthStart: string, yearStart: string) => Promise<import('./search').FocusStatisticsSummary>
  loadGlobalFocusStatistics: () => Promise<import('./search').GlobalFocusStatistics>
  loadTaskStatistics: (projectIds: string[], now: string, todayStart: string, weekStart: string, monthStart: string, yearStart: string) => Promise<import('./search').TaskStatisticsSummary>
  loadHabitStatistics: (projectIds: string[], todayStart: string, weekStart: string, monthStart: string, yearStart: string) => Promise<import('./search').HabitStatisticsSummary>
  loadCardReminderSettings: (cardId: string) => Promise<import('./reminder').CardReminderSpec[]>
  loadReminderActivity: (limit?: number) => Promise<import('./reminder').ReminderActivityPage>
  markReminderActivityRead: () => Promise<number>
  clearReminderActivity: () => Promise<number>
  getReminderSystemStatus: () => Promise<import('./reminder').ReminderSystemStatus>
  requestReminderPermission: () => Promise<import('./reminder').ReminderSystemStatus>
  openReminderSystemSettings: () => Promise<boolean>
  saveCardReminderSettings: (cardId: string, specs: import('./reminder').CardReminderSpec[]) => Promise<import('./reminder').CardReminderSpec[]>
  loadHabitPage: (start: string, end: string, projectIds?: string[], statisticsRange?: import('./habit').HabitStatisticsRange, statisticsEnd?: string) => Promise<import('./habit').HabitPage>
  createHabit: (input: import('./habit').HabitInput) => Promise<import('./habit').Habit>
  updateHabit: (id: string, input: import('./habit').HabitInput) => Promise<import('./habit').Habit>
  archiveHabit: (id: string) => Promise<boolean>
  deleteHabit: (id: string) => Promise<boolean>
  setHabitCheckin: (habitId: string, date: string, value: number, note?: string) => Promise<import('./habit').HabitCheckin>
  loadOverdueCards: (query: import('./search').OverdueCardQuery, cursor?: import('./search').GlobalCardPageCursor | null, limit?: number) => Promise<import('./search').GlobalCardPage>
  loadImportantCards: (query: import('./search').ImportantCardQuery, cursor?: import('./search').GlobalCardPageCursor | null, limit?: number) => Promise<import('./search').GlobalCardPage>
  loadNowCards: (query: import('./search').NowCardQuery, limit?: number) => Promise<import('./search').NowCardPage>
  loadScheduleCards: (query: import('./search').ScheduleCardQuery, cursor?: import('./search').GlobalCardPageCursor | null, limit?: number) => Promise<import('./search').GlobalCardPage>
  loadTagCards: (query: import('./search').TagCardQuery, cursor?: import('./search').GlobalCardPageCursor | null, limit?: number) => Promise<import('./search').GlobalCardPage>
  loadTagCardCount: (query: import('./search').TagCardQuery) => Promise<number>
  loadProjectStatusCards: (query: import('./search').ProjectStatusCardQuery, cursor?: import('./search').GlobalCardPageCursor | null, limit?: number) => Promise<import('./search').GlobalCardPage>
  loadCalendarCards: (query: import('./search').CalendarCardQuery, cursor?: import('./search').GlobalCardPageCursor | null, limit?: number) => Promise<import('./search').GlobalCardPage>
  restoreEntity: (type: 'project' | 'board' | 'card' | 'habit' | 'tag', id: string) => Promise<boolean>
  createBoard: (board: import('./board').BoardMetadata) => Promise<boolean>
  patchBoard: (boardId: string, patch: import('./board').BoardMutationPatch) => Promise<boolean>
  patchDisplaySettings: (patch: Partial<BoardState['displaySettings']>) => Promise<boolean>
  patchInboxSettings: (patch: Partial<BoardState['inboxSettings']>) => Promise<boolean>
  patchImportantSettings: (patch: Partial<BoardState['importantSettings']>) => Promise<boolean>
  patchAppSetting: (key: 'board_display_settings' | 'theme_settings' | 'shortcuts' | 'focus_settings' | 'schedule_settings' | 'note_task_destination' | 'assignment_destinations', patch: Record<string, unknown>) => Promise<boolean>
  getProjectPrivacyState: () => Promise<ProjectPrivacyState>
  setupProjectPrivacy: (password: string, answers: ProjectPrivacySecurityAnswer[]) => Promise<ProjectPrivacyState>
  unlockProjectPrivacy: (password: string) => Promise<ProjectPrivacyState>
  lockProjectPrivacy: () => Promise<ProjectPrivacyState>
  recoverProjectPrivacy: (answers: ProjectPrivacySecurityAnswer[], newPassword: string) => Promise<ProjectPrivacyState>
  setProjectPrivacySecurityQuestions: (password: string, answers: ProjectPrivacySecurityAnswer[]) => Promise<ProjectPrivacyState>
  changeProjectPrivacyPassword: (currentPassword: string, newPassword: string) => Promise<ProjectPrivacyState>
  setProjectPrivate: (projectId: string, isPrivate: boolean) => Promise<ProjectPrivacyState>
  createProject: (project: import('./project').Project) => Promise<boolean>
  patchProject: (projectId: string, patch: import('./project').ProjectMutationPatch) => Promise<boolean>
  createTag: (tag: import('./tag').CardTag) => Promise<boolean>
  patchTag: (tagId: string, patch: import('./tag').TagMutationPatch) => Promise<boolean>
  permanentlyDelete: (type: 'project' | 'board' | 'card' | 'habit' | 'tag', id: string) => Promise<boolean>
  saveNavigation: (lastProjectId: string | null, lastView: BoardState['lastView']) => Promise<boolean>
  patchViewSettings: (settings: Partial<BoardState['tagViewSettings']>) => Promise<boolean>
  patchPageFocusTarget: (pageKey: string, target: PageFocusTarget | null) => Promise<boolean>
  savePageNavigation: (navigation: { selectedTagId?: string | null }) => Promise<boolean>
  patchPageFilterSettings: (patch: Partial<BoardState['pageFilterSettings']>) => Promise<boolean>
  saveCardContent: (cardId: string, content: string) => Promise<BoardCard>
  flushCardContent: (cardId: string, content: string) => boolean
  saveProjectLifecycle: (projectId: string, archivedAt: string | null, deletedAt: string | null) => Promise<boolean>
  saveNoteImage: (bytes: Uint8Array, mimeType: string) => Promise<string>
  loadNotesOutlineFolds: (projectId: string) => Promise<NotesOutlineFolds>
  saveNotesOutlineFolds: (projectId: string, folds: NotesOutlineFolds) => Promise<boolean>
  loadNoteBlockFolds: (noteId: string) => Promise<string[]>
  saveNoteBlockFolds: (noteId: string, blockIds: string[]) => Promise<boolean>
  loadRecentNoteReferences: () => Promise<import('./noteBlock').NoteReferenceTarget[]>
  saveRecentNoteReferences: (targets: import('./noteBlock').NoteReferenceTarget[]) => Promise<boolean>
  loadNoteDocument: (noteId: string) => Promise<import('./noteBlock').StoredNoteDocument>
  loadNoteVersions: (noteId: string, cursor?: { createdAt: string; id: string } | null, limit?: number) => Promise<import('./noteBlock').NoteVersionPage>
  createNoteVersion: (noteId: string, name?: string | null) => Promise<import('./noteBlock').NoteVersion>
  restoreNoteVersion: (noteId: string, versionId: string) => Promise<import('./noteBlock').StoredNoteDocument>
  setNoteVersionPinned: (noteId: string, versionId: string, pinned: boolean) => Promise<boolean>
  deleteNoteVersion: (noteId: string, versionId: string) => Promise<boolean>
  searchNoteReferenceTargets: (query: string, limit?: number) => Promise<import('./noteBlock').NoteReferenceTarget[]>
  loadEntityBacklinks: (targetType: 'note' | 'note_block' | 'card', targetId: string) => Promise<import('./noteBlock').EntityBacklink[]>
  loadCardReferences: (cardId: string) => Promise<import('./noteBlock').CardReference[]>
  resolveReferenceTarget: (targetType: 'note' | 'note_block' | 'card', targetId: string) => Promise<import('./noteBlock').ReferenceTargetLocation | null>
  addCardReference: (cardId: string, targetType: 'note' | 'note_block' | 'card', targetId: string,
    kind?: import('./noteBlock').CardReference['kind']) => Promise<boolean>
  removeCardReference: (cardId: string, targetType: 'note' | 'note_block' | 'card', targetId: string,
    kind?: import('./noteBlock').CardReference['kind']) => Promise<boolean>
  saveNoteBlockDocument: (noteId: string, input: import('./noteBlock').SaveNoteBlockDocumentInput) => Promise<import('./noteBlock').StoredNoteDocument>
  flushNoteBlockDocument: (noteId: string, input: import('./noteBlock').SaveNoteBlockDocumentInput) => boolean
  createCards: (cards: import('./card').BoardCard[]) => Promise<boolean>
  applyCardMutationBatch: (batch: import('./card').CardMutationBatch) => Promise<import('./card').CardMutationBatchResult>
  applyWorkspaceMutationBatch: (batch: import('./card').WorkspaceMutationBatch) => Promise<import('./card').WorkspaceMutationBatchResult>
  patchCard: (cardId: string, patch: import('./card').CardMutationPatch, expectedVersion?: number) => Promise<import('./card').CardMutationResult>
  loadDueRecurrenceContexts: (at: string) => Promise<import('./board').CardLoadContext[]>
  getRecurrenceSchedulerMode: () => Promise<'main' | 'renderer'>
  listDueRecurrenceRules: (at: string) => Promise<Array<{ id: string; recordVersion: number }> | null>
  expandRecurrenceRule: (cardId: string, at: string) => Promise<import('./card').BoardCard[] | null>
  deleteCards: (cardIds: string[]) => Promise<boolean>
  recordFocusCredit: (record: import('./card').FocusRecord) => Promise<boolean>
  searchFocusAllocationTargets: (query: string, projectIds: string[], limit?: number, boardId?: string | null, offset?: number) => Promise<import('./card').FocusAllocationTarget[]>
  assignGlobalFocusRecord: (recordId: string, targetType: 'project' | 'board' | 'card', targetId: string) => Promise<import('./card').FocusRecord>
  saveCardPositions: (positions: Array<{ id: string; boardId: string; parentId: string | null; sort: number }>) => Promise<boolean>
  getDatabaseInfo: () => Promise<DatabaseInfo>
  chooseWorkspaceLocation: () => Promise<string | null>
  createWorkspace: (name: string, parentDirectory?: string) => Promise<DatabaseSwitchResult | null>
  switchWorkspace: (id: string) => Promise<DatabaseSwitchResult>
  renameWorkspace: (id: string, name: string) => Promise<DatabaseInfo>
  deleteWorkspace: (id: string) => Promise<DatabaseSwitchResult>
  importWorkspace: () => Promise<DatabaseSwitchResult | null>
  exportWorkspaceBackup: () => Promise<boolean>
  listWorkspaceSnapshots: () => Promise<WorkspaceSnapshotInfo[]>
  createWorkspaceSnapshot: (name?: string) => Promise<WorkspaceSnapshotInfo>
  restoreWorkspaceSnapshot: (id: string) => Promise<DatabaseSwitchResult>
  revealDatabase: () => Promise<boolean>
  getPurchaseStatus: () => Promise<PurchaseStatus>
  purchasePro: () => Promise<PurchaseStatus>
  restorePurchases: () => Promise<PurchaseStatus>
  onPurchaseStatusChanged: (callback: (status: PurchaseStatus) => void) => () => void
}

export interface RemoteEntityChange {
  entityType: 'project' | 'board' | 'card' | 'card_relation' | 'note_document' | 'note_block' | 'tag' | 'app_state' | 'focus_record'
    | 'habit' | 'habit_checkin' | 'reminder_settings'
  entityId: string
  operation: 'upsert' | 'patch' | 'delete'
  boardId?: string | null
  projectId?: string | null
  noteId?: string | null
  /** Narrow fields changed; `*` means membership/shape may have changed. */
  fields?: string[]
}

declare global {
  interface Window {
    api: ElectronApi
  }
}
