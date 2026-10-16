import assert from 'node:assert/strict'
import test from 'node:test'
import { cardExecutionPresentationFromBlockers } from '../../src/shared/utils/executionPresentation'
import { cardFixture } from './cardFixture'

test('recurrence instance placement and status control share exact waiting blockers', () => {
  const review = cardFixture({
    id: 'review', title: '复盘', parentId: 'rule', repeatInstance: true, generatedByRuleId: 'rule',
    dueAt: '2026-01-03T08:00:00.000Z', sort: 0
  })
  const blockers = ['依赖的重复任务实例“复盘”（20260102）尚未完成']
  const presentation = cardExecutionPresentationFromBlockers(review, blockers)
  assert.equal(presentation.displayStatus, 'waiting')
  assert.deepEqual(presentation.blockers, blockers)
})

test('an executable in-progress card keeps the ordinary control presentation', () => {
  const card = cardFixture({ id: 'ready' })
  assert.deepEqual(cardExecutionPresentationFromBlockers(card, []), {
    displayStatus: 'in_progress', blockers: []
  })
})
