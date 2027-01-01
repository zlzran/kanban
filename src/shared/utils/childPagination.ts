export function shouldShowChildPageLoader(
  knownDirectChildCount: number,
  loadedDirectChildCount: number,
  hasMore: boolean | undefined
): boolean {
  if (hasMore !== undefined) return hasMore
  // The persisted direct-child count covers every child status, while the
  // active child-page query may deliberately expose only one status subset.
  // Once a filtered page has produced rows, a count mismatch is therefore not
  // evidence of another page. Wait for the SQLite cursor to say so explicitly.
  return loadedDirectChildCount === 0 && knownDirectChildCount > 0
}

export function isChildPageScrollBoundary(
  scrollHeight: number,
  scrollTop: number,
  clientHeight: number,
  threshold = 80
): boolean {
  return scrollHeight - scrollTop - clientHeight <= threshold
}

export function shouldContinueChildPageScan(
  hasMore: boolean,
  visibleChildCount: number | undefined,
  targetVisibleCount: number
): boolean {
  return hasMore && visibleChildCount !== undefined && visibleChildCount < targetVisibleCount
}
