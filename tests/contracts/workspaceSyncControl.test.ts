import assert from 'node:assert/strict'
import test from 'node:test'
import { workspaceSyncControlState } from '../../src/renderer/src/features/settings/workspaceSyncControl'

const available = {
  connectionLoaded: true,
  connectionConfigured: true,
  switching: false,
  busy: false,
  selectedWorkspaceId: 'workspace-a',
  activeWorkspaceId: 'workspace-a'
}

test('workspace cloud-sync control stays actionable for the active workspace when S3 is configured', () => {
  assert.deepEqual(workspaceSyncControlState(available), { disabled: false, reason: null })
})

test('workspace cloud-sync control remains visible but explains unavailable states', () => {
  assert.deepEqual(workspaceSyncControlState({ ...available, connectionLoaded: false }), { disabled: true, reason: 'loading' })
  assert.deepEqual(workspaceSyncControlState({ ...available, connectionConfigured: false }), { disabled: true, reason: 'configure' })
  assert.deepEqual(workspaceSyncControlState({ ...available, switching: true }), { disabled: true, reason: 'switching' })
  assert.deepEqual(workspaceSyncControlState({ ...available, busy: true }), { disabled: true, reason: 'switching' })
  assert.deepEqual(workspaceSyncControlState({ ...available, selectedWorkspaceId: 'workspace-b' }), { disabled: true, reason: 'select-active' })
})
