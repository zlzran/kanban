import assert from 'node:assert/strict'
import test from 'node:test'
import { focusBannerTargetTitle, formatFocusBannerHeading } from '../../src/shared/utils/focusBanner'

test('focus banner heading identifies the active scope in Chinese', () => {
  assert.equal(formatFocusBannerHeading('global', true, 'zh-CN'), '正在进行全局推进')
  assert.equal(formatFocusBannerHeading('project', true, 'zh-CN'), '正在进行项目推进')
  assert.equal(formatFocusBannerHeading('board', true, 'zh-CN'), '正在进行看板推进')
  assert.equal(formatFocusBannerHeading('card', true, 'zh-CN'), '正在进行卡片推进')
  assert.equal(formatFocusBannerHeading('card', false, 'zh-CN'), '卡片推进已暂停')
})

test('focus banner heading remains localized in English', () => {
  assert.equal(formatFocusBannerHeading('global', true, 'en'), 'Global focus in progress')
  assert.equal(formatFocusBannerHeading('project', false, 'en'), 'Project focus paused')
})

test('global focus omits the target line while scoped focus shows only its name', () => {
  assert.equal(focusBannerTargetTitle('global', null), null)
  assert.equal(focusBannerTargetTitle('project', '项目名'), '项目名')
  assert.equal(focusBannerTargetTitle('board', '看板名'), '看板名')
  assert.equal(focusBannerTargetTitle('card', '卡片名'), '卡片名')
})
