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
