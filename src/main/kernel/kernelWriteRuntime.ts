import { mainLocalize } from '../system/localize'
import { SyncSessionExpired } from '../sync/sessionRecovery'
import { wakePendingSync } from '../storage/syncOutbox'
import { CreationEchoes } from '../../application/kernel/creationEchoes'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import type { ActiveWorkspaceCounts, BoardCard, BoardCardPage, BoardCardPageCursor, BoardCardPageQuery, BoardMetadata, BoardMutationPatch, BoardShell, BoardStatistics, CalendarCardQuery, CardHierarchyStatistics, CardHierarchySummary, CardMutationPatch, CardMutationResult, CardReference, CardTag, DataManagementPage, EntityBacklink, FocusRecord, FocusSession, FocusStatisticsSummary, GlobalCardPage, GlobalCardPageCursor, Habit, HabitCheckin, HabitInput, HabitPage, ImportantCardQuery, NoteBlockDocument, NoteReferenceTarget, OverdueCardQuery, PermanentDeletionImpact, Project, ProjectMutationPatch, ProjectStatusCardQuery, ReferenceTargetLocation, SaveNoteBlockDocumentInput, ScheduleCardQuery, SearchFilterSettings, SearchPage, SearchPageCursor, StoredNoteDocument, TagCardQuery, TagMutationPatch, TaskStatisticsSummary } from '../../shared/types'
import { KernelCommandQueue } from '../../application/kernel/commandQueue'
import type { CardKernelMutationMetadata } from '../storage'
import type { KernelChangeEvent, KernelTag } from '../../application/kernel/contracts'
import type { KernelCardPosition } from '../../application/kernel/contracts'
import type { KernelFocusCompletion } from '../../application/kernel/contracts'
import type { LocalSyncStore } from '../../application/ports/SyncTransport'
import { startKernel, type RunningKernel } from './kernelProcess'

export function newCommandId(): string {
  return randomUUID() + ':yc1:' + Date.now()
}

export interface KernelTagWriteResult {
  success: true
  tag: CardTag
  event: KernelChangeEvent | null
}

export interface KernelWriteRuntimeOptions {
  freeEdition?: () => boolean
  executable: string
  getWorkspacePath: () => string
  getTagRecordVersion: (tagId: string) => number | null
  getProjectRecordVersion: (projectId: string) => number | null
  getKanbanRecordVersion: (kanbanId: string) => number | null
  getCardMutationMetadata: (cardId: string) => CardKernelMutationMetadata | null
  getHabitRecordVersion: (habitId: string) => number | null
  onEventGap?: () => void
  onEvent?: (event: KernelChangeEvent) => void
}

/** Desktop owner of the workspace-scoped Go process and command queue. */
export class KernelWriteRuntime {
  private running: RunningKernel | null = null
  private workspacePath: string | null = null

  loadProjectBoardShells(projectId: string, idle = false): Promise<BoardShell[]> {
    return this.read(async client => {
      const result = await client.listKanbanShells({ projectId, includeArchived: false })
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data.kanbans
    }, idle ? 'idle' : 'foreground')
  }
  async loadBoardCardPage(boardId:string,cursor:BoardCardPageCursor|null,limit:number,query:BoardCardPageQuery = {
    statuses: ['waiting', 'staged', 'in_progress', 'done', 'abandoned'],
    cardTypes: ['task', 'note', 'directory', 'recurrence_rule'], now: new Date().toISOString()
  }):Promise<BoardCardPage>{
    const epoch = this.readEpoch()
    const workspacePath=this.options.getWorkspacePath()
    const result = await this.read(async client => client.listRootCards({
      kanbanId: boardId, cursor, limit, statuses: query.statuses, cardTypes: query.cardTypes, now: kernelTimestamp(query.now)
    }))
    if(epoch !== this.workspaceEpoch || workspacePath!==this.options.getWorkspacePath())throw kernelMutationError('workspace_not_open')
    if(!result.ok)throw kernelMutationError(result.error.code)
    return {boardId:result.data.kanbanId,cards:result.data.cards,rootCount:result.data.rootCount,nextCursor:result.data.nextCursor}
  }
  private stopSubscription: (() => void) | null = null
  private readonly commands = new KernelCommandQueue()
  private stopping = false
  private switching = false
  private workspaceEpoch = 0
  private starting: Promise<RunningKernel> | null = null
  private recurrenceCursor = ''
  private streamedThrough = 0
  private readonly echoes = new CreationEchoes()
  private readonly published = new Set<number>()

  // Local responses and the durable event stream can arrive in either order.
  // Publish immediately without advancing the cursor past other commands.
  private publishCommitted(running: RunningKernel, event: KernelChangeEvent | null): void {
    if (!event || this.running !== running || this.workspacePath !== this.options.getWorkspacePath()
      || event.sequence <= this.streamedThrough || this.published.has(event.sequence)) return
    wakePendingSync()
    this.published.add(event.sequence)
    try { this.options.onEvent?.(event) } catch { this.published.delete(event.sequence) }
  }

  constructor(private readonly options: KernelWriteRuntimeOptions) {}

  loadCalendarCards(query: CalendarCardQuery, cursor: GlobalCardPageCursor | null, limit: number): Promise<GlobalCardPage> {
    return this.read(async client => {
      const result = await client.loadCalendarCards({ ...query, cursor, limit })
      // Electron serializes IPC errors as messages and drops custom fields.
      if (!result.ok && result.error.retryable) throw new KernelMutationError('Calendar temporarily unavailable. Please retry.')
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }

  loadScheduleCards(query: ScheduleCardQuery, cursor: GlobalCardPageCursor | null, limit: number): Promise<GlobalCardPage> {
    return this.read(async client => {
      const result = await client.loadScheduleCards({ ...query, anchorDate: query.anchorDate || '', cursor, limit })
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }

  loadOverdueCards(query: OverdueCardQuery, cursor: GlobalCardPageCursor | null, limit: number): Promise<GlobalCardPage> {
    return this.read(async client => {
      const result = await client.loadOverdueCards({ ...query, cursor, limit })
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }
  loadImportantCards(query: ImportantCardQuery, cursor: GlobalCardPageCursor | null, limit: number): Promise<GlobalCardPage> {
    return this.read(async client =>{const result=await client.loadImportantCards({...query,cursor,limit});if(!result.ok)throw kernelMutationError(result.error.code);return result.data})
  }
  loadTagCards(query: TagCardQuery, cursor: GlobalCardPageCursor | null, limit: number): Promise<GlobalCardPage> {
    return this.read(async client =>{const result=await client.loadTagCards({...query,cursor,limit});if(!result.ok)throw kernelMutationError(result.error.code);return result.data})
  }
  countTagCards(query: TagCardQuery): Promise<number> {
    return this.read(async client =>{const result=await client.countTagCards({...query,cursor:null,limit:1});if(!result.ok)throw kernelMutationError(result.error.code);return result.data.count})
  }
  loadProjectStatusCards(query: ProjectStatusCardQuery, cursor: GlobalCardPageCursor | null, limit: number): Promise<GlobalCardPage> {
    return this.read(async client => {
      const result = await client.loadProjectStatusCards({ ...query, cursor, limit })
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }
  searchWorkspace(query: string, filters: SearchFilterSettings, cursor: SearchPageCursor | null, limit: number): Promise<SearchPage> {
    return this.read(async client => {
      const result = await client.searchWorkspace({ query, filters: { ...filters, projectId: filters.projectId ?? null }, cursor, limit, now: new Date().toISOString() })
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }
  async loadChildCards(parentId: string, cursor: BoardCardPageCursor | null, limit: number, query: BoardCardPageQuery | null): Promise<BoardCardPage> {
    const epoch = this.readEpoch()
    const workspacePath=this.options.getWorkspacePath()
    const normalizedQuery=query?{...query,now:kernelTimestamp(query.now)}:null
    const result = await this.read(client => client.listChildCards(parentId,{cursor,limit,query:normalizedQuery}))
    if(epoch !== this.workspaceEpoch || workspacePath!==this.options.getWorkspacePath())throw kernelMutationError('workspace_not_open')
    if(!result.ok)throw kernelMutationError(result.error.code)
    return {boardId:result.data.kanbanId,cards:result.data.cards,rootCount:result.data.rootCount,nextCursor:result.data.nextCursor}
  }
  loadHierarchySummary(cardId: string): Promise<CardHierarchySummary> { return this.read(async client =>{const result=await client.loadHierarchySummary(cardId);if(!result.ok)throw kernelMutationError(result.error.code);return result.data}) }
  loadHierarchyStatistics(cardIds: string[], now: string): Promise<Record<string, CardHierarchyStatistics>> { return this.read(async client =>{const result=await client.loadHierarchyStatistics(cardIds,now);if(!result.ok)throw kernelMutationError(result.error.code);return result.data}) }
  loadKanbanStatistics(kanbanIds: string[], idle = false): Promise<Record<string, BoardStatistics>> {
    return this.read(async client => {
      const result = await client.loadKanbanStatistics(kanbanIds)
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    }, idle ? 'idle' : 'foreground')
  }
  hasActiveProjectNotes(projectId: string): Promise<boolean> { return this.read(async client =>{const result=await client.hasActiveProjectNotes(projectId);if(!result.ok)throw kernelMutationError(result.error.code);return result.data.exists}) }
  loadNoteTaskGroups(boardId: string, now: string) {
    return this.read(async client => {
      const result = await client.loadNoteTaskGroups(boardId, now)
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }

  delayReminder(input: import('../../shared/types').ReminderDelay) {
    return this.enqueue(async () => {
      const result = await (await this.ensureRunning()).client.delayReminder(input)
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }

  loadWorkspaceCatalog() {
    return this.read(async client => {
      const result = await client.loadWorkspaceCatalog()
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }

  loadWorkspaceSummary(): Promise<ActiveWorkspaceCounts> { return this.read(async client =>{const result=await client.loadWorkspaceSummary();if(!result.ok)throw kernelMutationError(result.error.code);return result.data}) }
  loadDeletionImpact(type: 'project'|'board'|'card'|'habit'|'tag',id:string,mergeInto?:string): Promise<PermanentDeletionImpact> { return this.read(async client =>{const result=await client.loadDeletionImpact(type,id,mergeInto);if(!result.ok)throw kernelMutationError(result.error.code);return result.data}) }
  loadDataManagementPage(lifecycle:'archived'|'deleted',limit:number,locate?: Pick<import('../../shared/types').DataManagementCursor, 'type' | 'id'> | null, after?: import('../../shared/types').DataManagementCursor):Promise<DataManagementPage>{return this.read(async client =>{const result=await client.loadDataManagementPage(lifecycle,limit,locate,after);if(!result.ok)throw kernelMutationError(result.error.code);return result.data})}
  loadCardEntities(cardIds:string[]):Promise<BoardCard[]>{return this.read(async client =>{const result=await client.loadCardEntities(cardIds);if(!result.ok)throw kernelMutationError(result.error.code);return result.data})}
  loadCardContext(cardId:string):Promise<import('../../shared/types').CardLoadContext|null>{return this.read(async client =>{const result=await client.loadCardContext(cardId);if(!result.ok)throw kernelMutationError(result.error.code);return result.data})}
  loadCardExecutionContext(cardId:string):Promise<import('../../shared/types').CardExecutionContext|null>{return this.read(async client =>{const result=await client.loadCardExecutionContext(cardId);if(!result.ok)throw kernelMutationError(result.error.code);return result.data})}
  async loadCardExecutionContexts(cardIds:string[]):Promise<Record<string,import('../../shared/types').CardExecutionContext>>{
    // This is a bounded read used to unblock controls on paged surfaces. It
    // waits for prior foreground writes, but not recurrence or sync maintenance.
    const epoch = this.readEpoch()
    const workspacePath = this.options.getWorkspacePath()
    const result = await this.read(client => client.loadCardExecutionContexts(cardIds))
    if (epoch !== this.workspaceEpoch || workspacePath !== this.options.getWorkspacePath()) throw kernelMutationError('workspace_not_open')
    if (!result.ok) throw kernelMutationError(result.error.code)
    return result.data
  }
  loadSyncConflicts(limit:number):Promise<import('../../shared/types').SyncConflictPage>{return this.read(async client =>{const result=await client.loadSyncConflicts(limit);if(!result.ok)throw kernelMutationError(result.error.code);return result.data})}
  loadSyncStatus():Promise<import('../../shared/types').SyncStatusSummary>{return this.read(async client =>{const result=await client.loadSyncStatus();if(!result.ok)throw kernelMutationError(result.error.code);return result.data})}
  resolveSyncConflict(id:string,resolution:'keep_local'|'use_remote'):Promise<import('../../application/sync/types').SyncEntityChange|null>{return this.enqueue(async()=>{const result=await(await this.ensureRunning()).client.resolveSyncConflict(id,resolution);if(!result.ok)throw kernelMutationError(result.error.code);return result.data})}
  searchReferenceTargets(query:string,limit:number):Promise<NoteReferenceTarget[]>{return this.read(async client =>{const result=await client.searchReferenceTargets(query,limit);if(!result.ok)throw kernelMutationError(result.error.code);return result.data})}
  loadBacklinks(targetType:'note'|'note_block'|'card',targetId:string):Promise<EntityBacklink[]>{return this.read(async client =>{const result=await client.loadBacklinks(targetType,targetId);if(!result.ok)throw kernelMutationError(result.error.code);return result.data})}
  loadCardReferences(cardId:string):Promise<CardReference[]>{return this.read(async client =>{const result=await client.loadCardReferences(cardId);if(!result.ok)throw kernelMutationError(result.error.code);return result.data})}
  resolveReference(targetType:'note'|'note_block'|'card',targetId:string):Promise<ReferenceTargetLocation|null>{return this.read(async client =>{const result=await client.resolveReference(targetType,targetId);if(!result.ok)throw kernelMutationError(result.error.code);return result.data})}
  setCardReference(cardId:string,targetType:'note'|'note_block'|'card',targetId:string,add:boolean,kind?:string):Promise<boolean> {
    return this.enqueue(async () => {
      const { client } = await this.ensureRunning()
      const commandId = newCommandId()
      const result = await this.retryTransportOnce(() => client.setCardReference(cardId,targetType,targetId,add, commandId,kind))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data.applied
    })
  }
  patchAppState(key:string,patch:Record<string,unknown>):Promise<boolean> {
    return this.enqueue(async () => {
      const { client } = await this.ensureRunning()
      const commandId = newCommandId()
      const result = await this.retryTransportOnce(() => client.patchAppState(key,patch, commandId))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data.applied
    })
  }

  reminderSpecs(cardId: string, specs?: import('../../shared/types').CardReminderSpec[]): Promise<import('../../shared/types').CardReminderSpec[]> {
    return this.enqueue(async () => {
      const { client } = await this.ensureRunning()
      if (specs) {
        const commandId = newCommandId()
        const saved = await this.retryTransportOnce(() => client.setReminderSpecs(commandId, cardId, specs))
        if (!saved.ok) throw kernelMutationError(saved.error.code)
        return specs
      }
      const result = await client.reminderSpecs(cardId)
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }

  loadNowCards(query: import('../../shared/types').NowCardQuery, limit: number): Promise<import('../../shared/types').NowCardPage> {
    return this.enqueue(async () => {
      const result = await (await this.ensureRunning()).client.nowCards(query, limit)
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }

  loadHabitStatistics(projectIds: string[], periods: string[]): Promise<import('../../shared/types').HabitStatisticsSummary> {
    return this.read(async client => {
      const [today, todayStart, weekStart, monthStart, yearStart] = periods
      const result = await client.habitStatistics({ projectIds, today, todayStart, weekStart, monthStart, yearStart })
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }

  loadHabitPage(start: string, end: string, statisticsRange?: unknown, statisticsEnd?: unknown, projectIds: string[] = [], includeUnassigned = false, habitId?: string): Promise<HabitPage> {
    return this.read(async client => { const result = await client.loadHabitPage(start, end, statisticsRange, statisticsEnd, projectIds, includeUnassigned, habitId); if (!result.ok) throw kernelMutationError(result.error.code); return result.data })
  }

  createHabit(input: HabitInput): Promise<Habit> {
    return this.enqueue(async () => {
      const { client } = await this.ensureRunning()
      const commandId = newCommandId()
      const result = await this.retryTransportOnce(() => client.createHabit(commandId, input))
      if (!result.ok) throw kernelMutationError(result.error.code, result.error.messageKey)
      return result.data.habit
    })
  }

  updateHabit(id: string, input: HabitInput, version: number): Promise<Habit> {
    return this.enqueue(async () => {
      const { client } = await this.ensureRunning()
      const commandId = newCommandId()
      const result = await this.retryTransportOnce(() => client.updateHabit(commandId, id, version, input))
      if (!result.ok) throw kernelMutationError(result.error.code, result.error.messageKey)
      return result.data.habit
    })
  }

  setHabitLifecycle(id: string, archived: boolean): Promise<boolean> {
    return this.enqueue(async () => {
      const version = this.options.getHabitRecordVersion(id)
      if (version == null) throw kernelMutationError('not_found')
      const { client } = await this.ensureRunning()
      const commandId = newCommandId()
      const result = await this.retryTransportOnce(() => client.setHabitLifecycle(commandId, id, version, archived))
      if (!result.ok) throw kernelMutationError(result.error.code, result.error.messageKey)
      return true
    })
  }

  setHabitCheckin(habitId: string, date: string, value: number, note: string, expected?: import('../../shared/types').HabitCheckinExpectation): Promise<HabitCheckin> {
    return this.enqueue(async () => {
      const { client } = await this.ensureRunning()
      const commandId = newCommandId()
      const result = await this.retryTransportOnce(() => client.setHabitCheckin(commandId, habitId, date, value, note, expected))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data.checkin
    })
  }

  noteHistory(input: import('../../shared/types').NoteHistoryRequest) {
    return this.enqueue(async () => {
      const result = await (await this.ensureRunning()).client.noteHistory(input)
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }

  loadNoteBlockDocument(noteId: string): Promise<StoredNoteDocument> {
    return this.read(async client => {
      if (!noteId) throw kernelMutationError('validation_failed')
      const result = await client.loadNoteDocument(noteId)
      if (!result.ok) throw kernelMutationError(result.error.code)
      return {
        noteId: result.data.noteId, format: 'blocks_v1',
        schemaVersion: 1, document: result.data.document as unknown as NoteBlockDocument,
        markdownProjection: result.data.markdownProjection, plainTextProjection: result.data.plainTextProjection,
        revision: result.data.revision, updatedAt: result.data.updatedAt
      }
    })
  }

  saveNoteBlockDocument(noteId: string, input: SaveNoteBlockDocumentInput, restoreVersionId?: string,
    includeSnapshot = false): Promise<StoredNoteDocument & { deletedBoundTasks?: BoardCard[]; note?: import('../../shared/types').NoteSnapshot }> {
    return this.enqueue(async () => {
      if (!noteId || input.document.documentId !== noteId) throw kernelMutationError('validation_failed')
      const running = await this.ensureRunning()
      const commandId = 'desktop-note:' + newCommandId()
      const result = await this.retryTransportOnce(() => running.client.saveNoteDocument(commandId, noteId,
        input.expectedRevision ?? 0, restoreVersionId ? {} : input.document as unknown as Record<string, unknown>, {
          reconcileTodos: !restoreVersionId, createdBoundTasks: input.createdBoundTasks, removedBoundTasks: input.removedBoundTasks, restoreVersionId
        }))
      if (!result.ok) throw kernelMutationError(result.error.code)
      const saved = result.data.document
      // Keep the acknowledgement on the same client before a queued workspace switch can run.
      const metadata = includeSnapshot ? await this.retryTransportOnce(() => running.client.noteSnapshots([noteId])) : null
      if (metadata && !metadata.ok) throw kernelMutationError(metadata.error.code)
      return {
        ...(metadata ? { note: metadata.data[0] } : {}),
        ...(result.data.updatedBoundTasks?.length ? { updatedBoundTasks: result.data.updatedBoundTasks as unknown as BoardCard[] } : {}),
        ...(result.data.deletedBoundTasks?.length ? { deletedBoundTasks: result.data.deletedBoundTasks as unknown as BoardCard[] } : {}),
        noteId: saved.noteId, format: 'blocks_v1', schemaVersion: 1,
        document: saved.document as unknown as NoteBlockDocument,
        markdownProjection: saved.markdownProjection, plainTextProjection: saved.plainTextProjection,
        revision: saved.revision, updatedAt: saved.updatedAt
      }
    })
  }

  quickInbox(card: BoardCard): Promise<BoardCard> {
    return this.enqueue(async () => {
      const { client } = await this.ensureRunning()
      const commandId = newCommandId()
      const result = await this.retryTransportOnce(() => client.mutateTaskCards(commandId, {
        prependInbox: true, creates: [card], patches: []
      }))
      if (!result.ok) throw kernelMutationError(result.error.code)
      const saved = result.data.cards[0]
      if (!saved) throw kernelMutationError('internal_error')
      return saved
    })
  }

  manageDeleted(type: 'tag' | 'habit', id: string, restore: boolean): Promise<boolean> {
    return this.enqueue(async () => {
      const version = type === 'habit' ? this.options.getHabitRecordVersion(id) : this.options.getTagRecordVersion(id)
      if (version == null) throw kernelMutationError('not_found')
      const { client } = await this.ensureRunning()
      const commandId = newCommandId()
      const result = await this.retryTransportOnce<import("../../application/kernel/contracts").KernelResult<unknown>>(() => {
        if (type === 'habit') return client.manageHabit(commandId, id, version, restore)
        return restore ? client.patchTag(commandId, id, version, { deletedAt: null }) : client.deleteTag(commandId, id, version)
      })
      if (!result.ok) throw kernelMutationError(result.error.code, result.error.messageKey)
      return true
    })
  }

  canCreateTaskCards(cards: BoardCard[]): boolean {
    return cards.length > 0 && cards.length <= 500 && cards.every((card) => isKernelCreatableCard(card)
      || isKernelCreatableRecurrenceInstance(card))
  }

  createTaskCards(cards: BoardCard[]): Promise<{ success: true; cards: BoardCard[]; events: KernelChangeEvent[] }> {
    return this.enqueue(async () => {
      if (!this.canCreateTaskCards(cards)) throw kernelMutationError('validation_failed')
      const commandId = newCommandId(); const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.createTaskCards(commandId, cards))
      if (!result.ok) {
        console.error('[kernel] create task cards rejected', result.error)
        throw kernelMutationError(result.error.code, result.error.messageKey)
      }
      for (const event of result.data.events) this.publishCommitted(running, event)
      return { success: true, cards: result.data.cards, events: result.data.events }
    })
  }

  noteSnapshots(ids: unknown) {
    if (!Array.isArray(ids) || ids.length > 500 || ids.some(id => typeof id !== 'string' || !id)) {
      throw new TypeError('Invalid note ids')
    }
    return this.read(async client => {
      const result = await this.retryTransportOnce(() => client.noteSnapshots(ids))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }

  mutateWorkspace(payload: import('../../application/kernel/contracts').KernelWorkspaceBatch, notifyCreates = false) {
    return this.enqueue(async () => {
      const running = await this.ensureRunning()
      const commandId = newCommandId()
      if (notifyCreates) this.echoes.begin(commandId, payload)
      let acknowledged = false
      const result = await this.retryTransportOnce(() => running.client.mutateWorkspace(commandId, payload))
        .then(response => {
          acknowledged = response.ok && response.data.status === 'applied'
          return response
        }).finally(() => {
          for (const event of this.echoes.finish(commandId, acknowledged)) this.options.onEvent?.(event)
        })
      if (!result.ok) {
        if (result.error.code === 'conflict') throw new Error(payload.historyBoardIds ? 'HISTORY_CONFLICT' : 'CARD_VERSION_CONFLICT')
        throw kernelMutationError(result.error.code, result.error.messageKey)
      }
      return result.data
    })
  }

  mutateTaskCards(batch: import('../../application/kernel/createBatch').KernelTaskBatch): Promise<{ cards: BoardCard[] }> {
    return this.enqueue(async () => {
      const running = await this.ensureRunning()
      const commandId = newCommandId()
      const result = await this.retryTransportOnce(() => running.client.mutateTaskCards(commandId, batch))
      if (!result.ok) {
        throw kernelMutationError(result.error.code)
      }
      for (const event of result.data.events) this.publishCommitted(running, event)
      return { cards: result.data.cards }
    })
  }

  canBatchPatch(patch: CardMutationPatch): boolean {
    return isValidTaskCardPatch(patch)
  }

  canPatchTaskCard(cardId: string, patch: CardMutationPatch): boolean {
    const metadata = this.options.getCardMutationMetadata(cardId)
    const convertingToRecurrence = patch.repeatEnabled === true
      && patch.cardType === 'recurrence_rule' && patch.isDirectory === true
    const recurrenceMutation = Object.keys(patch).some((key) => RECURRENCE_PATCH_KEYS.has(key))
    return Boolean(isValidTaskCardPatch(patch) && (convertingToRecurrence
      ? metadata?.hierarchyMovable
      : recurrenceMutation
      ? metadata?.recurrenceRule
      : metadata?.ordinaryTask || metadata?.recurrenceRule || metadata?.recurrenceInstance
        || metadata?.hierarchyMovable))
  }

  patchTaskCard(cardId: string, patch: CardMutationPatch, expectedVersion?: number): Promise<CardMutationResult> {
    return this.enqueue(async () => {
      if (!this.canPatchTaskCard(cardId, patch)) throw kernelMutationError('validation_failed')
      const metadata = this.options.getCardMutationMetadata(cardId)
      if (!metadata) throw kernelMutationError('not_found')
      const commandId = newCommandId(); const running = await this.ensureRunning()
      const version = expectedVersion ?? metadata.recordVersion
      if (!Number.isSafeInteger(version) || version < 1) throw kernelMutationError('validation_failed')
      const result = await this.retryTransportOnce(() => running.client.patchTaskCard(commandId, cardId, version, patch))
      if (!result.ok && result.error.code === 'conflict' && expectedVersion !== undefined) {
        const latest = await running.client.loadCardEntities([cardId])
        if (latest.ok && latest.data[0]) return { status: 'conflict', card: latest.data[0] }
      }
      if (!result.ok) throw kernelMutationError(result.error.code, result.error.messageKey)
      this.publishCommitted(running, result.data.event)
      return { status: 'applied', card: result.data.card, sourceNoteRevision: result.data.sourceNoteRevision }
    })
  }

  expandRecurrenceRule(cardId: string, at: string): Promise<BoardCard[]> {
    return this.enqueue(async () => {
      const metadata = this.options.getCardMutationMetadata(cardId)
      if (!metadata?.recurrenceRule || !at) throw kernelMutationError('validation_failed')
      const running = await this.ensureRunning()
      const commandId = newCommandId()
      const result = await this.retryTransportOnce(() => running.client.expandRecurrenceRule(commandId, cardId, metadata.recordVersion, at))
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
  // Device-local editor sessions never mutate the rule or its checkpoints.
  private readonly editingRules = new Map<symbol, { id: string; epoch: number }>()

  holdRecurrenceRule(id: string): () => void {
    const session = Symbol()
    this.editingRules.set(session, { id, epoch: this.workspaceEpoch })
    return () => { this.editingRules.delete(session) }
  }

  async expandDueRecurrenceRules(at: string): Promise<number> {
    const epoch = this.workspaceEpoch
    const path = this.options.getWorkspacePath()
    const rules = await this.enqueue(async () => {
      const running = await this.ensureRunning()
      const due = await this.retryTransportOnce(() => running.client.listDueRecurrenceRules(at, 100, this.recurrenceCursor))
      if (!due.ok) throw kernelMutationError(due.error.code)
      this.recurrenceCursor = due.data.length === 100 ? due.data[due.data.length - 1].id : ''
      return due.data
    }, 'maintenance')
    let changed = 0
    const pending = [...rules]
    while (pending.length) {
      const rule = pending.shift()!
      // Give already queued interactive commands a turn between transactions.
      await new Promise<void>(resolve => setImmediate(resolve))
      if (this.stopping || this.switching || epoch !== this.workspaceEpoch || path !== this.options.getWorkspacePath()) break
      changed += await this.enqueue(async () => {
        const running = await this.ensureRunning()
        for (const edit of this.editingRules.values()) {
          if (edit.epoch === epoch && edit.id === rule.id) return 0
        }
        const commandId = 'desktop-recurrence:' + newCommandId()
        const result = await this.retryTransportOnce(() => running.client.expandRecurrenceRule(
          commandId, rule.id, rule.recordVersion, at, 24
        ))
        if (!result.ok) {
          // A foreground edit can legitimately win after discovery. The next
          // bounded pass will reconsider that rule at its new version.
          if (result.error.code === 'conflict' || result.error.code === 'not_found') return 0
          console.error('Recurrence maintenance failed for rule', rule.id, result.error.code)
          return 0
        }
        // A rebuild slice can verify existing slots without creating any cards.
        if (result.data.hasMore) pending.push(rule)
        return result.data.cards.length
      }, 'maintenance')
    }
    return changed
  }

  loadTaskStatistics(projectIds: string[], now: string, todayStart: string, weekStart: string,
    monthStart: string, yearStart: string, trend?: import('../../shared/types').TaskTrendRequest): Promise<TaskStatisticsSummary> {
    return this.read(async client => {
      const result = await this.retryTransportOnce(() => client.loadTaskStatistics({
        projectIds, now, todayStart, weekStart, monthStart, yearStart, trend
      }))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }

  loadFocusStatistics(projectIds: string[], todayStart: string, weekStart: string,
    monthStart: string, yearStart: string, distribution?: import('../../shared/types').FocusDistributionRange, lockedProjectIds: string[] = []): Promise<FocusStatisticsSummary> {
    return this.read(async client => {
      const result = await this.retryTransportOnce(() => client.loadFocusStatistics({
        includeJournals: !distribution, projectIds, todayStart, weekStart, monthStart, yearStart, distribution, lockedProjectIds
      }))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }

  loadGlobalFocusStatistics(): Promise<import('../../shared/types').GlobalFocusStatistics> {
    return this.read(async client => {
      const result = await client.loadGlobalFocusStatistics()
      if (!result.ok) throw kernelMutationError(result.error.code)
      const { totalMinutes, totalPomodoros, latest, allMinutes } = result.data
      return { totalMinutes, totalPomodoros, latest, allMinutes }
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

  assignFocus(input: import('../../shared/types').FocusAssignment): Promise<import('../../shared/types').FocusRecord> {
    return this.enqueue(async () => {
      const result = await this.retryTransportOnce(async () => (await this.ensureRunning()).client.assignFocus(input))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }

  planTagMove(input: import('../../shared/types').TagMove): Promise<import('../../shared/types').TagChange> {
    return this.enqueue(async () => {
      const result = await (await this.ensureRunning()).client.planTagMove(input)
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }

  planReminders(input: import('../../shared/types').ReminderPlanQuery): Promise<import('../../shared/types').ReminderPlan> {
    return this.enqueue(async () => {
      const result = await (await this.ensureRunning()).client.planReminders(input)
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    })
  }

  recordFocusCredit(record: FocusRecord): Promise<boolean> {
    return this.enqueue(async () => {
      if (!this.canRecordFocusCredit(record)) throw kernelMutationError('validation_failed')
      const running = await this.ensureRunning()
      const commandId = newCommandId()
      const result = await this.retryTransportOnce(() => running.client.recordFocusCredit(commandId, record))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data.applied
    })
  }

  canSaveFocusState(focus: unknown): focus is FocusSession | null {
    if (focus === null) return true
    if (!focus || typeof focus !== 'object' || Array.isArray(focus)) return false
    const value = focus as Partial<FocusSession>
    if (value.pausedSessions !== undefined) {
      if (!Array.isArray(value.pausedSessions)) return false
      const seen = new Set([(value.targetType || 'card') + ':' + value.cardId])
      for (const paused of value.pausedSessions) {
        if (!paused || paused.running || paused.pausedSessions !== undefined || !this.canSaveFocusState(paused)) return false
        const key = (paused.targetType || 'card') + ':' + paused.cardId
        if (seen.has(key)) return false
        seen.add(key)
      }
    }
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
      const commandId = newCommandId()
      const result = await this.retryTransportOnce(() => running.client.saveFocusState(commandId, normalized))
      if (!result.ok) throw kernelMutationError(result.error.code)
      if (result.data.changed) wakePendingSync()
      return result.data.applied
    })
  }

  completeFocusSession(completion: KernelFocusCompletion): Promise<boolean> {
    return this.enqueue(async () => {
      const running = await this.ensureRunning()
      const commandId = newCommandId()
      const result = await this.retryTransportOnce(() => running.client.completeFocusSession(commandId, completion))
      if (!result.ok) throw kernelMutationError(result.error.code)
      if (result.data.applied) wakePendingSync()
      return result.data.applied
    })
  }

  async restoreBootstrap(source: string, destination: string, workspaceId: string, through: Record<string, number>): Promise<void> {
    await promisify(execFile)(this.options.executable, [
      '--workspace', source, '--sync-id', workspaceId, '--export-bootstrap', destination,
      '--restore-through', JSON.stringify(through)
    ])
  }

  async exportBootstrap(workspaceId: string, destination: string): Promise<void> {
    const source = this.options.getWorkspacePath()
    if (!source) throw kernelMutationError('workspace_not_open')
    await promisify(execFile)(this.options.executable, [
      '--workspace', source, '--sync-id', workspaceId, '--export-bootstrap', destination
    ])
  }

  // Import owns the workspace switch barrier. Isolate inspection and image
  // validation from the active writer so no operation can target the old DB.
  async recoverBootstrapImages(path: string, workspaceId: string,
    download: (sources: string[], verify: (name: string, bytes: Uint8Array) => Promise<void>) => Promise<void>): Promise<void> {
    const { stdout } = await promisify(execFile)(this.options.executable,
      ['--workspace', path, '--sync-id', workspaceId, '--inspect-bootstrap'], { maxBuffer: 32 * 1024 * 1024 })
    const names: string[] = JSON.parse(stdout)
    if (!names.length) return
    const isolated = await startKernel(this.options.executable, path)
    try {
      await download(names.map(name => 'yishankanban-attachment://image/' + name), async (name, bytes) => {
        const verified = await isolated.client.validateSyncImage(name, bytes)
        if (!verified.ok || !verified.data) throw kernelMutationError('validation_failed')
      })
    } finally { await isolated.stop() }
  }

  privacyAccess(input: Parameters<import('./kernelHttpClient').KernelHttpClient['privacyAccess']>[0]) {
    const path = this.options.getWorkspacePath()
    return this.enqueue(async () => {
      if (path !== this.options.getWorkspacePath()) throw new Error('PRIVACY_LOCKED')
      const result = await (await this.ensureRunning()).client.privacyAccess(input)
      if (!result.ok) throw new Error(input.action === 'unlock' ? 'INVALID_PASSWORD' : 'PRIVACY_LOCKED')
      return result.data
    })
  }

  checkpointPage(workspaceId: string, cursor: import('../storage/syncBaseline').SyncEntityCursor,
    publication?: import('../sync/logicalCheckpointTransport').CheckpointPublication) {
    return this.enqueue(async () => {
      const result = await (await this.ensureRunning()).client.checkpointPage(workspaceId, cursor, publication)
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data
    }, 'maintenance')
  }

  async validateSyncImage(name: string, bytes: Uint8Array): Promise<void> {
    const result = await this.enqueue(async () => (await this.ensureRunning()).client.validateSyncImage(name, bytes), 'maintenance')
    if (!result.ok || !result.data) throw kernelMutationError('validation_failed')
  }

  v2Session() {
    const epoch = this.workspaceEpoch
    const path = this.options.getWorkspacePath()
    return {
      exchangeSyncV2: (...args: Parameters<RunningKernel['client']['exchangeSyncV2']>) =>
        this.enqueue(async () => {
          if (path !== this.options.getWorkspacePath()) throw kernelMutationError('workspace_not_open')
          if (epoch !== this.workspaceEpoch) throw new SyncSessionExpired()
          const running = await this.ensureRunning()
          const result = await running.client.exchangeSyncV2(...args)
          if (!result.ok && result.error.code === 'workspace_not_open') {
            // A live process without a repository cannot be fixed by replacing
            // just the JS wrapper. Use normal serialized startup on the next call.
            if (this.running === running) this.workspacePath = null
            throw new SyncSessionExpired()
          }
          return result
        }, 'maintenance')
    }
  }

  createSyncStore(): LocalSyncStore {
    const epoch = this.workspaceEpoch
    const path = this.options.getWorkspacePath()
    const request = <T>(operation: (client: RunningKernel['client']) => Promise<import('../../application/kernel/contracts').KernelResult<T>>): Promise<T> =>
      this.enqueue(async () => {
        if (epoch !== this.workspaceEpoch || path !== this.options.getWorkspacePath()) throw kernelMutationError('workspace_not_open')
        const running = await this.ensureRunning()
        const result = await operation(running.client)
        if (!result.ok) throw kernelMutationError(result.error.code)
        return result.data
      }, 'maintenance')
    return {
      identity: () => request(client => client.syncIdentity()),
      pending: async limit => {
        // Each page commits separately, yielding the queue to interactive work.
        for (let page = 0; page < 8; page++) {
          if (!await request(client => client.seedSyncBaseline(limit))) break
        }
        return request(client => client.claimSyncOperations(limit))
      },
      acknowledge: async (id, revision) => { await request(client => client.acknowledgeSyncOperation(id, revision)) },
      defer: async (id, message) => { await request(client => client.deferSyncOperation(id, message)) },
      cursor: () => request(client => client.syncCursor()).then(result => result.cursor),
      stageRemoteBatch: async batch => { await request(client => client.stageRemoteSyncBatch(batch)) },
      applyStaged: async limit => {
        // Keep the transport page large, but give foreground work a turn between commits.
        const budget = Math.min(500, limit > 0 ? limit : 100)
        const slice = 12
        const result = await request(client => client.applyStagedCoreSync(Math.min(slice, budget)))
        for (let used = slice; used < budget && result.remaining; used += slice) {
          const next = await request(client => client.applyStagedCoreSync(Math.min(slice, budget - used)))
          result.applied += next.applied
          result.conflicts += next.conflicts
          result.changes.push(...next.changes)
          result.remaining = next.remaining
          if (!next.applied && !next.conflicts) break
        }
        return result
      },
      recordRuntimeError: async message => { await request(client => client.recordSyncRuntimeStatus(message)) }
    }
  }

  canReorderTaskCards(positions: KernelCardPosition[]): boolean {
    if (!Array.isArray(positions) || positions.length < 1 || positions.length > 100000) return false
    return positions.every((position) => {
      if (!position || typeof position.id !== 'string' || !position.id || typeof position.boardId !== 'string'
        || !position.boardId || position.parentId !== null && typeof position.parentId !== 'string'
        || !Number.isFinite(position.sort)) return false
      return true
    })
  }

  reorderTaskCards(positions: KernelCardPosition[]): Promise<boolean> {
    return this.enqueue(async () => {
      if (!this.canReorderTaskCards(positions)) throw kernelMutationError('validation_failed')
      const commandId = newCommandId(); const running = await this.ensureRunning()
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
      const commandId = newCommandId(); const running = await this.ensureRunning()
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
      const commandId = newCommandId(); const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.permanentlyDeleteTaskCard(commandId, cardId, metadata.recordVersion))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return result.data.status === 'applied'
    })
  }

  createKanban(kanban: BoardMetadata): Promise<{ success: true; kanban: BoardShell; event: KernelChangeEvent | null }> {
    return this.enqueue(async () => {
      if (!isValidKanban(kanban)) throw kernelMutationError('validation_failed')
      const commandId = newCommandId(); const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.createKanban(commandId, kanban))
      if (!result.ok) throw kernelMutationError(result.error.code, result.error.messageKey)
      this.publishCommitted(running, result.data.event)
      return { success: true, kanban: result.data.kanban, event: result.data.event }
    })
  }

  patchKanban(kanbanId: string, patch: BoardMutationPatch): Promise<{ success: true; kanban: BoardShell; event: KernelChangeEvent | null }> {
    return this.enqueue(async () => {
      if (!kanbanId || !isValidKanbanPatch(patch)) throw kernelMutationError('validation_failed')
      const expected = this.options.getKanbanRecordVersion(kanbanId)
      if (expected == null) throw kernelMutationError('not_found')
      const commandId = newCommandId(); const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.patchKanban(commandId, kanbanId, expected, patch))
      if (!result.ok) throw kernelMutationError(result.error.code, result.error.messageKey)
      this.publishCommitted(running, result.data.event)
      return { success: true, kanban: result.data.kanban, event: result.data.event }
    })
  }

  createProject(project: Project, freeEdition?: boolean): Promise<{ success: true; project: Project; event: KernelChangeEvent | null }> {
    return this.enqueue(async () => {
      if (!isValidProject(project)) throw kernelMutationError('validation_failed')
      const commandId = newCommandId()
      const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.createProject(commandId, {
        ...project, recordVersion: Math.max(1, project.recordVersion || 1), syncRevision: Math.max(0, project.syncRevision || 0)
      }, freeEdition))
      if (!result.ok) throw kernelMutationError(result.error.code, result.error.messageKey)
      return { success: true, project: result.data.project, event: result.data.event }
    })
  }

  patchProject(projectId: string, patch: ProjectMutationPatch, freeEdition?: boolean): Promise<{ success: true; project: Project; event: KernelChangeEvent | null }> {
    return this.enqueue(async () => {
      if (!projectId || !isValidProjectPatch(patch)) throw kernelMutationError('validation_failed')
      const expectedRecordVersion = this.options.getProjectRecordVersion(projectId)
      if (expectedRecordVersion == null) throw kernelMutationError('not_found')
      const commandId = newCommandId()
      const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.patchProject(commandId, projectId, expectedRecordVersion, patch, freeEdition))
      if (!result.ok) throw kernelMutationError(result.error.code, result.error.messageKey)
      return { success: true, project: result.data.project, event: result.data.event }
    })
  }

  saveProjectLifecycle(projectId: string, archivedAt: string | null, deletedAt: string | null, freeEdition?: boolean): Promise<boolean> {
    if (archivedAt && deletedAt) return Promise.reject(kernelMutationError('validation_failed'))
    return this.patchProject(projectId, { archivedAt, deletedAt }, freeEdition).then(() => true)
  }

  restoreKanban(kanbanId: string): Promise<boolean> {
    return this.patchKanban(kanbanId, { status: 'active', statusChangedAt: null }).then(() => true)
  }

  permanentlyDeleteProject(projectId: string): Promise<boolean> {
    return this.enqueue(async () => {
      const expected = this.options.getProjectRecordVersion(projectId)
      if (expected == null) throw kernelMutationError('not_found')
      const commandId = newCommandId(); const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.permanentlyDeleteProject(commandId, projectId, expected))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return true
    })
  }

  permanentlyDeleteKanban(kanbanId: string): Promise<boolean> {
    return this.enqueue(async () => {
      const expected = this.options.getKanbanRecordVersion(kanbanId)
      if (expected == null) throw kernelMutationError('not_found')
      const commandId = newCommandId(); const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.permanentlyDeleteKanban(commandId, kanbanId, expected))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return true
    })
  }

  createTag(tag: CardTag): Promise<KernelTagWriteResult> {
    return this.enqueue(async () => {
      if (!isValidTag(tag)) throw kernelMutationError('validation_failed')
      const commandId = newCommandId()
      const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.createTag(commandId, toKernelTag(tag)))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return { success: true, tag: result.data.tag, event: result.data.event }
    })
  }

  patchTag(tagId: string, patch: TagMutationPatch & {moveTargetId?: string; movePlacement?: import('../../shared/types/tag').TagPlacement}): Promise<KernelTagWriteResult> {
    return this.enqueue(async () => {
      if (!tagId || !isValidTagPatch(patch)) throw kernelMutationError('validation_failed')
      const expectedRecordVersion = this.options.getTagRecordVersion(tagId)
      if (expectedRecordVersion == null) throw kernelMutationError('not_found')
      const commandId = newCommandId()
      const running = await this.ensureRunning()
      const result = await this.retryTransportOnce(() => running.client.patchTag(commandId, tagId, expectedRecordVersion, patch))
      if (!result.ok) throw kernelMutationError(result.error.code)
      return { success: true, tag: result.data.tag, event: result.data.event }
    })
  }

  async dispose(): Promise<void> {
    this.stopping = true
    await Promise.all([this.commands.close(), this.cancelReads()])
    await this.starting?.catch(() => undefined)
    const running = this.running
    this.stopSubscription?.()
    this.stopSubscription = null
    this.running = null
    this.workspacePath = null
    this.recurrenceCursor = ''
    if (running) await running.stop()
  }

  private readEpoch(): number {
    if (this.switching || this.stopping) throw kernelMutationError('workspace_not_open')
    return this.workspaceEpoch
  }

  async withWorkspaceBarrier<T>(operation: () => Promise<T>): Promise<T> {
    if (this.switching || this.stopping) throw kernelMutationError('workspace_not_open')
    this.switching = true
    try {
      // Admission is closed. Drain both lanes before rebinding, even on A → B → A.
      await Promise.all([this.cancelReads(), this.commands.submit(async () => {}), this.commands.submit(async () => {}, 'maintenance'), this.commands.submit(async () => {}, 'idle')])
      this.workspaceEpoch++
      this.recurrenceCursor = ''
      return await operation()
    } finally {
      this.switching = false
    }
  }

  private foregroundFence: Promise<void> = Promise.resolve()
  private readonly reads = new Set<AbortController>()
  private readonly drainingReads = new Set<Promise<void>>()

  private async cancelReads(): Promise<void> {
    for (const controller of this.reads) controller.abort()
    await Promise.all(this.drainingReads)
  }

  // Wait for foreground commands submitted before this read. Independent
  // maintenance can keep writing while SQLite serves a committed snapshot.
  private async read<T>(operation: (client: RunningKernel['client']) => Promise<T>, lane: 'foreground' | 'idle' = 'foreground'): Promise<T> {
    const epoch = this.readEpoch()
    const path = this.options.getWorkspacePath()
    const controller = new AbortController()
    const current = () => !controller.signal.aborted && epoch === this.workspaceEpoch && path === this.options.getWorkspacePath()
    const execute = async () => {
      if (!current()) throw kernelMutationError('workspace_not_open')
      const running = await this.ensureRunning()
      if (!current()) throw kernelMutationError('workspace_not_open')
      const value = await operation(running.client.forRead(controller.signal))
      if (!current()) throw kernelMutationError('workspace_not_open')
      return value
    }
    this.reads.add(controller)
    // Only admission uses the idle lane. Never occupy the writer while an
    // admitted read runs, and always respect the preceding foreground fence.
    const fence = this.foregroundFence
    const admitted = lane === 'idle' ? this.enqueue(async () => {}, 'idle') : Promise.resolve()
    const pending = Promise.all([fence, admitted]).then(execute)
    const drained = pending.then(() => {}, () => {})
    this.drainingReads.add(drained)
    try { return await pending } catch (error) {
      if (!current()) throw kernelMutationError('workspace_not_open')
      if (error instanceof KernelMutationError) throw error
      throw kernelMutationError('internal_error')
    } finally {
      this.reads.delete(controller)
      this.drainingReads.delete(drained)
    }
  }

  private enqueue<T>(operation: () => Promise<T>, lane: 'foreground' | 'maintenance' | 'idle' = 'foreground'): Promise<T> {
    if (this.switching) return Promise.reject(kernelMutationError('workspace_not_open'))
    // Serialize commands so a workspace switch cannot race an in-flight write.
    const workspacePath = this.options.getWorkspacePath()
    const submitted = this.commands.submit(() => {
      if (this.options.getWorkspacePath() !== workspacePath) throw kernelMutationError('workspace_not_open')
      return operation()
    }, lane).catch((error: unknown) => {
      if (error instanceof KernelMutationError || error instanceof SyncSessionExpired) throw error
      throw kernelMutationError('internal_error')
    })
    if (lane === 'foreground') this.foregroundFence = submitted.then(() => {}, () => {})
    return submitted
  }

  async prepareWorkspace(workspacePath: string) {
    if (!this.switching || this.stopping) throw kernelMutationError('workspace_not_open')
    const staged = await this.stageKernel(workspacePath)
    try {
      const catalog = await staged.running.client.loadWorkspaceCatalog()
      if (!catalog.ok) throw kernelMutationError(catalog.error.code)
      return { ...staged, catalog: catalog.data }
    } catch (error) {
      await staged.abort()
      throw error
    }
  }

  private async stageKernel(workspacePath: string) {
    const running = await startKernel(this.options.executable, workspacePath, true, this.options.freeEdition)
    const cursor = await running.client.currentEventSequence().catch(async error => { await running.stop(); throw error })
    if (!cursor.ok) {
      await running.stop()
      throw kernelMutationError(cursor.error.code)
    }
    try {
      const unsubscribe = await running.client.subscribe(cursor.data.sequence, (event) => {
        if (this.running !== running || this.options.getWorkspacePath() !== workspacePath) return
        if (event.sequence > this.streamedThrough + 1) {
          this.echoes.clear()
          this.published.clear()
          this.options.onEventGap?.()
        }
        this.streamedThrough = Math.max(this.streamedThrough, event.sequence)
        if (!this.published.delete(event.sequence)) {
          wakePendingSync()
          if (!this.echoes.consume(event)) this.options.onEvent?.(event)
        }
      })
      return {
        running,
        abort: async () => { unsubscribe(); await running.stop() },
        commit: () => {
          const previous = this.running
          this.stopSubscription?.()
          this.running = running
          this.workspacePath = workspacePath
          this.recurrenceCursor = ''
          this.echoes.clear()
          this.published.clear()
          this.streamedThrough = cursor.data.sequence
          this.stopSubscription = unsubscribe
          if (previous) void previous.stop().catch(() => console.warn('Previous kernel shutdown failed'))
        }
      }
    } catch (error) {
      await running.stop()
      throw error
    }
  }

  private async ensureRunning(): Promise<RunningKernel> {
    const workspacePath = this.options.getWorkspacePath()
    if (!workspacePath) throw kernelMutationError('workspace_not_open')
    if (this.running?.alive && this.workspacePath === workspacePath) return this.running
    // Initial project hydration issues several bounded reads concurrently.
    // They must share one Kernel startup; otherwise each read spawns a process
    // for the same writable workspace and the first card pages can all stall.
    if (this.starting) {
      const sharedStartup = this.starting
      const running = await sharedStartup
      if (this.options.getWorkspacePath() !== workspacePath) throw kernelMutationError('workspace_not_open')
      if (this.workspacePath === workspacePath) return running
      if (this.starting === sharedStartup) this.starting = null
      return this.ensureRunning()
    }
    const starting = (async (): Promise<RunningKernel> => {
      const staged = await this.stageKernel(workspacePath)
      if (workspacePath !== this.options.getWorkspacePath() || this.stopping || !staged.running.alive) {
        await staged.abort()
        throw kernelMutationError('workspace_not_open')
      }
      staged.commit()
      return staged.running
    })()
    this.starting = starting
    try { return await starting } finally { if (this.starting === starting) this.starting = null }
  }

  private async retryTransportOnce<T>(request: () => Promise<T>): Promise<T> {
    // The same command id is retained, so a timeout after commit is safe.
    try { return await request() } catch { return await request() }
  }
}

function isKernelCreatableCard(card: BoardCard): boolean {
  if (card.generatedByRuleId || card.sourceNoteId || card.sourceNoteBlockId || card.repeatInstance) return false
  if (card.kind === 'note') return !card.content?.trim() && card.cardType === 'note' && !card.isDirectory && !card.repeatEnabled && card.status !== 'deleted'
  if (card.cardType === 'recurrence_rule') return card.repeatEnabled
  if (card.cardType === 'directory') return card.isDirectory && !card.repeatEnabled
  return (!card.cardType || card.cardType === 'task') && !card.repeatEnabled && !card.isDirectory
}

function isKernelCreatableRecurrenceInstance(card: BoardCard): boolean {
  return card.kind === 'task' && card.cardType === 'task' && card.repeatEnabled === false
    && card.repeatInstance === true && card.isDirectory === false
    && typeof card.parentId === 'string' && card.parentId.length > 0
    && card.generatedByRuleId === card.parentId && typeof card.triggerAt === 'string' && card.triggerAt.length > 0
    && ((card.repeatCycleInterval == null && card.repeatCycleUnit == null) || (Number.isInteger(card.repeatCycleInterval) && (card.repeatCycleInterval || 0) >= 1
    && (card.repeatCycleUnit === 'minute' || card.repeatCycleUnit === 'hour' || card.repeatCycleUnit === 'day'
      || card.repeatCycleUnit === 'week' || card.repeatCycleUnit === 'month')))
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

function kernelMutationError(code: string, messageKey?: string): KernelMutationError {
  if (messageKey === 'kernel.error.kanbanLimit') return new KernelMutationError(mainLocalize('免费版每个项目最多支持 5 个看板，含已归档看板。', 'The free edition supports 5 kanbans per project, including archived kanbans.'))
  if (messageKey === 'kernel.error.habitLimit') return new KernelMutationError(mainLocalize('免费版每个工作空间最多支持 3 个活跃习惯。可先归档一个习惯。', 'The free edition supports 3 active habits per workspace. Archive a habit to make room.'))
  if (messageKey === 'kernel.error.projectLimit') return new KernelMutationError('The free edition allows up to three projects. Upgrade to Pro to add more.')
  if (messageKey === 'kernel.error.earlyCompletionLimit') return new KernelMutationError('EARLY_COMPLETION_LIMIT')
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
  const allowed = new Set(['title', 'titleAutoGenerated', 'parentId', 'sort', 'deletedAt', 'moveTargetId', 'movePlacement', 'mergeInto', 'mergeApproval', 'sourceTitle', 'targetTitle', 'deleteBranch'])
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
  if ('restoreInheritance' in value) return Object.keys(value).length === 1 && ['title', 'content', 'flagged', 'tagIds', 'reminders'].includes(value.restoreInheritance ?? '')
  const allowed = new Set(['title', 'titleAutoGenerated', 'content', 'cardType', 'isDirectory', 'status', 'executionStatus', 'lifecycleStatus',
    'statusBeforeDelete', 'statusChangedAt', 'flagged', 'dueAt', 'availableAt', 'triggerAt', 'startedAt',
    'repeatEnabled', 'repeatPaused', 'repeatPausedAt', 'repeatInterval', 'repeatUnit', 'repeatStart', 'repeatWeekdays',
    'repeatMonthDays', 'repeatPolicy', 'repeatAutoAbandonEnabled', 'repeatAutoAbandonAfter', 'repeatDueEnabled',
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
  'repeatMonthDays', 'repeatPolicy', 'repeatAutoAbandonEnabled', 'repeatAutoAbandonAfter', 'repeatDueEnabled',
  'repeatDueInterval', 'repeatDueUnit'
])
