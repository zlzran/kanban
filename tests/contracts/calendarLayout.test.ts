import assert from 'node:assert/strict'
import test from 'node:test'
import { layoutCalendarTimeEntries } from '../../src/renderer/src/domain/calendarLayout'

const at = (minute: number) => new Date(2026, 11, 24, 0, minute).toISOString()

test('midnight and adjacent intervals use the true timeline and reuse free lanes', () => {
  const entries = [
    { id: 'long', dueAt: at(0), endAt: at(120) },
    { id: 'short', dueAt: at(30), endAt: at(60) },
    { id: 'point', dueAt: at(60) },
    { id: 'next', dueAt: at(120) }
  ]
  const { layouts } = layoutCalendarTimeEntries(entries, 330)
  assert.deepEqual(layouts.map(l => [l.top, l.height, l.lane, l.lanes]), [
    [0, 160, 0, 2], [40, 40, 1, 2], [80, 36, 1, 2], [160, 36, 0, 1]
  ])
  const narrow = layoutCalendarTimeEntries(entries, 130)
  assert.deepEqual(narrow.overflows.flatMap(o => o.entries.map(e => e.id)), ['short', 'point'])
})

test('dense randomized days preserve every task exactly once without lane collisions', () => {
  for (let seed = 1; seed <= 50; seed++) {
    let state = seed
    const random = (max: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      return Math.floor(state * max / 4294967296)
    }
    const entries = Array.from({ length: 500 }, (_, i) => {
      const start = random(1440)
      return { id: String(i), dueAt: at(start), endAt: random(2) ? at(Math.min(1440, start + 1 + random(180))) : undefined }
    })
    for (const width of [100, 216, 750]) {
      const { layouts, overflows } = layoutCalendarTimeEntries(entries, width)
      const all = [...layouts.map(l => l.entry), ...overflows.flatMap(o => o.entries)]
      assert.deepEqual(all.map(e => e.id).sort(), entries.map(e => e.id).sort())
      const ends: number[] = []
      for (const l of layouts) {
        assert.ok(l.top >= (ends[l.lane] ?? 0) && l.lane < l.lanes && l.lanes <= Math.max(1, Math.floor(width / 108)))
        ends[l.lane] = l.top + l.height
      }
    }
  }
})
