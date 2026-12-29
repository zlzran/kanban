interface WorkspaceSyncBinding {
  suspendSyncTransport(): void
  refreshSyncTransport(): Promise<void>
  kernelWriter: { withWorkspaceBarrier<T>(operation: () => Promise<T>): Promise<T> }
}

// Every barrier invalidates the kernel epoch, including same-path operations
// and cancelled dialogs. Rebind only after the kernel accepts commands again.
export async function withWorkspaceSyncBarrier<T>(
  binding: WorkspaceSyncBinding, operation: () => Promise<T>
): Promise<T> {
  binding.suspendSyncTransport()
  try {
    return await binding.kernelWriter.withWorkspaceBarrier(operation)
  } finally {
    try { await binding.refreshSyncTransport() }
    catch (error) { console.error('Could not rebind workspace sync', error) }
  }
}
