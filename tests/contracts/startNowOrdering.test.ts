import assert from 'node:assert/strict'
import test from 'node:test'
import { canAutoReorderForStart } from '../../src/shared/utils/cardModel'
import { cardFixture } from './cardFixture'

test('Start now never submits generated recurrence instances as hierarchy reorders', () => {
  assert.equal(canAutoReorderForStart(cardFixture()), true)
  assert.equal(canAutoReorderForStart(cardFixture({ repeatInstance: true, generatedByRuleId: 'rule' })), false)
  assert.equal(canAutoReorderForStart(cardFixture({ repeatInstance: false, generatedByRuleId: 'rule' })), false)
})
