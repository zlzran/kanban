import test from 'node:test'
import assert from 'node:assert/strict'
import { cardFixture } from './cardFixture'
import { calendarPreviews } from '../../src/renderer/src/domain/calendarPreviews'

const minute = cardFixture({ repeatStart: '2026-01-01T00:00', repeatUnit: 'minute', repeatInterval: 1, repeatEnabled: true })
test('the last day of February includes every earlier trigger with a clamped monthly deadline', () => {
  const root = { ...minute, repeatUnit: 'hour' as const, repeatDueEnabled: true, repeatDueInterval: 1,
    repeatDueUnit: 'month' as const, repeatPolicy: '{"date":"2026-01-31"}' }
  const from = new Date('2026-02-28T00:00')
  const through = new Date('2026-02-28T23:59:59.999')
  const preview = calendarPreviews(root, from, through, new Set(), 'today')
  assert.equal(preview.occurrences.length, 4 * 24)
  assert.equal(preview.occurrences.at(-1)?.getDate(), 31)
})

test('dense virtual previews cover every date even if all early slots were generated', () => {
  const from = new Date('2026-01-01T00:00')
  const through = new Date('2026-01-07T23:59:59.999')
  const existing = new Set(Array.from({ length: 120 }, (_, i) => +from + i * 60_000))
  const week = calendarPreviews(minute, from, through, existing, 'week')
  assert.equal(week.limited, true)
  assert.equal(week.occurrences.length, 7 * 96)
  assert.equal(+week.occurrences[0], +from + 120 * 60_000)
  assert.deepEqual([...new Set(week.occurrences.map(t => t.getDate()))], [1,2,3,4,5,6,7])
  const single = calendarPreviews(minute, from, new Date('2026-01-01T23:59:59.999'), existing, 'today')
  assert.equal(single.occurrences.length, 1320)
  assert.equal(single.limited, false)
  const capped = calendarPreviews({ ...minute, repeatPolicy: '{"count":3}' }, from, through, new Set(), 'month')
  assert.equal(capped.occurrences.length, 3)
  assert.equal(capped.limited, false)
})

test('day preview retains every elapsed minute across clock changes', () => {
  for (const day of ['2026-03-08','2026-11-01']) {
    const start = new Date(day + 'T00:00')
    const end = new Date(day + 'T23:59:59.999')
    const slots = calendarPreviews(minute, start, end, new Set(), 'today').occurrences
    assert.equal(slots.length, (+end + 1 - +start) / 60000)
    assert.equal(new Set(slots.map(slot => +slot)).size, slots.length)
    if (process.env.TZ === 'America/New_York') assert.equal(slots.length, day.includes('03-08') ? 1380 : 1500)
  }
})
