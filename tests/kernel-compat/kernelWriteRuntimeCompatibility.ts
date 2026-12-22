import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openDatabase, setDatabase } from '../../src/main/storage/connection'
import { createCards } from '../../src/main/storage/writer'
import { createRepeatOccurrenceCard } from '../../src/shared/utils/datetime'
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
    const createdCards = await runtime.createTaskCards([
      { ...taskBase, id: 'task-parent', parentId: null, title: 'Parent', sort: 1 },
      { ...taskBase, id: 'task-child', parentId: 'task-parent', title: 'Child', sort: 1 }
    ])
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
    const directoryInput = { ...taskBase, id: 'directory', parentId: null, title: 'Directory', sort: 2,
      cardType: 'directory' as const, isDirectory: true, flagged: true, dueAt: '2026-01-03T10:00:00.000Z',
      focusMinutes: 25, pomodoroCount: 1 }
    assert.equal(runtime.canCreateTaskCards([directoryInput]), false)
    setDatabase(databases.get(firstPath)!)
    createCards([directoryInput])
    const createdDirectory = databases.get(firstPath)!.prepare(`SELECT card_type,is_directory FROM cards WHERE id='directory'`).get() as {
      card_type: string; is_directory: number
    }
    assert.equal(createdDirectory.card_type, 'directory')
    assert.equal(createdDirectory.is_directory, 1)
    databases.get(firstPath)!.prepare(`UPDATE cards SET card_type='recurrence_rule',repeat_enabled=1,is_directory=1 WHERE id='directory'`).run()
    assert.equal(cardMetadataOf('directory')?.recurrenceRule, true)
    const patchedRule = await runtime.patchTaskCard('directory', {
      repeatInterval: 2, repeatUnit: 'week', repeatStart: '2026-01-05T08:00', repeatWeekdays: [1, 3, 5],
      repeatMonthDays: [], repeatAutoAbandonEnabled: true, repeatAutoAbandonAfter: 3,
      repeatDueEnabled: true, repeatDueInterval: 10, repeatDueUnit: 'hour', repeatPaused: true,
      repeatPausedAt: '2026-01-04T12:00:00.000Z'
    })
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
    const focusBefore = databases.get(activePath)!.prepare('SELECT focus_minutes,pomodoro_count FROM cards WHERE id=?')
      .get('task-child') as { focus_minutes: number; pomodoro_count: number }
    const focusCredit = {
      id: 'focus-credit-runtime', targetType: 'card' as const, targetId: 'task-child', projectId: 'project-first',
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
    const completionEndsAt = Date.parse('2026-01-02T10:10:00.000Z')
    const focusState = { cardId: 'task-child', targetType: 'card' as const, endsAt: completionEndsAt,
      durationMs: 600000, remainingMs: 0, startedAt: completionEndsAt - 600000, running: true }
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
    assert.equal(clearedFocus.value_json, 'null')
    const completionCountAfter = databases.get(activePath)!.prepare('SELECT COUNT(*) AS count FROM focus_records')
      .get() as { count: number }
    assert.equal(Number(completionCountAfter.count), Number(completionCountBefore.count) + 1)
    const credits = databases.get(activePath)!.prepare(`SELECT COUNT(*) AS n,
      SUM(json_extract(payload_json, '$.focusMinutesDelta')) AS minutes FROM sync_outbox
      WHERE entity_type='card' AND entity_id='task-child' AND synced_at IS NULL
      AND json_extract(payload_json, '$.focusMinutesDelta') IS NOT NULL`).get()
    assert.equal(credits?.n, 2)
    assert.equal(credits?.minutes, 22.5)
    assert.equal(Number((databases.get(activePath)!.prepare('SELECT COUNT(*) AS count FROM focus_records WHERE id=?')
      .get('focus-auto-complete') as { count: number }).count), 1)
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

    activePath = secondPath
    const rebound = await runtime.createTag({ id: 'tag-second', title: 'Second', ...base })
    assert.equal(rebound.tag.id, 'tag-second')
    assert.equal(versionOf('tag-second'), 1)
    const missingInFirst = databases.get(firstPath)?.prepare("SELECT 1 FROM tags WHERE id='tag-second'").get()
    assert.equal(missingInFirst, undefined)
  } finally {
    await runtime.dispose()
    for (const database of databases.values()) database.close()
  }
  process.stdout.write('Kernel mutation runtime integration checks passed.\n')
}

main().catch((error) => { console.error(error); process.exitCode = 1 }).finally(() => rmSync(directory, { recursive: true, force: true }))
