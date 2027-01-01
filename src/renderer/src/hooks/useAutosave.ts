import { useCallback, useEffect, useRef } from 'react'
import type { BoardState } from '../../../shared/types'
import { captureWorkspaceGuard, workspaceRepository } from '../platform/electronWorkspaceRepository'

function reportWriteFailure(error: unknown): void {
  console.error('增量保存失败', error)
}

function changedFields(previous: object, next: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(next).filter(([key, value]) =>
    (previous as Record<string, unknown>)[key] !== value))
}

/**
 * Compatibility observer for lightweight app settings only. Domain entities
 * are persisted beside their originating operation. Inferring entity writes
 * from renderer object identity can replay stale paged/cache copies over a
 * newer SQLite row, so projects, kanbans, cards, tags and focus records must
 * never be written from this observer.
 */
export function useAutosave(
  state: BoardState | null,
  storageSwitching: boolean,
  flushRef?: React.MutableRefObject<(() => void) | null>
): void {
  const previousStateRef = useRef<BoardState | null>(null)
  const previousWorkspace = useRef<(() => boolean) | null>(null)

  const flushPending = useCallback((): void => {
    void workspaceRepository.flushPendingWrites().catch(reportWriteFailure)
  }, [])

  useEffect(() => {
    if (!flushRef) return
    flushRef.current = flushPending
    return () => { flushRef.current = null }
  }, [flushPending, flushRef])

  useEffect(() => {
    const previous = previousStateRef.current
    previousStateRef.current = state
    const sameWorkspace = previousWorkspace.current?.()
    previousWorkspace.current = captureWorkspaceGuard()
    if (!sameWorkspace || storageSwitching || !state || !previous) return
    if (previous.deferredHydrationVersion !== state.deferredHydrationVersion) return
    if (previous.incrementalPersistenceVersion !== state.incrementalPersistenceVersion) return

    const writes: Promise<boolean>[] = []
    if (previous.displaySettings !== state.displaySettings) writes.push(workspaceRepository.patchDisplaySettings(changedFields(previous.displaySettings, state.displaySettings)))
    if (previous.inboxSettings !== state.inboxSettings) writes.push(workspaceRepository.patchInboxSettings(changedFields(previous.inboxSettings, state.inboxSettings)))
    if (previous.importantSettings !== state.importantSettings) writes.push(workspaceRepository.patchImportantSettings(changedFields(previous.importantSettings, state.importantSettings)))
    if (previous.boardDisplaySettings !== state.boardDisplaySettings) writes.push(workspaceRepository.patchAppSetting('board_display_settings', changedFields(previous.boardDisplaySettings, state.boardDisplaySettings)))
    if (previous.themeSettings !== state.themeSettings) writes.push(workspaceRepository.patchAppSetting('theme_settings', changedFields(previous.themeSettings, state.themeSettings)))
    if (previous.shortcuts !== state.shortcuts) writes.push(workspaceRepository.patchAppSetting('shortcuts', changedFields(previous.shortcuts, state.shortcuts)))
    if (previous.focusSettings !== state.focusSettings) writes.push(workspaceRepository.patchAppSetting('focus_settings', changedFields(previous.focusSettings, state.focusSettings)))
    if (previous.scheduleSettings !== state.scheduleSettings) writes.push(workspaceRepository.patchAppSetting('schedule_settings', changedFields(previous.scheduleSettings, state.scheduleSettings)))
    if (previous.tagViewSettings !== state.tagViewSettings) {
      const changedProjectSettings = Object.fromEntries(Object.entries(state.tagViewSettings)
        .filter(([projectId, settings]) => previous.tagViewSettings[projectId] !== settings))
      if (Object.keys(changedProjectSettings).length) writes.push(workspaceRepository.patchViewSettings(changedProjectSettings))
    }
    if (previous.pageFilterSettings !== state.pageFilterSettings) {
      const changedPageFilters = Object.fromEntries(Object.entries(state.pageFilterSettings).filter(([key, value]) =>
        key !== 'pageFocusTargets' && key !== 'selectedTagId'
        && previous.pageFilterSettings[key as keyof BoardState['pageFilterSettings']] !== value))
      if (Object.keys(changedPageFilters).length) writes.push(workspaceRepository.patchPageFilterSettings(changedPageFilters))
    }
    if (previous.lastProjectId !== state.lastProjectId || previous.lastView !== state.lastView) {
      writes.push(workspaceRepository.saveNavigation(state.lastProjectId, state.lastView))
    }

    if (writes.length) void Promise.all(writes).catch(reportWriteFailure)
  }, [state, storageSwitching])
}
