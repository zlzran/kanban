// One-off boot effects: load initial state from main, restore last project,
// track page-view persistence, keep font-offset CSS variable in sync, wire the
// quick-inbox card listener (adds card to inbox board even when main window
// hasn't rendered yet), and guard activeProjectId against deleted/archived.
import { useEffect } from 'react'
import { DEFAULT_CUSTOM_BOARD_LAYOUT, type Board, type BoardState, type RemoteEntityChange } from '../../../shared/types'
import { INBOX_BOARD_ID, INBOX_BOARD_TITLE, INBOX_FILTER } from '../../../shared/constants'
import { workspaceRepository } from '../platform/electronWorkspaceRepository'

export interface UseAppBootstrapParams {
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

export function useAppBootstrap(params: UseAppBootstrapParams): void {
  const { state, view, setState, setView, setBoardDisplaySelections, setActiveProjectId, activeProjectId } = params
  const loaded = Boolean(state)

  // Boot: load from main-process and rehydrate view/project selections.
  useEffect(() => {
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
    void workspaceRepository.saveNavigation(activeProjectId, view).catch((error) => console.error('保存上次页面失败', error))
  }, [activeProjectId, loaded, view])

  // Font offset CSS variable driven by the display settings font size.
  useEffect(() => {
    const fontSize = state?.displaySettings.fontSize || 'medium'
    const offset = fontSize === 'small' ? 0 : fontSize === 'large' ? 2 : fontSize === 'extra-large' ? 4 : 1
    document.documentElement.style.setProperty('--font-offset', `${offset}px`)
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
    window.dispatchEvent(new CustomEvent<RemoteEntityChange[]>('yishankanban:entities-changed', { detail: changes }))
    if (changes.some((change) => change.entityType === 'card_relation')) {
      window.dispatchEvent(new Event('yishankanban:reference-relations-changed'))
    }
    // Local IPC callers apply the returned authoritative entities themselves.
    // Reloading them here races that result, labels the write as hydration, and
    // prevents the operation-history layer from ever observing the mutation.
    if (localMutation) return
    const deletedCardIds = new Set(changes.filter((change) => change.entityType === 'card' && change.operation === 'delete')
      .map((change) => change.entityId))
    if (deletedCardIds.size) setState((current) => current ? {
      ...current,
      boards: current.boards.map((board) => {
        const cards = board.cards.filter((card) => !deletedCardIds.has(card.id))
        return cards.length === board.cards.length ? board : { ...board, cards }
      }),
      deferredHydrationVersion: (current.deferredHydrationVersion || 0) + 1
    } : current)

    const refreshCards = [...new Set(changes.filter((change) => change.entityType === 'card' && change.operation !== 'delete')
      .map((change) => change.entityId))]
    if (refreshCards.length) void workspaceRepository.loadCardEntities(refreshCards).then((loaded) => {
      if (!loaded.length) return
      window.dispatchEvent(new CustomEvent<BoardCard[]>('yishankanban:card-entities-refreshed', { detail: loaded }))
      const loadedById = new Map(loaded.map((card) => [card.id, card]))
      setState((current) => {
        if (!current) return current
        let boards = current.boards
        let changed = false
        for (const incoming of loadedById.values()) {
          const sourceBoardIndex = boards.findIndex((board) => board.cards.some((card) => card.id === incoming.id))
          if (sourceBoardIndex < 0) {
            // Main-process recurrence expansion can create a child without it
            // ever having existed in renderer state. Insert it only when its
            // owning rule and kanban are already resident; paged/unvisited
            // surfaces will discover it through their normal bounded query.
            if (!incoming.generatedByRuleId) continue
            const destinationBoardIndex = boards.findIndex((board) => board.id === incoming.boardId
              && board.cards.some((card) => card.id === incoming.generatedByRuleId))
            if (destinationBoardIndex < 0) continue
            const nextBoards = [...boards]
            const destination = boards[destinationBoardIndex]
            nextBoards[destinationBoardIndex] = {
              ...destination,
              cards: [...destination.cards.filter((card) => card.id !== incoming.id), incoming]
            }
            boards = nextBoards
            changed = true
            continue
          }
          const sourceCard = boards[sourceBoardIndex].cards.find((card) => card.id === incoming.id)!
          if ((incoming.recordVersion || 0) < (sourceCard.recordVersion || 0)) continue
          const destinationBoardIndex = boards.findIndex((board) => board.id === incoming.boardId)
          const nextBoards = [...boards]
          nextBoards[sourceBoardIndex] = {
            ...boards[sourceBoardIndex],
            cards: boards[sourceBoardIndex].cards.filter((card) => card.id !== incoming.id)
          }
          if (destinationBoardIndex >= 0) {
            const destination = nextBoards[destinationBoardIndex]
            nextBoards[destinationBoardIndex] = {
              ...destination,
              cards: [...destination.cards.filter((card) => card.id !== incoming.id), incoming]
            }
          }
          boards = nextBoards
          changed = true
        }
        return changed ? { ...current, boards, deferredHydrationVersion: (current.deferredHydrationVersion || 0) + 1 } : current
      })
    }).catch(() => undefined)

    const projectsToRefresh = [...new Set(changes.filter((change) => change.entityType === 'board' && change.projectId)
      .map((change) => change.projectId as string))]
    for (const projectId of projectsToRefresh) void workspaceRepository.loadProjectBoardShells(projectId).then((shells) => {
      setState((current) => {
        if (!current) return current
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
  }), [setState])

  // If the active project disappears (deleted/archived), fall back to another.
  useEffect(() => {
    if (!state || !activeProjectId) return
    if (state.projects.some((project) => project.id === activeProjectId && !project.deletedAt && !project.archivedAt)) return
    const fallbackProjectId = state.projects.find((project) => !project.deletedAt && !project.archivedAt)?.id || null
    setActiveProjectId(fallbackProjectId)
    setState((current) => (current ? { ...current, lastProjectId: fallbackProjectId } : current))
  }, [activeProjectId, setActiveProjectId, setState, state])
}
