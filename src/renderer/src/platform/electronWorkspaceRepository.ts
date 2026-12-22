import type { WorkspaceRepository } from '../../../application/ports/WorkspaceRepository'
import { WriteBarrier } from '../../../application/workspace/WriteBarrier'
import type { BoardCard, BoardState, CardMutationBatch, CardMutationBatchResult, SaveNoteBlockDocumentInput, StoredNoteDocument, WorkspaceMutationBatchResult } from '../../../shared/types'

const writeBarrier = new WriteBarrier()
let workspaceGeneration = 0

/** Check both before publishing async results and inside deferred React updates. */
export function captureWorkspaceGuard(): () => boolean {
  const generation = workspaceGeneration
  return () => generation === workspaceGeneration
}

const cardWriteTails = new Map<string, Promise<BoardCard | undefined>>()
// React indexes intentionally update asynchronously. Keep the last
// authoritative entity returned by SQLite so a subsequent narrow write on the
// same card never falls back to a stale renderer recordVersion merely because
// the previous write's promise has already left the active tail map.
const latestWrittenCards = new Map<string, BoardCard>()
const noteWriteTails = new Map<string, Promise<StoredNoteDocument>>()
const latestWrittenNoteRevisions = new Map<string, number>()

function trackWrite<T>(write: Promise<T>, key?: string): Promise<T> {
  return writeBarrier.track(write, key)
}

function trackFieldWrite<T>(write: Promise<T>, entity: string, patch: object): Promise<T> {
  return writeBarrier.trackFields(write, entity, Object.keys(patch))
}

async function flushPendingWrites(): Promise<void> {
  await writeBarrier.drain()
}

/** Call only after pending writes have drained and the active database changed. */
export function resetWorkspaceWriteCache(): void {
  workspaceGeneration++
  latestWrittenCards.clear()
  latestWrittenNoteRevisions.clear()
  cardWriteTails.clear()
  noteWriteTails.clear()
  window.dispatchEvent(new Event('yishankanban:workspace-switched'))
}

function rememberCommittedCard(card: BoardCard, generation = workspaceGeneration): BoardCard {
  if (generation !== workspaceGeneration) return card
  const previous = latestWrittenCards.get(card.id)
  if (!previous || (card.recordVersion || 0) >= (previous.recordVersion || 0)) latestWrittenCards.set(card.id, card)
  return card
}

function publishCommittedCards(cards: BoardCard[], generation = workspaceGeneration): void {
  if (generation !== workspaceGeneration || !cards.length) return
  window.dispatchEvent(new CustomEvent<BoardCard[]>('yishankanban:card-entities-refreshed', { detail: cards }))
}

// Reserve all affected ids together. A subsequent edit waits for the new
// version, but the optional refresh is not part of the durable write barrier.
function enqueueStructuralWrite(ids: string[], kind: 'positions' | 'delete-cards', write: () => Promise<boolean>): Promise<boolean> {
  const generation = workspaceGeneration
  const keys = [...new Set(ids)].sort()
  const previous = keys.map(id => cardWriteTails.get(id)).filter(Boolean)
  const committed = trackWrite(Promise.allSettled(previous).then(() =>
    generation === workspaceGeneration ? write() : false), kind + ':' + keys.join(','))
  if (!keys.length) return committed
  const refreshed = committed.then(async saved => {
    if (!saved || generation !== workspaceGeneration) return
    if (kind === 'delete-cards') {
      for (const id of keys) {
        latestWrittenCards.delete(id)
        latestWrittenNoteRevisions.delete(id)
      }
      return
    }
    for (let i = 0; i < keys.length && generation === workspaceGeneration; i += 500) {
      try {
        const cards = await window.api.loadCardEntities(keys.slice(i, i + 500))
        for (const card of cards) rememberCommittedCard(card, generation)
        publishCommittedCards(cards, generation)
      } catch (error) {
        console.error('刷新卡片位置缓存失败', error)
      }
    }
  })
  for (const id of keys) {
    const tail = refreshed.then(() => generation === workspaceGeneration ? latestWrittenCards.get(id) : undefined)
    cardWriteTails.set(id, tail)
    void tail.finally(() => {
      if (cardWriteTails.get(id) === tail) cardWriteTails.delete(id)
    }).catch(() => undefined)
  }
  return committed
}

function enqueueCardWrite<T>(
  cardId: string,
  write: (latest: BoardCard | undefined) => Promise<T>,
  cardFromResult: (result: T) => BoardCard,
  fields: string[],
  applied: (result: T) => boolean = () => true
): Promise<T> {
  const generation = workspaceGeneration
  const previous = cardWriteTails.get(cardId)
  const operation = previous
    ? previous.catch(() => undefined).then(() => write(latestWrittenCards.get(cardId)))
    : write(latestWrittenCards.get(cardId))
  // A conflict returns the remote entity for reconciliation. It is not a
  // successful save and must not authorize a queued edit of that revision.
  const verified = operation.then(result => {
    if (!applied(result)) throw new Error('Uncommitted card fields')
    return result
  })
  const tracked = writeBarrier.trackFields(verified, `card:${cardId}`, fields)
  const tail = tracked.then((result) => generation === workspaceGeneration
    ? rememberCommittedCard(cardFromResult(result)) : cardFromResult(result))
  cardWriteTails.set(cardId, tail)
  void tail.finally(() => {
    if (cardWriteTails.get(cardId) === tail) cardWriteTails.delete(cardId)
  }).catch(() => undefined)
  return operation.then((result) => {
    publishCommittedCards([cardFromResult(result)], generation)
    return result
  })
}

// A duplicate editor's successful save cannot advance a dirty draft.
const editorRevisions = new WeakMap<object, { generation: number; noteId: string; revision: number }>()

function enqueueNoteDocumentWrite(noteId: string, input: SaveNoteBlockDocumentInput, editorSession?: object): Promise<StoredNoteDocument> {
  const generation = workspaceGeneration
  const previous = noteWriteTails.get(noteId)
  const previousCardWrite = cardWriteTails.get(noteId)
  const ready = Promise.all([
    previous?.catch(() => undefined),
    previousCardWrite?.catch(() => undefined)
  ])
  const operation = ready.then(([latest]) => {
    if (generation !== workspaceGeneration) throw new Error('Workspace changed')
    const own = editorSession && editorRevisions.get(editorSession)
    const committed = editorSession
      ? own && own.noteId === noteId && own.generation === generation ? own.revision : undefined
      : latest?.revision ?? latestWrittenNoteRevisions.get(noteId)
    const expectedRevision = committed === undefined ? input.expectedRevision : Math.max(committed, input.expectedRevision ?? 0)
    return window.api.saveNoteBlockDocument(noteId, { ...input, expectedRevision })
  })
  const tracked = trackWrite(operation, `note:${noteId}`)
  noteWriteTails.set(noteId, tracked)
  void tracked.finally(() => {
    if (noteWriteTails.get(noteId) === tracked) noteWriteTails.delete(noteId)
  }).catch(() => undefined)
  const cardTail = tracked.then((saved) => {
    if (!saved.card) throw new Error('Saved note did not return its owning card')
    return generation === workspaceGeneration ? rememberCommittedCard(saved.card) : saved.card
  })
  cardWriteTails.set(noteId, cardTail)
  void cardTail.finally(() => {
    if (cardWriteTails.get(noteId) === cardTail) cardWriteTails.delete(noteId)
  }).catch(() => undefined)
  return tracked.then((saved) => {
    if (generation === workspaceGeneration) {
      if (editorSession) editorRevisions.set(editorSession, { generation, noteId, revision: saved.revision })
      latestWrittenNoteRevisions.set(noteId, saved.revision)
      window.dispatchEvent(new CustomEvent('yishankanban:note-document-saved', {
        detail: { noteId, revision: saved.revision }
      }))
    }
    if (saved.card) publishCommittedCards([saved.card], generation)
    return saved
  })
}

async function loadNoteDocument(noteId: string): Promise<StoredNoteDocument> {
  const generation = workspaceGeneration
  const document = await window.api.loadNoteDocument(noteId)
  if (generation === workspaceGeneration) latestWrittenNoteRevisions.set(noteId, document.revision)
  return document
}

function enqueueCardBatchWrite<T extends CardMutationBatchResult>(
  batch: CardMutationBatch,
  write: () => Promise<T>,
  keyPrefix = 'card-batch'
): Promise<T> {
  const generation = workspaceGeneration
  const cardIds = [...new Set([
    ...batch.patches.map((item) => item.cardId),
    ...batch.creates.map((card) => card.id),
    ...(batch.deletes || []),
    ...(batch.positions || []).map((position) => position.id)
  ])]
  const previous = cardIds.map((id) => cardWriteTails.get(id)).filter((tail): tail is Promise<BoardCard | undefined> => Boolean(tail))
  const operation = Promise.all(previous.map((tail) => tail.catch(() => undefined)))
    .then(() => {
      if (generation !== workspaceGeneration) throw new Error('Workspace changed')
      return write()
    })
  const tracked = trackWrite(operation, JSON.stringify([keyPrefix, cardIds.sort(),
    batch.patches.map(item => [item.cardId, Object.keys(item.patch).sort()]),
    batch.creates.map(card => card.id), batch.deletes, batch.positions?.map(item => item.id)]))
  // All ids in the transaction share one completion. Index returned rows
  // once, then let each queued edit consult the committed version cache.
  const tail = tracked.then(result => {
    if (generation === workspaceGeneration) {
      const deleted = new Set(result.deletedIds)
      for (const id of deleted) latestWrittenCards.delete(id)
      for (const card of result.cards) {
        if (!deleted.has(card.id)) rememberCommittedCard(card, generation)
      }
    }
    return undefined
  })
  for (const id of cardIds) cardWriteTails.set(id, tail)
  void tail.finally(() => {
    for (const id of cardIds) if (cardWriteTails.get(id) === tail) cardWriteTails.delete(id)
  }).catch(() => undefined)
  return tracked.then((result) => {
    if (generation !== workspaceGeneration) return result
    publishCommittedCards(result.cards, generation)
    for (const item of result.sourceNoteRevisions) {
      window.dispatchEvent(new CustomEvent('yishankanban:source-note-synced', { detail: {
        noteId: item.noteId, revision: item.revision
      } }))
    }
    return result
  })
}

function enqueueCardMutationBatch(batch: CardMutationBatch): Promise<CardMutationBatchResult> {
  return enqueueCardBatchWrite(batch, () => window.api.applyCardMutationBatch(batch))
}

/** The only renderer adapter that translates workspace persistence to Electron IPC. */
export const workspaceRepository: WorkspaceRepository = {
  load: () => window.api.loadBoards() as Promise<BoardState>,
  saveVisitHistory: (history) => trackWrite(window.api.saveVisitHistory(history), 'visit-history'),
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
  resolveSyncConflict: (id, resolution) => trackWrite(window.api.resolveSyncConflict(id, resolution), `sync-conflict:${id}`),
  loadDueRecurrenceContexts: (at) => window.api.loadDueRecurrenceContexts(at),
  getRecurrenceSchedulerMode: () => window.api.getRecurrenceSchedulerMode(),
  listDueRecurrenceRules: (at) => window.api.listDueRecurrenceRules(at),
  expandRecurrenceRule: (cardId, at) => trackWrite(window.api.expandRecurrenceRule(cardId, at), `recurrence:${cardId}`),
  loadDataManagementPage: (lifecycle, limit, locate) => window.api.loadDataManagementPage(lifecycle, limit, locate),
  loadPermanentDeletionImpact: (type, id) => window.api.loadPermanentDeletionImpact(type, id),
  loadFocusStatistics: (projectIds, todayStart, weekStart, monthStart, yearStart) => window.api.loadFocusStatistics(projectIds, todayStart, weekStart, monthStart, yearStart),
  loadGlobalFocusStatistics: () => window.api.loadGlobalFocusStatistics(),
  loadTaskStatistics: (projectIds, now, todayStart, weekStart, monthStart, yearStart) => window.api.loadTaskStatistics(projectIds, now, todayStart, weekStart, monthStart, yearStart),
  loadHabitStatistics: (projectIds, todayStart, weekStart, monthStart, yearStart) => window.api.loadHabitStatistics(projectIds, todayStart, weekStart, monthStart, yearStart),
  loadCardReminderSettings: (cardId) => window.api.loadCardReminderSettings(cardId),
  saveCardReminderSettings: (cardId, specs) => trackWrite(window.api.saveCardReminderSettings(cardId, specs), `reminders:${cardId}`),
  loadHabitPage: (start, end, projectIds, statisticsRange, statisticsEnd) => window.api.loadHabitPage(start, end, projectIds, statisticsRange, statisticsEnd),
  createHabit: (input) => trackWrite(window.api.createHabit(input), `create-habit:${JSON.stringify(input)}`),
  updateHabit: (id, input) => trackFieldWrite(window.api.updateHabit(id, input), `habit:${id}`, input),
  archiveHabit: (id) => trackWrite(window.api.archiveHabit(id), `archive-habit:${id}`),
  deleteHabit: (id) => trackWrite(window.api.deleteHabit(id), `delete-habit:${id}`),
  setHabitCheckin: (habitId, date, value, note) => trackWrite(window.api.setHabitCheckin(habitId, date, value, note), `habit-checkin:${habitId}:${date}`),
  loadOverdueCards: (query, cursor, limit) => window.api.loadOverdueCards(query, cursor, limit),
  loadImportantCards: (query, cursor, limit) => window.api.loadImportantCards(query, cursor, limit),
  loadNowCards: (query, limit) => window.api.loadNowCards(query, limit),
  loadScheduleCards: (query, cursor, limit) => window.api.loadScheduleCards(query, cursor, limit),
  loadTagCards: (query, cursor, limit) => window.api.loadTagCards(query, cursor, limit),
  loadTagCardCount: (query) => window.api.loadTagCardCount(query),
  loadProjectStatusCards: (query, cursor, limit) => window.api.loadProjectStatusCards(query, cursor, limit),
  loadCalendarCards: (query, cursor, limit) => window.api.loadCalendarCards(query, cursor, limit),
  restoreEntity: (type, id) => trackWrite(window.api.restoreEntity(type, id), `restore:${type}:${id}`),
  createBoard: (board) => trackWrite(window.api.createBoard(board), `create-board:${board.id}`),
  patchBoard: (boardId, patch) => trackFieldWrite(window.api.patchBoard(boardId, patch), `board:${boardId}`, patch),
  patchDisplaySettings: (patch) => trackFieldWrite(window.api.patchDisplaySettings(patch), `display`, patch),
  patchInboxSettings: (patch) => trackFieldWrite(window.api.patchInboxSettings(patch), `inbox`, patch),
  patchImportantSettings: (patch) => trackFieldWrite(window.api.patchImportantSettings(patch), `important`, patch),
  patchAppSetting: (key, patch) => trackFieldWrite(window.api.patchAppSetting(key, patch), `setting:${key}`, patch),
  createProject: (project) => trackWrite(window.api.createProject(project), `create-project:${project.id}`),
  patchProject: (projectId, patch) => trackFieldWrite(window.api.patchProject(projectId, patch), `project:${projectId}`, patch),
  createTag: (tag) => trackWrite(window.api.createTag(tag), `create-tag:${tag.id}`),
  patchTag: (tagId, patch) => trackFieldWrite(window.api.patchTag(tagId, patch), `tag:${tagId}`, patch),
  permanentlyDelete: (type, id) => trackWrite(window.api.permanentlyDelete(type, id), `permanent-delete:${type}:${id}`),
  saveCardContent: (cardId, content) => enqueueCardWrite(cardId,
    () => window.api.saveCardContent(cardId, content),
    (card) => card, ['content']),
  flushCardContent: (cardId, content) => window.api.flushCardContent(cardId, content),
  saveNoteImage: (bytes, mimeType) => trackWrite(window.api.saveNoteImage(bytes, mimeType)),
  loadNotesOutlineFolds: (projectId) => window.api.loadNotesOutlineFolds(projectId),
  saveNotesOutlineFolds: (projectId, folds) => trackWrite(window.api.saveNotesOutlineFolds(projectId, folds), `outline-folds:${projectId}`),
  loadNoteBlockFolds: (noteId) => window.api.loadNoteBlockFolds(noteId),
  saveNoteBlockFolds: (noteId, blockIds) => trackWrite(window.api.saveNoteBlockFolds(noteId, blockIds), `block-folds:${noteId}`),
  loadRecentNoteReferences: () => window.api.loadRecentNoteReferences(),
  saveRecentNoteReferences: (targets) => trackWrite(window.api.saveRecentNoteReferences(targets), 'recent-note-references'),
  loadNoteDocument,
  loadNoteVersions: (noteId, cursor, limit) => window.api.loadNoteVersions(noteId, cursor, limit),
  createNoteVersion: (noteId, name) => trackWrite(window.api.createNoteVersion(noteId, name), `create-note-version:${noteId}:${name}`),
  restoreNoteVersion: (noteId, versionId) => trackWrite(window.api.restoreNoteVersion(noteId, versionId), `restore-note-version:${noteId}:${versionId}`),
  setNoteVersionPinned: (noteId, versionId, pinned) => trackWrite(window.api.setNoteVersionPinned(noteId, versionId, pinned), `pin-note-version:${noteId}:${versionId}`),
  deleteNoteVersion: (noteId, versionId) => trackWrite(window.api.deleteNoteVersion(noteId, versionId), `delete-note-version:${noteId}:${versionId}`),
  searchNoteReferenceTargets: (query, limit) => window.api.searchNoteReferenceTargets(query, limit),
  loadEntityBacklinks: (targetType, targetId) => window.api.loadEntityBacklinks(targetType, targetId),
  loadCardReferences: (cardId) => window.api.loadCardReferences(cardId),
  resolveReferenceTarget: (targetType, targetId) => window.api.resolveReferenceTarget(targetType, targetId),
  addCardReference: (cardId, targetType, targetId, kind) => trackWrite(window.api.addCardReference(cardId, targetType, targetId, kind), `add-reference:${cardId}:${targetType}:${targetId}`),
  removeCardReference: (cardId, targetType, targetId, kind) => trackWrite(window.api.removeCardReference(cardId, targetType, targetId, kind), `remove-reference:${cardId}:${targetType}:${targetId}`),
  saveNoteBlockDocument: enqueueNoteDocumentWrite,
  flushNoteBlockDocument: (noteId, input) => window.api.flushNoteBlockDocument(noteId, input),
  saveProjectLifecycle: (projectId, archivedAt, deletedAt) => trackWrite(window.api.saveProjectLifecycle(projectId, archivedAt, deletedAt), `project-lifecycle:${projectId}`),
  createCards: (cards) => {
    const generation = workspaceGeneration
    const created = trackWrite(window.api.createCards(cards), `create-cards:${cards.map((card) => card.id).sort().join(',')}`)
    for (const card of cards) {
      const tail = created.then(() => rememberCommittedCard({
        ...card,
        recordVersion: Math.max(1, card.recordVersion || 1),
        syncRevision: Math.max(0, card.syncRevision || 0)
      }, generation))
      cardWriteTails.set(card.id, tail)
      void tail.finally(() => {
        if (cardWriteTails.get(card.id) === tail) cardWriteTails.delete(card.id)
      }).catch(() => undefined)
    }
    return created.then((result) => {
      if (generation !== workspaceGeneration) return result
      for (const card of cards) if (card.cardType === 'note' || card.kind === 'note') {
        window.dispatchEvent(new CustomEvent('yishankanban:note-editor-mode-changed', { detail: { noteId: card.id } }))
      }
      return result
    })
  },
  applyCardMutationBatch: enqueueCardMutationBatch,
  applyWorkspaceMutationBatch: (batch) => enqueueCardBatchWrite<WorkspaceMutationBatchResult>(
    batch.cards, () => window.api.applyWorkspaceMutationBatch(batch),
    JSON.stringify(['workspace-batch', batch.boards?.map(item => item.boardId), batch.projects?.map(item => item.projectId),
      batch.tags?.map(item => item.tagId), batch.appStates?.map(item => item.key), batch.permanentDeletes,
      batch.boardCreates?.map(item => item.id), batch.projectCreates?.map(item => item.id),
      batch.tagCreates?.map(item => item.id), batch.projectLifecycles?.map(item => item.projectId)])
  ),
  patchCard: (cardId, patch, expectedVersion) => {
    const active = captureWorkspaceGuard()
    return enqueueCardWrite(cardId,
      (latest) => window.api.patchCard(cardId, patch, Math.max(latest?.recordVersion ?? 0, expectedVersion ?? 0) || undefined),
      (result) => result.card, Object.keys(patch), result => result.status !== 'conflict').then((result) => {
      if (active() && result.sourceNoteRevision !== undefined && result.card.sourceNoteId) {
        window.dispatchEvent(new CustomEvent('yishankanban:source-note-synced', { detail: {
          noteId: result.card.sourceNoteId, revision: result.sourceNoteRevision
        } }))
      }
      return result
    })
  },
  deleteCards: (cardIds) => enqueueStructuralWrite(cardIds, 'delete-cards', () => window.api.deleteCards(cardIds)),
  recordFocusCredit: (record) => trackWrite(window.api.recordFocusCredit(record), `focus-credit:${record.id}`),
  searchFocusAllocationTargets: (query, projectIds, limit, boardId, offset) => window.api.searchFocusAllocationTargets(query, projectIds, limit, boardId, offset),
  assignGlobalFocusRecord: (recordId, targetType, targetId) => trackWrite(window.api.assignGlobalFocusRecord(recordId, targetType, targetId), `focus-assignment:${recordId}`),
  saveCardPositions: (positions) => enqueueStructuralWrite(positions.map(item => item.id), 'positions',
    () => window.api.saveCardPositions(positions)),
  saveNavigation: (lastProjectId, lastView) => trackWrite(window.api.saveNavigation(lastProjectId, lastView), 'navigation'),
  patchViewSettings: (settings) => trackFieldWrite(window.api.patchViewSettings(settings), `views`, settings),
  patchPageFocusTarget: (pageKey, target) => trackWrite(window.api.patchPageFocusTarget(pageKey, target), `page-focus:${pageKey}`),
  savePageNavigation: (navigation) => trackFieldWrite(window.api.savePageNavigation(navigation), `page-navigation`, navigation),
  patchPageFilterSettings: (patch) => trackFieldWrite(window.api.patchPageFilterSettings(patch), `page-filter`, patch),
  flushPendingWrites
}
