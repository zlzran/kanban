export function shouldShowChildPageLoader(
  knownDirectChildCount: number,
  loadedDirectChildCount: number,
  hasMore: boolean | undefined
): boolean {
  return hasMore !== false && loadedDirectChildCount < knownDirectChildCount
}
