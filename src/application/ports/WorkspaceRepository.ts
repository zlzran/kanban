import type { ActiveWorkspaceCounts, BoardCard, BoardCardPage, BoardCardPageCursor, BoardCardPageQuery, BoardMetadata, BoardMutationPatch, BoardShell, BoardState, BoardStatistics, CalendarCardQuery, CardExecutionContext, CardHierarchyStatistics, CardHierarchySummary, CardLoadContext, CardMutationPatch, CardMutationResult, CardReference, CardTag, DataManagementPage, EntityBacklink, FocusRecord, FocusStatisticsSummary, GlobalCardPage, GlobalCardPageCursor, ImportantCardQuery, NoteReferenceTarget, NoteVersion, NoteVersionPage, NowCardPage, NowCardQuery, OverdueCardQuery, PermanentDeletionImpact, Project, ProjectMutationPatch, ProjectStatusCardQuery, ReferenceTargetLocation, SaveNoteBlockDocumentInput, ScheduleCardQuery, SearchFilterSettings, SearchPage, SearchPageCursor, StoredNoteDocument, SyncConflictPage, SyncStatusSummary, TagCardQuery, TagMutationPatch, TaskStatisticsSummary, VisitHistoryDestination } from '../../shared/types'
import type { CardMutationBatch, CardMutationBatchResult, CreateNotesCommand, MoveNoteCommand, MoveNoteResult, NoteOutlineQuery, NoteMetadataCommand, NoteMetadataResult } from '../../shared/types'
import type { WorkspaceMutationBatch, WorkspaceMutationBatchResult } from '../../shared/types'

export type WorkspaceAppSettingKey = 'board_display_settings' | 'theme_settings' | 'shortcuts' | 'tag_preferences' | 'focus_settings' | 'schedule_settings' | 'note_task_destination' | 'assignment_destinations'

/**
 * Platform-neutral persistence boundary used by application and renderer code.
 *
 * Mutations are entity-scoped. The renderer must never submit a whole-workspace
 * replacement because most of the workspace may not be resident in memory.
 */
export interface WorkspaceRepository {
  load(): Promise<BoardState>
  saveVisitHistory(history: VisitHistoryDestination[]): Promise<boolean>
  loadProjectBoardShells(projectId: string, idle?: boolean): Promise<BoardShell[]>
  loadBoardCardPage(boardId: string, cursor?: BoardCardPageCursor | null, limit?: number, query?: BoardCardPageQuery): Promise<BoardCardPage>
  loadCardChildren(parentId: string, cursor?: BoardCardPageCursor | null, limit?: number, query?: BoardCardPageQuery): Promise<BoardCardPage>
  loadNoteTaskGroups(boardId: string, now: string): Promise<import('../../shared/types').NoteTaskGroup[]>
  loadNoteTaskGroupCards(noteId: string, boardId: string, cursor?: BoardCardPageCursor | null, limit?: number, query?: BoardCardPageQuery): Promise<import('../../shared/types').NoteTaskGroupPage>
  search(query: string, filters: SearchFilterSettings, cursor: SearchPageCursor | null, limit: number): Promise<SearchPage>
  loadCardContext(cardId: string): Promise<CardLoadContext | null>
  loadCardExecutionContext(cardId: string): Promise<CardExecutionContext | null>
  loadCardExecutionContexts(cardIds: string[]): Promise<Record<string, CardExecutionContext>>
  planTagMove(input: import('../../shared/types').TagMove): Promise<import('../../shared/types').TagChange | null>
  loadCardEntities(cardIds: string[]): Promise<BoardCard[]>
  loadCardHierarchySummary(cardId: string): Promise<CardHierarchySummary>
  loadCardHierarchyStatistics(cardIds: string[], now: string): Promise<Record<string, CardHierarchyStatistics>>
  loadBoardStatistics(boardIds: string[], idle?: boolean): Promise<Record<string, BoardStatistics>>
  hasActiveProjectNotes(projectId: string): Promise<boolean>
  loadWorkspaceSummary(): Promise<ActiveWorkspaceCounts>
  loadSyncStatus(): Promise<SyncStatusSummary>
  loadSyncConflicts(limit: number): Promise<SyncConflictPage>
  resolveSyncConflict(id: string, resolution: 'keep_local' | 'use_remote'): Promise<boolean>
  loadDataManagementPage(lifecycle: 'archived' | 'deleted', limit: number, locate?: Pick<import('../../shared/types').DataManagementCursor, 'type' | 'id'> | null, after?: import('../../shared/types').DataManagementCursor): Promise<DataManagementPage>
  loadPermanentDeletionImpact(type: 'project' | 'board' | 'card' | 'habit' | 'tag', id: string, mergeInto?: string): Promise<PermanentDeletionImpact>
  loadFocusStatistics(projectIds: string[], todayStart: string, weekStart: string, monthStart: string, yearStart: string, distribution?: import('../../shared/types').FocusDistributionRange): Promise<FocusStatisticsSummary>
  /** Null when the running desktop host predates focus history. */
  loadFocusHistory(query: import('../../shared/types').FocusHistoryQuery): Promise<import('../../shared/types').FocusHistoryPage | null>
  loadActiveFocus(): Promise<import('../../shared/types').BoardState['focus']>
  loadGlobalFocusStatistics(): Promise<import('../../shared/types').GlobalFocusStatistics>
  loadTaskStatistics(projectIds: string[], now: string, todayStart: string, weekStart: string, monthStart: string, yearStart: string, trend?: import('../../shared/types').TaskTrendRequest): Promise<TaskStatisticsSummary>
  loadHabitStatistics(projectIds: string[], todayStart: string, weekStart: string, monthStart: string, yearStart: string): Promise<import('../../shared/types').HabitStatisticsSummary>
  loadUpcomingReminders(cursor?: import('../../shared/types').ReminderCursor): Promise<import('../../shared/types').UpcomingReminderPage>
  delayReminder(input: import('../../shared/types').ReminderDelay): Promise<boolean>
  loadReminderActivity(limit: number, verifyDelivery: boolean): Promise<import('../../shared/types').ReminderActivityPage>
  markReminderActivityRead(scope: import('../../shared/types').ReminderHistoryScope): Promise<number>
  remindersMuted(): Promise<boolean>
  setReminderMute(value: boolean): Promise<boolean>
  clearReminderActivity(scope?: import('../../shared/types').ReminderHistoryScope): Promise<number>
  loadCardReminderSettings(cardId: string): Promise<import('../../shared/types').CardReminderSpec[]>
  waitForReminderAnchor(cardId: string, anchor: 'start' | 'due'): Promise<void>
  saveCardReminderSettings(cardId: string, specs: import('../../shared/types').CardReminderSpec[]): Promise<import('../../shared/types').CardReminderSpec[]>
  loadHabitPage(start: string, end: string, projectIds?: string[], statisticsRange?: import('../../shared/types').HabitStatisticsRange, statisticsEnd?: string, habitId?: string): Promise<import('../../shared/types').HabitPage>
  createHabit(input: import('../../shared/types').HabitInput): Promise<import('../../shared/types').Habit>
  updateHabit(id: string, input: import('../../shared/types').HabitInput, expectedVersion: number): Promise<import('../../shared/types').Habit>
  archiveHabit(id: string): Promise<boolean>
  deleteHabit(id: string): Promise<boolean>
  setHabitCheckin(habitId: string, date: string, value: number, note?: string, expected?: import('../../shared/types').HabitCheckinExpectation): Promise<import('../../shared/types').HabitCheckin>
  loadOverdueCards(query: OverdueCardQuery, cursor?: GlobalCardPageCursor | null, limit?: number): Promise<GlobalCardPage>
  loadImportantCards(query: ImportantCardQuery, cursor?: GlobalCardPageCursor | null, limit?: number): Promise<GlobalCardPage>
  loadNowCards(query: NowCardQuery, limit?: number): Promise<NowCardPage>
  loadScheduleCards(query: ScheduleCardQuery, cursor?: GlobalCardPageCursor | null, limit?: number): Promise<GlobalCardPage>
  loadTagCards(query: TagCardQuery, cursor?: GlobalCardPageCursor | null, limit?: number): Promise<GlobalCardPage>
  loadTagCardCount(query: TagCardQuery): Promise<number>
  loadProjectStatusCards(query: ProjectStatusCardQuery, cursor?: GlobalCardPageCursor | null, limit?: number): Promise<GlobalCardPage>
  loadCalendarCards(query: CalendarCardQuery, cursor?: GlobalCardPageCursor | null, limit?: number): Promise<GlobalCardPage>
  restoreEntity(type: 'project' | 'board' | 'card' | 'habit' | 'tag', id: string): Promise<boolean>
  createBoard(board: BoardMetadata): Promise<boolean>
  patchBoard(boardId: string, patch: BoardMutationPatch): Promise<boolean>
  patchDisplaySettings(patch: Partial<BoardState['displaySettings']>): Promise<boolean>
  patchInboxSettings(patch: Partial<BoardState['inboxSettings']>): Promise<boolean>
  patchImportantSettings(patch: Partial<BoardState['importantSettings']>): Promise<boolean>
  patchAppSetting(key: WorkspaceAppSettingKey, patch: Record<string, unknown>): Promise<boolean>
  createProject(project: Project): Promise<boolean>
  patchProject(projectId: string, patch: ProjectMutationPatch): Promise<boolean>
  createTag(tag: CardTag): Promise<boolean>
  moveTag(id: string, target: string, placement: import('../../shared/types/tag').TagPlacement): Promise<CardTag>
  patchTag(tagId: string, patch: TagMutationPatch): Promise<boolean>
  permanentlyDelete(type: 'project' | 'board' | 'card' | 'habit' | 'tag', id: string): Promise<boolean>
  saveCardContent(cardId: string, content: string): Promise<BoardCard>
  /** Last-chance unload flush; implementations may synchronously cross the platform boundary. */
  flushCardContent(cardId: string, content: string): boolean
  noteLibrary: (query: import('../../shared/noteLibrary').LibraryQuery) => Promise<import('../../shared/noteLibrary').LibraryEntry[]>
  exportNotes: (query: import('../../shared/noteLibrary').NoteExport) => Promise<number | null>
  saveNoteImage(bytes: Uint8Array, mimeType: string): Promise<string>
  loadNotesOutlineFolds(projectId: string): Promise<import('../../shared/types').NotesOutlineFolds>
  saveNotesOutlineFolds(projectId: string, folds: import('../../shared/types').NotesOutlineFolds): Promise<boolean>
  loadNoteBlockFolds(noteId: string): Promise<string[]>
  saveNoteBlockFolds(noteId: string, blockIds: string[]): Promise<boolean>
  loadRecentNoteReferences(): Promise<NoteReferenceTarget[]>
  saveRecentNoteReferences(targets: NoteReferenceTarget[]): Promise<boolean>
  readNoteJournal(id: string): Promise<{ scope: string; data: string | null } | null>
  writeNoteJournal(id: string, scope: string, data: string | null): Promise<void>
  loadNoteDocument(noteId: string): Promise<StoredNoteDocument>
  loadNoteVersions(noteId: string, cursor?: { createdAt: string; id: string } | null, limit?: number): Promise<NoteVersionPage>
  createNoteVersion(noteId: string, name?: string | null): Promise<NoteVersion>
  restoreNoteVersion(noteId: string, versionId: string): Promise<StoredNoteDocument>
  setNoteVersionPinned(noteId: string, versionId: string, pinned: boolean): Promise<boolean>
  deleteNoteVersion(noteId: string, versionId: string): Promise<boolean>
  searchNoteReferenceTargets(query: string, limit?: number): Promise<NoteReferenceTarget[]>
  loadEntityBacklinks(targetType: 'note' | 'note_block' | 'card', targetId: string): Promise<EntityBacklink[]>
  loadCardReferences(cardId: string): Promise<CardReference[]>
  resolveReferenceTarget(targetType: 'note' | 'note_block' | 'card', targetId: string): Promise<ReferenceTargetLocation | null>
  addCardReference(cardId: string, targetType: 'note' | 'note_block' | 'card', targetId: string,
    kind?: CardReference['kind']): Promise<boolean>
  removeCardReference(cardId: string, targetType: 'note' | 'note_block' | 'card', targetId: string,
    kind?: CardReference['kind']): Promise<boolean>
  saveNoteBlockDocument(noteId: string, input: SaveNoteBlockDocumentInput, editorSession?: object): Promise<import('../../shared/types').SavedNoteDocument>
  flushNoteBlockDocument(noteId: string, input: SaveNoteBlockDocumentInput): boolean
  saveProjectLifecycle(projectId: string, archivedAt: string | null, deletedAt: string | null): Promise<boolean>
  createCards(cards: BoardCard[]): Promise<boolean>
  applyCardMutationBatch(batch: CardMutationBatch): Promise<CardMutationBatchResult>
  applyWorkspaceMutationBatch(batch: WorkspaceMutationBatch): Promise<WorkspaceMutationBatchResult>
  createNotes(command: CreateNotesCommand): Promise<import('../../shared/types').NoteSnapshot[]>
  moveNote(command: MoveNoteCommand, residentIds: string[]): Promise<MoveNoteResult & { refreshed: import('../../shared/types').NoteSnapshot[] }>
  loadNoteHomeIds(projectId: string): Promise<string[]>
  loadNoteOutlinePage(query: NoteOutlineQuery): Promise<import('../../shared/types').NoteOutlinePage>
  updateNoteMetadata(noteId: string, command: NoteMetadataCommand, expectedVersion: number): Promise<NoteMetadataResult>
  patchCard(cardId: string, patch: CardMutationPatch, expectedVersion?: number): Promise<CardMutationResult>
  deleteCards(cardIds: string[]): Promise<boolean>
  finishCompletedCardFocus(id: string, sessionId: string | undefined, endsAt: number): Promise<'recorded' | 'short' | 'stale'>
  recordFocusCredit(record: FocusRecord): Promise<boolean>
  searchFocusAllocationTargets(query: string, projectIds: string[], limit?: number, boardId?: string | null, offset?: number): Promise<import('../../shared/types').FocusAllocationTarget[]>
  assignGlobalFocusRecord(recordId: string, targetType: 'project' | 'board' | 'card', targetId: string): Promise<FocusRecord>
  saveCardPositions(positions: Array<{ id: string; boardId: string; parentId: string | null; sort: number }>): Promise<boolean>
  saveNavigation(lastProjectId: string | null, lastView: BoardState['lastView'], closedProjectIds?: string[], pinnedProjectIds?: string[]): Promise<boolean>
  patchViewSettings(settings: Partial<BoardState['tagViewSettings']>): Promise<boolean>
  patchPageFocusTarget(pageKey: string, target: BoardState['pageFilterSettings']['pageFocusTargets'][string] | null): Promise<boolean>
  savePageNavigation(navigation: { selectedTagId?: string | null }): Promise<boolean>
  patchPageFilterSettings(patch: Partial<BoardState['pageFilterSettings']>): Promise<boolean>
  /** Drain submitted mutations; reject while a failed write has not been successfully retried. */
  flushPendingWrites(): Promise<void>
}
