import { createContext, useCallback, useContext, useSyncExternalStore } from 'react'
import type { createInlineEditStore } from '../domain/inlineEdit'

const InlineEditContext = createContext<ReturnType<typeof createInlineEditStore> | null>(null)
export const InlineEditProvider = InlineEditContext.Provider

// Only the Notes outline handles a whole page of requests. Task rows
// subscribe by identity, including when rendered in a virtual kanban.
export function useInlineEdit(id: string | null) {
  const store = useContext(InlineEditContext)
  if (!store) throw new Error('Missing InlineEditProvider')
  const subscribe = useCallback((listener: () => void) => store.subscribe(id, listener), [store, id])
  const request = useSyncExternalStore(subscribe, () => store.snapshot(id))
  const finish = useCallback(() => store.finish(request), [store, request])
  return { request, finish }
}
