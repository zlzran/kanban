/** Every top-level page whose navigation can be restored after refresh/restart. */
export const APP_VIEW_IDS = ['boards', 'inbox', 'now', 'flagged', 'overdue', 'habits', 'tags', 'statistics', 'settings'] as const

export type PersistedAppView = (typeof APP_VIEW_IDS)[number]

export function isPersistedAppView(value: unknown): value is PersistedAppView {
  return typeof value === 'string' && (APP_VIEW_IDS as readonly string[]).includes(value)
}
