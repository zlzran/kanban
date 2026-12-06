export function resolveProjectContentId(
  activeProjectId: string | null,
  pendingProjectIds: readonly string[],
  lastReadyProjectId: string | null
): { contentProjectId: string | null; readyProjectId: string | null; pending: boolean } {
  const pending = Boolean(activeProjectId && pendingProjectIds.includes(activeProjectId))
  return pending
    ? { contentProjectId: lastReadyProjectId, readyProjectId: lastReadyProjectId, pending }
    : { contentProjectId: activeProjectId, readyProjectId: activeProjectId, pending }
}
