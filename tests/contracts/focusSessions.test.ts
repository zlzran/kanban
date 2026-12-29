import assert from 'node:assert/strict'
import test from 'node:test'
import { focusElapsedMs, toggleFocusClock } from '../../src/shared/utils/focusClock'
import { filterFocus, finishFocus, startUntimed, switchFocus } from '../../src/shared/utils/focusSessions'

test('untimed markers leave a timer running and have no elapsed time', () => {
  const timer = switchFocus(null, 'global', 'quick', 60000, 100)
  const queue = startUntimed(timer, 'task', 200)!
  assert.equal(queue.running, true)
  assert.equal(queue.endsAt, timer.endsAt)
  const item = queue.pausedSessions![0]
  assert.equal(toggleFocusClock(item, 500), item)
  assert.equal(focusElapsedMs(item, 90000), 0)
  assert.equal(startUntimed(queue, 'task', 300), queue)
  assert.equal(finishFocus(queue, item)?.endsAt, timer.endsAt)
})

test('switching clocks preserves independent running intervals, duration and timer mode', () => {
  const a = switchFocus(null, 'card', 'a', 60000, 1000)
  const b = switchFocus(a, 'global', 'b', 90000, 4000, true)
  assert.equal(b.pausedSessions?.[0].remainingMs, 57000)
  const c = switchFocus(toggleFocusClock(b, 8000), 'card', 'c', 120000, 15000)
  const resumed = switchFocus(c, 'card', 'a', 99999, 19000, true)
  assert.equal(resumed.endsAt, 76000)
  assert.equal(resumed.durationMs, 60000)
  assert.equal(resumed.elapsedMs, undefined)
  assert.equal(switchFocus(resumed, 'card', 'a', 1, 21000), resumed)
  const stopwatch = switchFocus(resumed, 'global', 'b', 1, 23000)
  assert.equal(focusElapsedMs(stopwatch, 24000), 5000)
  assert.deepEqual(stopwatch.pausedSessions?.map(x => [x.cardId, x.running, x.remainingMs]),
    [['a', false, 53000], ['c', false, 116000]])
  const next = finishFocus(stopwatch, stopwatch)!
  assert.equal(next.running, false)
  assert.equal(next.cardId, 'a')
  assert.equal(finishFocus(next, stopwatch), next)
  assert.equal(filterFocus(next, item => item.cardId === 'a')?.cardId, 'c')
  assert.equal(filterFocus(next, () => true), null)
})

test('expired countdown stays owned by the completion handler', () => {
  const a = switchFocus(null, 'card', 'a', 1000, 0)
  assert.equal(switchFocus(a, 'card', 'b', 5000, 1000), a)
})

test('sixty unfinished sessions allow switches and removals but no 61st task or free timer', () => {
  let queue = switchFocus(null, 'card', '0', 60000, 0)
  for (let i = 1; i < 60; i++) queue = switchFocus(queue, 'card', String(i), 60000, i * 100, i % 2 === 1)
  assert.equal(queue.pausedSessions?.length, 59)
  assert.equal(switchFocus(queue, 'global', 'free', 60000, 700), queue)
  const paused = toggleFocusClock(queue, 800)
  assert.equal(switchFocus(paused, 'card', '60', 60000, 900), paused)
  const resumed = switchFocus(paused, 'card', '0', 60000, 1000)
  assert.equal(resumed.remainingMs, 59900)
  const reduced = finishFocus(resumed, resumed.pausedSessions![2])
  assert.equal(reduced?.running, true)
  assert.equal(switchFocus(reduced, 'global', 'free', 60000, 1100).cardId, 'free')
})
