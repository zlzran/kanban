import type {
  KernelCardPage,
  KernelCardPageRequest,
  KernelChangeEvent,
  KernelHealth,
  KernelKanbanShells,
  KernelKanbanShellsRequest,
  KernelProjectPage,
  KernelProjectPageRequest,
  KernelProjectMutationResult,
  KernelKanbanMutationResult,
  KernelCardBatchMutationResult,
  KernelCardMutationResult,
  KernelCardPosition,
  KernelCardPositionMutationResult,
  KernelCardLifecycleMutationResult,
  KernelResult,
  KernelTag,
  KernelTagMutationResult
} from '../kernel/contracts'

/** Platform adapter boundary used by Electron HTTP and the future native iOS bridge. */
export interface KernelClient {
  health(): Promise<KernelResult<KernelHealth>>
  listProjects(request: KernelProjectPageRequest): Promise<KernelResult<KernelProjectPage>>
  listKanbanShells(request: KernelKanbanShellsRequest): Promise<KernelResult<KernelKanbanShells>>
  listRootCards(request: KernelCardPageRequest): Promise<KernelResult<KernelCardPage>>
  loadCalendarCards(request: import('../kernel/contracts').KernelCalendarCardQuery): Promise<KernelResult<import('../kernel/contracts').KernelGlobalCardPage>>
  loadScheduleCards(request: import('../kernel/contracts').KernelScheduleCardQuery): Promise<KernelResult<import('../kernel/contracts').KernelGlobalCardPage>>
  loadOverdueCards(request: import('../kernel/contracts').KernelOverdueCardQuery): Promise<KernelResult<import('../kernel/contracts').KernelGlobalCardPage>>
  loadImportantCards(request: import('../kernel/contracts').KernelImportantCardQuery): Promise<KernelResult<import('../kernel/contracts').KernelGlobalCardPage>>
  loadTagCards(request: import('../kernel/contracts').KernelTagCardQuery): Promise<KernelResult<import('../kernel/contracts').KernelGlobalCardPage>>
  countTagCards(request: import('../kernel/contracts').KernelTagCardQuery): Promise<KernelResult<{ count: number }>>
  loadProjectStatusCards(request: import('../kernel/contracts').KernelProjectStatusCardQuery): Promise<KernelResult<import('../kernel/contracts').KernelGlobalCardPage>>
  searchWorkspace(request: import('../kernel/contracts').KernelSearchRequest): Promise<KernelResult<import('../kernel/contracts').KernelSearchPage>>
  listChildCards(cardId: string, request: { cursor: import('../../shared/types').BoardCardPageCursor | null; limit: number; query: import('../../shared/types').BoardCardPageQuery | null }): Promise<KernelResult<KernelCardPage>>
  loadHierarchySummary(cardId: string): Promise<KernelResult<import('../kernel/contracts').KernelHierarchySummary>>
  loadHierarchyStatistics(cardIds: string[], now: string): Promise<KernelResult<Record<string, import('../kernel/contracts').KernelHierarchyStatistics>>>
  loadKanbanStatistics(kanbanIds: string[]): Promise<KernelResult<Record<string, import('../kernel/contracts').KernelKanbanStatistics>>>
  hasActiveProjectNotes(projectId: string): Promise<KernelResult<{ exists: boolean }>>
  loadNoteTaskGroups(boardId: string, now: string): Promise<KernelResult<import('../../shared/types').NoteTaskGroup[]>>
  delayReminder(input: import('../../shared/types').ReminderDelay): Promise<KernelResult<boolean>>
  loadWorkspaceCatalog(): Promise<KernelResult<import('../kernel/contracts').KernelWorkspaceCatalog>>
  loadWorkspaceSummary(): Promise<KernelResult<import('../kernel/contracts').KernelWorkspaceSummary>>
  loadDeletionImpact(type: 'project' | 'board' | 'card' | 'habit' | 'tag', id: string, mergeInto?: string): Promise<KernelResult<import('../kernel/contracts').KernelDeletionImpact>>
  loadDataManagementPage(lifecycle: 'archived'|'deleted', limit: number, locate?: Pick<import('../../shared/types').DataManagementCursor, 'type' | 'id'> | null, after?: import('../../shared/types').DataManagementCursor): Promise<KernelResult<import('../kernel/contracts').KernelDataManagementPage>>
  loadCardEntities(cardIds:string[]):Promise<KernelResult<import('../../shared/types').BoardCard[]>>
  loadCardContext(cardId:string):Promise<KernelResult<import('../../shared/types').CardLoadContext|null>>
  loadCardExecutionContext(cardId:string):Promise<KernelResult<import('../../shared/types').CardExecutionContext|null>>
  loadCardExecutionContexts(cardIds:string[]):Promise<KernelResult<Record<string,import('../../shared/types').CardExecutionContext>>>
  loadSyncConflicts(limit:number):Promise<KernelResult<import('../../shared/types').SyncConflictPage>>
  loadSyncStatus():Promise<KernelResult<import('../../shared/types').SyncStatusSummary>>
  resolveSyncConflict(id:string,resolution:'keep_local'|'use_remote'):Promise<KernelResult<import('../sync/types').SyncEntityChange|null>>
  searchReferenceTargets(query: string, limit: number): Promise<KernelResult<import('../kernel/contracts').KernelReferenceTarget[]>>
  loadBacklinks(targetType: 'note'|'note_block'|'card', targetId: string): Promise<KernelResult<import('../kernel/contracts').KernelEntityBacklink[]>>
  loadCardReferences(cardId: string): Promise<KernelResult<import('../kernel/contracts').KernelCardReference[]>>
  resolveReference(targetType: 'note'|'note_block'|'card', targetId: string): Promise<KernelResult<import('../kernel/contracts').KernelReferenceLocation | null>>
  setCardReference(cardId: string, targetType: 'note'|'note_block'|'card', targetId: string, add: boolean): Promise<KernelResult<{ applied: boolean }>>
  patchAppState(key: string, patch: Record<string, unknown>): Promise<KernelResult<{ applied: boolean }>>
  loadTaskStatistics(request: import('../kernel/contracts').KernelTaskStatisticsRequest): Promise<KernelResult<import('../kernel/contracts').KernelTaskStatisticsSummary>>
  loadFocusStatistics(request: import('../kernel/contracts').KernelFocusStatisticsRequest): Promise<KernelResult<import('../kernel/contracts').KernelFocusStatisticsSummary>>
  recordFocusCredit(commandId: string, record: import('../../shared/types').FocusRecord): Promise<KernelResult<import('../kernel/contracts').KernelFocusCreditResult>>
  saveFocusState(commandId: string, focus: import('../kernel/contracts').KernelFocusState | null): Promise<KernelResult<import('../kernel/contracts').KernelFocusStateResult>>
  completeFocusSession(commandId: string, completion: import('../kernel/contracts').KernelFocusCompletion): Promise<KernelResult<import('../kernel/contracts').KernelFocusCreditResult>>
  syncIdentity(): Promise<KernelResult<import('../sync/types').SyncIdentity>>
  pendingSyncOperations(limit: number): Promise<KernelResult<import('../sync/types').SyncOperation[]>>
  acknowledgeSyncOperation(operationId: string, revision: number): Promise<KernelResult<{ applied: boolean }>>
  deferSyncOperation(operationId: string, message: string): Promise<KernelResult<{ applied: boolean }>>
  syncCursor(): Promise<KernelResult<{ cursor: string | null }>>
  stageRemoteSyncBatch(batch: import('../sync/types').SyncPullResult): Promise<KernelResult<{ applied: boolean }>>
  applyStagedCoreSync(limit: number): Promise<KernelResult<{ applied: number; conflicts: number; changes: import('../sync/types').SyncEntityChange[]; remaining: boolean }>>
  recordSyncRuntimeStatus(message: string | null): Promise<KernelResult<{ applied: boolean }>>
  loadHabitPage(start: string, end: string, statisticsRange?: unknown, statisticsEnd?: unknown, projectIds?: string[], includeUnassigned?: boolean, habitId?: string): Promise<KernelResult<import('../../shared/types').HabitPage>>
  createHabit(commandId: string, input: import('../../shared/types').HabitInput): Promise<KernelResult<{ habit: import('../../shared/types').Habit; event: KernelChangeEvent | null }>>
  updateHabit(commandId: string, habitId: string, expectedRecordVersion: number, input: import('../../shared/types').HabitInput): Promise<KernelResult<{ habit: import('../../shared/types').Habit; event: KernelChangeEvent | null }>>
  setHabitLifecycle(commandId: string, habitId: string, expectedRecordVersion: number, archived: boolean): Promise<KernelResult<{ habit: import('../../shared/types').Habit; event: KernelChangeEvent | null }>>
  setHabitCheckin(commandId: string, habitId: string, date: string, value: number, note: string, expected?: import('../../shared/types').HabitCheckinExpectation): Promise<KernelResult<{ checkin: import('../../shared/types').HabitCheckin; event: KernelChangeEvent | null }>>
  loadNoteDocument(noteId: string): Promise<KernelResult<import('../kernel/contracts').KernelNoteDocument>>
  saveNoteDocument(commandId: string, noteId: string, expectedRevision: number,
    document: Record<string, unknown>, changes?: {
      createdBoundTasks?: import('../../shared/types').BoardCard[]
      removedBoundTasks?: import('../../shared/types').SaveNoteBlockDocumentInput['removedBoundTasks']
      restoreVersionId?: string
    }): Promise<KernelResult<import('../kernel/contracts').KernelNoteDocumentMutationResult>>
  listDueRecurrenceRules(at: string, limit?: number, afterId?: string): Promise<KernelResult<import('../kernel/contracts').KernelDueRecurrenceRule[]>>
  createProject(commandId: string, project: import('../../shared/types').Project, freeEdition?: boolean): Promise<KernelResult<KernelProjectMutationResult>>
  patchProject(commandId: string, projectId: string, expectedRecordVersion: number,
    patch: import('../../shared/types').ProjectMutationPatch, freeEdition?: boolean): Promise<KernelResult<KernelProjectMutationResult>>
  permanentlyDeleteProject(commandId: string, projectId: string, expectedRecordVersion: number): Promise<KernelResult<KernelProjectMutationResult>>
  createKanban(commandId: string, kanban: import('../../shared/types').BoardMetadata): Promise<KernelResult<KernelKanbanMutationResult>>
  patchKanban(commandId: string, kanbanId: string, expectedRecordVersion: number,
    patch: import('../../shared/types').BoardMutationPatch): Promise<KernelResult<KernelKanbanMutationResult>>
  permanentlyDeleteKanban(commandId: string, kanbanId: string, expectedRecordVersion: number): Promise<KernelResult<KernelKanbanMutationResult>>
  createTaskCards(commandId: string, cards: import('../../shared/types').BoardCard[]): Promise<KernelResult<KernelCardBatchMutationResult>>
  patchTaskCard(commandId: string, cardId: string, expectedRecordVersion: number,
    patch: import('../../shared/types').CardMutationPatch): Promise<KernelResult<KernelCardMutationResult>>
  expandRecurrenceRule(commandId: string, cardId: string, expectedRecordVersion: number, at: string): Promise<KernelResult<KernelCardBatchMutationResult>>
  reorderTaskCards(commandId: string, positions: KernelCardPosition[]): Promise<KernelResult<KernelCardPositionMutationResult>>
  restoreTaskCard(commandId: string, cardId: string, expectedRecordVersion: number): Promise<KernelResult<KernelCardLifecycleMutationResult>>
  permanentlyDeleteTaskCard(commandId: string, cardId: string, expectedRecordVersion: number): Promise<KernelResult<KernelCardLifecycleMutationResult>>
  createTag(commandId: string, tag: KernelTag): Promise<KernelResult<KernelTagMutationResult>>
  patchTag(commandId: string, tagId: string, expectedRecordVersion: number,
    patch: Partial<Pick<KernelTag, 'title' | 'titleAutoGenerated' | 'parentId' | 'sort' | 'deletedAt'>>): Promise<KernelResult<KernelTagMutationResult>>
  listEvents(afterSequence: number, limit?: number, waitMs?: number, signal?: AbortSignal): Promise<KernelResult<KernelChangeEvent[]>>
  currentEventSequence(): Promise<KernelResult<{ sequence: number }>>
  subscribe(afterSequence: number, onEvent: (event: KernelChangeEvent) => void): Promise<() => void>
}
