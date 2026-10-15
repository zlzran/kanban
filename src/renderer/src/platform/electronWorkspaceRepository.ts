import type { WorkspaceRepository } from '../../../application/ports/WorkspaceRepository'
import type { BoardCard, BoardState, SaveNoteBlockDocumentInput, StoredNoteDocument } from '../../../shared/types'

export const WORKSPACE_MUTATED_EVENT = 'cardex:workspace-mutated'
export interface WorkspaceMutationDetail {
  cardIds?: string[]
  deletedCardIds?: string[]
  boardIds?: string[]
  affectsExecution?: boolean
}

const pendingWrites = new Set<Promise<unknown>>()
const cardWriteTails = new Map<string, Promise<BoardCard>>()
// React indexes intentionally update asynchronously. Keep the last
// authoritative entity returned by SQLite so a subsequent narrow write on the
// same card never falls back to a stale renderer recordVersion merely because
// the previous write's promise has already left the active tail map.
const latestWrittenCards = new Map<string, BoardCard>()
const noteWriteTails = new Map<string, Promise<StoredNoteDocument>>()

function trackWrite<T>(write: Promise<T>): Promise<T> {
  pendingWrites.add(write)
  void write.finally(() => pendingWrites.delete(write)).catch(() => undefined)
  return write
}

async function flushPendingWrites(): Promise<void> {
  while (pendingWrites.size) await Promise.allSettled([...pendingWrites])
}

function publishCardMutation(card: BoardCard): BoardCard {
  const previous = latestWrittenCards.get(card.id)
  if (!previous || (card.recordVersion || 0) >= (previous.recordVersion || 0)) latestWrittenCards.set(card.id, card)
  window.dispatchEvent(new CustomEvent<BoardCard>('cardex:card-mutated', { detail: card }))
  window.dispatchEvent(new CustomEvent<WorkspaceMutationDetail>(WORKSPACE_MUTATED_EVENT, {
    detail: { cardIds: [card.id], boardIds: [card.boardId], affectsExecution: true }
  }))
  return card
}

function publishWorkspaceMutation(detail: WorkspaceMutationDetail): void {
  window.dispatchEvent(new CustomEvent<WorkspaceMutationDetail>(WORKSPACE_MUTATED_EVENT, { detail }))
}

function enqueueCardWrite<T>(
  cardId: string,
  write: (latest: BoardCard | undefined) => Promise<T>,
  cardFromResult: (result: T) => BoardCard
): Promise<T> {
  const previous = cardWriteTails.get(cardId)
  const operation = previous
    ? previous.catch(() => undefined).then((latest) => write(latest))
    : write(latestWrittenCards.get(cardId))
  const tracked = trackWrite(operation)
  const tail = tracked.then((result) => publishCardMutation(cardFromResult(result)))
  cardWriteTails.set(cardId, tail)
  void tail.finally(() => {
    if (cardWriteTails.get(cardId) === tail) cardWriteTails.delete(cardId)
  }).catch(() => undefined)
  return tracked
}

function enqueueNoteDocumentWrite(noteId: string, input: SaveNoteBlockDocumentInput): Promise<StoredNoteDocument> {
  const previous = noteWriteTails.get(noteId)
  const operation = previous
    ? previous.catch(() => undefined).then((latest) => window.api.saveNoteBlockDocument(noteId, {
      ...input,
      ...(latest ? { expectedRevision: latest.revision } : {})
    }))
    : window.api.saveNoteBlockDocument(noteId, input)
  const tracked = trackWrite(operation)
  noteWriteTails.set(noteId, tracked)
  void tracked.finally(() => {
    if (noteWriteTails.get(noteId) === tracked) noteWriteTails.delete(noteId)
  }).catch(() => undefined)
  return tracked
}

/** The only renderer adapter that translates workspace persistence to Electron IPC. */
export const workspaceRepository: WorkspaceRepository = {
  load: () => window.api.loadBoards() as Promise<BoardState>,
  saveVisitHistory: (history) => trackWrite(window.api.saveVisitHistory(history)),
  loadProjectBoardShells: (projectId) => window.api.loadProjectBoardShells(projectId),
  loadBoardCardPage: (boardId, cursor, limit, query) => window.api.loadBoardCardPage(boardId, cursor, limit, query),
  loadCardChildren: (parentId, cursor, limit, query) => window.api.loadCardChildren(parentId, cursor, limit, query),
  loadNoteTaskGroups: (boardId, now) => window.api.loadNoteTaskGroups(boardId, now),
  loadNoteTaskGroupCards: (noteId, boardId, cursor, limit, query) => window.api.loadNoteTaskGroupCards(noteId, boardId, cursor, limit, query),
  search: (query, filters, cursor, limit) => window.api.searchWorkspace(query, filters, cursor, limit),
  loadCardContext: (cardId) => window.api.loadCardContext(cardId),
  loadCardExecutionContext: (cardId) => window.api.loadCardExecutionContext(cardId),
  loadCardExecutionContexts: (cardIds) => window.api.loadCardExecutionContexts(cardIds),
  loadCardEntities: (cardIds) => window.api.loadCardEntities(cardIds),
  loadCardHierarchySummary: (cardId) => window.api.loadCardHierarchySummary(cardId),
  loadCardHierarchyStatistics: (cardIds, now) => window.api.loadCardHierarchyStatistics(cardIds, now),
  loadBoardStatistics: (boardIds) => window.api.loadBoardStatistics(boardIds),
  hasActiveProjectNotes: (projectId) => window.api.hasActiveProjectNotes(projectId),
  loadWorkspaceSummary: () => window.api.loadWorkspaceSummary(),
  loadSyncStatus: () => window.api.loadSyncStatus(),
  loadSyncConflicts: (limit) => window.api.loadSyncConflicts(limit),
  resolveSyncConflict: (id, resolution) => trackWrite(window.api.resolveSyncConflict(id, resolution)),
  loadDueRecurrenceContexts: (at) => window.api.loadDueRecurrenceContexts(at),
  getRecurrenceSchedulerMode: () => window.api.getRecurrenceSchedulerMode(),
  listDueRecurrenceRules: (at) => window.api.listDueRecurrenceRules(at),
  expandRecurrenceRule: (cardId, at) => trackWrite(window.api.expandRecurrenceRule(cardId, at)),
  loadDataManagementPage: (lifecycle, limit, locate) => window.api.loadDataManagementPage(lifecycle, limit, locate),
  loadPermanentDeletionImpact: (type, id) => window.api.loadPermanentDeletionImpact(type, id),
  loadFocusStatistics: (projectIds, todayStart, weekStart, monthStart, yearStart) => window.api.loadFocusStatistics(projectIds, todayStart, weekStart, monthStart, yearStart),
  loadGlobalFocusStatistics: () => window.api.loadGlobalFocusStatistics(),
  loadTaskStatistics: (projectIds, now, todayStart, weekStart, monthStart, yearStart) => window.api.loadTaskStatistics(projectIds, now, todayStart, weekStart, monthStart, yearStart),
  loadHabitStatistics: (projectIds, todayStart, weekStart, monthStart, yearStart) => window.api.loadHabitStatistics(projectIds, todayStart, weekStart, monthStart, yearStart),
  loadCardReminderSettings: (cardId) => window.api.loadCardReminderSettings(cardId),
  saveCardReminderSettings: (cardId, specs) => trackWrite(window.api.saveCardReminderSettings(cardId, specs)),
  loadHabitPage: (start, end, projectIds, statisticsRange, statisticsEnd) => window.api.loadHabitPage(start, end, projectIds, statisticsRange, statisticsEnd),
  createHabit: (input) => trackWrite(window.api.createHabit(input)),
  updateHabit: (id, input) => trackWrite(window.api.updateHabit(id, input)),
  archiveHabit: (id) => trackWrite(window.api.archiveHabit(id)),
  deleteHabit: (id) => trackWrite(window.api.deleteHabit(id)),
  setHabitCheckin: (habitId, date, value, note) => trackWrite(window.api.setHabitCheckin(habitId, date, value, note)),
  loadOverdueCards: (query, cursor, limit) => window.api.loadOverdueCards(query, cursor, limit),
  loadImportantCards: (query, cursor, limit) => window.api.loadImportantCards(query, cursor, limit),
  loadNowCards: (query, limit) => window.api.loadNowCards(query, limit),
  loadScheduleCards: (query, cursor, limit) => window.api.loadScheduleCards(query, cursor, limit),
  loadTagCards: (query, cursor, limit) => window.api.loadTagCards(query, cursor, limit),
  loadTagCardCount: (query) => window.api.loadTagCardCount(query),
  loadProjectStatusCards: (query, cursor, limit) => window.api.loadProjectStatusCards(query, cursor, limit),
  loadCalendarCards: (query, cursor, limit) => window.api.loadCalendarCards(query, cursor, limit),
  restoreEntity: (type, id) => trackWrite(window.api.restoreEntity(type, id)).then(async (restored) => {
    if (restored && type === 'card') {
      const cards = await window.api.loadCardEntities([id])
      cards.forEach(publishCardMutation)
    }
    return restored
  }),
  createBoard: (board) => trackWrite(window.api.createBoard(board)),
  patchBoard: (boardId, patch) => trackWrite(window.api.patchBoard(boardId, patch)).then((saved) => {
    if (saved && ('executionMode' in patch || 'status' in patch)) {
      publishWorkspaceMutation({ boardIds: [boardId], affectsExecution: true })
    }
    return saved
  }),
  patchDisplaySettings: (patch) => trackWrite(window.api.patchDisplaySettings(patch)),
  patchInboxSettings: (patch) => trackWrite(window.api.patchInboxSettings(patch)),
  patchImportantSettings: (patch) => trackWrite(window.api.patchImportantSettings(patch)),
  patchAppSetting: (key, patch) => trackWrite(window.api.patchAppSetting(key, patch)),
  createProject: (project) => trackWrite(window.api.createProject(project)),
  patchProject: (projectId, patch) => trackWrite(window.api.patchProject(projectId, patch)),
  createTag: (tag) => trackWrite(window.api.createTag(tag)),
  patchTag: (tagId, patch) => trackWrite(window.api.patchTag(tagId, patch)),
  permanentlyDelete: (type, id) => trackWrite(window.api.permanentlyDelete(type, id)),
  saveCardContent: (cardId, content) => enqueueCardWrite(cardId,
    () => window.api.saveCardContent(cardId, content),
    (card) => card),
  flushCardContent: (cardId, content) => window.api.flushCardContent(cardId, content),
  saveNoteImage: (bytes, mimeType) => trackWrite(window.api.saveNoteImage(bytes, mimeType)),
  loadNotesOutlineFolds: (projectId) => window.api.loadNotesOutlineFolds(projectId),
  saveNotesOutlineFolds: (projectId, folds) => trackWrite(window.api.saveNotesOutlineFolds(projectId, folds)),
  loadNoteBlockFolds: (noteId) => window.api.loadNoteBlockFolds(noteId),
  saveNoteBlockFolds: (noteId, blockIds) => trackWrite(window.api.saveNoteBlockFolds(noteId, blockIds)),
  loadNoteDocument: (noteId) => window.api.loadNoteDocument(noteId),
  loadNoteVersions: (noteId, cursor, limit) => window.api.loadNoteVersions(noteId, cursor, limit),
  createNoteVersion: (noteId, name) => trackWrite(window.api.createNoteVersion(noteId, name)),
  restoreNoteVersion: (noteId, versionId) => trackWrite(window.api.restoreNoteVersion(noteId, versionId)),
  setNoteVersionPinned: (noteId, versionId, pinned) => trackWrite(window.api.setNoteVersionPinned(noteId, versionId, pinned)),
  deleteNoteVersion: (noteId, versionId) => trackWrite(window.api.deleteNoteVersion(noteId, versionId)),
  searchNoteReferenceTargets: (query, limit) => window.api.searchNoteReferenceTargets(query, limit),
  loadEntityBacklinks: (targetType, targetId) => window.api.loadEntityBacklinks(targetType, targetId),
  loadCardReferences: (cardId) => window.api.loadCardReferences(cardId),
  resolveReferenceTarget: (targetType, targetId) => window.api.resolveReferenceTarget(targetType, targetId),
  addCardReference: (cardId, targetType, targetId, kind) => trackWrite(window.api.addCardReference(cardId, targetType, targetId, kind)),
  removeCardReference: (cardId, targetType, targetId, kind) => trackWrite(window.api.removeCardReference(cardId, targetType, targetId, kind)),
  saveNoteBlockDocument: (noteId, input) => enqueueNoteDocumentWrite(noteId, input),
  flushNoteBlockDocument: (noteId, input) => window.api.flushNoteBlockDocument(noteId, input),
  saveProjectLifecycle: (projectId, archivedAt, deletedAt) => trackWrite(window.api.saveProjectLifecycle(projectId, archivedAt, deletedAt)),
  createCards: (cards) => {
    const created = trackWrite(window.api.createCards(cards))
    for (const card of cards) {
      const tail = created.then(() => publishCardMutation({
        ...card,
        recordVersion: Math.max(1, card.recordVersion || 1),
        syncRevision: Math.max(0, card.syncRevision || 0)
      }))
      cardWriteTails.set(card.id, tail)
      void tail.finally(() => {
        if (cardWriteTails.get(card.id) === tail) cardWriteTails.delete(card.id)
      }).catch(() => undefined)
    }
    return created.then((result) => {
      for (const card of cards) if (card.cardType === 'note' || card.kind === 'note') {
        window.dispatchEvent(new CustomEvent('cardex:note-editor-mode-changed', { detail: { noteId: card.id } }))
      }
      return result
    })
  },
  patchCard: (cardId, patch, expectedVersion) => enqueueCardWrite(cardId,
    (latest) => window.api.patchCard(cardId, patch, latest?.recordVersion || expectedVersion),
    (result) => result.card).then((result) => {
      if (result.sourceNoteRevision !== undefined && result.card.sourceNoteId) {
        window.dispatchEvent(new CustomEvent('cardex:source-note-synced', { detail: {
          noteId: result.card.sourceNoteId, revision: result.sourceNoteRevision
        } }))
      }
      return result
    }),
  deleteCards: (cardIds) => trackWrite(window.api.deleteCards(cardIds)).then((deleted) => {
    if (deleted && cardIds.length) {
      for (const cardId of cardIds) latestWrittenCards.delete(cardId)
      publishWorkspaceMutation({ deletedCardIds: [...new Set(cardIds)], affectsExecution: true })
    }
    return deleted
  }),
  recordFocusCredit: (record) => trackWrite(window.api.recordFocusCredit(record)),
  searchFocusAllocationTargets: (query, projectIds, limit, boardId, offset) => window.api.searchFocusAllocationTargets(query, projectIds, limit, boardId, offset),
  assignGlobalFocusRecord: (recordId, targetType, targetId) => trackWrite(window.api.assignGlobalFocusRecord(recordId, targetType, targetId)),
  saveCardPositions: (positions) => trackWrite((async () => {
    const saved = await window.api.saveCardPositions(positions)
    if (!saved || !positions.length) return saved
    // Position changes can alter derived execution state for the moved card,
    // its descendants, and sequential siblings without changing their stored
    // status. Publish the authoritative moved entities so bounded query
    // surfaces invalidate execution-context and placement caches immediately.
    const cardIds = [...new Set(positions.map((position) => position.id))]
    const boardIds = [...new Set(positions.map((position) => position.boardId))]
    publishWorkspaceMutation({ cardIds, boardIds, affectsExecution: true })
    // Refreshing cached projections is supplementary to the committed write.
    // A transient read failure must never turn a successful reorder into a
    // user-facing save failure. The scoped invalidation above is sufficient
    // to make execution contexts reload; authoritative entities follow when
    // this narrow read succeeds.
    void window.api.loadCardEntities(cardIds).then((cards) => {
      cards.forEach(publishCardMutation)
    }).catch((error) => console.error('刷新卡片位置缓存失败', error))
    return saved
  })()),
  saveNavigation: (lastProjectId, lastView) => trackWrite(window.api.saveNavigation(lastProjectId, lastView)),
  patchViewSettings: (settings) => trackWrite(window.api.patchViewSettings(settings)),
  patchPageFocusTarget: (pageKey, target) => trackWrite(window.api.patchPageFocusTarget(pageKey, target)),
  savePageNavigation: (navigation) => trackWrite(window.api.savePageNavigation(navigation)),
  patchPageFilterSettings: (patch) => trackWrite(window.api.patchPageFilterSettings(patch)),
  flushPendingWrites
}
