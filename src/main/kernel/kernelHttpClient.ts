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
  constructor(private readonly baseUrl: string, private readonly token: string) {}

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
  loadWorkspaceSummary(): Promise<KernelResult<import('../../application/kernel/contracts').KernelWorkspaceSummary>> { return this.request('/v1/workspace/summary') }
  loadDeletionImpact(type: 'project' | 'board' | 'card' | 'habit' | 'tag', id: string): Promise<KernelResult<import('../../application/kernel/contracts').KernelDeletionImpact>> { return this.request('/v1/data-management/deletion-impact/query', { method: 'POST', body: JSON.stringify({ type, id }) }) }
  loadDataManagementPage(lifecycle:'archived'|'deleted',limit:number,locate?:{type:'project'|'board'|'card'|'habit'|'tag';id:string}|null):Promise<KernelResult<import('../../application/kernel/contracts').KernelDataManagementPage>>{return this.request('/v1/data-management/query',{method:'POST',body:JSON.stringify({lifecycle,limit,locateType:locate?.type??'',locateId:locate?.id??''})})}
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
  setCardReference(cardId:string,targetType:'note'|'note_block'|'card',targetId:string,add:boolean):Promise<KernelResult<{applied:boolean}>>{return this.request(`/v1/cards/${encodeURIComponent(cardId)}/references`,{method:'POST',body:JSON.stringify({targetType,targetId,add})})}
  patchAppState(key:string,patch:Record<string,unknown>):Promise<KernelResult<{applied:boolean}>>{return this.request(`/v1/app-state/${encodeURIComponent(key)}`,{method:'PATCH',body:JSON.stringify({patch})})}

  loadTaskStatistics(request: import('../../application/kernel/contracts').KernelTaskStatisticsRequest): Promise<KernelResult<import('../../application/kernel/contracts').KernelTaskStatisticsSummary>> {
    return this.request('/v1/statistics/tasks/query', { method: 'POST', body: JSON.stringify(request) })
  }

  loadFocusStatistics(request: import('../../application/kernel/contracts').KernelFocusStatisticsRequest): Promise<KernelResult<import('../../application/kernel/contracts').KernelFocusStatisticsSummary>> {
    return this.request('/v1/statistics/focus/query', { method: 'POST', body: JSON.stringify(request) })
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

  loadHabitPage(start: string, end: string, statisticsRange: unknown = 'all', statisticsEnd: unknown = end): Promise<KernelResult<import('../../shared/types').HabitPage>> {
    return this.request(`/v1/habits?${new URLSearchParams({ start, end, statisticsRange: String(statisticsRange), statisticsEnd: String(statisticsEnd) })}`)
  }

  createHabit(commandId: string, input: import('../../shared/types').HabitInput): Promise<KernelResult<{ habit: import('../../shared/types').Habit; event: KernelChangeEvent | null }>> {
    return this.request('/v1/habits', { method: 'POST', body: JSON.stringify({ commandId, payload: input }) })
  }

  updateHabit(commandId: string, habitId: string, expectedRecordVersion: number, input: import('../../shared/types').HabitInput): Promise<KernelResult<{ habit: import('../../shared/types').Habit; event: KernelChangeEvent | null }>> {
    return this.request(`/v1/habits/${encodeURIComponent(habitId)}`, { method: 'PUT', body: JSON.stringify({ commandId, expectedRecordVersion, payload: input }) })
  }

  setHabitLifecycle(commandId: string, habitId: string, expectedRecordVersion: number, archived: boolean): Promise<KernelResult<{ habit: import('../../shared/types').Habit; event: KernelChangeEvent | null }>> {
    return this.request(`/v1/habits/${encodeURIComponent(habitId)}/lifecycle`, { method: 'POST', body: JSON.stringify({ commandId, expectedRecordVersion, archived }) })
  }

  setHabitCheckin(commandId: string, habitId: string, date: string, value: number, note: string): Promise<KernelResult<{ checkin: import('../../shared/types').HabitCheckin; event: KernelChangeEvent | null }>> {
    return this.request(`/v1/habits/${encodeURIComponent(habitId)}/checkins/${encodeURIComponent(date)}`, { method: 'PUT', body: JSON.stringify({ commandId, value, note }) })
  }

  loadNoteDocument(noteId: string): Promise<KernelResult<import('../../application/kernel/contracts').KernelNoteDocument>> {
    return this.request(`/v1/notes/${encodeURIComponent(noteId)}/document`)
  }

  saveNoteDocument(commandId: string, noteId: string, expectedRevision: number,
    document: Record<string, unknown>): Promise<KernelResult<import('../../application/kernel/contracts').KernelNoteDocumentMutationResult>> {
    return this.request(`/v1/notes/${encodeURIComponent(noteId)}/document`, {
      method: 'PUT', body: JSON.stringify({ commandId, expectedRevision, document })
    })
  }

  listDueRecurrenceRules(at: string, limit = 100, afterId = ''): Promise<KernelResult<import('../../application/kernel/contracts').KernelDueRecurrenceRule[]>> {
    return this.request(`/v1/recurrence/due?${new URLSearchParams({ at, limit: String(limit), ...(afterId ? { after: afterId } : {}) })}`)
  }

  createProject(commandId: string, project: import('../../shared/types').Project): Promise<KernelResult<KernelProjectMutationResult>> {
    return this.request('/v1/projects', { method: 'POST', body: JSON.stringify({ commandId, payload: project }) })
  }

  patchProject(commandId: string, projectId: string, expectedRecordVersion: number,
    patch: import('../../shared/types').ProjectMutationPatch): Promise<KernelResult<KernelProjectMutationResult>> {
    return this.request(`/v1/projects/${encodeURIComponent(projectId)}`, {
      method: 'PATCH', body: JSON.stringify({ commandId, expectedRecordVersion, payload: patch })
    })
  }

  permanentlyDeleteProject(commandId: string, projectId: string, expectedRecordVersion: number): Promise<KernelResult<KernelProjectMutationResult>> {
    return this.request(`/v1/projects/${encodeURIComponent(projectId)}`, {
      method: 'DELETE', body: JSON.stringify({ commandId, expectedRecordVersion })
    })
  }

  createKanban(commandId: string, kanban: import('../../shared/types').BoardMetadata): Promise<KernelResult<KernelKanbanMutationResult>> {
    return this.request('/v1/kanbans', { method: 'POST', body: JSON.stringify({ commandId, payload: kanban }) })
  }

  patchKanban(commandId: string, kanbanId: string, expectedRecordVersion: number,
    patch: import('../../shared/types').BoardMutationPatch): Promise<KernelResult<KernelKanbanMutationResult>> {
    return this.request(`/v1/kanbans/${encodeURIComponent(kanbanId)}`, {
      method: 'PATCH', body: JSON.stringify({ commandId, expectedRecordVersion, payload: patch })
    })
  }

  permanentlyDeleteKanban(commandId: string, kanbanId: string, expectedRecordVersion: number): Promise<KernelResult<KernelKanbanMutationResult>> {
    return this.request(`/v1/kanbans/${encodeURIComponent(kanbanId)}`, {
      method: 'DELETE', body: JSON.stringify({ commandId, expectedRecordVersion })
    })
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

  expandRecurrenceRule(commandId: string, cardId: string, expectedRecordVersion: number, at: string): Promise<KernelResult<KernelCardBatchMutationResult>> {
    return this.request(`/v1/cards/${encodeURIComponent(cardId)}/expand-recurrence`, {
      method: 'POST', body: JSON.stringify({ commandId, expectedRecordVersion, at })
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

  patchTag(commandId: string, tagId: string, expectedRecordVersion: number,
    patch: Partial<Pick<KernelTag, 'title' | 'titleAutoGenerated' | 'parentId' | 'sort' | 'deletedAt'>>): Promise<KernelResult<KernelTagMutationResult>> {
    return this.request(`/v1/tags/${encodeURIComponent(tagId)}`, {
      method: 'PATCH', body: JSON.stringify({ commandId, expectedRecordVersion, payload: patch })
    })
  }

  listEvents(afterSequence: number, limit = 100, waitMs = 0, signal?: AbortSignal): Promise<KernelResult<KernelChangeEvent[]>> {
    const query = new URLSearchParams({ after: String(afterSequence), limit: String(limit), waitMs: String(waitMs) })
    return this.request(`/v1/events?${query}`, { signal }, Math.max(10_000, waitMs + 5_000))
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

  private async request<T>(path: string, init?: RequestInit, timeoutMs = 10_000): Promise<KernelResult<T>> {
    const timeout = AbortSignal.timeout(timeoutMs)
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout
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
  }
}
