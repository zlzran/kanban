import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveBoardHeightLimit } from '../../src/renderer/src/features/boards/boardLayout'

test('virtual status and tag kanbans fit the viewport so pagination remains reachable', () => {
  assert.equal(resolveBoardHeightLimit({
    availableHeight: 720,
    heightMode: 'extra-large',
    persistedHeight: 1800,
    virtual: true
  }), 720)
})

test('ordinary kanbans retain display height modes and persisted resizing', () => {
  assert.equal(resolveBoardHeightLimit({
    availableHeight: 720,
    heightMode: 'medium',
    virtual: false
  }), 360)
  assert.equal(resolveBoardHeightLimit({
    availableHeight: 720,
    heightMode: 'small',
    persistedHeight: 415,
    virtual: false
  }), 415)
})
