import assert from 'node:assert/strict'
import test from 'node:test'
import { shouldShowChildPageLoader } from '../../src/shared/utils/childPagination'

test('an exhausted filtered child query hides the loader despite a larger persisted child count', () => {
  assert.equal(shouldShowChildPageLoader(5, 0, false), false)
})

test('a real next child page keeps the automatic loader mounted', () => {
  assert.equal(shouldShowChildPageLoader(50, 40, true), true)
})

test('an unqueried child branch remains eligible for its first automatic load', () => {
  assert.equal(shouldShowChildPageLoader(5, 0, undefined), true)
})
