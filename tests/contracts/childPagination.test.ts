import assert from 'node:assert/strict'
import test from 'node:test'
import { isChildPageScrollBoundary, shouldContinueChildPageScan, shouldShowChildPageLoader } from '../../src/shared/utils/childPagination'

test('an exhausted filtered child query hides the loader despite a larger persisted child count', () => {
  assert.equal(shouldShowChildPageLoader(5, 0, false), false)
})

test('a real next child page keeps the automatic loader mounted', () => {
  assert.equal(shouldShowChildPageLoader(50, 40, true), true)
})

test('an unqueried child branch remains eligible for its first automatic load', () => {
  assert.equal(shouldShowChildPageLoader(5, 0, undefined), true)
})

test('an unfiltered persisted count does not invent another filtered child page', () => {
  assert.equal(shouldShowChildPageLoader(433, 1, undefined), false)
})

test('a confirmed cursor still exposes another filtered child page', () => {
  assert.equal(shouldShowChildPageLoader(433, 1, true), true)
})

test('subsequent child pages load only when their own scroll area nears the bottom', () => {
  assert.equal(isChildPageScrollBoundary(2_000, 0, 400), false)
  assert.equal(isChildPageScrollBoundary(2_000, 1_500, 400), false)
  assert.equal(isChildPageScrollBoundary(2_000, 1_521, 400), true)
})

test('hidden execution candidates are scanned until the filtered child target is filled or exhausted', () => {
  assert.equal(shouldContinueChildPageScan(true, 1, 5), true)
  assert.equal(shouldContinueChildPageScan(true, 5, 5), false)
  assert.equal(shouldContinueChildPageScan(false, 1, 5), false)
})

test('automatic child paging distinguishes a missing parent from an expanded empty page', () => {
  assert.equal(shouldContinueChildPageScan(true, undefined, 6), false)
  assert.equal(shouldContinueChildPageScan(true, 0, 6), true)
})
