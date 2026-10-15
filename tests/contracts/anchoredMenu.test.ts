import assert from 'node:assert/strict'
import test from 'node:test'
import { positionMenuBelow } from '../../src/shared/utils/anchoredMenu'

test('bottom-aligned menus open immediately below their trigger', () => {
  assert.deepEqual(positionMenuBelow({ left: 120, bottom: 64, width: 136 }, 800, 160), {
    left: 120, top: 64, width: 160
  })
})

test('bottom-aligned menus remain within the horizontal viewport margin', () => {
  assert.deepEqual(positionMenuBelow({ left: 750, bottom: 64, width: 136 }, 800, 160), {
    left: 632, top: 64, width: 160
  })
})
