import assert from 'node:assert/strict'
import test from 'node:test'
import { lunarDate } from '../../src/renderer/src/domain/lunarDate'

test('Chinese calendar uses the local date and marks lunar month boundaries', () => {
  assert.deepEqual(lunarDate(new Date(2026, 1, 17)), { month: '正月', full: '正月初一', compact: '正月' })
  assert.deepEqual(lunarDate(new Date(2025, 6, 25)), { month: '闰六月', full: '闰六月初一', compact: '闰六月' })
  assert.equal(lunarDate(new Date(2026, 1, 26, 23, 59)).compact, '初十')
  assert.equal(lunarDate(new Date(2026, 2, 8)).compact, '二十')
  assert.equal(lunarDate(new Date(2026, 2, 9)).compact, '廿一')
  assert.equal(lunarDate(new Date(2026, 2, 18)).compact, '三十')
})
