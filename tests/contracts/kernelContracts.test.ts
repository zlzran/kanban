import assert from 'node:assert/strict'
import test from 'node:test'
import {
  KERNEL_PROTOCOL_VERSION,
  type KernelChangeEvent,
  type KernelResult
} from '../../src/application/kernel/contracts'

test('kernel protocol starts at stable version one', () => {
  assert.equal(KERNEL_PROTOCOL_VERSION, 1)
})

test('kernel failures expose safe codes instead of implementation errors', () => {
  const result: KernelResult<never> = {
    ok: false,
    error: {
      code: 'workspace_unavailable',
      messageKey: 'kernel.error.workspaceUnavailable',
      parameters: { workspaceName: 'Personal' },
      retryable: true
    }
  }
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.equal(result.error.code, 'workspace_unavailable')
    assert.equal('stack' in result.error, false)
  }
})

test('change events identify the minimum affected project and kanban scope', () => {
  const event: KernelChangeEvent = {
    sequence: 7,
    eventId: 'event-7',
    commandId: 'command-1',
    entityType: 'card',
    entityId: 'card-1',
    operation: 'updated',
    projectId: 'project-1',
    kanbanId: 'kanban-1',
    changedFields: ['title'],
    occurredAt: '2026-01-01T00:00:00.000Z'
  }
  assert.deepEqual([event.projectId, event.kanbanId, event.entityId], ['project-1', 'kanban-1', 'card-1'])
})
