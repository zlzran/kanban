// One-off boot effects: load initial state from main, restore last project,
// track page-view persistence, keep font-offset CSS variable in sync, wire the
// quick-inbox card listener (adds card to inbox board even when main window
// hasn't rendered yet), and guard activeProjectId against deleted/archived.
import { useEffect, useState } from 'react'
import { DEFAULT_CUSTOM_BOARD_LAYOUT, type Board, type BoardState, type RemoteEntityChange } from '../../../shared/types'
import { INBOX_BOARD_ID, INBOX_BOARD_TITLE, INBOX_FILTER } from '../../../shared/constants'
import { remoteOwners } from '../domain/remoteOwners'
import { mergeCommittedCards } from '../domain/mergeCommittedCards'
import { captureWorkspaceGuard, workspaceRepository } from '../platform/electronWorkspaceRepository'

export interface UseAppBootstrapParams {
  residentOwnersRef: React.MutableRefObject<{ boards: Board[]; owners: ReadonlyMap<string, string> } | null>
  state: BoardState | null
  view: AppView
  setState: React.Dispatch<React.SetStateAction<BoardState | null>>
  setView: React.Dispatch<React.SetStateAction<AppView>>
  setBoardDisplaySelections: React.Dispatch<React.SetStateAction<Record<string, unknown>>>
  setActiveProjectId: React.Dispatch<React.SetStateAction<string | null>>
  activeProjectId: string | null
  // Bumped on every mount attempt so a later load can detect that an older
  // in-flight load is stale. StrictMode/dev double-invocation previously caused
  // the second mount's cancelled flag to drop the first mount's still-pending
  // result, leaving the renderer on the loading screen.
  loadGenerationRef: React.MutableRefObject<number>
}

type AppView = 'boards' | 'inbox' | 'now' | 'flagged' | 'overdue' | 'habits' | 'tags' | 'statistics' | 'settings'

export type StartupIssue = 'version' | 'catalog' | 'data'
export function useAppBootstrap(params: UseAppBootstrapParams): StartupIssue | undefined {
  const [loadFailed, setLoadFailed] = useState<StartupIssue>()
  const { residentOwnersRef, state, view, setState, setView, setBoardDisplaySelections, setActiveProjectId, activeProjectId } = params
  const loaded = Boolean(state)

  // Boot: load from main-process and rehydrate view/project selections.
  useEffect(() => {
    setLoadFailed(undefined)
    let cancelled = false
    const startedAt = performance.now()
    // Track the in-flight load through a ref so a StrictMode/dev re-invocation
    // cannot overwrite a later successful load with an earlier rejection. The
    // previous cancelled-flag pattern dropped both first- and second-attempt
    // results whenever React re-mounted the hook before IPC settled, leaving
    // state stuck at `null` (rendered as the loading screen, which users
    // perceived as a blank page).
    const loadGeneration = (params.loadGenerationRef.current = params.loadGenerationRef.current + 1)
    console.info(`[bootstrap] load started, generation=${loadGeneration}`)
    void workspaceRepository.load().then((stored) => {
      console.info(`[bootstrap] load resolved, generation=${loadGeneration}, cancelled=${cancelled}, hasStored=${Boolean(stored)}, storedBoards=${stored?.boards?.length ?? 'n/a'}`)
      if (cancelled) return
      if (params.loadGenerationRef.current !== loadGeneration) return
      if (!stored) {
        setLoadFailed('data')
        console.error('加载工作空间失败：主进程返回空数据')
        return
      }
      // `boards:load` comes from the current SQLite reader, which already
      // migrates and normalizes persisted rows. Running normalizeStoredState
      // here cloned every card and rebuilt hierarchy indexes a second time.
      const normalized: BoardState = {
        ...stored,
        displaySettings: {
          ...stored.displaySettings,
          customBoardLayoutEnabled: stored.displaySettings.customBoardLayoutEnabled === true,
          customBoardLayout: stored.displaySettings.customBoardLayout || { ...DEFAULT_CUSTOM_BOARD_LAYOUT }
        }
      }
      console.info(`[bootstrap] setting state, generation=${loadGeneration}, projects=${normalized.projects.length}, boards=${normalized.boards.length}`)
      setState(normalized)
      setView(normalized.lastView)
      setBoardDisplaySelections(normalized.boardDisplaySettings as Record<string, unknown>)
      const restoredProjectId =
        normalized.lastProjectId &&
        normalized.projects.some((project) => project.id === normalized.lastProjectId && !project.deletedAt && !project.archivedAt)
          ? normalized.lastProjectId
          : normalized.lastProjectId
            ? normalized.projects.find((project) => !project.deletedAt && !project.archivedAt)?.id || null
            : null
      setActiveProjectId(restoredProjectId)
      if (import.meta.env.DEV) window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
        console.info(`[startup] first workspace paint ready in ${(performance.now() - startedAt).toFixed(1)}ms`)
      }))
    }).catch((error) => {
      console.error(`[bootstrap] load rejected, generation=${loadGeneration}, cancelled=${cancelled}`, error)
      if (cancelled) return
      if (params.loadGenerationRef.current !== loadGeneration) return
      setLoadFailed(String(error).includes('startup_incompatible') ? 'version'
        : String(error).includes('startup_catalog') ? 'catalog' : 'data')
      console.error('加载工作空间失败', error)
    })
    return () => {
      console.info(`[bootstrap] load cleanup, generation=${loadGeneration}`)
      cancelled = true
    }
  }, [setActiveProjectId, setBoardDisplaySelections, setState, setView])

  // Page/project selection is navigation. Persist it through the lightweight
  // path without replacing BoardState and invalidating workspace-wide caches.
  useEffect(() => {
    if (!loaded) return
    void workspaceRepository.saveNavigation(activeProjectId, view, state?.closedProjectIds, state?.pinnedProjectIds).catch((error) => console.error('保存上次页面失败', error))
  }, [activeProjectId, loaded, view, state?.closedProjectIds, state?.pinnedProjectIds])

  // Font offset CSS variable driven by the display settings font size.
  useEffect(() => {
    const fontSize = state?.displaySettings.fontSize || 'medium'
    document.documentElement.dataset.fontSize = fontSize
  }, [state?.displaySettings.fontSize])

  // Quick-inbox window produced a card from outside the main window's state tree.
  useEffect(
    () =>
      window.api.onQuickInboxAdded((card) => {
        setState((current) => {
          if (!current) return current
          const inbox = current.boards.find((board) => board.id === INBOX_BOARD_ID)
          if (inbox) {
            return {
              ...current,
              boards: current.boards.map((board) =>
                board.id === INBOX_BOARD_ID
                  ? { ...board, cards: [card, ...board.cards.filter((item) => item.id !== card.id)] }
                  : board
              )
            }
          }
          const board: Board = {
            id: INBOX_BOARD_ID,
            projectId: '',
            status: 'active',
            statusChangedAt: null,
            title: INBOX_BOARD_TITLE,
            titleAutoGenerated: true,
            color: '#aeb1b9',
            sort: -1,
            height: null,
            executionMode: 'parallel',
            focusMinutes: 0,
            pomodoroCount: 0,
            filter: { ...INBOX_FILTER },
            cards: [card]
          }
          return { ...current, boards: [...current.boards, board] }
        })
      }),
    [setState]
  )

  // Remote changes arrive as compact entity references. Refresh only affected
  // resident entities; database-backed global pages receive the same event and
  // can restart their own bounded query without reloading the workspace.
  useEffect(() => window.api.onEntitiesChanged((changes, localMutation = false) => {
    if (!changes.length) return
    window.dispatchEvent(Object.assign(new CustomEvent<RemoteEntityChange[]>('yishankanban:entities-changed', { detail: changes }), { localMutation }))
    if (changes.some((change) => change.entityType === 'card_relation')) {
      window.dispatchEvent(new Event('yishankanban:reference-relations-changed'))
    }
    // Local IPC callers apply the returned authoritative entities themselves.
    // Reloading them here races that result, labels the write as hydration, and
    // prevents the operation-history layer from ever observing the mutation.
    if (localMutation) return
    const isCurrentWorkspace = captureWorkspaceGuard()
    if (changes.some(change => change.entityType === 'app_state' && ['focus', 'kernel-event-gap'].includes(change.entityId))) {
      const generation = params.loadGenerationRef.current
      void workspaceRepository.loadActiveFocus().then(focus => {
        setState(current => !current || !isCurrentWorkspace() || generation !== params.loadGenerationRef.current
          || JSON.stringify(current.focus) === JSON.stringify(focus) ? current : { ...current, focus })
      }).catch(error => console.error('刷新推进失败', error))
    }
    if (changes.some(change => change.entityType === 'tag' ||
      (change.entityType === 'app_state' && change.entityId === 'tag_preferences'))) {
      const generation = params.loadGenerationRef.current
      void workspaceRepository.load().then(snapshot => {
        if (!snapshot) return
        setState(current => !current || !isCurrentWorkspace() || generation !== params.loadGenerationRef.current ? current : {
          ...current, tags: snapshot.tags, tagPreferences: snapshot.tagPreferences,
          deferredHydrationVersion: (current.deferredHydrationVersion || 0) + 1
        })
      }).catch(error => console.error('刷新标签失败', error))
    }
    if (changes.some(change => change.entityType === 'app_state' && change.entityId === 'kernel-event-gap')) {
      const generation = params.loadGenerationRef.current
      void workspaceRepository.load().then(snapshot => {
        if (!snapshot) return
        setState(current => !current || !isCurrentWorkspace() || generation !== params.loadGenerationRef.current ? current : {
          ...current, projects: snapshot.projects, boards: snapshot.boards, tags: snapshot.tags, tagPreferences: snapshot.tagPreferences,
          deferredProjectIds: snapshot.deferredProjectIds, backgroundProjectIds: snapshot.backgroundProjectIds,
          deferredBoardIds: snapshot.deferredBoardIds, boardPageCursors: snapshot.boardPageCursors,
          pagedBoardIds: snapshot.pagedBoardIds, boardCardCounts: snapshot.boardCardCounts,
          focusRecords: snapshot.focusRecords,
          deferredHydrationVersion: (current.deferredHydrationVersion || 0) + 1
        })
      }).catch(error => console.error('刷新工作区失败', error))
    }
    const deletedCardIds = new Set(changes.filter((change) => change.entityType === 'card' && change.operation === 'delete')
      .map((change) => change.entityId))
    const ownersFor = (boards: Board[], ids: string[]) => {
      const index = residentOwnersRef.current
      if (index?.boards === boards && ids.every(id => index.owners.has(id))) return index.owners
      return remoteOwners(ids)(boards)
    }
    if (deletedCardIds.size) setState(current => {
      if (!current || !isCurrentWorkspace()) return current
      const ids = [...deletedCardIds]
      const sources = ownersFor(current.boards, ids)
      const boards = mergeCommittedCards(current.boards, [], ids, id => sources.get(id), true)
      return boards === current.boards ? current : {
        ...current, boards, deferredHydrationVersion: (current.deferredHydrationVersion || 0) + 1
      }
    })

    const refreshCards = [...new Set(changes.filter((change) => change.entityType === 'card' && change.operation !== 'delete')
      .map((change) => change.entityId))]
    if (refreshCards.length) void (async () => {
      for (let offset = 0; offset < refreshCards.length && isCurrentWorkspace(); offset += 500) {
        const loaded = await workspaceRepository.loadCardEntities(refreshCards.slice(offset, offset + 500))
        if (!isCurrentWorkspace()) return
        if (!loaded.length) continue
        window.dispatchEvent(new CustomEvent<BoardCard[]>('yishankanban:card-entities-refreshed', { detail: loaded }))
        setState(current => {
          if (!current || !isCurrentWorkspace()) return current
          const sources = ownersFor(current.boards, loaded.map(card => card.id))
          const boards = mergeCommittedCards(current.boards, loaded, [], id => sources.get(id), true)
          return boards === current.boards ? current : {
            ...current, boards, deferredHydrationVersion: (current.deferredHydrationVersion || 0) + 1
          }
        })
      }
    })().catch(error => console.error('刷新工作空间卡片失败', error))

    const projectsToRefresh = [...new Set(changes.filter((change) => change.entityType === 'board' && change.projectId)
      .map((change) => change.projectId as string))]
    for (const projectId of projectsToRefresh) void workspaceRepository.loadProjectBoardShells(projectId).then((shells) => {
      setState((current) => {
        if (!current || !isCurrentWorkspace()) return current
        const shellById = new Map(shells.map((shell) => [shell.id, shell]))
        const changedBoardIds = new Set(changes.filter((change) => change.entityType === 'board'
          && change.projectId === projectId).map((change) => change.entityId))
        const boards = current.boards.filter((board) => !changedBoardIds.has(board.id) || shellById.has(board.id)).map((board) => {
          const shell = shellById.get(board.id)
          if (!shell) return board
          const { rootCardCount: _rootCardCount, cardCount: _cardCount, ...metadata } = shell
          return { ...board, ...metadata }
        })
        const residentIds = new Set(boards.map((board) => board.id))
        for (const shell of shells) {
          if (!changedBoardIds.has(shell.id) || residentIds.has(shell.id)) continue
          const { rootCardCount: _rootCardCount, cardCount: _cardCount, ...metadata } = shell
          boards.push({ ...metadata, cards: [] })
        }
        return { ...current, boards, deferredHydrationVersion: (current.deferredHydrationVersion || 0) + 1 }
      })
    }).catch(() => undefined)
  }), [residentOwnersRef, setState])

  // If the active project disappears (deleted/archived), fall back to another.
  useEffect(() => {
    if (!state || !activeProjectId) return
    if (state.projects.some((project) => project.id === activeProjectId && !project.deletedAt && !project.archivedAt)) return
    const fallbackProjectId = state.projects.find((project) => !project.deletedAt && !project.archivedAt && !state.closedProjectIds?.includes(project.id))?.id || null
    setActiveProjectId(fallbackProjectId)
    setState((current) => (current ? { ...current, lastProjectId: fallbackProjectId } : current))
  }, [activeProjectId, setActiveProjectId, setState, state])
  return loadFailed
}
