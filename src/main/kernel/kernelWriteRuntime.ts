import { randomUUID } from 'node:crypto'
import type { ActiveWorkspaceCounts, BoardCard, BoardCardPage, BoardCardPageCursor, BoardCardPageQuery, BoardMetadata, BoardMutationPatch, BoardShell, BoardStatistics, CalendarCardQuery, CardHierarchyStatistics, CardHierarchySummary, CardMutationPatch, CardMutationResult, CardReference, CardTag, DataManagementPage, EntityBacklink, FocusRecord, FocusSession, FocusStatisticsSummary, GlobalCardPage, GlobalCardPageCursor, Habit, HabitCheckin, HabitInput, HabitPage, ImportantCardQuery, NoteBlockDocument, NoteReferenceTarget, OverdueCardQuery, PermanentDeletionImpact, Project, ProjectMutationPatch, ProjectStatusCardQuery, ReferenceTargetLocation, SaveNoteBlockDocumentInput, ScheduleCardQuery, SearchFilterSettings, SearchPage, SearchPageCursor, StoredNoteDocument, TagCardQuery, TagMutationPatch, TaskStatisticsSummary } from '../../shared/types'
import type { CardKernelMutationMetadata } from '../storage'
import type { KernelChangeEvent, KernelTag } from '../../application/kernel/contracts'
import type { KernelCardPosition } from '../../application/kernel/contracts'
import type { KernelFocusCompletion } from '../../application/kernel/contracts'
import type { LocalSyncStore } from '../../application/ports/SyncTransport'
import { startKernel, type RunningKernel } from './kernelProcess'

export interface KernelTagWriteResult {
  success: true
  tag: CardTag
  event: KernelChangeEvent | null
}

export interface KernelWriteRuntimeOptions {
  executable: string
  getWorkspacePath: () => string
  getTagRecordVersion: (tagId: string) => number | null
  getProjectRecordVersion: (projectId: string) => number | null
  getKanbanRecordVersion: (kanbanId: string) => number | null
  getCardMutationMetadata: (cardId: string) => CardKernelMutationMetadata | null
  getHabitRecordVersion: (habitId: string) => number | null
  onEvent?: (event: KernelChangeEvent) => void
}

/** Development-only bridge for the first real Kernel mutation slice. */
export class KernelWriteRuntime {
  private running: RunningKernel | null = null
  private workspacePath: string | null = null

  loadProjectBoardShells(projectId:string):Promise<BoardShell[]>{return this.enqueue(async()=>{const result=await(await this.ensureRunning()).client.listKanbanShells({projectId,includeArchived:false});if(!result.ok)throw kernelMutationError(result.error.code);return result.data.kanbans})}
  async loadBoardCardPage(boardId:string,cursor:BoardCardPageCursor|null,limit:number,query:BoardCardPageQuery):Promise<BoardCardPage>{
    const workspacePath=this.options.getWorkspacePath()
    const result=await(await this.ensureRunning()).client.listRootCards({kanbanId:boardId,cursor,limit,statuses:query.statuses,cardTypes:query.cardTypes,now:kernelTimestamp(query.now)})
    if(workspacePath!==this.options.getWorkspacePath())throw kernelMutationError('workspace_not_open')
    if(!result.ok)throw kernelMutationError(result.error.code)
    return {boardId:result.data.kanbanId,cards:result.data.cards,rootCount:result.data.rootCount,nextCursor:result.data.nextCursor}
  }
  private stopSubscription: (() => void) | null = null
  private tail: Promise<void> = Promise.resolve()
  private starting: Promise<RunningKernel> | null = null
  private recurrenceCursor = ''

  constructor(private readonly options: KernelWriteRuntimeOptions) {}

  loadCalendarCards(query: CalendarCardQuery, cursor: GlobalCardPageCursor | null, limit: number): Promise<GlobalCardPage> {
    return this.enqueue(async () => {
      const result = await (await this.ensureRunning()).client.loadCalendarCards({ ...query, cursor, limit })
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }

  loadScheduleCards(query: ScheduleCardQuery, cursor: GlobalCardPageCursor | null, limit: number): Promise<GlobalCardPage> {
    return this.enqueue(async () => {
      const result = await (await this.ensureRunning()).client.loadScheduleCards({ ...query, anchorDate: query.anchorDate || '', cursor, limit })
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }

  loadOverdueCards(query: OverdueCardQuery, cursor: GlobalCardPageCursor | null, limit: number): Promise<GlobalCardPage> {
    return this.enqueue(async () => {
      const result = await (await this.ensureRunning()).client.loadOverdueCards({ ...query, cursor, limit })
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }
  loadImportantCards(query: ImportantCardQuery, cursor: GlobalCardPageCursor | null, limit: number): Promise<GlobalCardPage> {
    return this.enqueue(async()=>{const result=await(await this.ensureRunning()).client.loadImportantCards({...query,cursor,limit});if(!result.ok)throw kernelMutationError(result.error.code);return result.data})
  }
  loadTagCards(query: TagCardQuery, cursor: GlobalCardPageCursor | null, limit: number): Promise<GlobalCardPage> {
    return this.enqueue(async()=>{const result=await(await this.ensureRunning()).client.loadTagCards({...query,cursor,limit});if(!result.ok)throw kernelMutationError(result.error.code);return result.data})
  }
  countTagCards(query: TagCardQuery): Promise<number> {
    return this.enqueue(async()=>{const result=await(await this.ensureRunning()).client.countTagCards({...query,cursor:null,limit:1});if(!result.ok)throw kernelMutationError(result.error.code);return result.data.count})
  }
  loadProjectStatusCards(query: ProjectStatusCardQuery, cursor: GlobalCardPageCursor | null, limit: number): Promise<GlobalCardPage> {
    return this.enqueue(async () => {
      const result = await (await this.ensureRunning()).client.loadProjectStatusCards({ ...query, cursor, limit })
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }
  searchWorkspace(query: string, filters: SearchFilterSettings, cursor: SearchPageCursor | null, limit: number): Promise<SearchPage> {
    return this.enqueue(async () => {
      const result = await (await this.ensureRunning()).client.searchWorkspace({ query, filters, cursor, limit, now: new Date().toISOString() })
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }
  async loadChildCards(parentId: string, cursor: BoardCardPageCursor | null, limit: number, query: BoardCardPageQuery | null): Promise<BoardCardPage> {
    const workspacePath=this.options.getWorkspacePath()
    const normalizedQuery=query?{...query,now:kernelTimestamp(query.now)}:null
    const result=await(await this.ensureRunning()).client.listChildCards(parentId,{cursor,limit,query:normalizedQuery})
    if(workspacePath!==this.options.getWorkspacePath())throw kernelMutationError('workspace_not_open')
    if(!result.ok)throw kernelMutationError(result.error.code)
    return {boardId:result.data.kanbanId,cards:result.data.cards,rootCount:result.data.rootCount,nextCursor:result.data.nextCursor}
  }
  loadHierarchySummary(cardId: string): Promise<CardHierarchySummary> { return this.enqueue(async()=>{const result=await(await this.ensureRunning()).client.loadHierarchySummary(cardId);if(!result.ok)throw kernelMutationError(result.error.code);return result.data}) }
  loadHierarchyStatistics(cardIds: string[], now: string): Promise<Record<string, CardHierarchyStatistics>> { return this.enqueue(async()=>{const result=await(await this.ensureRunning()).client.loadHierarchyStatistics(cardIds,now);if(!result.ok)throw kernelMutationError(result.error.code);return result.data}) }
  loadKanbanStatistics(kanbanIds: string[]): Promise<Record<string, BoardStatistics>> { return this.enqueue(async()=>{const result=await(await this.ensureRunning()).client.loadKanbanStatistics(kanbanIds);if(!result.ok)throw kernelMutationError(result.error.code);return result.data}) }
  hasActiveProjectNotes(projectId: string): Promise<boolean> { return this.enqueue(async()=>{const result=await(await this.ensureRunning()).client.hasActiveProjectNotes(projectId);if(!result.ok)throw kernelMutationError(result.error.code);return result.data.exists}) }
  loadWorkspaceSummary(): Promise<ActiveWorkspaceCounts> { return this.enqueue(async()=>{const result=await(await this.ensureRunning()).client.loadWorkspaceSummary();if(!result.ok)throw kernelMutationError(result.error.code);return result.data}) }
  loadDeletionImpact(type: 'project'|'board'|'card'|'habit'|'tag',id:string): Promise<PermanentDeletionImpact> { return this.enqueue(async()=>{const result=await(await this.ensureRunning()).client.loadDeletionImpact(type,id);if(!result.ok)throw kernelMutationError(result.error.code);return result.data}) }
  loadDataManagementPage(lifecycle:'archived'|'deleted',limit:number,locate?:{type:'project'|'board'|'card'|'habit'|'tag';id:string}|null):Promise<DataManagementPage>{return this.enqueue(async()=>{const result=await(await this.ensureRunning()).client.loadDataManagementPage(lifecycle,limit,locate);if(!result.ok)throw kernelMutationError(result.error.code);return result.data})}
  loadCardEntities(cardIds:string[]):Promise<BoardCard[]>{return this.enqueue(async()=>{const result=await(await this.ensureRunning()).client.loadCardEntities(cardIds);if(!result.ok)throw kernelMutationError(result.error.code);return result.data})}
  loadCardContext(cardId:string):Promise<import('../../shared/types').CardLoadContext|null>{return this.enqueue(async()=>{const result=await(await this.ensureRunning()).client.loadCardContext(cardId);if(!result.ok)throw kernelMutationError(result.error.code);return result.data})}
  loadCardExecutionContext(cardId:string):Promise<import('../../shared/types').CardExecutionContext|null>{return this.enqueue(async()=>{const result=await(await this.ensureRunning()).client.loadCardExecutionContext(cardId);if(!result.ok)throw kernelMutationError(result.error.code);return result.data})}
  async loadCardExecutionContexts(cardIds:string[]):Promise<Record<string,import('../../shared/types').CardExecutionContext>>{
    // This is a bounded read used to unblock controls on paged surfaces. It
    // must not sit behind note saves, recurrence expansion, or sync writes.
    const workspacePath = this.options.getWorkspacePath()
    const result = await (await this.ensureRunning()).client.loadCardExecutionContexts(cardIds)
    if (workspacePath !== this.options.getWorkspacePath()) throw kernelMutationError('workspace_not_open')
    if (!result.ok) throw kernelMutationError(result.error.code)
    return result.data
  }
  loadSyncConflicts(limit:number):Promise<import('../../shared/types').SyncConflictPage>{return this.enqueue(async()=>{const result=await(await this.ensureRunning()).client.loadSyncConflicts(limit);if(!result.ok)throw kernelMutationError(result.error.code);return result.data})}
  loadSyncStatus():Promise<import('../../shared/types').SyncStatusSummary>{return this.enqueue(async()=>{const result=await(await this.ensureRunning()).client.loadSyncStatus();if(!result.ok)throw kernelMutationError(result.error.code);return result.data})}
  resolveSyncConflict(id:string,resolution:'keep_local'|'use_remote'):Promise<import('../../application/sync/types').SyncEntityChange|null>{return this.enqueue(async()=>{const result=await(await this.ensureRunning()).client.resolveSyncConflict(id,resolution);if(!result.ok)throw kernelMutationError(result.error.code);return result.data})}
  searchReferenceTargets(query:string,limit:number):Promise<NoteReferenceTarget[]>{return this.enqueue(async()=>{const result=await(await this.ensureRunning()).client.searchReferenceTargets(query,limit);if(!result.ok)throw kernelMutationError(result.error.code);return result.data})}
  loadBacklinks(targetType:'note'|'note_block'|'card',targetId:string):Promise<EntityBacklink[]>{return this.enqueue(async()=>{const result=await(await this.ensureRunning()).client.loadBacklinks(targetType,targetId);if(!result.ok)throw kernelMutationError(result.error.code);return result.data})}
  loadCardReferences(cardId:string):Promise<CardReference[]>{return this.enqueue(async()=>{const result=await(await this.ensureRunning()).client.loadCardReferences(cardId);if(!result.ok)throw kernelMutationError(result.error.code);return result.data})}
  resolveReference(targetType:'note'|'note_block'|'card',targetId:string):Promise<ReferenceTargetLocation|null>{return this.enqueue(async()=>{const result=await(await this.ensureRunning()).client.resolveReference(targetType,targetId);if(!result.ok)throw kernelMutationError(result.error.code);return result.data})}
  setCardReference(cardId:string,targetType:'note'|'note_block'|'card',targetId:string,add:boolean):Promise<boolean>{return this.enqueue(async()=>{const result=await(await this.ensureRunning()).client.setCardReference(cardId,targetType,targetId,add);if(!result.ok)throw kernelMutationError(result.error.code);return result.data.applied})}
  patchAppState(key:string,patch:Record<string,unknown>):Promise<boolean>{return this.enqueue(async()=>{const result=await(await this.ensureRunning()).client.patchAppState(key,patch);if(!result.ok)throw kernelMutationError(result.error.code);return result.data.applied})}

  loadHabitPage(start: string, end: string, statisticsRange?: unknown, statisticsEnd?: unknown): Promise<HabitPage> {
    return this.enqueue(async () => { const result = await (await this.ensureRunning()).client.loadHabitPage(start, end, statisticsRange, statisticsEnd); if (!result.ok) throw kernelMutationError(result.error.code); return result.data })
  }

  createHabit(input: HabitInput): Promise<Habit> {
    return this.enqueue(async () => { const result = await (await this.ensureRunning()).client.createHabit(randomUUID(), input); if (!result.ok) throw kernelMutationError(result.error.code); return result.data.habit })
  }

  updateHabit(id: string, input: HabitInput): Promise<Habit> {
    return this.enqueue(async () => { const version = this.options.getHabitRecordVersion(id); if (version == null) throw kernelMutationError('not_found'); const result = await (await this.ensureRunning()).client.updateHabit(randomUUID(), id, version, input); if (!result.ok) throw kernelMutationError(result.error.code); return result.data.habit })
  }

  setHabitLifecycle(id: string, archived: boolean): Promise<boolean> {
    return this.enqueue(async () => { const version = this.options.getHabitRecordVersion(id); if (version == null) throw kernelMutationError('not_found'); const result = await (await this.ensureRunning()).client.setHabitLifecycle(randomUUID(), id, version, archived); if (!result.ok) throw kernelMutationError(result.error.code); return true })
  }

  setHabitCheckin(habitId: string, date: string, value: number, note: string): Promise<HabitCheckin> {
    return this.enqueue(async () => { const result = await (await this.ensureRunning()).client.setHabitCheckin(randomUUID(), habitId, date, value, note); if (!result.ok) throw kernelMutationError(result.error.code); return result.data.checkin })
  }

  loadNoteBlockDocument(noteId: string): Promise<StoredNoteDocument> {
    return this.enqueue(async () => {
      if (!noteId) throw kernelMutationError('validation_failed')
      const result = await (await this.ensureRunning()).client.loadNoteDocument(noteId)
      if (!result.ok) throw kernelMutationError(result.error.code)
      return {
        noteId: result.data.noteId, format: 'blocks_v1',
        schemaVersion: 1, document: result.data.document as unknown as NoteBlockDocument,
        markdownProjection: result.data.markdownProjection, plainTextProjection: result.data.plainTextProjection,
        revision: result.data.revision, updatedAt: result.data.updatedAt
      }
    })
  }

  saveNoteBlockDocument(noteId: string, input: SaveNoteBlockDocumentInput): Promise<StoredNoteDocument> {
    return this.enqueue(async () => {
      if (!noteId || input.document.documentId !== noteId) throw kernelMutationError('validation_failed')
      const result = await (await this.ensureRunning()).client.saveNoteDocument(randomUUID(), noteId,
        Math.max(0, input.expectedRevision ?? 0), input.document as unknown as Record<string, unknown>)
      if (!result.ok) throw kernelMutationError(result.error.code)
      const saved = result.data.document
      return {
        noteId: saved.noteId, format: 'blocks_v1', schemaVersion: 1,
        document: saved.document as unknown as NoteBlockDocument,
        markdownProjection: saved.markdownProjection, plainTextProjection: saved.plainTextProjection,
        revision: saved.revision, updatedAt: saved.updatedAt
      }
    })
  }

  canCreateTaskCards(cards: BoardCard[]): boolean {
    return cards.length > 0 && cards.length <= 500 && cards.every((card) => isKernelCreatableOrdinaryCard(card)
      || isKernelCreatableRecurrenceInstance(card))
  }

  createTaskCards(cards: BoardCard[]): Promise<{ success: true; cards: BoardCard[]; events: KernelChangeEvent[] }> {
    return this.enqueue(async () => {
      if (!this.canCreateTaskCards(cards)) throw kernelMutationError('validation_failed')
      const commandId = randomUUID(); const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.createTaskCards(commandId, cards))
      if (!result.ok) {
        console.error('[kernel] create task cards rejected', result.error)
        throw kernelMutationError(result.error.code)
      }
      return { success: true, cards: result.data.cards, events: result.data.events }
    })
  }

  canPatchTaskCard(cardId: string, patch: CardMutationPatch): boolean {
    const metadata = this.options.getCardMutationMetadata(cardId)
    const conversion = 'cardType' in patch || 'isDirectory' in patch
    const convertingToRecurrence = patch.repeatEnabled === true
      && patch.cardType === 'recurrence_rule' && patch.isDirectory === true
    const recurrenceMutation = Object.keys(patch).some((key) => RECURRENCE_PATCH_KEYS.has(key))
    return Boolean(isValidTaskCardPatch(patch) && (convertingToRecurrence
      ? metadata?.hierarchyMovable
      : recurrenceMutation
      ? metadata?.recurrenceRule
      : metadata?.ordinaryTask || metadata?.recurrenceRule || metadata?.recurrenceInstance
        || conversion && metadata?.hierarchyMovable))
  }

  patchTaskCard(cardId: string, patch: CardMutationPatch): Promise<CardMutationResult> {
    return this.enqueue(async () => {
      if (!this.canPatchTaskCard(cardId, patch)) throw kernelMutationError('validation_failed')
      const metadata = this.options.getCardMutationMetadata(cardId)
      if (!metadata) throw kernelMutationError('not_found')
      const commandId = randomUUID(); const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.patchTaskCard(commandId, cardId, metadata.recordVersion, patch))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return { status: 'applied', card: result.data.card }
    })
  }

  expandRecurrenceRule(cardId: string, at: string): Promise<BoardCard[]> {
    return this.enqueue(async () => {
      const metadata = this.options.getCardMutationMetadata(cardId)
      if (!metadata?.recurrenceRule || !at) throw kernelMutationError('validation_failed')
      const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.expandRecurrenceRule(randomUUID(), cardId, metadata.recordVersion, at))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data.cards
    })
  }

  listDueRecurrenceRules(at: string): Promise<Array<{ id: string; recordVersion: number }>> {
    return this.enqueue(async () => {
      const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.listDueRecurrenceRules(at, 100))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }

  /**
   * Run one bounded recurrence maintenance pass entirely in the main process.
   * The due-rule query supplies the exact optimistic version consumed by the
   * mutation, so this path does not depend on renderer hydration or the legacy
   * SQLite metadata reader.
   */
  expandDueRecurrenceRules(at: string): Promise<number> {
    return this.enqueue(async () => {
      const running = await this.ensureRunning()
      const due = await this.retryTransportOnce(() => running.client.listDueRecurrenceRules(at, 100, this.recurrenceCursor))
      if (!due.ok) throw kernelMutationError(due.error.code)
      this.recurrenceCursor = due.data.length === 100 ? due.data[due.data.length - 1].id : ''
      let changed = 0
      for (const rule of due.data) {
        const result = await this.retryTransportOnce(() => running.client.expandRecurrenceRule(
          randomUUID(), rule.id, rule.recordVersion, at
        ))
        if (!result.ok) {
          // A foreground edit can legitimately win after discovery. The next
          // bounded pass will reconsider that rule at its new version.
          if (result.error.code === 'conflict' || result.error.code === 'not_found') continue
          throw kernelMutationError(result.error.code)
        }
        changed += result.data.cards.length
      }
      return changed
    })
  }

  loadTaskStatistics(projectIds: string[], now: string, todayStart: string, weekStart: string,
    monthStart: string, yearStart: string): Promise<TaskStatisticsSummary> {
    return this.enqueue(async () => {
      const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.loadTaskStatistics({
        projectIds, now, todayStart, weekStart, monthStart, yearStart
      }))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }

  loadFocusStatistics(projectIds: string[], todayStart: string, weekStart: string,
    monthStart: string, yearStart: string): Promise<FocusStatisticsSummary> {
    return this.enqueue(async () => {
      const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.loadFocusStatistics({
        projectIds, todayStart, weekStart, monthStart, yearStart
      }))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }

  canRecordFocusCredit(record: unknown): record is FocusRecord {
    if (!record || typeof record !== 'object' || Array.isArray(record)) return false
    const value = record as Partial<FocusRecord>
    return typeof value.id === 'string' && Boolean(value.id) && typeof value.targetId === 'string' && Boolean(value.targetId)
      && (value.targetType === 'card' || value.targetType === 'board' || value.targetType === 'project' || value.targetType === 'global')
      && typeof value.completedAt === 'string' && Number.isFinite(value.minutes) && (value.minutes || 0) >= 0
      && Number.isFinite(value.pomodoros) && (value.pomodoros || 0) >= 0
      && (value.projectId === null || typeof value.projectId === 'string')
  }

  recordFocusCredit(record: FocusRecord): Promise<boolean> {
    return this.enqueue(async () => {
      if (!this.canRecordFocusCredit(record)) throw kernelMutationError('validation_failed')
      const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.recordFocusCredit(randomUUID(), record))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data.applied
    })
  }

  canSaveFocusState(focus: unknown): focus is FocusSession | null {
    if (focus === null) return true
    if (!focus || typeof focus !== 'object' || Array.isArray(focus)) return false
    const value = focus as Partial<FocusSession>
    return typeof value.cardId === 'string' && Boolean(value.cardId)
      && (value.targetType === undefined || value.targetType === 'card' || value.targetType === 'board' || value.targetType === 'project' || value.targetType === 'global')
      && typeof value.running === 'boolean' && Number.isFinite(value.startedAt) && Number.isFinite(value.endsAt)
      && Number.isFinite(value.remainingMs) && Number.isFinite(value.durationMs)
  }

  saveFocusState(focus: FocusSession | null): Promise<boolean> {
    return this.enqueue(async () => {
      if (!this.canSaveFocusState(focus)) throw kernelMutationError('validation_failed')
      const normalized = focus === null ? null : {
        ...focus,
        targetType: focus.targetType === 'board' || focus.targetType === 'project' || focus.targetType === 'global' ? focus.targetType : 'card' as const
      }
      const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.saveFocusState(randomUUID(), normalized))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data.applied
    })
  }

  completeFocusSession(completion: KernelFocusCompletion): Promise<boolean> {
    return this.enqueue(async () => {
      const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.completeFocusSession(randomUUID(), completion))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data.applied
    })
  }

  createSyncStore(fallback: LocalSyncStore): LocalSyncStore {
    const request = <T>(operation: (client: RunningKernel['client']) => Promise<import('../../application/kernel/contracts').KernelResult<T>>): Promise<T> =>
      this.enqueue(async () => {
        const running = await this.ensureRunning()
        const result = await this.retryTransportOnce(() => operation(running.client))
        if (!result.ok) throw kernelMutationError(result.error.code)
        return result.data
      })
    return {
      identity: async () => request((client) => client.syncIdentity()).catch(() => fallback.identity()),
      pending: async (limit) => {
        // Baseline serialization remains entity-specific during the staged
        // migration. Seed it through the compatibility store, then let Kernel
        // own the authoritative bounded outbox read.
        await fallback.pending(limit)
        return request((client) => client.pendingSyncOperations(limit)).catch(() => fallback.pending(limit))
      },
      acknowledge: async (operationId, revision) => {
        await request((client) => client.acknowledgeSyncOperation(operationId, revision)).catch(() => fallback.acknowledge(operationId, revision))
      },
      defer: async (operationId, message) => {
        await request((client) => client.deferSyncOperation(operationId, message)).catch(() => fallback.defer(operationId, message))
      },
      cursor: async () => request((client) => client.syncCursor()).then((result) => result.cursor).catch(() => fallback.cursor()),
      stageRemoteBatch: async (batch) => {
        await request((client) => client.stageRemoteSyncBatch(batch)).catch(() => fallback.stageRemoteBatch(batch))
      },
      applyStaged: async (limit) => {
        try {
          return await request((client) => client.applyStagedCoreSync(limit))
        } catch { return fallback.applyStaged(limit) }
      },
      recordRuntimeError: async (message) => {
        await request((client) => client.recordSyncRuntimeStatus(message)).catch(() => fallback.recordRuntimeError(message))
      }
    }
  }

  canReorderTaskCards(positions: KernelCardPosition[]): boolean {
    if (!Array.isArray(positions) || positions.length < 1 || positions.length > 100000) return false
    return positions.every((position) => {
      if (!position || typeof position.id !== 'string' || !position.id || typeof position.boardId !== 'string'
        || !position.boardId || position.parentId !== null && typeof position.parentId !== 'string'
        || !Number.isFinite(position.sort)) return false
      const metadata = this.options.getCardMutationMetadata(position.id)
      return Boolean(metadata?.hierarchyMovable)
    })
  }

  reorderTaskCards(positions: KernelCardPosition[]): Promise<boolean> {
    return this.enqueue(async () => {
      if (!this.canReorderTaskCards(positions)) throw kernelMutationError('validation_failed')
      const commandId = randomUUID(); const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.reorderTaskCards(commandId, positions))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data.status === 'applied'
    })
  }

  canRestoreTaskCard(cardId: string): boolean {
    return Boolean(this.options.getCardMutationMetadata(cardId)?.restorable)
  }

  restoreTaskCard(cardId: string): Promise<boolean> {
    return this.enqueue(async () => {
      const metadata = this.options.getCardMutationMetadata(cardId)
      if (!metadata?.restorable) throw kernelMutationError('validation_failed')
      const commandId = randomUUID(); const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.restoreTaskCard(commandId, cardId, metadata.recordVersion))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data.status === 'applied'
    })
  }

  canPermanentlyDeleteTaskCard(cardId: string): boolean {
    return Boolean(this.options.getCardMutationMetadata(cardId)?.permanentlyDeletable)
  }

  permanentlyDeleteTaskCard(cardId: string): Promise<boolean> {
    return this.enqueue(async () => {
      const metadata = this.options.getCardMutationMetadata(cardId)
      if (!metadata?.permanentlyDeletable) throw kernelMutationError('validation_failed')
      const commandId = randomUUID(); const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.permanentlyDeleteTaskCard(commandId, cardId, metadata.recordVersion))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data.status === 'applied'
    })
  }

  createKanban(kanban: BoardMetadata): Promise<{ success: true; kanban: BoardShell; event: KernelChangeEvent | null }> {
    return this.enqueue(async () => {
      if (!isValidKanban(kanban)) throw kernelMutationError('validation_failed')
      const commandId = randomUUID(); const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.createKanban(commandId, kanban))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return { success: true, kanban: result.data.kanban, event: result.data.event }
    })
  }

  patchKanban(kanbanId: string, patch: BoardMutationPatch): Promise<{ success: true; kanban: BoardShell; event: KernelChangeEvent | null }> {
    return this.enqueue(async () => {
      if (!kanbanId || !isValidKanbanPatch(patch)) throw kernelMutationError('validation_failed')
      const expected = this.options.getKanbanRecordVersion(kanbanId)
      if (expected == null) throw kernelMutationError('not_found')
      const commandId = randomUUID(); const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.patchKanban(commandId, kanbanId, expected, patch))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return { success: true, kanban: result.data.kanban, event: result.data.event }
    })
  }

  createProject(project: Project): Promise<{ success: true; project: Project; event: KernelChangeEvent | null }> {
    return this.enqueue(async () => {
      if (!isValidProject(project)) throw kernelMutationError('validation_failed')
      const commandId = randomUUID()
      const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.createProject(commandId, {
        ...project, recordVersion: Math.max(1, project.recordVersion || 1), syncRevision: Math.max(0, project.syncRevision || 0)
      }))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return { success: true, project: result.data.project, event: result.data.event }
    })
  }

  patchProject(projectId: string, patch: ProjectMutationPatch): Promise<{ success: true; project: Project; event: KernelChangeEvent | null }> {
    return this.enqueue(async () => {
      if (!projectId || !isValidProjectPatch(patch)) throw kernelMutationError('validation_failed')
      const expectedRecordVersion = this.options.getProjectRecordVersion(projectId)
      if (expectedRecordVersion == null) throw kernelMutationError('not_found')
      const commandId = randomUUID()
      const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.patchProject(commandId, projectId, expectedRecordVersion, patch))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return { success: true, project: result.data.project, event: result.data.event }
    })
  }

  saveProjectLifecycle(projectId: string, archivedAt: string | null, deletedAt: string | null): Promise<boolean> {
    if (archivedAt && deletedAt) return Promise.reject(kernelMutationError('validation_failed'))
    return this.patchProject(projectId, { archivedAt, deletedAt }).then(() => true)
  }

  restoreKanban(kanbanId: string): Promise<boolean> {
    return this.patchKanban(kanbanId, { status: 'active', statusChangedAt: null }).then(() => true)
  }

  permanentlyDeleteProject(projectId: string): Promise<boolean> {
    return this.enqueue(async () => {
      const expected = this.options.getProjectRecordVersion(projectId)
      if (expected == null) throw kernelMutationError('not_found')
      const commandId = randomUUID(); const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.permanentlyDeleteProject(commandId, projectId, expected))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return true
    })
  }

  permanentlyDeleteKanban(kanbanId: string): Promise<boolean> {
    return this.enqueue(async () => {
      const expected = this.options.getKanbanRecordVersion(kanbanId)
      if (expected == null) throw kernelMutationError('not_found')
      const commandId = randomUUID(); const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.permanentlyDeleteKanban(commandId, kanbanId, expected))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return true
    })
  }

  createTag(tag: CardTag): Promise<KernelTagWriteResult> {
    return this.enqueue(async () => {
      if (!isValidTag(tag)) throw kernelMutationError('validation_failed')
      const commandId = randomUUID()
      const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.createTag(commandId, toKernelTag(tag)))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return { success: true, tag: result.data.tag, event: result.data.event }
    })
  }

  patchTag(tagId: string, patch: TagMutationPatch): Promise<KernelTagWriteResult> {
    return this.enqueue(async () => {
      if (!tagId || !isValidTagPatch(patch)) throw kernelMutationError('validation_failed')
      const expectedRecordVersion = this.options.getTagRecordVersion(tagId)
      if (expectedRecordVersion == null) throw kernelMutationError('not_found')
      const commandId = randomUUID()
      const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.patchTag(commandId, tagId, expectedRecordVersion, patch))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return { success: true, tag: result.data.tag, event: result.data.event }
    })
  }

  async dispose(): Promise<void> {
    await this.tail.catch(() => undefined)
    await this.starting?.catch(() => undefined)
    const running = this.running
    this.stopSubscription?.()
    this.stopSubscription = null
    this.running = null
    this.workspacePath = null
    this.recurrenceCursor = ''
    if (running) await running.stop()
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    // Serialize commands so a workspace switch cannot race an in-flight write.
    const result = this.tail.catch(() => undefined).then(operation).catch((error: unknown) => {
      if (error instanceof KernelMutationError) throw error
      throw kernelMutationError('internal_error')
    })
    this.tail = result.then(() => undefined, () => undefined)
    return result
  }

  private async ensureRunning(): Promise<RunningKernel> {
    const workspacePath = this.options.getWorkspacePath()
    if (!workspacePath) throw kernelMutationError('workspace_not_open')
    if (this.running && this.workspacePath === workspacePath) return this.running
    // Initial project hydration issues several bounded reads concurrently.
    // They must share one Kernel startup; otherwise each read spawns a process
    // for the same writable workspace and the first card pages can all stall.
    if (this.starting) {
      const sharedStartup = this.starting
      const running = await sharedStartup
      if (this.workspacePath === this.options.getWorkspacePath()) return running
      if (this.starting === sharedStartup) this.starting = null
      return this.ensureRunning()
    }
    const starting = (async (): Promise<RunningKernel> => {
      if (this.running) {
        this.stopSubscription?.(); this.stopSubscription = null
        await this.running.stop()
      }
      this.recurrenceCursor = ''
      const running = await startKernel(this.options.executable, workspacePath, true)
      this.running = running
      this.workspacePath = workspacePath
      const health = await running.client.health()
      if (!health.ok || !health.data.capabilities.includes('tag.write') || !health.data.capabilities.includes('project.write') || !health.data.capabilities.includes('kanban.write') || !health.data.capabilities.includes('card.write') || !health.data.capabilities.includes('habit.write') || !health.data.capabilities.includes('events') || !health.data.capabilities.includes('sync') || !health.data.capabilities.includes('note_blocks')) {
        await running.stop()
        if (this.running === running) { this.running = null; this.workspacePath = null }
        throw kernelMutationError('unsupported_protocol')
      }
      const cursor = await running.client.currentEventSequence()
      if (!cursor.ok) {
        await running.stop()
        if (this.running === running) { this.running = null; this.workspacePath = null }
        throw kernelMutationError(cursor.error.code)
      }
      this.stopSubscription = await running.client.subscribe(cursor.data.sequence, (event) => this.options.onEvent?.(event))
      return running
    })()
    this.starting = starting
    try { return await starting } finally { if (this.starting === starting) this.starting = null }
  }

  private async retryTransportOnce<T>(request: () => Promise<T>): Promise<T> {
    // The same command id is retained, so a timeout after commit is safe.
    try { return await request() } catch { return await request() }
  }
}

function isKernelCreatableOrdinaryCard(card: BoardCard): boolean {
  // Keep the accelerated batch route limited to ordinary tasks. Directories
  // use the full typed-card writer because released kernel builds may still
  // validate this endpoint as task-only.
  return card.kind !== 'note' && (!card.cardType || card.cardType === 'task')
    && !card.repeatEnabled && !card.repeatInstance && !card.isDirectory
    && !card.generatedByRuleId && !card.sourceNoteId && !card.sourceNoteBlockId
}

function isKernelCreatableRecurrenceInstance(card: BoardCard): boolean {
  return card.kind === 'task' && card.cardType === 'task' && card.repeatEnabled === false
    && card.repeatInstance === true && card.isDirectory === false
    && typeof card.parentId === 'string' && card.parentId.length > 0
    && card.generatedByRuleId === card.parentId && typeof card.triggerAt === 'string' && card.triggerAt.length > 0
    && Number.isInteger(card.repeatCycleInterval) && (card.repeatCycleInterval || 0) >= 1
    && (card.repeatCycleUnit === 'minute' || card.repeatCycleUnit === 'hour' || card.repeatCycleUnit === 'day'
      || card.repeatCycleUnit === 'week' || card.repeatCycleUnit === 'month')
    && card.status === 'in_progress' && card.executionStatus === 'in_progress'
}

function toKernelTag(tag: CardTag): KernelTag {
  return {
    ...tag,
    recordVersion: Math.max(1, tag.recordVersion || 1),
    syncRevision: Math.max(0, tag.syncRevision || 0)
  }
}

class KernelMutationError extends Error {}

function kernelTimestamp(value: string): string {
  const parsed = new Date(value)
  if (!Number.isFinite(parsed.getTime())) throw new KernelMutationError('The request contains an invalid date or time.')
  return parsed.toISOString()
}

function kernelMutationError(code: string): KernelMutationError {
  if (code === 'conflict') return new KernelMutationError('The item changed elsewhere. Refresh and try again.')
  if (code === 'not_found') return new KernelMutationError('The requested item could not be found.')
  if (code === 'validation_failed' || code === 'invalid_request') return new KernelMutationError('The request information is invalid.')
  if (code === 'workspace_not_open' || code === 'workspace_missing' || code === 'workspace_unavailable') {
    return new KernelMutationError('The current workspace is unavailable. Check its location and try again.')
  }
  return new KernelMutationError('The request could not be completed. Try again.')
}

function isValidTag(value: CardTag): boolean {
  return Boolean(value && typeof value.id === 'string' && value.id && typeof value.title === 'string'
    && Number.isFinite(value.sort) && (value.parentId === null || typeof value.parentId === 'string'))
}

function isValidTagPatch(value: TagMutationPatch): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const allowed = new Set(['title', 'titleAutoGenerated', 'parentId', 'sort', 'deletedAt'])
  return Object.keys(value).every((key) => allowed.has(key))
}

function isValidProject(value: Project): boolean {
  return Boolean(value && typeof value.id === 'string' && value.id && typeof value.title === 'string'
    && typeof value.color === 'string' && Number.isFinite(value.sort))
}

function isValidProjectPatch(value: ProjectMutationPatch): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const allowed = new Set(['title', 'titleAutoGenerated', 'color', 'sort', 'focusMinutes', 'pomodoroCount', 'deletedAt', 'archivedAt'])
  return Object.keys(value).every((key) => allowed.has(key))
}

function isValidKanban(value: BoardMetadata): boolean {
  return Boolean(value && typeof value.id === 'string' && value.id && typeof value.projectId === 'string'
    && typeof value.title === 'string' && Number.isFinite(value.sort) && value.filter && typeof value.filter === 'object')
}

function isValidKanbanPatch(value: BoardMutationPatch): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const allowed = new Set(['title', 'titleAutoGenerated', 'color', 'sort', 'height', 'executionMode', 'filter', 'status', 'statusChangedAt'])
  return Object.keys(value).every((key) => allowed.has(key))
}

function isValidTaskCardPatch(value: CardMutationPatch): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const allowed = new Set(['title', 'titleAutoGenerated', 'content', 'cardType', 'isDirectory', 'status', 'executionStatus', 'lifecycleStatus',
    'statusBeforeDelete', 'statusChangedAt', 'flagged', 'dueAt', 'availableAt', 'triggerAt', 'startedAt',
    'repeatEnabled', 'repeatPaused', 'repeatPausedAt', 'repeatInterval', 'repeatUnit', 'repeatStart', 'repeatWeekdays',
    'repeatMonthDays', 'repeatAutoAbandonEnabled', 'repeatAutoAbandonAfter', 'repeatDueEnabled',
    'repeatDueInterval', 'repeatDueUnit', 'childMode', 'focusMinutes', 'pomodoroCount', 'addTagIds', 'removeTagIds'])
  if (!Object.keys(value).every((key) => allowed.has(key))) return false
  if (![value.addTagIds, value.removeTagIds].every((ids) => ids === undefined || Array.isArray(ids)
    && ids.length <= 500 && ids.every((id) => typeof id === 'string' && id.length > 0))) return false
  const hasType = 'cardType' in value; const hasDirectory = 'isDirectory' in value
  if (hasType !== hasDirectory || hasType && !((value.cardType === 'directory' && value.isDirectory === true && value.repeatEnabled !== true)
    || (value.cardType === 'task' && value.isDirectory === false && value.repeatEnabled !== true)
    || (value.cardType === 'recurrence_rule' && value.isDirectory === true && value.repeatEnabled === true))) return false
  if (value.repeatEnabled !== undefined && value.repeatEnabled !== true) return false
  if (value.focusMinutes !== undefined && (!Number.isFinite(value.focusMinutes) || value.focusMinutes < 0)) return false
  if (value.pomodoroCount !== undefined && (!Number.isFinite(value.pomodoroCount) || value.pomodoroCount < 0)) return false
  const statusKeys = ['status', 'executionStatus', 'lifecycleStatus'] as const
  if (!statusKeys.some((key) => key in value)) return true
  if (!statusKeys.every((key) => key in value)) return false
  if (value.lifecycleStatus === 'deleted') return value.status === 'deleted'
  const executionByStatus = { staged: 'staged', in_progress: 'in_progress', done: 'done', abandoned: 'paused' } as const
  return value.lifecycleStatus === 'normal' && value.status !== 'deleted'
    && executionByStatus[value.status!] === value.executionStatus
}

const RECURRENCE_PATCH_KEYS = new Set([
  'repeatEnabled', 'repeatPaused', 'repeatPausedAt', 'repeatInterval', 'repeatUnit', 'repeatStart', 'repeatWeekdays',
  'repeatMonthDays', 'repeatAutoAbandonEnabled', 'repeatAutoAbandonAfter', 'repeatDueEnabled',
  'repeatDueInterval', 'repeatDueUnit'
])
