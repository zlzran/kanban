import { contextBridge, ipcRenderer } from 'electron'
import type {
  BoardCard,
  BoardState,
  DatabaseInfo,
  DatabaseSwitchResult,
  SystemInfo
} from '../shared/types'

const api = {
  getSystemInfo: (): Promise<SystemInfo> => ipcRenderer.invoke('app:get-system-info'),
  getProjectPrivacyState: (): Promise<import('../shared/types').ProjectPrivacyState> => ipcRenderer.invoke('privacy:get-state'),
  setupProjectPrivacy: (password: string, answers: import('../shared/types').ProjectPrivacySecurityAnswer[]): Promise<import('../shared/types').ProjectPrivacyState> => ipcRenderer.invoke('privacy:setup', password, answers),
  unlockProjectPrivacy: (password: string): Promise<import('../shared/types').ProjectPrivacyState> => ipcRenderer.invoke('privacy:unlock', password),
  lockProjectPrivacy: (): Promise<import('../shared/types').ProjectPrivacyState> => ipcRenderer.invoke('privacy:lock'),
  recoverProjectPrivacy: (answers: import('../shared/types').ProjectPrivacySecurityAnswer[], password: string): Promise<import('../shared/types').ProjectPrivacyState> => ipcRenderer.invoke('privacy:recover', answers, password),
  setProjectPrivacySecurityQuestions: (password: string, answers: import('../shared/types').ProjectPrivacySecurityAnswer[]): Promise<import('../shared/types').ProjectPrivacyState> => ipcRenderer.invoke('privacy:set-security-questions', password, answers),
  changeProjectPrivacyPassword: (currentPassword: string, newPassword: string): Promise<import('../shared/types').ProjectPrivacyState> => ipcRenderer.invoke('privacy:change-password', currentPassword, newPassword),
  setProjectPrivate: (projectId: string, isPrivate: boolean): Promise<import('../shared/types').ProjectPrivacyState> => ipcRenderer.invoke('privacy:set-project', projectId, isPrivate),
  onPrepareClose: (callback: (requestId: number) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, requestId: number): void => callback(requestId)
    ipcRenderer.on('app:prepare-close', listener)
    return () => ipcRenderer.removeListener('app:prepare-close', listener)
  },
  completeCloseFlush: (requestId: number, saved: boolean): Promise<boolean> => ipcRenderer.invoke('app:close-flush-complete', requestId, saved),
  setDockIcon: (dataUrl: string): Promise<boolean> => ipcRenderer.invoke('app:set-dock-icon', dataUrl),
  setDockFocusState: (state: 'none' | 'running' | 'paused', language: 'zh-CN' | 'en'): Promise<boolean> => ipcRenderer.invoke('focus:set-dock-state', state, language),
  setStatusBarFocus: (focus: BoardState['focus'], language: 'zh-CN' | 'en', settings: { dockTimerEnabled: boolean; statusBarTimerEnabled: boolean }): Promise<boolean> => ipcRenderer.invoke('focus:set-status-bar', focus, language, settings),
  onFocusTick: (callback: (timestamp: number) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, timestamp: number): void => callback(timestamp)
    ipcRenderer.on('focus:tick', listener)
    return () => ipcRenderer.removeListener('focus:tick', listener)
  },
  onFocusCompleted: (callback: (focus: NonNullable<BoardState['focus']> & { completedAt: string; recordId: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, focus: NonNullable<BoardState['focus']> & { completedAt: string; recordId: string }): void => callback(focus)
    ipcRenderer.on('focus:completed', listener)
    return () => ipcRenderer.removeListener('focus:completed', listener)
  },
  onDockFocusAction: (callback: (action: 'pause' | 'resume') => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, action: 'pause' | 'resume'): void => callback(action)
    ipcRenderer.on('focus:dock-action', listener)
    return () => ipcRenderer.removeListener('focus:dock-action', listener)
  },
  startShortcutCapture: (): Promise<boolean> => ipcRenderer.invoke('shortcut:capture-start'),
  cancelShortcutCapture: (): Promise<boolean> => ipcRenderer.invoke('shortcut:capture-cancel'),
  setInboxShortcut: (accelerator: string): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('shortcut:set-inbox', accelerator),
  quickAddInbox: (title: string, content: string): Promise<BoardCard> => ipcRenderer.invoke('inbox:quick-add', title, content),
  closeQuickInbox: (): Promise<boolean> => ipcRenderer.invoke('inbox:quick-close'),
  onQuickInboxAdded: (callback: (card: BoardCard) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, card: BoardCard): void => callback(card)
    ipcRenderer.on('inbox:quick-added', listener)
    return () => ipcRenderer.removeListener('inbox:quick-added', listener)
  },
  onReminderOpenCard: (callback: (cardId: string) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, cardId: string): void => callback(cardId)
    ipcRenderer.on('reminder:open-card', listener)
    return () => ipcRenderer.removeListener('reminder:open-card', listener)
  },
  onReminderActivityChanged: (callback: () => void): (() => void) => {
    const listener = (): void => callback()
    ipcRenderer.on('reminder:activity-changed', listener)
    return () => ipcRenderer.removeListener('reminder:activity-changed', listener)
  },
  onEntitiesChanged: (callback: (changes: import('../shared/types/app').RemoteEntityChange[], localMutation?: boolean) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, changes: import('../shared/types/app').RemoteEntityChange[], localMutation?: boolean): void => callback(changes, localMutation)
    ipcRenderer.on('workspace:entities-changed', listener)
    return () => ipcRenderer.removeListener('workspace:entities-changed', listener)
  },
  onSyncStateChanged: (callback: (state: import('../shared/types').SyncRuntimeState) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: import('../shared/types').SyncRuntimeState): void => callback(state)
    ipcRenderer.on('sync:state-changed', listener)
    return () => ipcRenderer.removeListener('sync:state-changed', listener)
  },
  getSyncRuntimeState: (): Promise<import('../shared/types').SyncRuntimeState> => ipcRenderer.invoke('sync:get-runtime-state'),
  loadSyncStatus: (): Promise<import('../shared/types').SyncStatusSummary> => ipcRenderer.invoke('sync:load-status'),
  getSyncConnection: (): Promise<import('../shared/types').SyncConnectionInfo> => ipcRenderer.invoke('sync:get-connection'),
  configureS3Sync: (settings: import('../shared/types').S3SyncSettings): Promise<import('../shared/types').SyncConnectionInfo> =>
    ipcRenderer.invoke('sync:configure-s3', settings),
  configureICloudSync: (): Promise<import('../shared/types').SyncConnectionInfo> => ipcRenderer.invoke('sync:configure-icloud'),
  listRemoteSyncWorkspaces: (): Promise<import('../shared/types').RemoteSyncWorkspace[]> => ipcRenderer.invoke('sync:list-remote-workspaces'),
  importRemoteSyncWorkspace: (workspaceId: string): Promise<string> => ipcRenderer.invoke('sync:import-remote-workspace', workspaceId),
  deleteRemoteSyncWorkspace: (workspaceId: string): Promise<boolean> => ipcRenderer.invoke('sync:delete-remote-workspace', workspaceId),
  loadWorkspaceSyncSettings: (): Promise<import('../shared/types').WorkspaceSyncSetting[]> => ipcRenderer.invoke('sync:load-workspace-settings'),
  setWorkspaceSyncEnabled: (workspaceId: string, enabled: boolean): Promise<boolean> => ipcRenderer.invoke('sync:set-workspace-enabled', workspaceId, enabled),
  requestSyncNow: (): Promise<boolean> => ipcRenderer.invoke('sync:run-now'),
  disconnectSyncConnection: (): Promise<import('../shared/types').SyncConnectionInfo> => ipcRenderer.invoke('sync:disconnect'),
  loadSyncConflicts: (limit: number): Promise<import('../shared/types').SyncConflictPage> => ipcRenderer.invoke('sync:load-conflicts', limit),
  resolveSyncConflict: (id: string, resolution: 'keep_local' | 'use_remote'): Promise<boolean> =>
    ipcRenderer.invoke('sync:resolve-conflict', id, resolution),
  loadBoards: (): Promise<BoardState> => ipcRenderer.invoke('boards:load'),
  saveVisitHistory: (history: import('../shared/types').VisitHistoryDestination[]): Promise<boolean> => ipcRenderer.invoke('boards:save-visit-history', history),
  loadProjectBoardShells: (projectId: string): Promise<import('../shared/types').BoardShell[]> => ipcRenderer.invoke('boards:load-project-board-shells', projectId),
  loadBoardCardPage: (boardId: string, cursor?: import('../shared/types').BoardCardPageCursor | null, limit?: number, query?: import('../shared/types').BoardCardPageQuery): Promise<import('../shared/types').BoardCardPage> =>
    ipcRenderer.invoke('boards:load-card-page', boardId, cursor || null, limit, query),
  loadCardChildren: (parentId: string, cursor?: import('../shared/types').BoardCardPageCursor | null, limit?: number, query?: import('../shared/types').BoardCardPageQuery): Promise<import('../shared/types').BoardCardPage> =>
    ipcRenderer.invoke('cards:load-children', parentId, cursor || null, limit, query),
  loadNoteTaskGroups: (boardId: string, now: string): Promise<import('../shared/types').NoteTaskGroup[]> =>
    ipcRenderer.invoke('notes:load-task-groups', boardId, now),
  loadNoteTaskGroupCards: (noteId: string, boardId: string, cursor?: import('../shared/types').BoardCardPageCursor | null, limit?: number, query?: import('../shared/types').BoardCardPageQuery): Promise<import('../shared/types').NoteTaskGroupPage> =>
    ipcRenderer.invoke('notes:load-task-group-cards', noteId, boardId, cursor || null, limit, query),
  searchWorkspace: (query: string, filters: import('../shared/types').SearchFilterSettings, cursor: import('../shared/types').SearchPageCursor | null, limit: number): Promise<import('../shared/types').SearchPage> =>
    ipcRenderer.invoke('workspace:search', query, filters, cursor, limit),
  loadCardContext: (cardId: string): Promise<import('../shared/types').CardLoadContext | null> => ipcRenderer.invoke('cards:load-context', cardId),
  loadCardExecutionContext: (cardId: string): Promise<import('../shared/types').CardExecutionContext | null> => ipcRenderer.invoke('cards:load-execution-context', cardId),
  loadCardExecutionContexts: (cardIds: string[]): Promise<Record<string, import('../shared/types').CardExecutionContext>> => ipcRenderer.invoke('cards:load-execution-contexts', cardIds),
  loadCardEntities: (cardIds: string[]): Promise<import('../shared/types').BoardCard[]> => ipcRenderer.invoke('cards:load-entities', cardIds),
  loadCardHierarchySummary: (cardId: string): Promise<import('../shared/types').CardHierarchySummary> => ipcRenderer.invoke('cards:load-hierarchy-summary', cardId),
  loadCardHierarchyStatistics: (cardIds: string[], now: string): Promise<Record<string, import('../shared/types').CardHierarchyStatistics>> => ipcRenderer.invoke('cards:load-hierarchy-statistics', cardIds, now),
  loadBoardStatistics: (boardIds: string[]): Promise<Record<string, import('../shared/types').BoardStatistics>> => ipcRenderer.invoke('boards:load-statistics', boardIds),
  hasActiveProjectNotes: (projectId: string): Promise<boolean> => ipcRenderer.invoke('projects:has-active-notes', projectId),
  loadWorkspaceSummary: (): Promise<import('../shared/types').ActiveWorkspaceCounts> => ipcRenderer.invoke('workspace:load-summary'),
  loadDataManagementPage: (lifecycle: 'archived' | 'deleted', limit: number, locate?: { type: 'project' | 'board' | 'card' | 'tag'; id: string } | null): Promise<import('../shared/types').DataManagementPage> =>
    ipcRenderer.invoke('data-management:load-page', lifecycle, limit, locate || null),
  loadPermanentDeletionImpact: (type: 'project' | 'board' | 'card' | 'habit' | 'tag', id: string): Promise<import('../shared/types').PermanentDeletionImpact> =>
    ipcRenderer.invoke('data-management:deletion-impact', type, id),
  loadFocusStatistics: (projectIds: string[], todayStart: string, weekStart: string, monthStart: string, yearStart: string): Promise<import('../shared/types').FocusStatisticsSummary> =>
    ipcRenderer.invoke('statistics:load-focus', projectIds, todayStart, weekStart, monthStart, yearStart),
  loadGlobalFocusStatistics: (): Promise<import('../shared/types').GlobalFocusStatistics> =>
    ipcRenderer.invoke('statistics:load-global-focus'),
  loadTaskStatistics: (projectIds: string[], now: string, todayStart: string, weekStart: string, monthStart: string, yearStart: string): Promise<import('../shared/types').TaskStatisticsSummary> =>
    ipcRenderer.invoke('statistics:load-tasks', projectIds, now, todayStart, weekStart, monthStart, yearStart),
  loadHabitStatistics: (projectIds: string[], todayStart: string, weekStart: string, monthStart: string, yearStart: string): Promise<import('../shared/types').HabitStatisticsSummary> =>
    ipcRenderer.invoke('statistics:load-habits', projectIds, todayStart, weekStart, monthStart, yearStart),
  loadCardReminderSettings: (cardId: string): Promise<import('../shared/types').CardReminderSpec[]> => ipcRenderer.invoke('reminders:load-card', cardId),
  loadReminderActivity: (limit = 50): Promise<import('../shared/types').ReminderActivityPage> => ipcRenderer.invoke('reminders:load-activity', limit),
  markReminderActivityRead: (): Promise<number> => ipcRenderer.invoke('reminders:mark-activity-read'),
  clearReminderActivity: (): Promise<number> => ipcRenderer.invoke('reminders:clear-activity'),
  getReminderSystemStatus: (): Promise<import('../shared/types').ReminderSystemStatus> => ipcRenderer.invoke('reminders:system-status'),
  requestReminderPermission: (): Promise<import('../shared/types').ReminderSystemStatus> => ipcRenderer.invoke('reminders:request-permission'),
  openReminderSystemSettings: (): Promise<boolean> => ipcRenderer.invoke('reminders:open-system-settings'),
  saveCardReminderSettings: (cardId: string, specs: import('../shared/types').CardReminderSpec[]): Promise<import('../shared/types').CardReminderSpec[]> => ipcRenderer.invoke('reminders:save-card', cardId, specs),
  loadHabitPage: (start: string, end: string, projectIds?: string[], statisticsRange?: import('../shared/types').HabitStatisticsRange, statisticsEnd?: string): Promise<import('../shared/types').HabitPage> => ipcRenderer.invoke('habits:load-page', start, end, projectIds, statisticsRange, statisticsEnd),
  createHabit: (input: import('../shared/types').HabitInput): Promise<import('../shared/types').Habit> => ipcRenderer.invoke('habits:create', input),
  updateHabit: (id: string, input: import('../shared/types').HabitInput): Promise<import('../shared/types').Habit> => ipcRenderer.invoke('habits:update', id, input),
  archiveHabit: (id: string): Promise<boolean> => ipcRenderer.invoke('habits:archive', id),
  deleteHabit: (id: string): Promise<boolean> => ipcRenderer.invoke('habits:delete', id),
  setHabitCheckin: (habitId: string, date: string, value: number, note = ''): Promise<import('../shared/types').HabitCheckin> =>
    ipcRenderer.invoke('habits:set-checkin', habitId, date, value, note),
  loadOverdueCards: (query: import('../shared/types').OverdueCardQuery, cursor?: import('../shared/types').GlobalCardPageCursor | null, limit?: number): Promise<import('../shared/types').GlobalCardPage> =>
    ipcRenderer.invoke('global-cards:load-overdue', query, cursor || null, limit),
  loadImportantCards: (query: import('../shared/types').ImportantCardQuery, cursor?: import('../shared/types').GlobalCardPageCursor | null, limit?: number): Promise<import('../shared/types').GlobalCardPage> =>
    ipcRenderer.invoke('global-cards:load-important', query, cursor || null, limit),
  loadNowCards: (query: import('../shared/types').NowCardQuery, limit?: number): Promise<import('../shared/types').NowCardPage> =>
    ipcRenderer.invoke('global-cards:load-now', query, limit),
  loadScheduleCards: (query: import('../shared/types').ScheduleCardQuery, cursor?: import('../shared/types').GlobalCardPageCursor | null, limit?: number): Promise<import('../shared/types').GlobalCardPage> =>
    ipcRenderer.invoke('global-cards:load-schedule', query, cursor || null, limit),
  loadTagCards: (query: import('../shared/types').TagCardQuery, cursor?: import('../shared/types').GlobalCardPageCursor | null, limit?: number): Promise<import('../shared/types').GlobalCardPage> =>
    ipcRenderer.invoke('global-cards:load-tag', query, cursor || null, limit),
  loadTagCardCount: (query: import('../shared/types').TagCardQuery): Promise<number> => ipcRenderer.invoke('global-cards:count-tag', query),
  loadProjectStatusCards: (query: import('../shared/types').ProjectStatusCardQuery, cursor?: import('../shared/types').GlobalCardPageCursor | null, limit?: number): Promise<import('../shared/types').GlobalCardPage> =>
    ipcRenderer.invoke('global-cards:load-project-status', query, cursor || null, limit),
  loadCalendarCards: (query: import('../shared/types').CalendarCardQuery, cursor?: import('../shared/types').GlobalCardPageCursor | null, limit?: number): Promise<import('../shared/types').GlobalCardPage> =>
    ipcRenderer.invoke('global-cards:load-calendar', query, cursor || null, limit),
  restoreEntity: (type: 'project' | 'board' | 'card' | 'habit' | 'tag', id: string): Promise<boolean> => ipcRenderer.invoke('data-management:restore', type, id),
  createBoard: (board: import('../shared/types').BoardMetadata): Promise<boolean> => ipcRenderer.invoke('boards:create', board),
  patchBoard: (boardId: string, patch: import('../shared/types').BoardMutationPatch): Promise<boolean> => ipcRenderer.invoke('boards:patch', boardId, patch),
  patchDisplaySettings: (patch: Partial<BoardState['displaySettings']>): Promise<boolean> => ipcRenderer.invoke('settings:patch-display', patch),
  patchInboxSettings: (patch: Partial<BoardState['inboxSettings']>): Promise<boolean> => ipcRenderer.invoke('settings:patch-inbox', patch),
  patchImportantSettings: (patch: Partial<BoardState['importantSettings']>): Promise<boolean> => ipcRenderer.invoke('settings:patch-important', patch),
  patchAppSetting: (key: 'board_display_settings' | 'theme_settings' | 'shortcuts' | 'focus_settings' | 'schedule_settings' | 'note_task_destination' | 'assignment_destinations', patch: Record<string, unknown>): Promise<boolean> =>
    ipcRenderer.invoke('settings:patch-app-setting', key, patch),
  createProject: (project: import('../shared/types').Project): Promise<boolean> => ipcRenderer.invoke('projects:create', project),
  patchProject: (projectId: string, patch: import('../shared/types').ProjectMutationPatch): Promise<boolean> => ipcRenderer.invoke('projects:patch', projectId, patch),
  createTag: (tag: import('../shared/types').CardTag): Promise<boolean> => ipcRenderer.invoke('tags:create', tag),
  patchTag: (tagId: string, patch: import('../shared/types').TagMutationPatch): Promise<boolean> => ipcRenderer.invoke('tags:patch', tagId, patch),
  permanentlyDelete: (type: 'project' | 'board' | 'card' | 'habit' | 'tag', id: string): Promise<boolean> => ipcRenderer.invoke('workspace:permanently-delete', type, id),
  saveNavigation: (lastProjectId: string | null, lastView: BoardState['lastView']): Promise<boolean> => ipcRenderer.invoke('boards:save-navigation', lastProjectId, lastView),
  patchViewSettings: (settings: Partial<BoardState['tagViewSettings']>): Promise<boolean> => ipcRenderer.invoke('boards:patch-view-settings', settings),
  patchPageFocusTarget: (pageKey: string, target: import('../shared/types').PageFocusTarget | null): Promise<boolean> => ipcRenderer.invoke('boards:patch-page-focus-target', pageKey, target),
  savePageNavigation: (navigation: { selectedTagId?: string | null }): Promise<boolean> => ipcRenderer.invoke('boards:save-page-navigation', navigation),
  patchPageFilterSettings: (patch: Partial<BoardState['pageFilterSettings']>): Promise<boolean> => ipcRenderer.invoke('boards:patch-page-filter-settings', patch),
  saveCardContent: (cardId: string, content: string): Promise<import('../shared/types').BoardCard> => ipcRenderer.invoke('boards:save-card-content', cardId, content),
  flushCardContent: (cardId: string, content: string): boolean => ipcRenderer.sendSync('boards:flush-card-content', cardId, content) === true,
  saveProjectLifecycle: (projectId: string, archivedAt: string | null, deletedAt: string | null): Promise<boolean> =>
    ipcRenderer.invoke('projects:save-lifecycle', projectId, archivedAt, deletedAt),
  saveNoteImage: (bytes: Uint8Array, mimeType: string): Promise<string> => ipcRenderer.invoke('notes:save-image', bytes, mimeType),
  loadNotesOutlineFolds: (projectId: string): Promise<import('../shared/types').NotesOutlineFolds> => ipcRenderer.invoke('notes:load-outline-folds', projectId),
  saveNotesOutlineFolds: (projectId: string, folds: import('../shared/types').NotesOutlineFolds): Promise<boolean> => ipcRenderer.invoke('notes:save-outline-folds', projectId, folds),
  loadNoteBlockFolds: (noteId: string): Promise<string[]> => ipcRenderer.invoke('notes:load-block-folds', noteId),
  saveNoteBlockFolds: (noteId: string, blockIds: string[]): Promise<boolean> => ipcRenderer.invoke('notes:save-block-folds', noteId, blockIds),
  loadRecentNoteReferences: (): Promise<import('../shared/types').NoteReferenceTarget[]> => ipcRenderer.invoke('notes:load-recent-references'),
  saveRecentNoteReferences: (targets: import('../shared/types').NoteReferenceTarget[]): Promise<boolean> => ipcRenderer.invoke('notes:save-recent-references', targets),
  loadNoteDocument: (noteId: string): Promise<import('../shared/types').StoredNoteDocument> => ipcRenderer.invoke('notes:load-block-document', noteId),
  loadNoteVersions: (noteId: string, cursor?: { createdAt: string; id: string } | null, limit?: number): Promise<import('../shared/types').NoteVersionPage> => ipcRenderer.invoke('notes:load-versions', noteId, cursor || null, limit),
  createNoteVersion: (noteId: string, name?: string | null): Promise<import('../shared/types').NoteVersion> => ipcRenderer.invoke('notes:create-version', noteId, name || null),
  restoreNoteVersion: (noteId: string, versionId: string): Promise<import('../shared/types').StoredNoteDocument> => ipcRenderer.invoke('notes:restore-version', noteId, versionId),
  setNoteVersionPinned: (noteId: string, versionId: string, pinned: boolean): Promise<boolean> => ipcRenderer.invoke('notes:set-version-pinned', noteId, versionId, pinned),
  deleteNoteVersion: (noteId: string, versionId: string): Promise<boolean> => ipcRenderer.invoke('notes:delete-version', noteId, versionId),
  searchNoteReferenceTargets: (query: string, limit?: number): Promise<import('../shared/types').NoteReferenceTarget[]> =>
    ipcRenderer.invoke('notes:search-reference-targets', query, limit),
  loadEntityBacklinks: (targetType: 'note' | 'note_block' | 'card', targetId: string): Promise<import('../shared/types').EntityBacklink[]> =>
    ipcRenderer.invoke('notes:load-backlinks', targetType, targetId),
  loadCardReferences: (cardId: string): Promise<import('../shared/types').CardReference[]> => ipcRenderer.invoke('cards:load-references', cardId),
  resolveReferenceTarget: (targetType: 'note' | 'note_block' | 'card', targetId: string): Promise<import('../shared/types').ReferenceTargetLocation | null> =>
    ipcRenderer.invoke('references:resolve-target', targetType, targetId),
  addCardReference: (cardId: string, targetType: 'note' | 'note_block' | 'card', targetId: string,
    kind?: import('../shared/types').CardReference['kind']): Promise<boolean> =>
    ipcRenderer.invoke('cards:add-reference', cardId, targetType, targetId, kind),
  removeCardReference: (cardId: string, targetType: 'note' | 'note_block' | 'card', targetId: string,
    kind?: import('../shared/types').CardReference['kind']): Promise<boolean> =>
    ipcRenderer.invoke('cards:remove-reference', cardId, targetType, targetId, kind),
  saveNoteBlockDocument: (noteId: string, input: import('../shared/types').SaveNoteBlockDocumentInput): Promise<import('../shared/types').StoredNoteDocument> =>
    ipcRenderer.invoke('notes:save-block-document', noteId, input),
  flushNoteBlockDocument: (noteId: string, input: import('../shared/types').SaveNoteBlockDocumentInput): boolean =>
    ipcRenderer.sendSync('notes:flush-block-document', noteId, input) === true,
  createCards: (cards: BoardCard[]): Promise<boolean> => ipcRenderer.invoke('cards:create', cards),
  applyCardMutationBatch: (batch: import('../shared/types').CardMutationBatch): Promise<import('../shared/types').CardMutationBatchResult> =>
    ipcRenderer.invoke('cards:apply-mutation-batch', batch),
  applyWorkspaceMutationBatch: (batch: import('../shared/types').WorkspaceMutationBatch): Promise<import('../shared/types').WorkspaceMutationBatchResult> =>
    ipcRenderer.invoke('workspace:apply-mutation-batch', batch),
  patchCard: (cardId: string, patch: import('../shared/types').CardMutationPatch, expectedVersion?: number): Promise<import('../shared/types').CardMutationResult> =>
    ipcRenderer.invoke('cards:patch', cardId, patch, expectedVersion),
  loadDueRecurrenceContexts: (at: string): Promise<import('../shared/types').CardLoadContext[]> =>
    ipcRenderer.invoke('recurrence:load-due-contexts', at),
  getRecurrenceSchedulerMode: (): Promise<'main' | 'renderer'> => ipcRenderer.invoke('recurrence:scheduler-mode'),
  listDueRecurrenceRules: (at: string): Promise<Array<{ id: string; recordVersion: number }> | null> =>
    ipcRenderer.invoke('recurrence:list-due-rules', at),
  expandRecurrenceRule: (cardId: string, at: string): Promise<import('../shared/types').BoardCard[] | null> =>
    ipcRenderer.invoke('recurrence:expand-rule', cardId, at),
  deleteCards: (cardIds: string[]): Promise<boolean> => ipcRenderer.invoke('boards:delete-cards', cardIds),
  recordFocusCredit: (record: import('../shared/types').FocusRecord): Promise<boolean> =>
    ipcRenderer.invoke('focus:record-credit', record),
  searchFocusAllocationTargets: (query: string, projectIds: string[], limit?: number, boardId?: string | null, offset?: number): Promise<import('../shared/types').FocusAllocationTarget[]> =>
    ipcRenderer.invoke('focus:search-allocation-targets', query, projectIds, limit, boardId, offset),
  assignGlobalFocusRecord: (recordId: string, targetType: 'project' | 'board' | 'card', targetId: string): Promise<import('../shared/types').FocusRecord> =>
    ipcRenderer.invoke('focus:assign-global-record', recordId, targetType, targetId),
  saveCardPositions: (positions: Array<{ id: string; boardId: string; parentId: string | null; sort: number }>): Promise<boolean> => ipcRenderer.invoke('boards:save-card-positions', positions),
  getDatabaseInfo: (): Promise<DatabaseInfo> => ipcRenderer.invoke('database:get-info'),
  chooseWorkspaceLocation: (): Promise<string | null> => ipcRenderer.invoke('workspace:choose-location'),
  createWorkspace: (name: string, parentDirectory?: string): Promise<DatabaseSwitchResult | null> => ipcRenderer.invoke('workspace:create', name, parentDirectory),
  switchWorkspace: (id: string): Promise<DatabaseSwitchResult> => ipcRenderer.invoke('workspace:switch', id),
  renameWorkspace: (id: string, name: string): Promise<DatabaseInfo> => ipcRenderer.invoke('workspace:rename', id, name),
  deleteWorkspace: (id: string): Promise<DatabaseSwitchResult> => ipcRenderer.invoke('workspace:delete', id),
  importWorkspace: (): Promise<DatabaseSwitchResult | null> => ipcRenderer.invoke('workspace:import'),
  exportWorkspaceBackup: (): Promise<boolean> => ipcRenderer.invoke('workspace:export-backup'),
  listWorkspaceSnapshots: (): Promise<import('../shared/types').WorkspaceSnapshotInfo[]> => ipcRenderer.invoke('workspace:list-snapshots'),
  createWorkspaceSnapshot: (name?: string): Promise<import('../shared/types').WorkspaceSnapshotInfo> => ipcRenderer.invoke('workspace:create-snapshot', name),
  restoreWorkspaceSnapshot: (id: string): Promise<DatabaseSwitchResult> => ipcRenderer.invoke('workspace:restore-snapshot', id),
  revealDatabase: (): Promise<boolean> => ipcRenderer.invoke('database:reveal'),
  getPurchaseStatus: (): Promise<import('../shared/types').PurchaseStatus> => ipcRenderer.invoke('purchase:get-status'),
  purchasePro: (): Promise<import('../shared/types').PurchaseStatus> => ipcRenderer.invoke('purchase:buy-pro'),
  restorePurchases: (): Promise<import('../shared/types').PurchaseStatus> => ipcRenderer.invoke('purchase:restore'),
  onPurchaseStatusChanged: (callback: (status: import('../shared/types').PurchaseStatus) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: import('../shared/types').PurchaseStatus): void => callback(status)
    ipcRenderer.on('purchase:status-changed', listener)
    return () => ipcRenderer.removeListener('purchase:status-changed', listener)
  }
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // This branch only supports environments where context isolation was explicitly disabled.
  const target = window as typeof window & {
    api: typeof api
  }
  target.api = api
}
