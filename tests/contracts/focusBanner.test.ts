import assert from 'node:assert/strict'
import test from 'node:test'
import { focusBannerTargetTitle, formatFocusBannerHeading } from '../../src/shared/utils/focusBanner'

import { formatFocusTime } from '../../src/shared/utils/formatters'

test('focus totals show elapsed time across minute and hour boundaries', () => {
  assert.deepEqual([0, 0.2, 25, 59.9, 215].map(formatFocusTime), ['0m', '<1m', '25m', '1h', '3h 35m'])
})

test('focus banner heading identifies the active scope in Chinese', () => {
  assert.equal(formatFocusBannerHeading('global', true, 'zh-CN'), '快速推进中')
  assert.equal(formatFocusBannerHeading('project', true, 'zh-CN'), '项目推进中')
  assert.equal(formatFocusBannerHeading('board', true, 'zh-CN'), '看板推进中')
  assert.equal(formatFocusBannerHeading('card', true, 'zh-CN'), '卡片推进中')
  assert.equal(formatFocusBannerHeading('card', false, 'zh-CN'), '卡片推进已暂停')
})

test('focus banner heading remains localized in English', () => {
  assert.equal(formatFocusBannerHeading('global', true, 'en'), 'Quick focus in progress')
  assert.equal(formatFocusBannerHeading('project', false, 'en'), 'Project focus paused')
})

test('quick focus omits the target line while scoped focus shows only its name', () => {
  assert.equal(focusBannerTargetTitle('global', null), null)
  assert.equal(focusBannerTargetTitle('project', '项目名'), '项目名')
  assert.equal(focusBannerTargetTitle('board', '看板名'), '看板名')
  assert.equal(focusBannerTargetTitle('card', '卡片名'), '卡片名')
})
