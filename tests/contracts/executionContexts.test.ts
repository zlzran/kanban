import assert from 'node:assert/strict'
import test from 'node:test'
import { executionChangesAffectCards, executionContextBatches, executionContextCardStamp, replaceExecutionContexts, requiresExecutionContext, unresolvedExecutionContextCardIds } from '../../src/shared/utils/executionContexts'
import type { CardExecutionContext } from '../../src/shared/types'
import { cardFixture } from './cardFixture'

test('ancestor and predecessor mutations invalidate unchanged paged cards', () => {
  const cards = [cardFixture({ parentId: 'parent' })]
  for (const id of ['parent', 'previous']) {
    assert.equal(executionChangesAffectCards([{ entityType: 'card', entityId: id, operation: 'patch', boardId: 'kanban-1' }], cards, {}), true)
  }
  assert.equal(executionChangesAffectCards([{ entityType: 'board', entityId: 'kanban-1', operation: 'patch' }], cards, {}), true)
  assert.equal(executionChangesAffectCards([{ entityType: 'card', entityId: 'other', boardId: 'other', operation: 'patch', fields: ['availableAt'] }], cards, {}), false)
  assert.equal(executionChangesAffectCards([{ entityType: 'card', entityId: 'completed-dependency', boardId: 'other', operation: 'patch', fields: ['status'] }], cards, {}), true)
  assert.equal(executionChangesAffectCards([{ entityType: 'card', entityId: 'parent', boardId: 'kanban-1', operation: 'patch', fields: ['content'] }], cards, {}), false)
  assert.equal(executionChangesAffectCards([{ entityType: 'card', entityId: 'previous', operation: 'delete' }], cards, {}), true)
})

test('cross-kanban dependencies invalidate their consumers', () => {
  const context = { board: { cards: [] }, unfinishedDependencies: [{ id: 'dependency' }] } as unknown as CardExecutionContext
  assert.equal(executionChangesAffectCards([{ entityType: 'card', entityId: 'dependency', boardId: 'elsewhere', operation: 'patch' }], [cardFixture()], { 'card-1': context }), true)
})

test('execution context batches never drop ids beyond the IPC limit', () => {
  const ids = Array.from({ length: 245 }, (_, index) => `card-${index}`)
  const batches = executionContextBatches([...ids, 'card-0'])
  assert.deepEqual(batches.map((batch) => batch.length), [120, 120, 5])
  assert.deepEqual(batches.flat(), ids)
})

test('refreshing an unblocked card removes its stale exact context', () => {
  const stale = { board: { id: 'board' } } as CardExecutionContext
  const untouched = { board: { id: 'other-board' } } as CardExecutionContext
  assert.deepEqual(replaceExecutionContexts(
    { blocked: stale, untouched },
    ['blocked'],
    {}
  ), { untouched })
})

test('paged in-progress cards remain unresolved until the exact context request completes', () => {
  const recurring = cardFixture({ id: 'later-repeat', repeatInstance: true, generatedByRuleId: 'rule' })
  const done = cardFixture({ id: 'done', status: 'done', executionStatus: 'done' })
  assert.deepEqual([...unresolvedExecutionContextCardIds([recurring, done], null)], ['later-repeat'])
  // An omitted context after the request resolves is authoritative: the card
  // has no persisted blocker candidates and may be presented as executable.
  assert.deepEqual([...unresolvedExecutionContextCardIds([recurring, done], {})], [])
})

test('parallel root tasks without a future start remain immediately executable', () => {
  const now = Date.parse('2026-10-30T12:00:00.000Z')
  assert.equal(requiresExecutionContext(cardFixture({ parentId: null, availableAt: null }), 'parallel', now), false)
  assert.equal(requiresExecutionContext(cardFixture({ parentId: null, availableAt: '2026-10-30T11:00:00.000Z' }), 'parallel', now), false)
})

test('possible inherited, sequential, or future blockers still require exact classification', () => {
  const now = Date.parse('2026-10-30T12:00:00.000Z')
  assert.equal(requiresExecutionContext(cardFixture({ parentId: 'parent', availableAt: null }), 'parallel', now), true)
  assert.equal(requiresExecutionContext(cardFixture({ parentId: null, availableAt: null }), 'serial', now), true)
  assert.equal(requiresExecutionContext(cardFixture({ parentId: null, availableAt: '2026-10-30T13:00:00.000Z' }), 'parallel', now), true)
})

test('focus aggregate writes do not invalidate execution classification', () => {
  const before = cardFixture({ recordVersion: 4, updatedAt: '2026-10-30T12:00:00.000Z', focusMinutes: 10, pomodoroCount: 1 })
  const after = cardFixture({ ...before, recordVersion: 5, updatedAt: '2026-10-30T12:05:00.000Z', focusMinutes: 15, pomodoroCount: 1.5 })
  assert.equal(executionContextCardStamp(after), executionContextCardStamp(before))
  assert.equal(executionChangesAffectCards([{
    entityType: 'card', entityId: before.id, operation: 'patch', boardId: before.boardId,
    fields: ['focusMinutes', 'pomodoroCount']
  }], [before], {}), false)
})

test('execution-relevant card writes change the classification stamp', () => {
  const before = cardFixture({ status: 'in_progress', executionStatus: 'in_progress' })
  assert.notEqual(executionContextCardStamp({ ...before, parentId: 'new-parent' }), executionContextCardStamp(before))
  assert.notEqual(executionContextCardStamp({ ...before, availableAt: '2026-10-31T12:00:00.000Z' }), executionContextCardStamp(before))
})
