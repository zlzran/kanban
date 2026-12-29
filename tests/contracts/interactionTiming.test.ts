import { strict as assert } from 'node:assert'
import test from 'node:test'
import { TimingBuffer } from '../../src/shared/interactionTiming'

test('interaction samples are bounded, ignore invalid values and retain slow operations', () => {
  const buffer = new TimingBuffer()
  for (let i = 0; i < 32; i++) buffer.record('ipc', 'test', 1, 2)
  assert.equal(buffer.snapshot().length, 1)
  buffer.record('queue', 'idle', 2, 1)
  buffer.record('queue', 'idle', NaN, 2)
  assert.equal(buffer.snapshot().length, 1)
  for (let i = 0; i < 200; i++) buffer.record('queue', 'foreground', i, i + 80)
  const rows = buffer.snapshot()
  assert.equal(rows.length, 128)
  assert.equal(rows[0].ms, 80)
  rows[0].ms = 42
  assert.equal(buffer.snapshot()[0].ms, 80)
})
