import assert from 'node:assert/strict'
import test from 'node:test'
import { isPrivateProject, privateProjectLabel } from '../../src/shared/utils/projectPrivacy'

test('only projects present in the privacy state receive the privacy marker', () => {
  const privateProjectIds = new Set(['private-project'])
  assert.equal(isPrivateProject('private-project', privateProjectIds), true)
  assert.equal(isPrivateProject('ordinary-project', privateProjectIds), false)
})

test('the privacy marker has a natural localized accessible label', () => {
  assert.equal(privateProjectLabel('zh-CN'), '隐私项目')
  assert.equal(privateProjectLabel('en'), 'Private project')
})
