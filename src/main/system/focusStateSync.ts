export type PersistFocusState = (value: unknown) => void | Promise<void>

/**
 * Keep display state responsive while preserving the order of asynchronous
 * focus-state writes. A previous save must never repaint an older timer after
 * a later stop request has already cleared the Dock and status-bar surfaces.
 */
export function createFocusStateSync(
  syncDisplay: (value: unknown) => void,
  persist: PersistFocusState
): (value: unknown) => Promise<void> {
  let pendingSave = Promise.resolve()

  return (value: unknown) => {
    syncDisplay(value)
    const currentSave = pendingSave
      .catch(() => undefined)
      .then(() => persist(value))
    pendingSave = currentSave
    return currentSave
  }
}
