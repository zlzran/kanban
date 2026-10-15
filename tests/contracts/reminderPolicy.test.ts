import assert from 'node:assert/strict'
import test from 'node:test'
import {
  calculateReminderTriggerAt,
  normalizeCardReminderSpecs,
  reminderAnchorValue
} from '../../src/shared/types/reminder'

test('reminder specs share one normalized preset contract', () => {
  assert.deepEqual(normalizeCardReminderSpecs([
    { anchor: 'due', offsetMinutes: 30 },
    { anchor: 'start', offsetMinutes: 5 },
    { anchor: 'due', offsetMinutes: 30 }
  ]), [
    { anchor: 'due', offsetMinutes: 30 },
    { anchor: 'start', offsetMinutes: 5 }
  ])
  assert.throws(() => normalizeCardReminderSpecs([{ anchor: 'due', offsetMinutes: 15 }]))
})

test('generated recurrence tasks use their trigger as the start anchor', () => {
  const value = reminderAnchorValue('start', {
    availableAt: null,
    triggerAt: '2026-10-15T08:00:00.000Z',
    generatedByRuleId: 'rule-1'
  })
  assert.equal(value, '2026-10-15T08:00:00.000Z')
  assert.equal(calculateReminderTriggerAt(value, 10), '2026-10-15T07:50:00.000Z')
})

test('ordinary tasks do not treat unrelated trigger metadata as a start time', () => {
  assert.equal(reminderAnchorValue('start', {
    availableAt: null,
    triggerAt: '2026-10-15T08:00:00.000Z',
    generatedByRuleId: null
  }), null)
})
