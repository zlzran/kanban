import assert from 'node:assert/strict'
import test from 'node:test'
import { applyCardPatch } from '../../src/application/cards/applyCardPatch'
import { cardFixture } from './cardFixture'

test('status patch mirrors abandoned to paused and records the change time', () => {
  const updatedAt = '2026-02-01T12:00:00.000Z'
  const result = applyCardPatch(cardFixture(), { status: 'abandoned' }, updatedAt)
  assert.equal(result.status, 'abandoned')
  assert.equal(result.executionStatus, 'paused')
  assert.equal(result.statusChangedAt, updatedAt)
  assert.equal(result.updatedAt, updatedAt)
})

test('enabling recurrence mirrors the legacy directory field', () => {
  const result = applyCardPatch(cardFixture(), { repeatEnabled: true }, '2026-02-01T12:00:00.000Z')
  assert.equal(result.cardType, 'recurrence_rule')
  assert.equal(result.isDirectory, true)
})

test('disabling recurrence restores an ordinary task instead of a directory', () => {
  const rule = cardFixture({ cardType: 'recurrence_rule', repeatEnabled: true, isDirectory: true })
  const result = applyCardPatch(rule, { repeatEnabled: false }, '2026-02-01T12:00:00.000Z')
  assert.equal(result.cardType, 'task')
  assert.equal(result.isDirectory, false)
})
