import assert from 'node:assert/strict'
import test from 'node:test'
import { dailyBounds, focusSeries, reportRange, statisticsWindows, trendBuckets } from '../../src/renderer/src/domain/statistics'

test('task trends use local midnights across daylight saving time', () => {
  const zone = process.env.TZ
  try {
    process.env.TZ = 'America/New_York'
    for (const [day, hours] of [['2026-03-08', 23], ['2026-11-01', 25]] as const) {
      const [start, end] = dailyBounds(day, day)
      assert.equal(Date.parse(end) - Date.parse(start), hours * 3600000)
      assert.equal(new Date(start).getHours(), 0)
      assert.equal(new Date(end).getHours(), 0)
    }
  } finally {
    if (zone === undefined) delete process.env.TZ
    else process.env.TZ = zone
  }
})

test('task trends clip partial months and weeks and retain empty leap days', () => {
  const start = '2024-02-28'
  const end = '2024-03-04'
  const days = [{ index: 0, created: 3, generated: 2, completed: 0 }, { index: 5, created: 0, completed: 1, generated: 0 }]
  const daily = trendBuckets(start, end, days, 'day', true)
  assert.equal(daily.length, 6)
  assert.equal(daily[1].start, '2024-02-29')
  assert.equal(daily[1].created, 0)
  assert.equal(trendBuckets(start, end, days, 'week', true)[1].start, '2024-03-04')
  assert.equal(trendBuckets(start, end, days, 'week', false)[1].start, '2024-03-03')
  assert.deepEqual(trendBuckets(start, end, days, 'month', true), [
    { start, end: '2024-02-29', created: 3, generated: 2, completed: 0 },
    { start: '2024-03-01', end, created: 0, generated: 0, completed: 1 }
  ])
})

test('focus series clips weeks, includes leap days and keeps imported minutes separate', () => {
  const days = [
    { date: '2024-02-28', minutes: 15, sessions: 0 },
    { date: '2024-03-03', minutes: 5, sessions: 1 },
    { date: '2024-03-04', minutes: 30, sessions: 2 }
  ]
  const series = (unit: 'week' | 'month', monday = true) => focusSeries('2024-02-28', '2024-03-04', days, unit, monday)
  assert.equal(series('week').daily.length, 6)
  assert.equal(series('week').daily[1].minutes, 0)
  assert.deepEqual(series('week').buckets.map(b => b.minutes), [20, 30])
  assert.deepEqual(series('week', false).buckets.map(b => b.minutes), [15, 35])
  assert.deepEqual(series('month').buckets.map(b => b.sessions), [0, 3])
})

test('weekly reports honor calendar preference and partial first day', () => {
  assert.deepEqual(reportRange('2026-01-01', 'lastWeek', true), { start: '2025-12-22', end: '2025-12-28', unit: 'week' })
  assert.deepEqual(reportRange('2026-01-01', 'thisWeek', false), { start: '2025-12-28', end: '2026-01-01', unit: 'week' })
  assert.deepEqual(statisticsWindows('2026-01-05', '2026-01-05', 'week').labels,
    ['2026-01-05', '2025-12-29 – 2026-01-04', '2025-12-22 – 2025-12-28'])
  assert.equal(reportRange('2026-01-01', 'week', false), undefined)
})

test('monthly reports compare natural months across leap days and year boundaries', () => {
  assert.deepEqual(reportRange('2024-03-15', 'lastMonth', true), { start: '2024-02-01', end: '2024-02-29', unit: 'month' })
  assert.deepEqual(reportRange('2024-03-15', 'thisMonth', true), { start: '2024-03-01', end: '2024-03-15', unit: 'month' })
  assert.deepEqual(statisticsWindows('2024-02-01', '2024-02-29', 'month').labels,
    ['2024-02-01 – 2024-02-29', '2024-01-01 – 2024-01-31', '2023-12-01 – 2023-12-31'])
})
