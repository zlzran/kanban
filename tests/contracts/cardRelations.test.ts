import assert from 'node:assert/strict'
import test from 'node:test'
import {
  canRelateTaskAndNote,
  canUseStructuralParent,
  isExecutionHierarchyEdge,
  relationAffectsExecution
} from '../../src/shared/utils/cardRelations'
import { cardFixture } from './cardFixture'

test('tasks and notes use relations instead of cross-type structural parents', () => {
  const task = cardFixture({ id: 'task', cardType: 'task', kind: 'task' })
  const note = cardFixture({ id: 'note', cardType: 'note', kind: 'note', contentMode: 'note' })

  assert.equal(canUseStructuralParent(task, 'note'), false)
  assert.equal(canUseStructuralParent(note, 'task'), false)
  assert.equal(canRelateTaskAndNote(task, note), true)
  assert.equal(canRelateTaskAndNote(note, task), true)
})

test('directories can organize tasks and notes without becoming execution parents', () => {
  const directory = cardFixture({ id: 'directory', cardType: 'directory', isDirectory: true })
  const task = cardFixture({ id: 'task', parentId: directory.id })
  const note = cardFixture({ id: 'note', parentId: directory.id, cardType: 'note', kind: 'note', contentMode: 'note' })

  assert.equal(canUseStructuralParent(directory, 'task'), true)
  assert.equal(canUseStructuralParent(directory, 'note'), true)
  assert.equal(canUseStructuralParent(directory, 'directory'), true)
  assert.equal(canUseStructuralParent(directory, 'recurrence_rule'), true)
  assert.equal(isExecutionHierarchyEdge(directory, task), false)
  assert.equal(isExecutionHierarchyEdge(directory, note), false)
})

test('descriptive card relations never affect task execution', () => {
  assert.equal(relationAffectsExecution('task_binding'), false)
  assert.equal(relationAffectsExecution('supporting_note'), false)
  assert.equal(relationAffectsExecution('outcome_note'), false)
  assert.equal(relationAffectsExecution('related'), false)
})
