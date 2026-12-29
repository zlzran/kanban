import test from 'node:test'
import assert from 'node:assert/strict'
import { notificationPreferences } from '../../src/shared/types/reminder'
import { planNotifications, quietEnd, registeredTime } from '../../src/main/system/reminderPolicy'

const at = (day: number, hour: number) => new Date(2026, 11, day, hour)
const quiet = notificationPreferences({ quiet: true, start: '24:00', end: '08:00' })

test('quiet hours use local half-open intervals and cross midnight', () => {
  assert.equal(quiet.start, '22:00')
  assert.equal(quietEnd(at(2, 21), quiet), null)
  assert.deepEqual(quietEnd(at(2, 22), quiet), at(3, 8))
  assert.deepEqual(quietEnd(at(3, 7), quiet), at(3, 8))
  assert.equal(quietEnd(at(3, 8), quiet), null)
  assert.equal(quietEnd(at(3, 8), { ...quiet, start: quiet.end }), null)
  assert.deepEqual(quietEnd(at(3, 13), { ...quiet, start: '12:00', end: '14:00' }), at(3, 14))
})

test('notification summaries preserve logical receipts and hide private titles', () => {
  const rows = [at(2, 22), at(3, 7)].map((date, i) => ({
    id: String(i), cardId: 'card' + i, title: 'secret', body: 'due', triggerAt: date.toISOString()
  }))
  const planned = planNotifications(rows, quiet, at(2, 23), 'generic', String)
  assert.equal(planned.length, 1)
  assert.equal(planned[0].triggerAt, at(3, 8).toISOString())
  assert.equal(planned[0].cardId, '')
  assert.deepEqual(planned[0].members, rows.map(({ id, triggerAt }) => ({ id, triggerAt })))
  assert.ok(!JSON.stringify(planned).includes('secret'))
  rows[1].triggerAt = rows[0].triggerAt
  const plan = (prefs: unknown) => planNotifications(rows, notificationPreferences(prefs), at(2, 20), 'generic', String)
  assert.equal(plan({}).length, 2)
  assert.equal(plan({ group: true }).length, 1)
  assert.ok(!JSON.stringify(plan({ hideTitle: true })).includes('secret'))
})

test('restart restores the quiet end but a snoozed occurrence cannot inherit registration', () => {
  const triggerAt = at(2, 23).toISOString()
  const fireAt = at(3, 8).toISOString()
  const row = { id: 'a', triggerAt, fireAt }
  assert.equal(registeredTime(row, triggerAt), fireAt)
  assert.equal(registeredTime(row, at(3, 9).toISOString()), null)
  assert.equal(registeredTime(undefined, triggerAt), null)
  assert.equal(registeredTime({ id: 'legacy' }, triggerAt), triggerAt)
})

test('seeded quiet-hour planning preserves every logical member and never schedules a past quiet end', () => {
  const prior = process.env.TZ
  let seed = 104729
  const random = (limit: number) => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return Math.floor(seed / 4294967296 * limit)
  }
  const hm = (m: number) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0')
  try {
    for (const zone of ['America/New_York', 'Australia/Lord_Howe', 'Asia/Shanghai', 'Europe/Berlin']) {
      process.env.TZ = zone
      for (let i = 0; i < 1000; i++) {
        const fold = zone === 'America/New_York' && i === 0
        const now = fold ? new Date('2026-11-01T06:10:00Z') : new Date(Date.UTC(2026, 0, 1) + random(525600) * 60000)
        const start = fold ? 1320 : random(1440), end = fold ? 90 : random(1440)
        const prefs = { ...quiet, start: hm(start), end: hm(end), group: random(2) === 1, hideTitle: true }
        const minute = now.getHours() * 60 + now.getMinutes()
        const inside = (minute - start + 1440) % 1440 < (end - start + 1440) % 1440
        const until = quietEnd(now, prefs)
        assert.equal(Boolean(until), inside)
        if (until) assert.ok(until > now)
        const items = Array.from({ length: 1 + random(64) }, (_, j) => ({
          id: String(j), cardId: String(j), title: 'private', body: '', triggerAt: new Date(+now + random(10) * 60000).toISOString()
        }))
        const result = planNotifications(items, prefs, now, 'generic', String)
        assert.deepEqual(result.flatMap(r => r.members.map(m => m.id)).sort(), items.map(r => r.id).sort())
        assert.ok(result.every(r => r.title !== 'private' && Date.parse(r.triggerAt) >= +now))
      }
    }
  } finally {
    if (prior == null) delete process.env.TZ
    else process.env.TZ = prior
  }
})
