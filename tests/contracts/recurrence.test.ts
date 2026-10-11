import assert from 'node:assert/strict'
import test from 'node:test'
import { createRepeatOccurrenceCard, nextRepeatOccurrence, repeatOccurrence, repeatOccurrencesInRange } from '../../src/shared/utils/datetime'
import { cardFixture } from './cardFixture'

test('monthly recurrence clamps the anchor day to the last day of a short month', () => {
  const result = repeatOccurrence(new Date(2025, 0, 31, 8), 1, 1, 'month')
  assert.deepEqual(
    [result.getFullYear(), result.getMonth(), result.getDate(), result.getHours()],
    [2025, 1, 28, 8]
  )
})

test('hour recurrence returns the first occurrence strictly after the cursor', () => {
  const rule = cardFixture({ cardType: 'recurrence_rule', repeatEnabled: true, repeatUnit: 'hour', repeatInterval: 2 })
  const start = new Date(2026, 4, 10, 8, 15)
  const result = nextRepeatOccurrence(rule, start, new Date(2026, 4, 10, 10, 15))
  assert.equal(result.getTime(), new Date(2026, 4, 10, 12, 15).getTime())
})

test('weekly recurrence honors selected weekdays and interval weeks', () => {
  const rule = cardFixture({
    cardType: 'recurrence_rule', repeatEnabled: true, repeatUnit: 'week', repeatInterval: 2,
    repeatWeekdays: [1, 3]
  })
  const start = new Date(2026, 0, 5, 8) // Monday
  const occurrences = repeatOccurrencesInRange(rule, start, start, new Date(2026, 0, 21, 23, 59))
  assert.deepEqual(occurrences.map((date) => date.getDate()), [5, 7, 19, 21])
})

test('monthly recurrence skips a selected date that does not exist', () => {
  const rule = cardFixture({
    cardType: 'recurrence_rule', repeatEnabled: true, repeatUnit: 'month', repeatInterval: 1,
    repeatMonthDays: [31]
  })
  const start = new Date(2026, 0, 31, 8)
  const occurrences = repeatOccurrencesInRange(rule, start, start, new Date(2026, 3, 30, 23, 59))
  assert.deepEqual(occurrences.map((date) => [date.getMonth(), date.getDate()]), [[0, 31], [2, 31]])
})

test('a generated recurrence instance does not inherit rule content', () => {
  const rule = cardFixture({
    id: 'rule', cardType: 'recurrence_rule', repeatEnabled: true,
    title: 'Daily review', content: 'Instructions kept only on the recurrence rule'
  })
  const instance = createRepeatOccurrenceCard(rule, new Date(2026, 0, 2, 8), 1)

  assert.equal(instance.title, rule.title)
  assert.equal(instance.content, '')
  assert.equal(instance.generatedByRuleId, rule.id)
})
