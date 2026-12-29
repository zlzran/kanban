import assert from 'node:assert/strict'
import test from 'node:test'
import { focusDisplayMs, focusElapsedMs, qualifiesForFocusCredit, startFocusClock, toggleFocusClock } from '../../src/shared/utils/focusClock'

test('countdown eligibility uses active milliseconds including exactly one minute', () => {
  const start = startFocusClock('a', 'card', 1800000, 0, false)
  const paused = toggleFocusClock(start, 59999)
  assert.equal(qualifiesForFocusCredit(focusElapsedMs(paused, 999999)), false)
  const resumed = toggleFocusClock(paused, 1000000)
  assert.equal(qualifiesForFocusCredit(focusElapsedMs(resumed, 1000001)), true)
  assert.equal(focusDisplayMs(resumed, 1000001), 1740000)
})

test('stopwatch excludes pauses, survives serialization and uses the same minimum', () => {
  const start = startFocusClock('a', 'global', 1800000, 1000, true)
  assert.equal(focusDisplayMs(start, 1999), 0)
  const paused = toggleFocusClock(start, 2456)
  assert.equal(focusElapsedMs(paused, 60000), 1456)
  assert.equal(qualifiesForFocusCredit(1456), false)
  assert.equal(qualifiesForFocusCredit(60000), true)
  const resumed = toggleFocusClock(JSON.parse(JSON.stringify(paused)), 70000)
  assert.equal(focusElapsedMs(resumed, 3670000), 3601456)
})
