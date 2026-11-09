export type WorkspaceSyncControlReason = 'loading' | 'configure' | 'switching' | 'select-active' | null

export function workspaceSyncControlState({ connectionLoaded, connectionConfigured, switching, busy,
  selectedWorkspaceId, activeWorkspaceId }: {
  connectionLoaded: boolean
  connectionConfigured: boolean
  switching: boolean
  busy: boolean
  selectedWorkspaceId: string
  activeWorkspaceId: string
}): { disabled: boolean; reason: WorkspaceSyncControlReason } {
  if (!connectionLoaded) return { disabled: true, reason: 'loading' }
  if (!connectionConfigured) return { disabled: true, reason: 'configure' }
  if (switching || busy) return { disabled: true, reason: 'switching' }
  if (selectedWorkspaceId !== activeWorkspaceId) return { disabled: true, reason: 'select-active' }
  return { disabled: false, reason: null }
}
