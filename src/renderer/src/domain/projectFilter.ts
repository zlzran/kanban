export interface ProjectFilterScope {
  selectedIds: Set<string>
  queryIds: Set<string>
}

// An empty checkbox selection follows the current scope. SQLite treats an empty
// query as unrestricted, so a fully hidden focus needs a non-matching scope.
export function resolveProjectFilter(stored: string[], candidates: Set<string>, focused: boolean): ProjectFilterScope {
  const selectedIds = new Set(stored.filter(id => candidates.has(id)))
  const queryIds = selectedIds.size || !focused ? selectedIds
    : candidates.size ? candidates : new Set(['__no_visible_projects__'])
  return { selectedIds, queryIds }
}

// An explicit calendar filter with no overlap must never widen to all projects.
export function resolveCalendarProjectFilter(stored: string[], candidates: Set<string>, focused: boolean): ProjectFilterScope {
  const scope = resolveProjectFilter(stored, candidates, focused)
  return stored.length && !scope.selectedIds.size
    ? { ...scope, queryIds: new Set(['__no_visible_projects__']) }
    : scope
}
