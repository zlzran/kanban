import assert from 'node:assert/strict'
import test from 'node:test'
import { formatFocusBannerTarget } from '../../src/shared/utils/focusBanner'

test('focus banner uses one target line for every scope in Chinese', () => {
  assert.equal(formatFocusBannerTarget('global', null, 'zh-CN'), '推进目标：全局')
  assert.equal(formatFocusBannerTarget('project', '项目名', 'zh-CN'), '推进目标：项目_项目名')
  assert.equal(formatFocusBannerTarget('board', '看板名', 'zh-CN'), '推进目标：看板_看板名')
  assert.equal(formatFocusBannerTarget('card', '卡片名', 'zh-CN'), '推进目标：卡片_卡片名')
})

test('focus banner target line remains localized in English', () => {
  assert.equal(formatFocusBannerTarget('global', null, 'en'), 'Focus target: Global')
  assert.equal(formatFocusBannerTarget('project', 'Roadmap', 'en'), 'Focus target: Project_Roadmap')
  assert.equal(formatFocusBannerTarget('board', 'Now', 'en'), 'Focus target: Kanban_Now')
  assert.equal(formatFocusBannerTarget('card', 'Ship', 'en'), 'Focus target: Card_Ship')
})
