import { withSyncRecovery } from '../../src/main/sync/sessionRecovery'
import { loadNoteSnapshot } from '../../src/main/storage/noteSnapshots'
import { maintainRecurrences } from '../reference/recurrenceMaintenance'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openDatabase, setDatabase } from '../../src/main/storage/connection'
import { loadSyncEntityRows, SYNC_ENTITY_PHASES } from '../../src/main/storage/syncBaseline'
import { createCards } from '../../src/main/storage/writer'
import { loadBatchTaskTargets } from '../../src/main/storage/reader'
import { submitCreateBatch } from '../reference/createBatch'
import { createRepeatOccurrenceCard } from '../reference/recurrence'
import { withWorkspaceSyncBarrier } from '../../src/main/sync/workspaceBarrier'
import { KernelWriteRuntime } from '../../src/main/kernel/kernelWriteRuntime'
import type { KernelChangeEvent } from '../../src/application/kernel/contracts'

const directory = mkdtempSync(join(tmpdir(), 'yishankanban-kernel-tag-runtime-'))
const firstPath = join(directory, 'first.sqlite')
const secondPath = join(directory, 'second.sqlite')
const databases = new Map<string, DatabaseSync>()
let activePath = firstPath
const deliveredEvents: KernelChangeEvent[] = []

async function waitForEvent(entityId: string, operation?: string): Promise<KernelChangeEvent> {
  const deadline = Date.now() + 3_000
  while (Date.now() < deadline) {
    const event = deliveredEvents.find((candidate) => candidate.entityId === entityId
      && (!operation || candidate.operation === operation))
    if (event) return event
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 20))
  }
  throw new Error(`Timed out waiting for ${entityId}`)
}

function versionOf(tagId: string): number | null {
  const row = databases.get(activePath)?.prepare('SELECT record_version FROM tags WHERE id=?').get(tagId) as { record_version: number } | undefined
  return row ? Number(row.record_version) : null
}

function projectVersionOf(projectId: string): number | null {
  const row = databases.get(activePath)?.prepare('SELECT record_version FROM projects WHERE id=?').get(projectId) as { record_version: number } | undefined
  return row ? Number(row.record_version) : null
}
function kanbanVersionOf(kanbanId: string): number | null {
  const row = databases.get(activePath)?.prepare('SELECT record_version FROM boards WHERE id=?').get(kanbanId) as { record_version: number } | undefined
  return row ? Number(row.record_version) : null
}
function cardMetadataOf(cardId: string): { recordVersion: number; ordinaryTask: boolean; hierarchyMovable: boolean; recurrenceRule: boolean; recurrenceInstance: boolean; restorable: boolean; permanentlyDeletable: boolean; boardId: string; parentId: string | null; sort: number } | null {
  const row = databases.get(activePath)?.prepare(`SELECT record_version,kind,card_type,repeat_enabled,
    repeat_instance,is_directory,generated_by_rule_id,board_id,parent_id,sort,status,lifecycle_status,deleted_at FROM cards WHERE id=?`).get(cardId) as {
    record_version: number; kind: string; card_type: string | null; repeat_enabled: number
    repeat_instance: number; is_directory: number; generated_by_rule_id: string | null
    board_id: string; parent_id: string | null; sort: number; status: string; lifecycle_status: string; deleted_at: string | null
  } | undefined
  return row ? {
    recordVersion: Number(row.record_version),
    boardId: row.board_id,
    parentId: row.parent_id,
    sort: Number(row.sort),
    ordinaryTask: row.kind !== 'note' && (!row.card_type || row.card_type === 'task') && !row.repeat_enabled
      && !row.repeat_instance && !row.is_directory && !row.generated_by_rule_id,
    hierarchyMovable: row.kind !== 'note' && (!row.card_type || row.card_type === 'task' || row.card_type === 'directory')
      && !row.repeat_enabled && !row.repeat_instance && !row.generated_by_rule_id,
    recurrenceRule: row.kind !== 'note' && row.card_type === 'recurrence_rule' && Boolean(row.repeat_enabled)
      && !row.repeat_instance && !row.generated_by_rule_id,
    recurrenceInstance: row.kind !== 'note' && row.card_type === 'task' && !row.repeat_enabled
      && Boolean(row.repeat_instance) && Boolean(row.generated_by_rule_id),
    restorable: row.kind !== 'note' && (!row.card_type || row.card_type === 'task' || row.card_type === 'directory')
      && !row.repeat_enabled && !row.repeat_instance && !row.generated_by_rule_id
      && (row.status === 'deleted' || row.lifecycle_status === 'deleted' || Boolean(row.deleted_at)),
    permanentlyDeletable: row.kind !== 'note' && (!row.card_type || row.card_type === 'task' || row.card_type === 'directory')
      && !row.repeat_enabled && !row.repeat_instance && !row.generated_by_rule_id
      && (row.status === 'deleted' || row.lifecycle_status === 'deleted' || Boolean(row.deleted_at))
  } : null
}

async function main(): Promise<void> {
  const originalZone = process.env.TZ
  databases.set(firstPath, openDatabase(firstPath))
  databases.set(secondPath, openDatabase(secondPath))
  const runtime = new KernelWriteRuntime({
    executable: resolve('build/native/yishankanban-kernel'),
    getWorkspacePath: () => activePath,
    getTagRecordVersion: versionOf,
    getProjectRecordVersion: projectVersionOf,
    getKanbanRecordVersion: kanbanVersionOf,
    getCardMutationMetadata: cardMetadataOf,
    onEvent: (event) => deliveredEvents.push(event)
  })
  const base = {
    titleAutoGenerated: false, parentId: null, sort: 1,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', deletedAt: null
  }
  try {
    const created = await runtime.createTag({ id: 'tag-first', title: 'First', ...base })
    assert.equal(created.event?.operation, 'created')
    assert.equal((await waitForEvent('tag-first')).operation, 'created')
    assert.equal(versionOf('tag-first'), 1)
    const patched = await runtime.patchTag('tag-first', { title: 'Updated' })
    assert.equal(patched.tag.title, 'Updated')
    assert.equal(patched.tag.recordVersion, 2)
    assert.equal(versionOf('tag-first'), 2)
    await runtime.createTag({ ...base, id: 'tag-child', parentId: 'tag-first', title: 'Child' })
    await runtime.createTag({ ...base, id: 'tag-leaf', parentId: 'tag-child', title: 'Leaf' })
    await assert.rejects(runtime.createTag({ ...base, id: 'tag-too-deep', parentId: 'tag-leaf', title: 'Deep' }))
    await assert.rejects(runtime.patchTag('tag-first', { parentId: 'tag-leaf' }))
    assert.equal(versionOf('tag-first'), 2)
    assert.equal(databases.get(firstPath)!.prepare("SELECT parent_id FROM tags WHERE id='tag-leaf'").get()?.parent_id, 'tag-child')
    const projectBase = {
      id: 'project-first', title: 'Project', titleAutoGenerated: false, color: '#123456', sort: 1,
      focusMinutes: 0, pomodoroCount: 0, createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z', deletedAt: null, archivedAt: null
    }
    const createdProject = await runtime.createProject(projectBase)
    assert.equal(createdProject.event?.projectId, 'project-first')
    assert.equal((await waitForEvent('project-first')).projectId, 'project-first')
    const patchedProject = await runtime.patchProject('project-first', { title: 'Renamed' })
    assert.equal(patchedProject.project.title, 'Renamed')
    assert.equal(patchedProject.project.recordVersion, 2)
    const projectLifecycleAt = '2026-01-02T12:00:00.000Z'
    assert.equal(await runtime.saveProjectLifecycle('project-first', projectLifecycleAt, null), true)
    let projectLifecycle = databases.get(firstPath)!.prepare('SELECT archived_at,deleted_at FROM projects WHERE id=?')
      .get('project-first') as { archived_at: string | null; deleted_at: string | null }
    assert.equal(projectLifecycle.archived_at, projectLifecycleAt)
    assert.equal(projectLifecycle.deleted_at, null)
    assert.equal(await runtime.saveProjectLifecycle('project-first', null, null), true)
    projectLifecycle = databases.get(firstPath)!.prepare('SELECT archived_at,deleted_at FROM projects WHERE id=?')
      .get('project-first') as { archived_at: string | null; deleted_at: string | null }
    assert.equal(projectLifecycle.archived_at, null)
    const kanban = {
      id: 'kanban-first', projectId: 'project-first', status: 'active' as const, statusChangedAt: null,
      title: 'Kanban', titleAutoGenerated: false, color: '#abcdef', sort: 0, height: null,
      executionMode: 'parallel' as const, focusMinutes: 0, pomodoroCount: 0,
      filter: { waiting: true, staged: false, in_progress: true, done: false, abandoned: false, deleted: false }
    }
    const createdKanban = await runtime.createKanban(kanban)
    assert.equal(createdKanban.event?.kanbanId, 'kanban-first')
    assert.equal((await waitForEvent('kanban-first')).kanbanId, 'kanban-first')
    const patchedKanban = await runtime.patchKanban('kanban-first', { title: 'Renamed kanban', executionMode: 'serial' })
    assert.equal(patchedKanban.kanban.title, 'Renamed kanban')
    assert.equal(patchedKanban.kanban.recordVersion, 2)
    await runtime.patchKanban('kanban-first', { status: 'archived', statusChangedAt: projectLifecycleAt })
    assert.equal(await runtime.restoreKanban('kanban-first'), true)
    const restoredKanban = databases.get(firstPath)!.prepare('SELECT status,status_changed_at FROM boards WHERE id=?')
      .get('kanban-first') as { status: string; status_changed_at: string | null }
    assert.equal(restoredKanban.status, 'active')
    assert.equal(restoredKanban.status_changed_at, null)
    const taskBase = {
      boardId: 'kanban-first', titleAutoGenerated: false, content: '', kind: 'task' as const, cardType: 'task' as const,
      contentMode: 'standard' as const, executionStatus: 'in_progress' as const, lifecycleStatus: 'normal' as const,
      generatedByRuleId: null, noteArchivedAt: null, status: 'in_progress' as const, flagged: false, dueAt: null,
      triggerAt: null, availableAt: null, startedAt: null, repeatEnabled: false, repeatPaused: false,
      repeatPausedAt: null, repeatInstance: false, isDirectory: false, repeatInterval: 1, repeatUnit: 'day' as const,
      repeatStart: null, repeatWeekdays: [], repeatMonthDays: [], repeatAutoAbandonEnabled: false,
      repeatAutoAbandonAfter: 1, repeatDueEnabled: false, repeatDueInterval: 1, repeatDueUnit: 'hour' as const,
      repeatCycleInterval: null, repeatCycleUnit: null, tagIds: [], childMode: 'parallel' as const,
      focusMinutes: 0, pomodoroCount: 0, statusBeforeDelete: null, statusChangedAt: null,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z'
    }
    const creatingCards = runtime.createTaskCards([
      { ...taskBase, id: 'task-parent', parentId: null, title: 'Parent', sort: 1 },
      { ...taskBase, id: 'task-child', parentId: 'task-parent', title: 'Child', sort: 1 }
    ])
    // Submit without waiting for the mutation response. The new reader pool
    // must still observe the foreground command that was admitted first.
    const readAfterCreate = runtime.loadCardEntities(['task-parent', 'task-child'])
    const createdCards = await creatingCards
    assert.deepEqual((await readAfterCreate).map(card => card.id).sort(), ['task-child', 'task-parent'])
    assert.deepEqual(createdCards.cards.map((card) => card.id), ['task-parent', 'task-child'])
    assert.equal((await waitForEvent('task-child')).kanbanId, 'kanban-first')
    const localTimeQuery = {
      statuses: ['waiting', 'in_progress'] as Array<'waiting' | 'in_progress'>,
      cardTypes: ['task'] as const,
      now: '2026-01-02T08:30'
    }
    const rootPage = await runtime.loadBoardCardPage('kanban-first', null, 20, localTimeQuery)
    assert.deepEqual(rootPage.cards.map((card) => card.id), ['task-parent'])
    const childPage = await runtime.loadChildCards('task-parent', null, 20, localTimeQuery)
    assert.deepEqual(childPage.cards.map((card) => card.id), ['task-child'])
    const concurrentRuntime = new KernelWriteRuntime({
      executable: resolve('build/native/yishankanban-kernel'),
      getWorkspacePath: () => activePath,
      getTagRecordVersion: versionOf,
      getProjectRecordVersion: projectVersionOf,
      getKanbanRecordVersion: kanbanVersionOf,
      getCardMutationMetadata: cardMetadataOf
    })
    try {
      const concurrentPages = await Promise.all([
        concurrentRuntime.loadBoardCardPage('kanban-first', null, 20, localTimeQuery),
        concurrentRuntime.loadBoardCardPage('kanban-first', null, 20, localTimeQuery),
        concurrentRuntime.loadChildCards('task-parent', null, 20, localTimeQuery)
      ])
      assert.deepEqual(concurrentPages.map((page) => page.cards.length), [1, 1, 1])
    } finally {
      await concurrentRuntime.dispose()
    }
    {
      setDatabase(databases.get(firstPath)!)
      const cards = { creates: [], patches: [] }
      const id = 'm5-note'
      const created = await runtime.mutateWorkspace({ cards, outline: {
        boardId: 'kanban-first', parentId: null, beforeId: null, entries: [{ id, title: 'Before', text: 'Keep' }]
      } })
      const expectedVersion = created.notes[0].metadataVersion
      await runtime.mutateWorkspace({ cards, note: { id, expectedVersion, action: 'rename', title: 'After' } })
      const stale = await runtime.mutateWorkspace({ cards, note: { id, expectedVersion, action: 'delete' } })
      assert.equal(stale.status, 'conflict')
      const local = loadNoteSnapshot(id)
      assert.equal(local.title, 'After')
      assert.match(local.markdownProjection, /Keep/)
      assert.deepEqual(await runtime.noteSnapshots([id]), [local])
      await runtime.mutateWorkspace({ cards: { ...cards, deletes: [id] } })
    }
    const directoryInput = { ...taskBase, id: 'directory', parentId: null, title: 'Directory', sort: 2,
      cardType: 'directory' as const, isDirectory: true, flagged: true, dueAt: '2026-01-03T10:00:00.000Z',
      focusMinutes: 25, pomodoroCount: 1 }
    assert.equal(runtime.canCreateTaskCards([directoryInput]), true)
    setDatabase(databases.get(firstPath)!)
    const createdBatch = await runtime.createTaskCards([directoryInput])
    assert.equal(createdBatch.cards[0].focusMinutes, 0)
    assert.equal(createdBatch.cards[0].flagged, false)
    assert.equal(createdBatch.cards[0].dueAt, null)
    const createdDirectory = databases.get(firstPath)!.prepare(`SELECT card_type,is_directory FROM cards WHERE id='directory'`).get() as {
      card_type: string; is_directory: number
    }
    assert.equal(createdDirectory.card_type, 'directory')
    assert.equal(createdDirectory.is_directory, 1)
    databases.get(firstPath)!.prepare(`UPDATE cards SET card_type='recurrence_rule',repeat_enabled=1,is_directory=1 WHERE id='directory'`).run()
    assert.equal(cardMetadataOf('directory')?.recurrenceRule, true)
    const patchedRule = await runtime.patchTaskCard('directory', {
      repeatPolicy: JSON.stringify({ count: 8, date: '2026-12-31', missed: 'latest' }),
      repeatInterval: 2, repeatUnit: 'week', repeatStart: '2026-01-05T08:00', repeatWeekdays: [1, 3, 5],
      repeatMonthDays: [], repeatAutoAbandonEnabled: true, repeatAutoAbandonAfter: 3,
      repeatDueEnabled: true, repeatDueInterval: 10, repeatDueUnit: 'hour', repeatPaused: true,
      repeatPausedAt: '2026-01-04T12:00:00.000Z'
    })
    assert.equal(patchedRule.card.repeatPolicy, JSON.stringify({ count: 8, date: '2026-12-31', missed: 'latest' }))
    assert.equal(databases.get(firstPath)!.prepare("SELECT repeat_policy FROM cards WHERE id='directory'").get()?.repeat_policy, patchedRule.card.repeatPolicy)
    await assert.rejects(runtime.patchTaskCard('directory', { repeatPolicy: '{"count":-1}' }))
    assert.equal(patchedRule.card.repeatInterval, 2)
    assert.equal(patchedRule.card.repeatUnit, 'week')
    assert.deepEqual(patchedRule.card.repeatWeekdays, [1, 3, 5])
    assert.equal(patchedRule.card.repeatAutoAbandonAfter, 3)
    assert.equal(patchedRule.card.repeatDueInterval, 10)
    assert.equal(patchedRule.card.repeatPaused, true)
    await assert.rejects(runtime.patchTaskCard('directory', { repeatWeekdays: [1, 8] }))
    await assert.rejects(runtime.patchTaskCard('directory', { repeatStart: 'not-a-time' }))
    assert.equal(runtime.canPatchTaskCard('task-parent', { title: 'Updated task' }), true)
    const patchedTask = await runtime.patchTaskCard('task-parent', {
      title: 'Updated task', content: 'Kernel content', flagged: true,
      dueAt: '2026-01-02T10:00:00.000Z', addTagIds: ['tag-first']
    })
    assert.equal(patchedTask.card.title, 'Updated task')
    assert.equal(patchedTask.card.flagged, true)
    assert.equal(patchedTask.card.content, 'Kernel content')
    assert.deepEqual(patchedTask.card.tagIds, ['tag-first'])
    assert.equal(patchedTask.card.recordVersion, 2)
    assert.deepEqual((await waitForEvent('task-parent', 'updated')).changedFields.sort(), ['content', 'dueAt', 'flagged', 'tagIds', 'title'])
    await assert.rejects(runtime.patchTaskCard('task-parent', {
      availableAt: '2026-01-02T11:00', dueAt: '2026-01-02T10:00'
    }))
    const scheduleAfterRejectedPatch = databases.get(firstPath)!.prepare('SELECT available_at,due_at FROM cards WHERE id=?')
      .get('task-parent') as { available_at: string | null; due_at: string | null }
    assert.equal(scheduleAfterRejectedPatch.available_at, null)
    assert.equal(scheduleAfterRejectedPatch.due_at, '2026-01-02T10:00:00.000Z')
    const scheduledTask = await runtime.patchTaskCard('task-parent', {
      availableAt: '2026-01-02T09:00', dueAt: '2026-01-02T10:00'
    })
    assert.equal(scheduledTask.card.availableAt, '2026-01-02T09:00')
    assert.equal(scheduledTask.card.dueAt, '2026-01-02T10:00')
    assert.equal(runtime.canPatchTaskCard('task-parent', { repeatEnabled: true }), false)
    const recurrencePatch = {
      cardType: 'recurrence_rule' as const, isDirectory: true, repeatEnabled: true,
      repeatInterval: 1, repeatUnit: 'minute' as const, repeatStart: '2026-01-02T10:01:15.000Z',
      repeatWeekdays: [5], repeatMonthDays: [2], repeatAutoAbandonEnabled: true,
      repeatAutoAbandonAfter: 2, repeatDueEnabled: true, repeatDueInterval: 60,
      repeatDueUnit: 'second' as const, childMode: 'serial' as const
    }
    assert.equal(runtime.canPatchTaskCard('task-parent', recurrencePatch), true)
    await assert.rejects(runtime.patchTaskCard('task-parent', recurrencePatch))
    const recurrenceCandidate = (await runtime.createTaskCards([{
      ...taskBase, id: 'recurrence-candidate', parentId: null, title: 'Candidate', sort: 3,
      flagged: true, availableAt: '2026-01-02T09:00:00.000Z', dueAt: '2026-01-02T10:00:00.000Z',
      focusMinutes: 25, pomodoroCount: 1
    }])).cards[0]
    assert.equal(runtime.canPatchTaskCard(recurrenceCandidate.id, recurrencePatch), true)
    const convertedRule = await runtime.patchTaskCard(recurrenceCandidate.id, recurrencePatch)
    assert.equal(convertedRule.card.cardType, 'recurrence_rule')
    assert.equal(convertedRule.card.repeatEnabled, true)
    assert.equal(convertedRule.card.isDirectory, true)
    assert.equal(convertedRule.card.childMode, 'serial')
    assert.equal(convertedRule.card.repeatDueUnit, 'second')
    assert.equal(convertedRule.card.availableAt, null)
    assert.equal(convertedRule.card.dueAt, null)
    assert.equal(convertedRule.card.flagged, false)
    assert.equal(convertedRule.card.focusMinutes, 0)
    assert.equal(cardMetadataOf(recurrenceCandidate.id)?.recurrenceRule, true)
    const generatedInstance = {
      ...taskBase, id: 'generated-instance', parentId: recurrenceCandidate.id, generatedByRuleId: recurrenceCandidate.id,
      // Converting/expanding the rule can materialize historical occurrences.
      // Use a future occurrence here so this write tests the generated-card
      // contract rather than accidentally colliding with expansion output.
      title: 'Candidate', sort: 4, triggerAt: '2030-01-02T10:01:15.000Z', dueAt: '2030-01-02T10:02:15.000Z',
      repeatInstance: true, repeatCycleInterval: 1, repeatCycleUnit: 'minute' as const
    }
    assert.equal(runtime.canCreateTaskCards([generatedInstance]), true)
    const createdInstance = (await runtime.createTaskCards([generatedInstance])).cards[0]
    assert.equal(createdInstance.repeatInstance, true)
    assert.equal(createdInstance.generatedByRuleId, recurrenceCandidate.id)
    assert.equal(createdInstance.repeatCycleInterval, 1)
    assert.equal(createdInstance.repeatCycleUnit, 'minute')
    assert.equal(createdInstance.triggerAt, '2030-01-02T10:01:15.000Z')
    assert.equal(createdInstance.dueAt, '2030-01-02T10:02:15.000Z')
    assert.equal(cardMetadataOf(createdInstance.id)?.recurrenceInstance, true)
    const autoPausedInstance = await runtime.patchTaskCard(createdInstance.id, {
      status: 'abandoned', executionStatus: 'paused', lifecycleStatus: 'normal',
      statusChangedAt: '2026-01-02T10:03:15.000Z'
    })
    assert.equal(autoPausedInstance.card.status, 'abandoned')
    assert.equal(autoPausedInstance.card.executionStatus, 'paused')
    const expandedInstances = await runtime.expandRecurrenceRule(recurrenceCandidate.id, '2026-01-02T10:03:15.000Z')
    const desktop = createRepeatOccurrenceCard(convertedRule.card, new Date('2026-01-02T10:04:15Z'), 10)
    assert.equal(expandedInstances.find(c => c.triggerAt === '2026-01-02T10:04:15Z')?.id, desktop.id)
    assert.equal(expandedInstances.some((card) => card.repeatInstance && card.triggerAt === '2026-01-02T10:04:15Z'), true)
    const releaseRule = runtime.holdRecurrenceRule(recurrenceCandidate.id)
    const releaseSecondEditor = runtime.holdRecurrenceRule(recurrenceCandidate.id)
    releaseRule()
    await runtime.expandDueRecurrenceRules('2026-01-02T10:05:15.000Z')
    assert.equal(databases.get(activePath)!.prepare(`SELECT id FROM cards
      WHERE generated_by_rule_id=? AND trigger_at='2026-01-02T10:06:15Z'`).get(recurrenceCandidate.id), undefined)
    releaseSecondEditor()
    const backgroundExpansionCount = await runtime.expandDueRecurrenceRules('2026-01-02T10:05:15.000Z')
    assert.equal(backgroundExpansionCount > 0, true)
    const backgroundInstance = databases.get(activePath)!.prepare(`SELECT id FROM cards
      WHERE generated_by_rule_id=? AND trigger_at='2026-01-02T10:06:15Z'`).get(recurrenceCandidate.id)
    assert.ok(backgroundInstance)
    const runtimeStatistics = await runtime.loadTaskStatistics(
      ['project-first'], '2026-01-02T10:05:15.000Z', '2026-01-02T00:00:00.000Z',
      '2025-12-29T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
    )
    assert.equal(runtimeStatistics.totalCompletedCards >= 0, true)
    assert.equal(runtimeStatistics.started >= 0, true)
    const runtimeFocusStatistics = await runtime.loadFocusStatistics(
      ['project-first'], '2026-01-02T00:00:00.000Z', '2025-12-29T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
    )
    assert.equal(runtimeFocusStatistics.totalMinutes >= 0, true)
    const globalBefore = await runtime.loadGlobalFocusStatistics()
    const globalCredit = { id: 'global-runtime-credit', targetType: 'global' as const, targetId: '__global_focus__',
      projectId: null, completedAt: '2026-01-02T10:05:00.000Z', minutes: 5, pomodoros: 0.25 }
    await runtime.recordFocusCredit(globalCredit)
    await runtime.recordFocusCredit(globalCredit)
    assert.deepEqual(await runtime.loadGlobalFocusStatistics(), {
      allMinutes: globalBefore.allMinutes! + 5, totalMinutes: globalBefore.totalMinutes + 5, totalPomodoros: globalBefore.totalPomodoros + 0.25,
      latest: { id: globalCredit.id, completedAt: globalCredit.completedAt, minutes: globalCredit.minutes }
    })
    const assignment = { commandId: 'assign-global-001', recordId: globalCredit.id,
      targetType: 'card' as const, targetId: 'task-child' }
    const dbNow = databases.get(activePath)!
    const minutes = () => Number(dbNow.prepare("SELECT focus_minutes FROM cards WHERE id='task-child'").get()?.focus_minutes)
    const initialMinutes = minutes()
    await assert.rejects(runtime.assignFocus({ ...assignment, targetId: 'unavailable' }))
    const assigned = await runtime.assignFocus(assignment)
    assert.equal(assigned.targetId, assignment.targetId)
    assert.deepEqual(await runtime.assignFocus({ ...assignment, commandId: 'assign-global-retry' }), assigned)
    await assert.rejects(runtime.assignFocus({ ...assignment, commandId: 'assign-global-conflict', targetType: 'project', targetId: 'project-first' }))
    assert.equal(minutes(), initialMinutes + 5)
    assert.deepEqual(await runtime.loadGlobalFocusStatistics(), { ...globalBefore, allMinutes: globalBefore.allMinutes! + 5 })
    const move = { categories: ['priority'], targets: ['high'], current: ['other', 'low'],
      tags: [{ id: 'low', parentId: 'priority' }, { id: 'high', parentId: 'priority' }],
      mappings: { high: 'done' as const } }
    assert.deepEqual(await runtime.planTagMove(move), { add: ['high'], remove: ['low'], status: 'done' })
    assert.deepEqual(await runtime.planTagMove({ ...move, current: ['high'] }), { add: [], remove: [] })
    const quiet = await runtime.planReminders({ zone: 'Asia/Shanghai', quiet: true, group: false,
      now: '2026-01-02T15:00:00Z', start: '22:00', end: '08:00',
      triggers: ['2026-01-02T15:01:00Z', '2026-01-02T17:00:00Z'] })
    assert.equal(quiet.until, '2026-01-03T00:00:00.000Z')
    assert.deepEqual(quiet.buckets, [{ fire: quiet.until, indices: [0, 1] }])
    const focusBefore = databases.get(activePath)!.prepare('SELECT focus_minutes,pomodoro_count FROM cards WHERE id=?')
      .get('task-child') as { focus_minutes: number; pomodoro_count: number }
    const focusCredit = {
      id: 'focus-credit-runtime', journal: '已验证进度', targetType: 'card' as const, targetId: 'task-child', projectId: 'project-first',
      completedAt: '2026-01-02T10:06:00.000Z', minutes: 12.5, pomodoros: 0.25
    }
    assert.equal(runtime.canRecordFocusCredit(focusCredit), true)
    assert.equal(await runtime.recordFocusCredit(focusCredit), true)
    assert.equal(await runtime.recordFocusCredit(focusCredit), true)
    const focusAfter = databases.get(activePath)!.prepare('SELECT focus_minutes,pomodoro_count FROM cards WHERE id=?')
      .get('task-child') as { focus_minutes: number; pomodoro_count: number }
    assert.equal(focusAfter.focus_minutes, focusBefore.focus_minutes + 12.5)
    assert.equal(focusAfter.pomodoro_count, focusBefore.pomodoro_count + 0.25)
    const focusRecordCount = databases.get(activePath)!.prepare('SELECT COUNT(*) AS count FROM focus_records WHERE id=?')
      .get(focusCredit.id) as { count: number }
    assert.equal(Number(focusRecordCount.count), 1)
    assert.equal(databases.get(activePath)!.prepare('SELECT journal FROM focus_records WHERE id=?').get(focusCredit.id)?.journal, focusCredit.journal)
    const journalStats = await runtime.loadFocusStatistics(
      ['project-first'], '2026-01-02T00:00:00.000Z', '2025-12-29T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
    )
    assert.equal(journalStats.totalSessions, runtimeFocusStatistics.totalSessions + 2)
    assert.equal(journalStats.todaySessions, runtimeFocusStatistics.todaySessions + 2)
    assert.equal(journalStats.recentJournals?.find(entry => entry.id === focusCredit.id)?.journal, focusCredit.journal)
    const completionEndsAt = Date.parse('2026-01-02T10:10:00.000Z')
    const parkedFocus = { cardId: '__global_focus__', targetType: 'global' as const, startedAt: completionEndsAt - 700000,
      durationMs: 1800000, remainingMs: 0, endsAt: completionEndsAt - 700000, elapsedMs: 41234, running: false }
    const focusState = { pausedSessions: [parkedFocus], cardId: 'task-child', targetType: 'card' as const, endsAt: completionEndsAt,
      durationMs: 600000, remainingMs: 0, startedAt: completionEndsAt - 600000, running: true }
    const full = { ...focusState, pausedSessions: Array.from({ length: 59 }, (_, i) => ({
      ...parkedFocus, targetType: 'card' as const, cardId: 'parked-' + i
    })) }
    assert.equal(await runtime.saveFocusState(full), true)
    await assert.rejects(runtime.saveFocusState({ ...full, pausedSessions: [...full.pausedSessions, parkedFocus] }))
    assert.equal(runtime.canSaveFocusState(focusState), true)
    assert.equal(await runtime.saveFocusState(focusState), true)
    const savedFocus = databases.get(activePath)!.prepare("SELECT value_json,record_version FROM app_state WHERE key='focus'")
      .get() as { value_json: string; record_version: number }
    assert.deepEqual(JSON.parse(savedFocus.value_json), focusState)
    assert.equal(await runtime.saveFocusState(focusState), true)
    const unchangedFocus = databases.get(activePath)!.prepare("SELECT record_version FROM app_state WHERE key='focus'")
      .get() as { record_version: number }
    assert.equal(unchangedFocus.record_version, savedFocus.record_version)
    const completionCountBefore = databases.get(activePath)!.prepare('SELECT COUNT(*) AS count FROM focus_records')
      .get() as { count: number }
    assert.equal(await runtime.completeFocusSession({
      recordId: 'focus-auto-complete', cardId: 'task-child', targetType: 'card', endsAt: completionEndsAt,
      durationMs: 600000, completedAt: '2026-01-02T10:10:00.000Z'
    }), true)
    const clearedFocus = databases.get(activePath)!.prepare("SELECT value_json FROM app_state WHERE key='focus'")
      .get() as { value_json: string }
    assert.deepEqual(JSON.parse(clearedFocus.value_json), parkedFocus)
    assert.equal(await runtime.saveFocusState(null), true)
    assert.equal(databases.get(activePath)!.prepare("SELECT value_json FROM app_state WHERE key='focus'").get()?.value_json, 'null')
    const completionCountAfter = databases.get(activePath)!.prepare('SELECT COUNT(*) AS count FROM focus_records')
      .get() as { count: number }
    assert.equal(Number(completionCountAfter.count), Number(completionCountBefore.count) + 1)
    const credits = databases.get(activePath)!.prepare(`SELECT COUNT(*) AS n,
      SUM(json_extract(payload_json, '$.focusMinutesDelta')) AS minutes FROM sync_outbox
      WHERE entity_type='card' AND entity_id='task-child' AND synced_at IS NULL
      AND json_extract(payload_json, '$.focusMinutesDelta') IS NOT NULL`).get()
    assert.equal(credits?.n, 3)
    assert.equal(credits?.minutes, 27.5)
    assert.equal(Number((databases.get(activePath)!.prepare('SELECT COUNT(*) AS count FROM focus_records WHERE id=?')
      .get('focus-auto-complete') as { count: number }).count), 1)
    const marker = { ...focusState, pausedSessions: undefined, untimed: true, running: false,
      startedAt: completionEndsAt, remainingMs: 0, durationMs: 0 }
    const beforeMarker = minutes()
    assert.equal(await runtime.saveFocusState(marker), true)
    assert.equal(await runtime.completeFocusSession({
      recordId: 'count-only', cardId: 'task-child', targetType: 'card', endsAt: completionEndsAt,
      durationMs: 0, completedAt: '2026-01-02T10:10:01.000Z'
    }), true)
    assert.equal(minutes(), beforeMarker)
    assert.equal(dbNow.prepare("SELECT pomodoros FROM focus_records WHERE id='count-only' AND minutes=0").get()?.pomodoros, 1)
    assert.equal(runtime.canCreateTaskCards([{ ...generatedInstance, id: 'invalid-instance', generatedByRuleId: 'other' }]), false)
    assert.equal(runtime.canReorderTaskCards([
      { id: 'task-parent', boardId: 'kanban-first', parentId: null, sort: 4 },
      { id: 'task-child', boardId: 'kanban-first', parentId: 'task-parent', sort: 3 }
    ]), true)
    assert.equal(await runtime.reorderTaskCards([
      { id: 'task-parent', boardId: 'kanban-first', parentId: null, sort: 4 },
      { id: 'task-child', boardId: 'kanban-first', parentId: 'task-parent', sort: 3 }
    ]), true)
    assert.equal(cardMetadataOf('task-parent')?.sort, 4)
    assert.equal(cardMetadataOf('task-child')?.sort, 3)
    assert.equal(runtime.canReorderTaskCards([
      { id: 'task-child', boardId: 'kanban-first', parentId: null, sort: 1 },
      { id: 'task-parent', boardId: 'kanban-first', parentId: 'task-child', sort: 1 }
    ]), true)
    assert.equal(await runtime.reorderTaskCards([
      { id: 'task-child', boardId: 'kanban-first', parentId: null, sort: 1 },
      { id: 'task-parent', boardId: 'kanban-first', parentId: 'task-child', sort: 1 }
    ]), true)
    assert.equal(cardMetadataOf('task-child')?.parentId, null)
    assert.equal(cardMetadataOf('task-parent')?.parentId, 'task-child')
    await runtime.reorderTaskCards([
      { id: 'task-child', boardId: 'kanban-first', parentId: 'task-parent', sort: 1 }
    ]).then(() => assert.fail('a hierarchy cycle must be rejected'), () => undefined)
    assert.equal(cardMetadataOf('task-child')?.parentId, null)
    await runtime.createKanban({ ...kanban, id: 'kanban-second', title: 'Second kanban', sort: 1 })
    assert.equal(runtime.canReorderTaskCards([
      { id: 'task-child', boardId: 'kanban-second', parentId: null, sort: 1 }
    ]), true)
    assert.equal(await runtime.reorderTaskCards([
      { id: 'task-child', boardId: 'kanban-second', parentId: null, sort: 1 }
    ]), true)
    assert.equal(cardMetadataOf('task-child')?.boardId, 'kanban-second')
    assert.equal(cardMetadataOf('task-parent')?.boardId, 'kanban-second')
    const convertedDirectory = await runtime.patchTaskCard('task-parent', { cardType: 'directory', isDirectory: true })
    assert.equal(convertedDirectory.card.cardType, 'directory')
    assert.equal(convertedDirectory.card.isDirectory, true)
    assert.equal(convertedDirectory.card.dueAt, null)
    assert.equal(convertedDirectory.card.flagged, false)
    assert.equal(cardMetadataOf('task-parent')?.hierarchyMovable, true)
    assert.equal(cardMetadataOf('task-parent')?.ordinaryTask, false)
    assert.equal(runtime.canReorderTaskCards([
      { id: 'task-parent', boardId: 'kanban-second', parentId: null, sort: 2 }
    ]), true)
    assert.equal(await runtime.reorderTaskCards([
      { id: 'task-parent', boardId: 'kanban-second', parentId: null, sort: 2 }
    ]), true)
    assert.equal(cardMetadataOf('task-parent')?.sort, 2)
    const convertedTask = await runtime.patchTaskCard('task-parent', { cardType: 'task', isDirectory: false })
    assert.equal(convertedTask.card.cardType, 'task')
    assert.equal(convertedTask.card.isDirectory, false)
    // Recreate the valid task hierarchy before exercising recursive restore
    // and permanent deletion semantics below.
    assert.equal(await runtime.reorderTaskCards([
      { id: 'task-child', boardId: 'kanban-second', parentId: null, sort: 1 },
      { id: 'task-parent', boardId: 'kanban-second', parentId: 'task-child', sort: 2 }
    ]), true)
    const deletedAt = '2026-01-04T10:00:00.000Z'
    await runtime.patchTaskCard('task-child', {
      status: 'deleted', executionStatus: 'in_progress', lifecycleStatus: 'deleted',
      statusBeforeDelete: 'in_progress', statusChangedAt: deletedAt
    })
    databases.get(firstPath)!.prepare(`UPDATE cards SET status='deleted',lifecycle_status='deleted',
      execution_status='in_progress',status_before_delete='staged',status_changed_at=? WHERE id='task-parent'`).run(deletedAt)
    assert.equal(runtime.canRestoreTaskCard('task-child'), true)
    assert.equal(await runtime.restoreTaskCard('task-child'), true)
    assert.equal(cardMetadataOf('task-child')?.restorable, false)
    const restoredParent = databases.get(firstPath)!.prepare('SELECT status,lifecycle_status FROM cards WHERE id=?')
      .get('task-parent') as { status: string; lifecycle_status: string }
    assert.equal(restoredParent.status, 'staged')
    assert.equal(restoredParent.lifecycle_status, 'normal')

    await runtime.patchTaskCard('task-child', {
      status: 'deleted', executionStatus: 'in_progress', lifecycleStatus: 'deleted',
      statusBeforeDelete: 'in_progress', statusChangedAt: deletedAt
    })
    assert.equal(runtime.canPermanentlyDeleteTaskCard('task-child'), true,
      JSON.stringify(cardMetadataOf('task-child')))
    assert.equal(await runtime.permanentlyDeleteTaskCard('task-child'), true)
    assert.equal(cardMetadataOf('task-child'), null)
    assert.equal(cardMetadataOf('task-parent'), null)

    await runtime.createKanban({ ...kanban, id: 'kanban-disposable', title: 'Disposable', sort: 9 })
    await runtime.patchKanban('kanban-disposable', { status: 'deleted', statusChangedAt: deletedAt })
    assert.equal(await runtime.permanentlyDeleteKanban('kanban-disposable'), true)
    assert.equal(kanbanVersionOf('kanban-disposable'), null)

    assert.equal(await runtime.saveProjectLifecycle('project-first', null, deletedAt), true)
    assert.equal(await runtime.permanentlyDeleteProject('project-first'), true)
    assert.equal(projectVersionOf('project-first'), null)
    const remainingProjectBoards = databases.get(firstPath)!.prepare('SELECT COUNT(*) AS count FROM boards WHERE project_id=?')
      .get('project-first') as { count: number }
    assert.equal(Number(remainingProjectBoards.count), 0)

    process.env.TZ = 'America/New_York'
    const sync = runtime.createSyncStore()
    const firstDB = databases.get(activePath)!
    const identity = await sync.identity()
    assert.ok(identity.workspaceId)
    const homeBoard = '__yishankanban_inbox__'
    const homeId = 'ys-home-v1:kanban:' + homeBoard
    const todo = { ...taskBase, id: 'compound-task', title: 'Hello', content: '', boardId: homeBoard,
      sort: 1, parentId: null, sourceNoteId: homeId, sourceNoteBlockId: 'compound-block' }
    const committed = await runtime.saveNoteBlockDocument(homeId, {
      expectedRevision: 0, createdBoundTasks: [todo], markdownProjection: '', plainTextProjection: '',
      document: { version: 1, documentId: homeId, blocks: [
        { id: 'compound-block', type: 'task_list_item', props: { checked: false, boundTaskId: todo.id },
          content: [{ type: 'text', text: 'Hello' }] }
      ] }
    }, undefined, true)
    assert.equal(committed.note?.id, homeId)
    assert.equal((firstDB.prepare('SELECT content FROM task_cards WHERE id=?').get(todo.id) as { content: string }).content, '')
    assert.equal(committed.note?.markdownProjection, committed.markdownProjection)
    assert.equal(committed.revision, 1)
    const manual = { action: 'capture' as const, id: 'manual-history', noteId: homeId, name: 'Before edit' }
    const history = await runtime.noteHistory(manual)
    assert.equal(history.items[0].pinned, true)
    assert.equal((await runtime.noteHistory({ ...manual, action: 'delete' })).changed, false)
    const mirrored = await runtime.patchTaskCard(todo.id, { title: 'Edited' }, 1)
    assert.equal(mirrored.sourceNoteRevision, 2)
    const saved = await runtime.loadNoteBlockDocument(homeId)
    assert.match(saved.plainTextProjection, /Edited/)
    const recovered = await runtime.saveNoteBlockDocument(homeId, { ...saved, expectedRevision: 2 }, manual.id)
    assert.equal(recovered.revision, 3)
    assert.equal(recovered.plainTextProjection, committed.plainTextProjection)
    assert.equal((await runtime.noteHistory({ noteId: homeId, action: 'list' })).items.some(item => item.kind === 'protection' && item.pinned), true)
    for (const phase of SYNC_ENTITY_PHASES) {
      const cursor = { phase, lastId: '' }
      const actual = await runtime.checkpointPage(identity.workspaceId, cursor)
      assert.deepEqual(actual, loadSyncEntityRows(firstDB, cursor, 100), phase)
    }
    const sample = Buffer.from('abc')
    const image = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad.png'
    await runtime.validateSyncImage(image, sample)
    await assert.rejects(runtime.validateSyncImage(image, Buffer.from('corrupt')))
    await assert.rejects(runtime.checkpointPage('different', { phase: 'card', lastId: '' }))
    const exportPath = join(directory, 'bootstrap.sqlite')
    firstDB.prepare("INSERT OR REPLACE INTO app_state(key,value_json,updated_at) VALUES('local_only_test','true',?)").run(new Date().toISOString())
    await runtime.exportBootstrap(identity.workspaceId, exportPath)
    await assert.rejects(runtime.exportBootstrap(identity.workspaceId, exportPath))
    const copy = new DatabaseSync(exportPath, { readOnly: true })
    assert.equal(copy.prepare("SELECT 1 FROM app_state WHERE key='local_only_test'").get(), undefined)
    assert.equal(copy.prepare("SELECT 1 FROM sync_outbox").get(), undefined)
    for (const table of ['local_rule_progress', 'local_rule_slots']) {
      assert.equal(copy.prepare(`SELECT 1 FROM ${table}`).get(), undefined)
    }
    copy.close()
    assert.ok(firstDB.prepare("SELECT 1 FROM app_state WHERE key='local_only_test'").get())
    await runtime.recoverBootstrapImages(exportPath, identity.workspaceId, async () => {})
    const restoredPath = join(directory, 'recovered.sqlite')
    await runtime.restoreBootstrap(exportPath, restoredPath, identity.workspaceId, { other: 17 })
    const restoredDB = new DatabaseSync(restoredPath, { readOnly: true })
    const metadataValue = (key: string) => String(restoredDB.prepare('SELECT value FROM metadata WHERE key=?').get(key)?.value)
    assert.notEqual(metadataValue('replica_id'), identity.replicaId)
    assert.equal(metadataValue('workspace_sync_id'), identity.workspaceId)
    assert.deepEqual(JSON.parse(metadataValue('sync_pull_cursor')), { other: { sequence: 18, offset: 0 } })
    assert.equal(restoredDB.prepare('SELECT revision FROM note_documents WHERE note_id=?').get(homeId)?.revision, 3)
    restoredDB.close()
    const outbound = await sync.pending(500)
    const sent = outbound.find(item => item.entityType === 'card' && item.entityId === todo.id)
    assert.ok(sent)
    await runtime.patchTaskCard(todo.id, { title: 'Edited while offline' }, 2)
    await sync.acknowledge(sent.operationId, 10)
    const next = (await sync.pending(500)).find(item => item.entityId === todo.id && item.entityType === 'card')
    assert.ok(next && next.operationId !== sent.operationId)
    assert.equal(next.payload.title, 'Edited while offline')
    // A cancelled dialog invalidates the epoch even when the file never changes.
    const oldSession = runtime.v2Session()
    let binding = runtime.createSyncStore()
    const previousBinding = binding
    const cancelled = await withWorkspaceSyncBarrier({
      kernelWriter: runtime,
      suspendSyncTransport: () => {},
      refreshSyncTransport: async () => { binding = runtime.createSyncStore() }
    }, async () => false)
    assert.equal(cancelled, false)
    await assert.rejects(oldSession.exchangeSyncV2('fixture', '', [], identity.workspaceId), /current workspace is unavailable/)
    // Exercise the same recovery path as a production transport, with an
    // empty synthetic exchange on the disposable database.
    let healing = oldSession
    let recoveries = 0
    const probe = () => healing.exchangeSyncV2('fixture', JSON.stringify({
      Identity: { workspace: identity.workspaceId, device: identity.replicaId, replica: identity.replicaId },
      Cursor: '', Upload: []
    }), [])
    const healed = await withSyncRecovery(probe, async () => {
      recoveries++
      healing = runtime.v2Session()
      return true
    })
    assert.ok(healed.ok && 'action' in healed.data && healed.data.action.kind === 'list')
    assert.equal(recoveries, 1)
    await assert.rejects(previousBinding.identity())
    assert.equal((await binding.identity()).workspaceId, identity.workspaceId)
    const pending = runtime.createTag({ id: 'last-first', title: 'Last', ...base })
    const staleRead = assert.rejects(runtime.loadBoardCardPage('kanban-first', null, 20, localTimeQuery))
    await runtime.withWorkspaceBarrier(async () => {
      assert.equal(versionOf('last-first'), 1)
      await assert.rejects(runtime.createTag({ id: 'blocked', title: 'Blocked', ...base }))
      activePath = secondPath
    })
    await Promise.all([pending, staleRead])
    await assert.rejects(binding.identity())
    const rebound = await runtime.createTag({ id: 'tag-second', title: 'Second', ...base })
    assert.equal(rebound.tag.id, 'tag-second')
    assert.equal(versionOf('tag-second'), 1)
    const missingInFirst = databases.get(firstPath)?.prepare("SELECT 1 FROM tags WHERE id='tag-second'").get()
    assert.equal(missingInFirst, undefined)
    const second = databases.get(secondPath)!
    setDatabase(second)
    second.exec("INSERT INTO boards(id,project_id,title,color,sort,created_at,updated_at) VALUES('dst','','DST','',0,'2026','2026')")
    const rule = { ...taskBase, id: 'fold', title: 'DST', boardId: 'dst', parentId: null, sort: 1,
      cardType: 'recurrence_rule' as const, repeatEnabled: true, isDirectory: true, repeatUnit: 'hour' as const,
      repeatStart: '2026-11-01T00:00', repeatAutoAbandonEnabled: true, repeatAutoAbandonAfter: 24 }
    createCards([rule, createRepeatOccurrenceCard(rule, new Date('2026-11-01T05:00Z'), 2)])
    const at = new Date('2026-11-01T08:00Z')
    await runtime.expandRecurrenceRule(rule.id, at.toISOString())
    const ids = () => second.prepare("SELECT id FROM cards WHERE generated_by_rule_id='fold' ORDER BY id")
      .all().map(row => row.id)
    const generated = ids()
    assert.equal(generated.length, 6)
    assert.ok(generated.includes('occ_fold_20261101010000'))
    assert.ok(generated.includes('occ_fold_20261101060000Z'))
    await maintainRecurrences(at, () => {})
    assert.ok(second.prepare("SELECT 1 FROM app_state WHERE key='local_recurrence_v1:fold'").get())
    assert.deepEqual(ids(), generated)
    const task = { ...taskBase, id: 'mixed-first', boardId: 'dst', parentId: null, title: 'First', sort: 20 }
    const other = { ...task, id: 'mixed-second', sort: 21 }
    const initialTask = (await runtime.createTaskCards([task])).cards[0]
    const patch = { cardId: task.id, expectedVersion: initialTask.recordVersion, patch: { title: 'Changed' } }
    const position = { id: task.id, boardId: task.boardId, parentId: null, sort: 42 }
    const submission = submitCreateBatch(runtime, { cards: { patches: [patch], creates: [other],
      positions: [position] } }, loadBatchTaskTargets)
    assert.ok(submission)
    const mixed = await submission
    assert.equal(mixed.cards[0].sort, 42)
    await assert.rejects(runtime.mutateTaskCards({ patches: [], creates: [], positions: [position],
      positionVersions: { [task.id]: initialTask.recordVersion! } }))
    assert.deepEqual(mixed.cards.map(card => card.id), [task.id, other.id])
    const current = () => second.prepare('SELECT title,record_version FROM cards WHERE id=?').get(task.id)
    assert.equal(current()?.title, 'Changed')
    const previous = current()
    const eventCount = () => second.prepare('SELECT COUNT(*) AS n FROM kernel_events').get()?.n
    const before = eventCount()
    await assert.rejects(runtime.mutateTaskCards({ patches: [
      { ...patch, expectedVersion: mixed.cards[0].recordVersion, patch: { title: 'Undo me' } },
      { ...patch, cardId: other.id, expectedVersion: 999 }
    ], creates: [] }))
    await assert.rejects(runtime.mutateTaskCards({ patches: [patch], creates: [{ ...task, id: 'never-created' }] }))
    assert.deepEqual(current(), previous)
    assert.equal(eventCount(), before)
    assert.equal(second.prepare("SELECT 1 FROM cards WHERE id='never-created'").get(), undefined)
    const fromB = runtime.createSyncStore()
    assert.notEqual((await fromB.identity()).workspaceId, identity.workspaceId)
    await runtime.withWorkspaceBarrier(async () => { activePath = firstPath })
    await assert.rejects(fromB.identity())
    await assert.rejects(binding.identity())
    await assert.rejects(probe())
    assert.equal((await runtime.createSyncStore().identity()).workspaceId, identity.workspaceId)
  } finally {
    if (originalZone === undefined) delete process.env.TZ
    else process.env.TZ = originalZone
    setDatabase(null)
    await runtime.dispose()
    for (const database of databases.values()) database.close()
  }
  process.stdout.write('Kernel mutation runtime integration checks passed.\n')
}

main().catch((error) => { console.error(error); process.exitCode = 1 }).finally(() => rmSync(directory, { recursive: true, force: true }))
