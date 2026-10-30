import type { BoardCardPageQuery, BoardFilter, ChildMode } from '../types'

/**
 * A card-page cursor is valid only for the exact status placement that
 * produced it. Sequential kanbans change the persisted waiting predicate, so
 * their execution mode is deliberately part of this stable key.
 */
export function boardCardPageQueryKey(query: BoardCardPageQuery | undefined, executionMode?: ChildMode): string {
  return JSON.stringify(query ? { statuses: query.statuses, cardTypes: query.cardTypes, executionMode } : null)
}

/** Reset a visible pagination sentinel when either status visibility or the
 * waiting/in-progress placement rule changes. */
export function boardPageLoadResetKey(filter: BoardFilter, executionMode: ChildMode): string {
  return `${executionMode}:${['waiting', 'staged', 'in_progress', 'done', 'abandoned']
    .map((status) => filter[status as keyof BoardFilter] ? '1' : '0').join('')}`
}
