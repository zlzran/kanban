import { invoke, interactionSamples } from './interactionTiming'
import { contextBridge, ipcRenderer } from 'electron'
import type {
  BoardCard,
  BoardState,
  DatabaseInfo,
  DatabaseSwitchResult,
  SystemInfo
} from '../shared/types'

type ReminderHandler = (cardId: string, action?: 'open' | 'complete' | 'center' | 'unavailable', kind?: 'card' | 'board' | 'project' | 'global' | 'otherWorkspace') => void
let reminderHandler: ReminderHandler | undefined
const pendingReminders: Parameters<ReminderHandler>[] = []
ipcRenderer.on('reminder:open-card', (_event, ...args: Parameters<ReminderHandler>) => {
  if (reminderHandler) reminderHandler(...args)
  else pendingReminders.push(args)
})

const api = {
  interactionSamples,
  acceptLegalTerms: (): Promise<boolean> => invoke('legal:accept'),
  getSystemInfo: (): Promise<SystemInfo> => invoke('app:get-system-info'),
  setRecurrenceEditor: (token: string, id: string | null): Promise<void> => invoke('cards:recurrence-editor', token, id),
  getProjectPrivacyState: (): Promise<import('../shared/types').ProjectPrivacyState> => invoke('privacy:get-state'),
  setupProjectPrivacy: (password: string, answers: import('../shared/types').ProjectPrivacySecurityAnswer[]): Promise<import('../shared/types').ProjectPrivacyState> => invoke('privacy:setup', password, answers),
  unlockProjectPrivacy: (password: string, approve?: boolean): Promise<import('../shared/types').ProjectPrivacyState> => invoke('privacy:unlock', password, approve),
  lockProjectPrivacy: (): Promise<import('../shared/types').ProjectPrivacyState> => invoke('privacy:lock'),
  recoverProjectPrivacy: (answers: import('../shared/types').ProjectPrivacySecurityAnswer[], password: string): Promise<import('../shared/types').ProjectPrivacyState> => invoke('privacy:recover', answers, password),
  setProjectPrivacySecurityQuestions: (password: string, answers: import('../shared/types').ProjectPrivacySecurityAnswer[]): Promise<import('../shared/types').ProjectPrivacyState> => invoke('privacy:set-security-questions', password, answers),
  changeProjectPrivacyPassword: (currentPassword: string, newPassword: string): Promise<import('../shared/types').ProjectPrivacyState> => invoke('privacy:change-password', currentPassword, newPassword),
  setProjectPrivate: (projectId: string, isPrivate: boolean): Promise<import('../shared/types').ProjectPrivacyState> => invoke('privacy:set-project', projectId, isPrivate),
  onPrepareClose: (callback: (requestId: number) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, requestId: number): void => callback(requestId)
    ipcRenderer.on('app:prepare-close', listener)
    return () => ipcRenderer.removeListener('app:prepare-close', listener)
  },
  completeCloseFlush: (requestId: number, saved: boolean): Promise<boolean> => invoke('app:close-flush-complete', requestId, saved),
  setDockIcon: (dataUrl: string): Promise<boolean> => invoke('app:set-dock-icon', dataUrl),
  setDockFocusState: (state: 'none' | 'running' | 'paused', language: 'zh-CN' | 'en'): Promise<boolean> => invoke('focus:set-dock-state', state, language),
  setStatusBarFocus: (focus: BoardState['focus'], language: 'zh-CN' | 'en', settings: { dockTimerEnabled: boolean; statusBarTimerEnabled: boolean; activeTitle?: string; pausedTitles?: string[] }): Promise<boolean> => invoke('focus:set-status-bar', focus, language, settings),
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
  onFocusListAction: (callback: (target?: Pick<NonNullable<BoardState['focus']>, 'cardId' | 'targetType' | 'endsAt'> & { end?: boolean }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, target?: Parameters<typeof callback>[0]): void => callback(target)
    ipcRenderer.on('focus:list-action', listener)
    return () => ipcRenderer.removeListener('focus:list-action', listener)
  },
  onDockFocusAction: (callback: (action: 'pause' | 'resume') => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, action: 'pause' | 'resume'): void => callback(action)
    ipcRenderer.on('focus:dock-action', listener)
    return () => ipcRenderer.removeListener('focus:dock-action', listener)
  },
  startShortcutCapture: (): Promise<boolean> => invoke('shortcut:capture-start'),
  cancelShortcutCapture: (): Promise<boolean> => invoke('shortcut:capture-cancel'),
  setInboxShortcut: (accelerator: string): Promise<{ success: boolean; error?: string }> => invoke('shortcut:set-inbox', accelerator),
  quickAddInbox: (title: string, content: string): Promise<BoardCard> => invoke('inbox:quick-add', title, content),
  closeQuickInbox: (): Promise<boolean> => invoke('inbox:quick-close'),
  onQuickInboxAdded: (callback: (card: BoardCard) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, card: BoardCard): void => callback(card)
    ipcRenderer.on('inbox:quick-added', listener)
    return () => ipcRenderer.removeListener('inbox:quick-added', listener)
  },
  onReminderOpenCard: (callback: ReminderHandler): (() => void) => {
    reminderHandler = callback
    for (const args of pendingReminders.splice(0)) callback(...args)
    return () => { if (reminderHandler === callback) reminderHandler = undefined }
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
  getSyncRuntimeState: (): Promise<import('../shared/types').SyncRuntimeState> => invoke('sync:get-runtime-state'),
  loadSyncStatus: (): Promise<import('../shared/types').SyncStatusSummary> => invoke('sync:load-status'),
  getSyncConnection: (): Promise<import('../shared/types').SyncConnectionInfo> => invoke('sync:get-connection'),
  configureS3Sync: (settings: import('../shared/types').S3SyncSettings): Promise<import('../shared/types').SyncConnectionInfo> =>
    invoke('sync:configure-s3', settings),
  listRemoteSyncWorkspaces: (): Promise<import('../shared/types').RemoteSyncWorkspace[]> => invoke('sync:list-remote-workspaces'),
  onCloudImportProgress: (callback: (id: string, progress: import('../shared/types').CloudImportProgress) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, id: string, progress: import('../shared/types').CloudImportProgress): void => callback(id, progress)
    ipcRenderer.on('sync:import-progress', listener)
    return () => ipcRenderer.removeListener('sync:import-progress', listener)
  },
  importRemoteSyncWorkspace: (workspaceId: string): Promise<string> => invoke('sync:import-remote-workspace', workspaceId),
  deleteRemoteSyncWorkspace: (workspaceId: string): Promise<boolean> => invoke('sync:delete-remote-workspace', workspaceId),
  loadWorkspaceSyncSettings: (): Promise<import('../shared/types').WorkspaceSyncSetting[]> => invoke('sync:load-workspace-settings'),
  setWorkspaceSyncEnabled: (workspaceId: string, enabled: boolean): Promise<boolean> => invoke('sync:set-workspace-enabled', workspaceId, enabled),
  requestSyncNow: (): Promise<boolean> => invoke('sync:run-now'),
  disconnectSyncConnection: (): Promise<import('../shared/types').SyncConnectionInfo> => invoke('sync:disconnect'),
  loadSyncConflicts: (limit: number): Promise<import('../shared/types').SyncConflictPage> => invoke('sync:load-conflicts', limit),
  resolveSyncConflict: (id: string, resolution: 'keep_local' | 'use_remote'): Promise<boolean> =>
    invoke('sync:resolve-conflict', id, resolution),
  loadBoards: (): Promise<BoardState> => invoke('boards:load'),
  saveVisitHistory: (history: import('../shared/types').VisitHistoryDestination[]): Promise<boolean> => invoke('boards:save-visit-history', history),
  loadProjectBoardShells: (projectId: string, idle?: boolean): Promise<import('../shared/types').BoardShell[]> => invoke('boards:load-project-board-shells', projectId, idle),
  loadBoardCardPage: (boardId: string, cursor?: import('../shared/types').BoardCardPageCursor | null, limit?: number, query?: import('../shared/types').BoardCardPageQuery): Promise<import('../shared/types').BoardCardPage> =>
    invoke('boards:load-card-page', boardId, cursor || null, limit, query),
  loadCardChildren: (parentId: string, cursor?: import('../shared/types').BoardCardPageCursor | null, limit?: number, query?: import('../shared/types').BoardCardPageQuery): Promise<import('../shared/types').BoardCardPage> =>
    invoke('cards:load-children', parentId, cursor || null, limit, query),
  loadNoteTaskGroups: (boardId: string, now: string): Promise<import('../shared/types').NoteTaskGroup[]> =>
    invoke('notes:load-task-groups', boardId, now),
  loadNoteTaskGroupCards: (noteId: string, boardId: string, cursor?: import('../shared/types').BoardCardPageCursor | null, limit?: number, query?: import('../shared/types').BoardCardPageQuery): Promise<import('../shared/types').NoteTaskGroupPage> =>
    invoke('notes:load-task-group-cards', noteId, boardId, cursor || null, limit, query),
  searchWorkspace: (query: string, filters: import('../shared/types').SearchFilterSettings, cursor: import('../shared/types').SearchPageCursor | null, limit: number): Promise<import('../shared/types').SearchPage> =>
    invoke('workspace:search', query, filters, cursor, limit),
  loadCardContext: (cardId: string): Promise<import('../shared/types').CardLoadContext | null> => invoke('cards:load-context', cardId),
  loadCardExecutionContext: (cardId: string): Promise<import('../shared/types').CardExecutionContext | null> => invoke('cards:load-execution-context', cardId),
  loadCardExecutionContexts: (cardIds: string[]): Promise<Record<string, import('../shared/types').CardExecutionContext>> => invoke('cards:load-execution-contexts', cardIds),
  planTagMove: (input: import('../shared/types').TagMove) => invoke('tags:plan-move', input),
  loadCardEntities: (cardIds: string[]): Promise<import('../shared/types').BoardCard[]> => invoke('cards:load-entities', cardIds),
  loadCardHierarchySummary: (cardId: string): Promise<import('../shared/types').CardHierarchySummary> => invoke('cards:load-hierarchy-summary', cardId),
  loadCardHierarchyStatistics: (cardIds: string[], now: string): Promise<Record<string, import('../shared/types').CardHierarchyStatistics>> => invoke('cards:load-hierarchy-statistics', cardIds, now),
  loadBoardStatistics: (boardIds: string[], idle?: boolean): Promise<Record<string, import('../shared/types').BoardStatistics>> => invoke('boards:load-statistics', boardIds, idle),
  hasActiveProjectNotes: (projectId: string): Promise<boolean> => invoke('projects:has-active-notes', projectId),
  loadWorkspaceSummary: (): Promise<import('../shared/types').ActiveWorkspaceCounts> => invoke('workspace:load-summary'),
  locateInactiveNote: (id: string, lifecycle: 'deleted' | 'archived'): Promise<import('../shared/types/search').NoteLocationOwner | null> =>
    invoke('notes:locate-inactive', id, lifecycle),
  manageNote: (action: 'restore' | 'purge', target: import('../shared/types/search').ManagedNoteTarget): Promise<boolean> =>
    invoke('notes:manage', action, target),
  loadDataManagementPage: (lifecycle: 'archived' | 'deleted', limit: number, locate?: Pick<import('../shared/types').DataManagementCursor, 'type' | 'id'> | null, after?: import('../shared/types').DataManagementCursor): Promise<import('../shared/types').DataManagementPage> =>
    invoke('data-management:load-page', lifecycle, limit, locate || null, after),
  loadPermanentDeletionImpact: (type: 'project' | 'board' | 'card' | 'habit' | 'tag', id: string, mergeInto?: string): Promise<import('../shared/types').PermanentDeletionImpact> =>
    invoke('data-management:deletion-impact', type, id, mergeInto),
  loadFocusStatistics: (projectIds: string[], todayStart: string, weekStart: string, monthStart: string, yearStart: string, distribution?: import('../shared/types').FocusDistributionRange): Promise<import('../shared/types').FocusStatisticsSummary> =>
    invoke('statistics:load-focus', projectIds, todayStart, weekStart, monthStart, yearStart, distribution),
  loadFocusHistory: (query: import('../shared/types').FocusHistoryQuery) => invoke('statistics:focus-history', query),
  loadActiveFocus: () => invoke('focus:load-active'),
  loadGlobalFocusStatistics: (): Promise<import('../shared/types').GlobalFocusStatistics> =>
    invoke('statistics:load-global-focus'),
  loadTaskStatistics: (projectIds: string[], now: string, todayStart: string, weekStart: string, monthStart: string, yearStart: string, trend?: import('../shared/types').TaskTrendRequest): Promise<import('../shared/types').TaskStatisticsSummary> =>
    invoke('statistics:load-tasks', projectIds, now, todayStart, weekStart, monthStart, yearStart, trend),
  loadHabitStatistics: (projectIds: string[], todayStart: string, weekStart: string, monthStart: string, yearStart: string): Promise<import('../shared/types').HabitStatisticsSummary> =>
    invoke('statistics:load-habits', projectIds, todayStart, weekStart, monthStart, yearStart),
  loadCardReminderSettings: (cardId: string): Promise<import('../shared/types').CardReminderSpec[]> => invoke('reminders:load-card', cardId),
  loadUpcomingReminders: (cursor?: import('../shared/types').ReminderCursor) => invoke('reminders:upcoming', cursor),
  delayReminder: (input: import('../shared/types').ReminderDelay) => invoke('reminders:delay', input),
  loadReminderActivity: (limit = 50, verifyDelivery = false): Promise<import('../shared/types').ReminderActivityPage> => invoke('reminders:load-activity', limit, verifyDelivery),
  markReminderActivityRead: (scope?: import('../shared/types').ReminderHistoryScope): Promise<number> => invoke('reminders:mark-activity-read', scope),
  remindersMuted: (): Promise<boolean> => invoke('reminders:muted'),
  setReminderMute: (value: boolean): Promise<boolean> => invoke('reminders:set-muted', value),
  clearReminderActivity: (scope?: import('../shared/types').ReminderHistoryScope): Promise<number> => invoke('reminders:clear-activity', scope),
  getReminderSystemStatus: (): Promise<import('../shared/types').ReminderSystemStatus> => invoke('reminders:system-status'),
  requestReminderPermission: (): Promise<import('../shared/types').ReminderSystemStatus> => invoke('reminders:request-permission'),
  openReminderSystemSettings: (): Promise<boolean> => invoke('reminders:open-system-settings'),
  saveCardReminderSettings: (cardId: string, specs: import('../shared/types').CardReminderSpec[]): Promise<import('../shared/types').CardReminderSpec[]> => invoke('reminders:save-card', cardId, specs),
  loadHabitPage: (start: string, end: string, projectIds?: string[], statisticsRange?: import('../shared/types').HabitStatisticsRange, statisticsEnd?: string, habitId?: string): Promise<import('../shared/types').HabitPage> => invoke('habits:load-page', start, end, projectIds, statisticsRange, statisticsEnd, habitId),
  createHabit: (input: import('../shared/types').HabitInput): Promise<import('../shared/types').Habit> => invoke('habits:create', input),
  updateHabit: (id: string, input: import('../shared/types').HabitInput, expectedVersion: number): Promise<import('../shared/types').Habit> => invoke('habits:update', id, input, expectedVersion),
  archiveHabit: (id: string): Promise<boolean> => invoke('habits:archive', id),
  deleteHabit: (id: string): Promise<boolean> => invoke('habits:delete', id),
  setHabitCheckin: (habitId: string, date: string, value: number, note = '', expected?: import('../shared/types').HabitCheckinExpectation): Promise<import('../shared/types').HabitCheckin> =>
    invoke('habits:set-checkin', habitId, date, value, note, expected),
  loadOverdueCards: (query: import('../shared/types').OverdueCardQuery, cursor?: import('../shared/types').GlobalCardPageCursor | null, limit?: number): Promise<import('../shared/types').GlobalCardPage> =>
    invoke('global-cards:load-overdue', query, cursor || null, limit),
  loadImportantCards: (query: import('../shared/types').ImportantCardQuery, cursor?: import('../shared/types').GlobalCardPageCursor | null, limit?: number): Promise<import('../shared/types').GlobalCardPage> =>
    invoke('global-cards:load-important', query, cursor || null, limit),
  loadNowCards: (query: import('../shared/types').NowCardQuery, limit?: number): Promise<import('../shared/types').NowCardPage> =>
    invoke('global-cards:load-now', query, limit),
  loadScheduleCards: (query: import('../shared/types').ScheduleCardQuery, cursor?: import('../shared/types').GlobalCardPageCursor | null, limit?: number): Promise<import('../shared/types').GlobalCardPage> =>
    invoke('global-cards:load-schedule', query, cursor || null, limit),
  loadTagCards: (query: import('../shared/types').TagCardQuery, cursor?: import('../shared/types').GlobalCardPageCursor | null, limit?: number): Promise<import('../shared/types').GlobalCardPage> =>
    invoke('global-cards:load-tag', query, cursor || null, limit),
  loadTagCardCount: (query: import('../shared/types').TagCardQuery): Promise<number> => invoke('global-cards:count-tag', query),
  loadProjectStatusCards: (query: import('../shared/types').ProjectStatusCardQuery, cursor?: import('../shared/types').GlobalCardPageCursor | null, limit?: number): Promise<import('../shared/types').GlobalCardPage> =>
    invoke('global-cards:load-project-status', query, cursor || null, limit),
  loadCalendarCards: (query: import('../shared/types').CalendarCardQuery, cursor?: import('../shared/types').GlobalCardPageCursor | null, limit?: number): Promise<import('../shared/types').GlobalCardPage> =>
    invoke('global-cards:load-calendar', query, cursor || null, limit),
  restoreEntity: (type: 'project' | 'board' | 'card' | 'habit' | 'tag', id: string): Promise<boolean> => invoke('data-management:restore', type, id),
  createBoard: (board: import('../shared/types').BoardMetadata): Promise<boolean> => invoke('boards:create', board),
  patchBoard: (boardId: string, patch: import('../shared/types').BoardMutationPatch): Promise<boolean> => invoke('boards:patch', boardId, patch),
  patchDisplaySettings: (patch: Partial<BoardState['displaySettings']>): Promise<boolean> => invoke('settings:patch-display', patch),
  patchInboxSettings: (patch: Partial<BoardState['inboxSettings']>): Promise<boolean> => invoke('settings:patch-inbox', patch),
  patchImportantSettings: (patch: Partial<BoardState['importantSettings']>): Promise<boolean> => invoke('settings:patch-important', patch),
  patchAppSetting: (key: 'board_display_settings' | 'theme_settings' | 'shortcuts' | 'tag_preferences' | 'focus_settings' | 'schedule_settings' | 'note_task_destination' | 'assignment_destinations', patch: Record<string, unknown>): Promise<boolean> =>
    invoke('settings:patch-app-setting', key, patch),
  createProject: (project: import('../shared/types').Project): Promise<boolean> => invoke('projects:create', project),
  patchProject: (projectId: string, patch: import('../shared/types').ProjectMutationPatch): Promise<boolean> => invoke('projects:patch', projectId, patch),
  createTag: (tag: import('../shared/types').CardTag): Promise<boolean> => invoke('tags:create', tag),
  moveTag: (id: string, target: string, placement: import('../shared/types/tag').TagPlacement): Promise<import('../shared/types').CardTag> => invoke('tags:move', id, target, placement),
  patchTag: (tagId: string, patch: import('../shared/types').TagMutationPatch): Promise<boolean> => invoke('tags:patch', tagId, patch),
  permanentlyDelete: (type: 'project' | 'board' | 'card' | 'habit' | 'tag', id: string): Promise<boolean> => invoke('workspace:permanently-delete', type, id),
  loadLocalUndo: () => invoke('history:load-local'),
  saveLocalUndo: (key: string, data: string | null) => invoke('history:save-local', key, data),
  saveNavigation: (lastProjectId: string | null, lastView: BoardState['lastView'], closedProjectIds?: string[], pinnedProjectIds?: string[]): Promise<boolean> => invoke('boards:save-navigation', lastProjectId, lastView, closedProjectIds, pinnedProjectIds),
  patchViewSettings: (settings: Partial<BoardState['tagViewSettings']>): Promise<boolean> => invoke('boards:patch-view-settings', settings),
  patchPageFocusTarget: (pageKey: string, target: import('../shared/types').PageFocusTarget | null): Promise<boolean> => invoke('boards:patch-page-focus-target', pageKey, target),
  savePageNavigation: (navigation: { selectedTagId?: string | null }): Promise<boolean> => invoke('boards:save-page-navigation', navigation),
  patchPageFilterSettings: (patch: Partial<BoardState['pageFilterSettings']>): Promise<boolean> => invoke('boards:patch-page-filter-settings', patch),
  saveCardContent: (cardId: string, content: string): Promise<import('../shared/types').BoardCard> => invoke('boards:save-card-content', cardId, content),
  flushCardContent: (cardId: string, content: string): boolean => ipcRenderer.sendSync('boards:flush-card-content', cardId, content) === true,
  saveProjectLifecycle: (projectId: string, archivedAt: string | null, deletedAt: string | null): Promise<boolean> =>
    invoke('projects:save-lifecycle', projectId, archivedAt, deletedAt),
  noteLibrary: query => invoke('notes:library',query),
  exportNotes: query => invoke('notes:export',query),
  saveNoteImage: (bytes: Uint8Array, mimeType: string): Promise<string> => invoke('notes:save-image', bytes, mimeType),
  loadNotesOutlineFolds: (projectId: string): Promise<import('../shared/types').NotesOutlineFolds> => invoke('notes:load-outline-folds', projectId),
  saveNotesOutlineFolds: (projectId: string, folds: import('../shared/types').NotesOutlineFolds): Promise<boolean> => invoke('notes:save-outline-folds', projectId, folds),
  loadNoteBlockFolds: (noteId: string): Promise<string[]> => invoke('notes:load-block-folds', noteId),
  saveNoteBlockFolds: (noteId: string, blockIds: string[]): Promise<boolean> => invoke('notes:save-block-folds', noteId, blockIds),
  loadRecentNoteReferences: (): Promise<import('../shared/types').NoteReferenceTarget[]> => invoke('notes:load-recent-references'),
  saveRecentNoteReferences: (targets: import('../shared/types').NoteReferenceTarget[]): Promise<boolean> => invoke('notes:save-recent-references', targets),
  readNoteJournal: (id: string): Promise<{ scope: string; data: string | null } | null> => invoke('notes:read-journal', id),
  writeNoteJournal: (id: string, scope: string, data: string | null): Promise<void> => invoke('notes:write-journal', id, scope, data),
  loadNoteDocument: (noteId: string): Promise<import('../shared/types').StoredNoteDocument> => invoke('notes:load-block-document', noteId),
  loadNoteVersions: (noteId: string, cursor?: { createdAt: string; id: string } | null, limit?: number): Promise<import('../shared/types').NoteVersionPage> => invoke('notes:load-versions', noteId, cursor || null, limit),
  createNoteVersion: (noteId: string, name?: string | null): Promise<import('../shared/types').NoteVersion> => invoke('notes:create-version', noteId, name || null),
  restoreNoteVersion: (noteId: string, versionId: string): Promise<import('../shared/types').StoredNoteDocument> => invoke('notes:restore-version', noteId, versionId),
  setNoteVersionPinned: (noteId: string, versionId: string, pinned: boolean): Promise<boolean> => invoke('notes:set-version-pinned', noteId, versionId, pinned),
  deleteNoteVersion: (noteId: string, versionId: string): Promise<boolean> => invoke('notes:delete-version', noteId, versionId),
  searchNoteReferenceTargets: (query: string, limit?: number): Promise<import('../shared/types').NoteReferenceTarget[]> =>
    invoke('notes:search-reference-targets', query, limit),
  loadEntityBacklinks: (targetType: 'note' | 'note_block' | 'card', targetId: string): Promise<import('../shared/types').EntityBacklink[]> =>
    invoke('notes:load-backlinks', targetType, targetId),
  loadCardReferences: (cardId: string): Promise<import('../shared/types').CardReference[]> => invoke('cards:load-references', cardId),
  resolveReferenceTarget: (targetType: 'note' | 'note_block' | 'card', targetId: string): Promise<import('../shared/types').ReferenceTargetLocation | null> =>
    invoke('references:resolve-target', targetType, targetId),
  addCardReference: (cardId: string, targetType: 'note' | 'note_block' | 'card', targetId: string,
    kind?: import('../shared/types').CardReference['kind']): Promise<boolean> =>
    invoke('cards:add-reference', cardId, targetType, targetId, kind),
  removeCardReference: (cardId: string, targetType: 'note' | 'note_block' | 'card', targetId: string,
    kind?: import('../shared/types').CardReference['kind']): Promise<boolean> =>
    invoke('cards:remove-reference', cardId, targetType, targetId, kind),
  saveNoteBlockDocument: (noteId: string, input: import('../shared/types').SaveNoteBlockDocumentInput): Promise<import('../shared/types').SavedNoteDocument> =>
    invoke('notes:save-block-document', noteId, input),
  flushNoteBlockDocument: (noteId: string, input: import('../shared/types').SaveNoteBlockDocumentInput): boolean =>
    ipcRenderer.sendSync('notes:flush-block-document', noteId, input) === true,
  createCards: (cards: BoardCard[]): Promise<boolean> => invoke('cards:create', cards),
  applyCardMutationBatch: (batch: import('../shared/types').CardMutationBatch): Promise<import('../shared/types').CardMutationBatchResult> =>
    invoke('cards:apply-mutation-batch', batch),
  applyWorkspaceMutationBatch: (batch: import('../shared/types').WorkspaceMutationBatch): Promise<import('../shared/types').WorkspaceMutationBatchResult> =>
    invoke('workspace:apply-mutation-batch', batch),
  createNotes: (input: import('../shared/types/note').CreateNotesCommand): Promise<import('../shared/types/note').NoteSnapshot[]> => invoke('notes:create', input),
  moveNote: (input: import('../shared/types/note').MoveNoteCommand): Promise<import('../shared/types/note').MoveNoteResult> => invoke('notes:move', input),
  loadNoteSnapshots: (ids: string[]): Promise<import('../shared/types/note').NoteSnapshot[]> => invoke('notes:metadata-batch', ids),
  loadNoteSnapshot: (id: string): Promise<import('../shared/types/note').NoteSnapshot> => invoke('notes:metadata', id),
  loadNotePath: (id: string): ReturnType<import('../shared/types').ElectronApi['loadNotePath']> => invoke('notes:load-path', id),
  loadNoteHomeIds: (projectId: string): Promise<string[]> => invoke('notes:home-ids', projectId),
  loadNoteOutlinePage: (input: import('../shared/types/note').NoteOutlineQuery): Promise<import('../shared/types/note').NoteOutlinePage> => invoke('notes:outline-page', input),
  updateNoteMetadata: (noteId: string, command: import('../shared/types').NoteMetadataCommand, expectedVersion: number): Promise<import('../shared/types').NoteMetadataResult> =>
    invoke('notes:update-metadata', noteId, command, expectedVersion),
  patchCard: (cardId: string, patch: import('../shared/types').CardMutationPatch, expectedVersion?: number): Promise<import('../shared/types').CardMutationResult> =>
    invoke('cards:patch', cardId, patch, expectedVersion),
  deleteCards: (cardIds: string[]): Promise<boolean> => invoke('boards:delete-cards', cardIds),
  finishCompletedCardFocus: (id: string, sessionId: string | undefined, endsAt: number) =>
    invoke('focus:finish-completed-card', id, sessionId, endsAt),
  recordFocusCredit: (record: import('../shared/types').FocusRecord): Promise<boolean> =>
    invoke('focus:record-credit', record),
  searchFocusAllocationTargets: (query: string, projectIds: string[], limit?: number, boardId?: string | null, offset?: number): Promise<import('../shared/types').FocusAllocationTarget[]> =>
    invoke('focus:search-allocation-targets', query, projectIds, limit, boardId, offset),
  assignGlobalFocusRecord: (recordId: string, targetType: 'project' | 'board' | 'card', targetId: string): Promise<import('../shared/types').FocusRecord> =>
    invoke('focus:assign-global-record', recordId, targetType, targetId),
  saveCardPositions: (positions: Array<{ id: string; boardId: string; parentId: string | null; sort: number }>): Promise<boolean> => invoke('boards:save-card-positions', positions),
  getDatabaseInfo: (includeVersions = false): Promise<DatabaseInfo> => invoke('database:get-info', includeVersions),
  chooseWorkspaceLocation: (): Promise<string | null> => invoke('workspace:choose-location'),
  createWorkspace: (name: string, parentDirectory?: string): Promise<DatabaseSwitchResult | null> => invoke('workspace:create', name, parentDirectory),
  switchWorkspace: (id: string): Promise<DatabaseSwitchResult> => invoke('workspace:switch', id),
  renameWorkspace: (id: string, name: string): Promise<DatabaseInfo> => invoke('workspace:rename', id, name),
  deleteWorkspace: (id: string): Promise<DatabaseSwitchResult> => invoke('workspace:delete', id),
  importWorkspace: (): Promise<DatabaseSwitchResult | null> => invoke('workspace:import'),
  exportWorkspaceBackup: (): Promise<boolean> => invoke('workspace:export-backup'),
  revealDatabase: (): Promise<boolean> => invoke('database:reveal'),
  getPurchaseStatus: (): Promise<import('../shared/types').PurchaseStatus> => invoke('purchase:get-status'),
  loadTips: (): Promise<import('../shared/types').TipOffer[]> => invoke('purchase:list-tips'),
  purchaseTip: (offer: import('../shared/types').TipOffer): Promise<void> => invoke('purchase:tip', offer),
  purchasePro: (): Promise<import('../shared/types').PurchaseStatus> => invoke('purchase:buy-pro'),
  restorePurchases: (): Promise<import('../shared/types').PurchaseStatus> => invoke('purchase:restore'),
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
