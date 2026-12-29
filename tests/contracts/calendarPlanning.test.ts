import test from 'node:test'
import assert from 'node:assert/strict'
import { canPlan, overlapsPlan, planTimes, fullDay, isFullDay } from '../../src/renderer/src/domain/calendarPlanning'
import { cardFixture } from './cardFixture'

test('moving single endpoints, cross-midnight deadlines and resizing preserve the intended endpoints', () => {
  const target = new Date('2026-12-31T08:00')
  const availableAt = '2026-12-30T22:00', dueAt = '2026-12-31T00:00'
  assert.deepEqual(planTimes({ availableAt, dueAt: null }, target), { availableAt: '2026-12-31T08:00', dueAt: null })
  assert.deepEqual(planTimes({ availableAt: null, dueAt }, target), { availableAt: null, dueAt: '2026-12-31T08:00' })
  assert.deepEqual(planTimes({ availableAt, dueAt }, target, false, true),
    { availableAt: '2026-12-31T06:00', dueAt: '2026-12-31T08:00' })
  assert.equal(planTimes({ availableAt, dueAt }, new Date(availableAt), true), null)
  assert.equal(overlapsPlan({ availableAt, dueAt }, dueAt), false)
  assert.equal(overlapsPlan({ availableAt, dueAt }, availableAt), true)
})

test('calendar scheduling excludes generators, generated tasks, notes and directories', () => {
  for (const cardType of ['directory', 'recurrence_rule', 'note'] as const) {
    assert.equal(canPlan(cardFixture({ cardType })), false)
  }
  assert.equal(canPlan(cardFixture({ repeatInstance: true })), false)
  assert.equal(canPlan(cardFixture({ generatedByRuleId: 'rule' })), false)
})

test('calendar recognizes only a complete floating day, including on DST transitions', () => {
  for (const date of ['2026-03-08', '2026-11-01', '2028-02-29']) {
    const { availableAt, dueAt } = fullDay(date)
    assert.equal(isFullDay(availableAt, dueAt), true)
    assert.equal(isFullDay(null, availableAt), false)
    assert.equal(isFullDay(availableAt, date + 'T23:59'), false)
    assert.equal(isFullDay(availableAt, dueAt + 'Z'), false)
    assert.equal(isFullDay(availableAt, '2028-03-01T00:00'), false)
  }
})
