import { interactionTiming } from '../../shared/interactionTiming'
import type { KernelClient } from '../../application/ports/KernelClient'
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
} from '../../application/kernel/contracts'

export class KernelHttpClient implements KernelClient {
  constructor(private readonly baseUrl: string, private readonly token: string, private readonly lifetime?: AbortSignal, private readonly freeEdition?: () => boolean) {}

  forRead(lifetime: AbortSignal): KernelHttpClient {
    return new KernelHttpClient(this.baseUrl, this.token, lifetime, this.freeEdition)
  }

  privacyAccess(input: { action: 'state' | 'lock' | 'unlock' | 'approve' | 'set'; password?: string; projectId?: string; isPrivate?: boolean }) {
    return this.request<{ pending?: boolean; configured: boolean; unlocked: boolean; privateProjectIds: string[] }>('/v1/privacy/access',
      { method: 'POST', body: JSON.stringify(input) })
  }

  health(): Promise<KernelResult<KernelHealth>> {
    return this.request('/v1/health')
  }

  listProjects(request: KernelProjectPageRequest): Promise<KernelResult<KernelProjectPage>> {
    const query = new URLSearchParams({ limit: String(request.limit) })
    if (request.includeArchived) query.set('includeArchived', 'true')
    if (request.cursor) query.set('cursor', Buffer.from(JSON.stringify(request.cursor)).toString('base64url'))
    return this.request(`/v1/projects?${query}`)
  }

  listKanbanShells(request: KernelKanbanShellsRequest): Promise<KernelResult<KernelKanbanShells>> {
    const query = request.includeArchived ? '?includeArchived=true' : ''
    return this.request(`/v1/projects/${encodeURIComponent(request.projectId)}/kanbans${query}`)
  }

  listRootCards(request: KernelCardPageRequest): Promise<KernelResult<KernelCardPage>> {
    const { kanbanId, ...body } = request
    return this.request(`/v1/kanbans/${encodeURIComponent(kanbanId)}/root-cards/query`, {
      method: 'POST',
      body: JSON.stringify(body)
    })
  }

  loadCalendarCards(request: import('../../application/kernel/contracts').KernelCalendarCardQuery): Promise<KernelResult<import('../../application/kernel/contracts').KernelGlobalCardPage>> {
    return this.request('/v1/calendar/cards/query', { method: 'POST', body: JSON.stringify(request) })
  }

  loadScheduleCards(request: import('../../application/kernel/contracts').KernelScheduleCardQuery): Promise<KernelResult<import('../../application/kernel/contracts').KernelGlobalCardPage>> {
    return this.request('/v1/schedule/cards/query', { method: 'POST', body: JSON.stringify(request) })
  }

  loadOverdueCards(request: import('../../application/kernel/contracts').KernelOverdueCardQuery): Promise<KernelResult<import('../../application/kernel/contracts').KernelGlobalCardPage>> {
    return this.request('/v1/overdue/cards/query', { method: 'POST', body: JSON.stringify(request) })
  }
  loadImportantCards(request: import('../../application/kernel/contracts').KernelImportantCardQuery): Promise<KernelResult<import('../../application/kernel/contracts').KernelGlobalCardPage>> {
    return this.request('/v1/important/cards/query', { method: 'POST', body: JSON.stringify(request) })
  }
  loadTagCards(request: import('../../application/kernel/contracts').KernelTagCardQuery): Promise<KernelResult<import('../../application/kernel/contracts').KernelGlobalCardPage>> {
    return this.request('/v1/tags/cards/query', { method: 'POST', body: JSON.stringify(request) })
  }
  countTagCards(request: import('../../application/kernel/contracts').KernelTagCardQuery): Promise<KernelResult<{ count: number }>> {
    return this.request('/v1/tags/cards/count', { method: 'POST', body: JSON.stringify(request) })
  }
  loadProjectStatusCards(request: import('../../application/kernel/contracts').KernelProjectStatusCardQuery): Promise<KernelResult<import('../../application/kernel/contracts').KernelGlobalCardPage>> {
    return this.request('/v1/projects/status-cards/query', { method: 'POST', body: JSON.stringify(request) })
  }
  searchWorkspace(request: import('../../application/kernel/contracts').KernelSearchRequest): Promise<KernelResult<import('../../application/kernel/contracts').KernelSearchPage>> {
    return this.request('/v1/search/query', { method: 'POST', body: JSON.stringify(request) })
  }
  listChildCards(cardId: string, request: { cursor: import('../../shared/types').BoardCardPageCursor | null; limit: number; query: import('../../shared/types').BoardCardPageQuery | null }): Promise<KernelResult<KernelCardPage>> {
    return this.request(`/v1/cards/${encodeURIComponent(cardId)}/children/query`, { method: 'POST', body: JSON.stringify(request) })
  }
  loadHierarchySummary(cardId: string): Promise<KernelResult<import('../../application/kernel/contracts').KernelHierarchySummary>> { return this.request(`/v1/cards/${encodeURIComponent(cardId)}/hierarchy-summary`) }
  loadHierarchyStatistics(cardIds: string[], now: string): Promise<KernelResult<Record<string, import('../../application/kernel/contracts').KernelHierarchyStatistics>>> { return this.request('/v1/cards/hierarchy-statistics/query', { method: 'POST', body: JSON.stringify({ cardIds, now }) }) }
  loadKanbanStatistics(kanbanIds: string[]): Promise<KernelResult<Record<string, import('../../application/kernel/contracts').KernelKanbanStatistics>>> { return this.request('/v1/kanbans/statistics/query', { method: 'POST', body: JSON.stringify({ boardIds: kanbanIds }) }) }
  hasActiveProjectNotes(projectId: string): Promise<KernelResult<{ exists: boolean }>> { return this.request(`/v1/projects/${encodeURIComponent(projectId)}/has-active-notes`) }
  loadNoteTaskGroups(boardId: string, now: string): Promise<KernelResult<import('../../shared/types').NoteTaskGroup[]>> { return this.request('/v1/notes/task-groups', { method: 'POST', body: JSON.stringify({boardId,now}) }) }
  delayReminder(input: import('../../shared/types').ReminderDelay): Promise<KernelResult<boolean>> { return this.request('/v1/reminders/delay', { method: 'POST', body: JSON.stringify(input) }) }
  loadWorkspaceCatalog(): Promise<KernelResult<import('../../application/kernel/contracts').KernelWorkspaceCatalog>> { return this.request('/v1/workspace/catalog') }
  loadWorkspaceSummary(): Promise<KernelResult<import('../../application/kernel/contracts').KernelWorkspaceSummary>> { return this.request('/v1/workspace/summary') }
  loadDeletionImpact(type: 'project' | 'board' | 'card' | 'habit' | 'tag', id: string, mergeInto?: string): Promise<KernelResult<import('../../application/kernel/contracts').KernelDeletionImpact>> { return this.request('/v1/data-management/deletion-impact/query', { method: 'POST', body: JSON.stringify({ type, id, mergeInto }) }) }
  loadDataManagementPage(lifecycle:'archived'|'deleted',limit:number,locate?: Pick<import('../../shared/types').DataManagementCursor, 'type' | 'id'> | null, after?: import('../../shared/types').DataManagementCursor):Promise<KernelResult<import('../../application/kernel/contracts').KernelDataManagementPage>>{return this.request('/v1/data-management/query',{method:'POST',body:JSON.stringify({lifecycle,limit,locateType:locate?.type??'',locateId:locate?.id??'',after})})}
  loadCardEntities(cardIds:string[]):Promise<KernelResult<import('../../shared/types').BoardCard[]>>{return this.request('/v1/cards/entities/query',{method:'POST',body:JSON.stringify({cardIds})})}
  loadCardContext(cardId:string):Promise<KernelResult<import('../../shared/types').CardLoadContext|null>>{return this.request(`/v1/cards/${encodeURIComponent(cardId)}/context`)}
  loadCardExecutionContext(cardId:string):Promise<KernelResult<import('../../shared/types').CardExecutionContext|null>>{return this.request(`/v1/cards/${encodeURIComponent(cardId)}/execution-context`)}
  loadCardExecutionContexts(cardIds:string[]):Promise<KernelResult<Record<string,import('../../shared/types').CardExecutionContext>>>{return this.request('/v1/cards/execution-contexts/query',{method:'POST',body:JSON.stringify({cardIds})})}
  loadSyncConflicts(limit:number):Promise<KernelResult<import('../../shared/types').SyncConflictPage>>{return this.request(`/v1/sync/conflicts?limit=${encodeURIComponent(String(limit))}`)}
  loadSyncStatus():Promise<KernelResult<import('../../shared/types').SyncStatusSummary>>{return this.request('/v1/sync/status')}
  resolveSyncConflict(id:string,resolution:'keep_local'|'use_remote'):Promise<KernelResult<import('../../application/sync/types').SyncEntityChange|null>>{return this.request(`/v1/sync/conflicts/${encodeURIComponent(id)}/resolve`,{method:'POST',body:JSON.stringify({resolution})})}
  searchReferenceTargets(query: string, limit: number): Promise<KernelResult<import('../../application/kernel/contracts').KernelReferenceTarget[]>> { return this.request('/v1/references/targets/query',{method:'POST',body:JSON.stringify({query,limit})}) }
  loadBacklinks(targetType:'note'|'note_block'|'card',targetId:string):Promise<KernelResult<import('../../application/kernel/contracts').KernelEntityBacklink[]>>{return this.request('/v1/references/backlinks/query',{method:'POST',body:JSON.stringify({targetType,targetId})})}
  loadCardReferences(cardId:string):Promise<KernelResult<import('../../application/kernel/contracts').KernelCardReference[]>>{return this.request(`/v1/cards/${encodeURIComponent(cardId)}/references`)}
  resolveReference(targetType:'note'|'note_block'|'card',targetId:string):Promise<KernelResult<import('../../application/kernel/contracts').KernelReferenceLocation|null>>{return this.request('/v1/references/resolve',{method:'POST',body:JSON.stringify({targetType,targetId})})}
  setCardReference(cardId:string,targetType:'note'|'note_block'|'card',targetId:string,add:boolean,commandId?:string,kind?:string):Promise<KernelResult<{applied:boolean}>>{return this.request(`/v1/cards/${encodeURIComponent(cardId)}/references`,{method:'POST',body:JSON.stringify({commandId,targetType,targetId,add,kind})})}
  patchAppState(key:string,patch:Record<string,unknown>,commandId?:string):Promise<KernelResult<{applied:boolean}>>{return this.request(`/v1/app-state/${encodeURIComponent(key)}`,{method:'PATCH',body:JSON.stringify({commandId,patch})})}

  loadTaskStatistics(request: import('../../application/kernel/contracts').KernelTaskStatisticsRequest): Promise<KernelResult<import('../../application/kernel/contracts').KernelTaskStatisticsSummary>> {
    return this.request('/v1/statistics/tasks/query', { method: 'POST', body: JSON.stringify(request) })
  }

  loadFocusStatistics(request: import('../../application/kernel/contracts').KernelFocusStatisticsRequest): Promise<KernelResult<import('../../application/kernel/contracts').KernelFocusStatisticsSummary>> {
    return this.request('/v1/statistics/focus/query', { method: 'POST', body: JSON.stringify(request) })
  }
  loadGlobalFocusStatistics(): Promise<KernelResult<import('../../shared/types').GlobalFocusStatistics>> {
    return this.request('/v1/statistics/focus/query', { method: 'POST', body: JSON.stringify({ globalOnly: true }) })
  }

  assignFocus(input: import('../../shared/types').FocusAssignment): Promise<KernelResult<import('../../shared/types').FocusRecord>> {
    return this.request('/v1/focus-records/assign', { method: 'POST', body: JSON.stringify(input) })
  }

  planTagMove(input: import('../../shared/types').TagMove): Promise<KernelResult<import('../../shared/types').TagChange>> {
    return this.request('/v1/tags/move/plan', { method: 'POST', body: JSON.stringify(input) })
  }

  planReminders(input: import('../../shared/types').ReminderPlanQuery): Promise<KernelResult<import('../../shared/types').ReminderPlan>> {
    return this.request('/v1/reminders/plan', { method: 'POST', body: JSON.stringify(input) })
  }

  recordFocusCredit(commandId: string, record: import('../../shared/types').FocusRecord): Promise<KernelResult<import('../../application/kernel/contracts').KernelFocusCreditResult>> {
    return this.request('/v1/focus-records', { method: 'POST', body: JSON.stringify({ commandId, payload: record }) })
  }

  saveFocusState(commandId: string, focus: import('../../application/kernel/contracts').KernelFocusState | null): Promise<KernelResult<import('../../application/kernel/contracts').KernelFocusStateResult>> {
    return this.request('/v1/focus-state', { method: 'POST', body: JSON.stringify({ commandId, payload: focus }) })
  }

  completeFocusSession(commandId: string, completion: import('../../application/kernel/contracts').KernelFocusCompletion): Promise<KernelResult<import('../../application/kernel/contracts').KernelFocusCreditResult>> {
    return this.request('/v1/focus-sessions/complete', { method: 'POST', body: JSON.stringify({ commandId, payload: completion }) })
  }

  syncIdentity(): Promise<KernelResult<import('../../application/sync/types').SyncIdentity>> {
    return this.request('/v1/sync/identity')
  }

  checkpointPage(workspaceId: string, cursor: import('../storage/syncBaseline').SyncEntityCursor,
    publication?: import('../sync/logicalCheckpointTransport').CheckpointPublication) {
    return this.request<import('../sync/logicalCheckpointTransport').CheckpointPage>('/v1/sync/checkpoint', {
      method: 'POST', body: JSON.stringify({ workspaceId, ...cursor, limit: 100, publication })
    })
  }

  exchangeSyncV2(generation: string, request: string, results: import('../sync/objectStore').V2ObjectResult[], workspaceId?: string) {
    return this.request<import('../sync/objectStore').V2Step>('/v1/sync/v2/exchange', {
      method: 'POST', body: JSON.stringify({ generation, request, results, workspaceId })
    })
  }

  claimSyncOperations(limit: number): Promise<KernelResult<import('../../application/sync/types').SyncOperation[]>> {
    return this.request('/v1/sync/claim', { method: 'POST', body: JSON.stringify({ limit }) })
  }

  noteHistory(input: import('../../shared/types').NoteHistoryRequest) {
    return this.request<import('../../shared/types').NoteVersionPage & { changed: boolean }>('/v1/notes/history',
      { method: 'POST', body: JSON.stringify(input) })
  }

  seedSyncBaseline(limit: number): Promise<KernelResult<boolean>> {
    return this.request('/v1/sync/baseline', { method: 'POST', body: JSON.stringify({ limit }) })
  }

  validateSyncImage(name: string, bytes: Uint8Array): Promise<KernelResult<boolean>> {
    return this.request('/v1/sync/image?' + new URLSearchParams({ name }), {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes as BodyInit
    })
  }

  pendingSyncOperations(limit: number): Promise<KernelResult<import('../../application/sync/types').SyncOperation[]>> {
    return this.request(`/v1/sync/outbox?${new URLSearchParams({ limit: String(limit) })}`)
  }

  acknowledgeSyncOperation(operationId: string, revision: number): Promise<KernelResult<{ applied: boolean }>> {
    return this.request(`/v1/sync/outbox/${encodeURIComponent(operationId)}/ack`, { method: 'POST', body: JSON.stringify({ revision }) })
  }

  deferSyncOperation(operationId: string, message: string): Promise<KernelResult<{ applied: boolean }>> {
    return this.request(`/v1/sync/outbox/${encodeURIComponent(operationId)}/defer`, { method: 'POST', body: JSON.stringify({ message }) })
  }

  syncCursor(): Promise<KernelResult<{ cursor: string | null }>> { return this.request('/v1/sync/cursor') }

  stageRemoteSyncBatch(batch: import('../../application/sync/types').SyncPullResult): Promise<KernelResult<{ applied: boolean }>> {
    return this.request('/v1/sync/inbox/stage', { method: 'POST', body: JSON.stringify(batch) })
  }

  applyStagedCoreSync(limit: number): Promise<KernelResult<{ applied: number; conflicts: number; changes: import('../../application/sync/types').SyncEntityChange[]; remaining: boolean }>> {
    return this.request('/v1/sync/inbox/apply-core', { method: 'POST', body: JSON.stringify({ limit }) })
  }

  recordSyncRuntimeStatus(message: string | null): Promise<KernelResult<{ applied: boolean }>> {
    return this.request('/v1/sync/runtime-status', { method: 'POST', body: JSON.stringify({ message }) })
  }

  reminderSpecs(cardId: string): Promise<KernelResult<import('../../shared/types').CardReminderSpec[]>> {
    return this.request(`/v1/cards/${encodeURIComponent(cardId)}/reminders`)
  }

  setReminderSpecs(commandId: string, cardId: string, payload: import('../../shared/types').CardReminderSpec[]): Promise<KernelResult<unknown[]>> {
    return this.request(`/v1/cards/${encodeURIComponent(cardId)}/reminders`, { method: 'PUT', body: JSON.stringify({ commandId, payload }) })
  }

  nowCards(query: import('../../shared/types').NowCardQuery, limit: number): Promise<KernelResult<import('../../shared/types').NowCardPage>> {
    return this.request('/v1/now/cards/query', { method: 'POST', body: JSON.stringify({ ...query, smartVisible: query.smartVisible === true, limit: Math.trunc(limit) || 24 }) })
  }

  habitStatistics(query: Record<string, unknown>): Promise<KernelResult<import('../../shared/types').HabitStatisticsSummary>> {
    return this.request('/v1/statistics/habits/query', { method: 'POST', body: JSON.stringify(query) })
  }

  loadHabitPage(start: string, end: string, statisticsRange: unknown = 'all', statisticsEnd: unknown = end, projectIds: string[] = [], includeUnassigned = false, habitId?: string): Promise<KernelResult<import('../../shared/types').HabitPage>> {
    const params = new URLSearchParams({ start, end, statisticsRange: String(statisticsRange), statisticsEnd: String(statisticsEnd), includeUnassigned: String(includeUnassigned) })
    for (const id of projectIds) params.append('projectId', id)
    if (habitId) params.set('habitId', habitId)
    return this.request(`/v1/habits?${params}`)
  }

  createHabit(commandId: string, input: import('../../shared/types').HabitInput): Promise<KernelResult<{ habit: import('../../shared/types').Habit; event: KernelChangeEvent | null }>> {
    return this.request('/v1/habits', { method: 'POST', body: JSON.stringify({ commandId, freeEdition: this.freeEdition?.(), payload: input }) })
  }

  updateHabit(commandId: string, habitId: string, expectedRecordVersion: number, input: import('../../shared/types').HabitInput): Promise<KernelResult<{ habit: import('../../shared/types').Habit; event: KernelChangeEvent | null }>> {
    return this.request(`/v1/habits/${encodeURIComponent(habitId)}`, { method: 'PUT', body: JSON.stringify({ commandId, freeEdition: this.freeEdition?.(), expectedRecordVersion, payload: input }) })
  }

  setHabitLifecycle(commandId: string, habitId: string, expectedRecordVersion: number, archived: boolean): Promise<KernelResult<{ habit: import('../../shared/types').Habit; event: KernelChangeEvent | null }>> {
    return this.request(`/v1/habits/${encodeURIComponent(habitId)}/lifecycle`, { method: 'POST', body: JSON.stringify({ commandId, freeEdition: this.freeEdition?.(), expectedRecordVersion, archived }) })
  }

  setHabitCheckin(commandId: string, habitId: string, date: string, value: number, note: string, expected?: import('../../shared/types').HabitCheckinExpectation): Promise<KernelResult<{ checkin: import('../../shared/types').HabitCheckin; event: KernelChangeEvent | null }>> {
    return this.request(`/v1/habits/${encodeURIComponent(habitId)}/checkins/${encodeURIComponent(date)}`, { method: 'PUT', body: JSON.stringify({ commandId, value, note, expected }) })
  }

  loadNoteDocument(noteId: string): Promise<KernelResult<import('../../application/kernel/contracts').KernelNoteDocument>> {
    return this.request(`/v1/notes/${encodeURIComponent(noteId)}/document`)
  }

  saveNoteDocument(commandId: string, noteId: string, expectedRevision: number,
    document: Record<string, unknown>, changes?: {
      reconcileTodos?: boolean
      createdBoundTasks?: import('../../shared/types').BoardCard[]
      removedBoundTasks?: import('../../shared/types').SaveNoteBlockDocumentInput['removedBoundTasks']
      restoreVersionId?: string
    }): Promise<KernelResult<import('../../application/kernel/contracts').KernelNoteDocumentMutationResult>> {
    return this.request(`/v1/notes/${encodeURIComponent(noteId)}/document`, {
      method: 'PUT', body: JSON.stringify({ commandId, expectedRevision, document, ...changes })
    })
  }

  listDueRecurrenceRules(at: string, limit = 100, afterId = ''): Promise<KernelResult<import('../../application/kernel/contracts').KernelDueRecurrenceRule[]>> {
    return this.request(`/v1/recurrence/due?${new URLSearchParams({ at, limit: String(limit), ...(afterId ? { after: afterId } : {}) })}`)
  }

  createProject(commandId: string, project: import('../../shared/types').Project, freeEdition?: boolean): Promise<KernelResult<KernelProjectMutationResult>> {
    return this.request('/v1/projects', { method: 'POST', body: JSON.stringify({ commandId, freeEdition, payload: project }) })
  }

  patchProject(commandId: string, projectId: string, expectedRecordVersion: number,
    patch: import('../../shared/types').ProjectMutationPatch, freeEdition?: boolean): Promise<KernelResult<KernelProjectMutationResult>> {
    return this.request(`/v1/projects/${encodeURIComponent(projectId)}`, {
      method: 'PATCH', body: JSON.stringify({ commandId, freeEdition, expectedRecordVersion, payload: patch })
    })
  }

  permanentlyDeleteProject(commandId: string, projectId: string, expectedRecordVersion: number): Promise<KernelResult<KernelProjectMutationResult>> {
    return this.request(`/v1/projects/${encodeURIComponent(projectId)}`, {
      method: 'DELETE', body: JSON.stringify({ commandId, expectedRecordVersion })
    })
  }

  createKanban(commandId: string, kanban: import('../../shared/types').BoardMetadata): Promise<KernelResult<KernelKanbanMutationResult>> {
    return this.request('/v1/kanbans', { method: 'POST', body: JSON.stringify({ commandId, freeEdition: this.freeEdition?.(), payload: kanban }) })
  }

  patchKanban(commandId: string, kanbanId: string, expectedRecordVersion: number,
    patch: import('../../shared/types').BoardMutationPatch): Promise<KernelResult<KernelKanbanMutationResult>> {
    return this.request(`/v1/kanbans/${encodeURIComponent(kanbanId)}`, {
      method: 'PATCH', body: JSON.stringify({ commandId, freeEdition: this.freeEdition?.(), expectedRecordVersion, payload: patch })
    })
  }

  permanentlyDeleteKanban(commandId: string, kanbanId: string, expectedRecordVersion: number): Promise<KernelResult<KernelKanbanMutationResult>> {
    return this.request(`/v1/kanbans/${encodeURIComponent(kanbanId)}`, {
      method: 'DELETE', body: JSON.stringify({ commandId, expectedRecordVersion })
    })
  }

  noteSnapshots(ids: string[]) {
    return this.request<import('../../shared/types').NoteSnapshot[]>('/v1/notes/metadata', {
      method: 'POST', body: JSON.stringify({ ids })
    })
  }

  mutateWorkspace(commandId: string, payload: import('../../application/kernel/contracts').KernelWorkspaceBatch) {
    return this.request<import('../../application/kernel/contracts').KernelWorkspaceResult>('/v1/workspace/mutations', {
      method: 'POST', body: JSON.stringify({ commandId, payload: this.freeEdition ? { ...payload, freeEdition: this.freeEdition() } : payload })
    })
  }

  mutateTaskCards(commandId: string, payload: import('../../application/kernel/createBatch').KernelTaskBatch): Promise<KernelResult<KernelCardBatchMutationResult>> {
    return this.request('/v1/cards/mutations', { method: 'POST', body: JSON.stringify({ commandId, payload }) })
  }

  createTaskCards(commandId: string, cards: import('../../shared/types').BoardCard[]): Promise<KernelResult<KernelCardBatchMutationResult>> {
    return this.request('/v1/cards/batch', { method: 'POST', body: JSON.stringify({ commandId, payload: cards }) })
  }

  patchTaskCard(commandId: string, cardId: string, expectedRecordVersion: number,
    patch: import('../../shared/types').CardMutationPatch): Promise<KernelResult<KernelCardMutationResult>> {
    return this.request(`/v1/cards/${encodeURIComponent(cardId)}`, {
      method: 'PATCH', body: JSON.stringify({ commandId, expectedRecordVersion, payload: patch })
    })
  }

  expandRecurrenceRule(commandId: string, cardId: string, expectedRecordVersion: number, at: string, maxChanges?: number): Promise<KernelResult<KernelCardBatchMutationResult>> {
    return this.request(`/v1/cards/${encodeURIComponent(cardId)}/expand-recurrence`, {
      method: 'POST', body: JSON.stringify({ commandId, expectedRecordVersion, at, maxChanges })
    })
  }

  reorderTaskCards(commandId: string, positions: KernelCardPosition[]): Promise<KernelResult<KernelCardPositionMutationResult>> {
    return this.request('/v1/cards/reorder', { method: 'POST', body: JSON.stringify({ commandId, payload: positions }) })
  }

  restoreTaskCard(commandId: string, cardId: string, expectedRecordVersion: number): Promise<KernelResult<KernelCardLifecycleMutationResult>> {
    return this.request(`/v1/cards/${encodeURIComponent(cardId)}/restore`, {
      method: 'POST', body: JSON.stringify({ commandId, expectedRecordVersion })
    })
  }

  permanentlyDeleteTaskCard(commandId: string, cardId: string, expectedRecordVersion: number): Promise<KernelResult<KernelCardLifecycleMutationResult>> {
    return this.request(`/v1/cards/${encodeURIComponent(cardId)}`, {
      method: 'DELETE', body: JSON.stringify({ commandId, expectedRecordVersion })
    })
  }

  createTag(commandId: string, tag: KernelTag): Promise<KernelResult<KernelTagMutationResult>> {
    return this.request('/v1/tags', { method: 'POST', body: JSON.stringify({ commandId, payload: tag }) })
  }

  deleteTag(commandId: string, tagId: string, expectedRecordVersion: number): Promise<KernelResult<KernelTagMutationResult>> {
    return this.request(`/v1/tags/${encodeURIComponent(tagId)}`, {
      method: 'DELETE', body: JSON.stringify({ commandId, expectedRecordVersion })
    })
  }

  manageHabit(commandId: string, habitId: string, expectedRecordVersion: number, restore: boolean): Promise<KernelResult<unknown>> {
    return this.request(`/v1/habits/${encodeURIComponent(habitId)}${restore ? '/restore' : ''}`, {
      method: restore ? 'POST' : 'DELETE', body: JSON.stringify({ commandId, expectedRecordVersion, freeEdition: this.freeEdition?.() })
    })
  }

  patchTag(commandId: string, tagId: string, expectedRecordVersion: number,
    patch: Partial<Pick<KernelTag, 'title' | 'titleAutoGenerated' | 'parentId' | 'sort' | 'deletedAt'>>): Promise<KernelResult<KernelTagMutationResult>> {
    return this.request(`/v1/tags/${encodeURIComponent(tagId)}`, {
      method: 'PATCH', body: JSON.stringify({ commandId, expectedRecordVersion, payload: patch })
    })
  }

  listEvents(afterSequence: number, limit = 100, waitMs = 0, signal?: AbortSignal): Promise<KernelResult<KernelChangeEvent[]>> {
    const query = new URLSearchParams({ after: String(afterSequence), limit: String(limit), waitMs: String(waitMs) })
    return this.request(`/v1/events?${query}`, { signal }, waitMs)
  }

  currentEventSequence(): Promise<KernelResult<{ sequence: number }>> {
    return this.request('/v1/events/cursor')
  }

  async subscribe(afterSequence: number, onEvent: (event: KernelChangeEvent) => void): Promise<() => void> {
    let active = true
    let cursor = Math.max(0, Math.floor(afterSequence))
    const controller = new AbortController()
    const delay = async (milliseconds: number): Promise<void> => await new Promise((resolve) => {
      const finish = (): void => { clearTimeout(timer); controller.signal.removeEventListener('abort', finish); resolve() }
      const timer = setTimeout(finish, milliseconds)
      controller.signal.addEventListener('abort', finish, { once: true })
    })
    void (async () => {
      while (active) {
        try {
          const result = await this.listEvents(cursor, 100, 20_000, controller.signal)
          if (!active) break
          if (!result.ok) { await delay(result.error.retryable ? 500 : 2_000); continue }
          for (const event of result.data) {
            if (!active || event.sequence <= cursor) continue
            cursor = event.sequence
            try { onEvent(event) } catch { /* consumer errors must not break cursor delivery */ }
          }
        } catch (error) {
          if (!active || error instanceof DOMException && error.name === 'AbortError') break
          await delay(500)
        }
      }
    })()
    return () => { active = false; controller.abort() }
  }

  private async request<T>(path: string, init?: RequestInit, expectedWaitMs = 0): Promise<KernelResult<T>> {
    const signal = AbortSignal.any([...(init?.signal ? [init.signal] : []), ...(this.lifetime ? [this.lifetime] : [])])
    // Long polls intentionally wait. Never log IDs, query parameters or request bodies.
    const started = performance.now()
    const operation = `${init?.method ?? 'GET'} ${path.split('?')[0].split('/').slice(0, 3).join('/')}`
    let slow = false
    const warning = setTimeout(() => {
      slow = true
      console.warn('[Kernel] Slow request', operation, Math.round(performance.now() - started), 'ms')
    }, 10_000 + expectedWaitMs)
    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
          ...init?.headers
        },
        signal
      })
      return await response.json() as KernelResult<T>
    } finally {
      if (!expectedWaitMs) interactionTiming.record('kernel', operation, started)
      clearTimeout(warning)
      if (slow) console.warn('[Kernel] Request ended', operation, Math.round(performance.now() - started), 'ms')
    }
  }
}
