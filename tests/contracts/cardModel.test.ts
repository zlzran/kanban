import assert from 'node:assert/strict'
import test from 'node:test'
import {
  cardTypeOf,
  countsAsTaskStatistic,
  effectiveLifecycleOf,
  executionStatusOf,
  generatedRecurrenceRuleIdOf,
  isCardVisible
} from '../../src/shared/utils/cardModel'
import { cardFixture } from './cardFixture'

test('legacy card fields normalize to the authoritative card model', () => {
  assert.equal(cardTypeOf(cardFixture({ cardType: undefined, repeatEnabled: true })), 'recurrence_rule')
  assert.equal(cardTypeOf(cardFixture({ cardType: undefined, isDirectory: true })), 'directory')
  assert.equal(executionStatusOf(cardFixture({ executionStatus: undefined, status: 'abandoned' })), 'paused')
})

test('deleted lifecycle is inherited without rewriting the child', () => {
  const parent = cardFixture({ id: 'parent', lifecycleStatus: 'deleted', status: 'deleted' })
  const child = cardFixture({ id: 'child', parentId: parent.id, lifecycleStatus: 'normal' })
  const cards = new Map([[parent.id, parent], [child.id, child]])
  assert.equal(effectiveLifecycleOf(child, cards), 'deleted')
  assert.equal(child.lifecycleStatus, 'normal')
  assert.equal(isCardVisible(child, cards), false)
})

test('completed parent hides unfinished children but preserves completed statistics', () => {
  const parent = cardFixture({ id: 'parent', executionStatus: 'done', status: 'done' })
  const unfinished = cardFixture({ id: 'unfinished', parentId: parent.id })
  const completed = cardFixture({ id: 'completed', parentId: parent.id, executionStatus: 'done', status: 'done' })
  const cards = new Map([[parent.id, parent], [unfinished.id, unfinished], [completed.id, completed]])
  assert.equal(isCardVisible(unfinished, cards), false)
  assert.equal(countsAsTaskStatistic(unfinished, cards), false)
  assert.equal(countsAsTaskStatistic(completed, cards), true)
})

test('directory and note structure never becomes an execution dependency', () => {
  const directory = cardFixture({ id: 'directory', cardType: 'directory', isDirectory: true, executionStatus: 'done', status: 'done' })
  const task = cardFixture({ id: 'task', parentId: directory.id })
  const note = cardFixture({ id: 'note', cardType: 'note', kind: 'note', contentMode: 'note', executionStatus: 'done', status: 'done' })
  const legacyTaskUnderNote = cardFixture({ id: 'legacy-task', parentId: note.id })
  const cards = new Map([[directory.id, directory], [task.id, task], [note.id, note], [legacyTaskUnderNote.id, legacyTaskUnderNote]])

  assert.equal(isCardVisible(task, cards), true)
  assert.equal(isCardVisible(legacyTaskUnderNote, cards), true)
})

test('a completed recurrence rule suppresses unfinished instances only', () => {
  const rule = cardFixture({
    id: 'rule', cardType: 'recurrence_rule', repeatEnabled: true, isDirectory: true,
    executionStatus: 'done', status: 'done'
  })
  const unfinished = cardFixture({ id: 'instance-1', parentId: rule.id, generatedByRuleId: rule.id, repeatInstance: true })
  const completed = cardFixture({
    id: 'instance-2', parentId: rule.id, generatedByRuleId: rule.id, repeatInstance: true,
    executionStatus: 'done', status: 'done'
  })
  const cards = new Map([[rule.id, rule], [unfinished.id, unfinished], [completed.id, completed]])
  assert.equal(isCardVisible(unfinished, cards), false)
  assert.equal(countsAsTaskStatistic(unfinished, cards), false)
  assert.equal(countsAsTaskStatistic(completed, cards), true)
})

test('generated recurrence ids are exposed only for generated task instances', () => {
  assert.equal(generatedRecurrenceRuleIdOf(cardFixture({
    repeatInstance: true, generatedByRuleId: 'rule-1'
  })), 'rule-1')
  assert.equal(generatedRecurrenceRuleIdOf(cardFixture({
    repeatInstance: false, generatedByRuleId: 'rule-1'
  })), 'rule-1')
  assert.equal(generatedRecurrenceRuleIdOf(cardFixture({
    repeatInstance: true, generatedByRuleId: null, parentId: 'rule-1'
  })), null)
  assert.equal(generatedRecurrenceRuleIdOf(cardFixture({
    cardType: 'note', kind: 'note', contentMode: 'note', repeatInstance: true, generatedByRuleId: 'rule-1'
  })), null)
  assert.equal(generatedRecurrenceRuleIdOf(cardFixture({
    cardType: 'directory', isDirectory: true, repeatInstance: true, generatedByRuleId: 'rule-1'
  })), null)
  assert.equal(generatedRecurrenceRuleIdOf(cardFixture({
    cardType: 'recurrence_rule', repeatEnabled: true, repeatInstance: true, generatedByRuleId: 'rule-1'
  })), null)
})
