import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveProjectContentId } from '../../src/renderer/src/domain/projectNavigation'

test('project content stays on the last ready project until target shells settle', () => {
  assert.deepEqual(resolveProjectContentId('target', ['target'], 'resident'), {
    contentProjectId: 'resident', readyProjectId: 'resident', pending: true
  })
  assert.deepEqual(resolveProjectContentId('target', [], 'resident'), {
    contentProjectId: 'target', readyProjectId: 'target', pending: false
  })
})

test('failed or delayed discovery preserves resident content and resident switching is immediate', () => {
  const delayed = resolveProjectContentId('unvisited', ['unvisited'], 'resident')
  const failed = resolveProjectContentId('unvisited', ['unvisited'], delayed.readyProjectId)
  assert.equal(failed.contentProjectId, 'resident')
  assert.equal(failed.pending, true)
  assert.deepEqual(resolveProjectContentId('resident', ['unvisited'], failed.readyProjectId), {
    contentProjectId: 'resident', readyProjectId: 'resident', pending: false
  })
})

test('an initially selected undiscovered project uses a stable loading surface without borrowing another project', () => {
  assert.deepEqual(resolveProjectContentId('initial', ['initial'], null), {
    contentProjectId: null, readyProjectId: null, pending: true
  })
})
