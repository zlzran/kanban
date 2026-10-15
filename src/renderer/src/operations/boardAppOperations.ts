import type { MutableRefObject, Dispatch, SetStateAction } from 'react'
import { useMemo, useRef } from 'react'
import type { BoardState, Board, BoardCard, BoardStatus, CardMutationPatch, ChildMode, Project, CardTag, ChildDisplay, DataManagementItem, DataManagementLocateTarget, SearchResult, ThemePalette, SavedTheme, DatabaseInfo, BoardParentDisplay, BoardFilter, TagViewConfig, FocusAllocationTarget } from '../../../shared/types'
import { DEFAULT_FILTER, INBOX_FILTER, INBOX_BOARD_ID, INBOX_BOARD_TITLE, DEFAULT_THEME_PALETTE, COLORS, FREE_CARD_LIMIT_PER_PROJECT, FREE_PROJECT_LIMIT, NOTES_VIEW_ID, isInboxBoardId, projectInboxBoardId } from '../../../shared/constants'
import { normalizeThemePalette, newCard } from '../../../shared/normalizers'
import { uid, calculateFocusCredit, canUseStructuralParent, countProjectCards, countWorkspaceProjects, countsTowardCardQuota, createRepeatOccurrenceCard, expandRepeatCards, formatFocusDecimal, nextRepeatOccurrence } from '../../../shared/utils'
import { cardTypeOf, effectiveLifecycleOf, lifecycleStatusOf } from '../../../shared/utils/cardModel'
import { cardFilterStatus, cardStartBlockersFromExecutionContext, dateTimeInputValue, defaultRepeatStartValue, formatScheduleDateTime } from '../domain/cardLifecycle'
import { boardListDescription, cardCountDescription } from '../domain/deletionImpact'
import { showAppAlert, showAppChoice, showAppConfirm, showFocusEndConfirm } from '../components/feedback/AppDialogPopover'
import { formatLocalized, localize, localizeGeneratedName } from '../contexts/LanguageContext'
import { applyCardPatch } from '../../../application/cards/applyCardPatch'
import { workspaceRepository } from '../platform/electronWorkspaceRepository'
import { syncService } from '../platform/electronSyncService'
import { cardMutationPatchBetween } from '../domain/cardMutationPatch'
import { boardMutationPatchBetween } from '../domain/boardMutationPatch'

const MAX_CARD_HIERARCHY_DEPTH = 20
let dataManagementLocateRequestId = 0
const RECURRENCE_EXPANSION_KEYS = new Set<keyof BoardCard>([
  'status', 'executionStatus', 'repeatEnabled', 'repeatPaused', 'repeatPausedAt',
  'repeatInterval', 'repeatUnit', 'repeatStart', 'repeatWeekdays', 'repeatMonthDays',
  'repeatAutoAbandonEnabled', 'repeatAutoAbandonAfter', 'repeatDueEnabled',
  'repeatDueInterval', 'repeatDueUnit', 'repeatCycleInterval', 'repeatCycleUnit'
])

export interface BoardAppOperationsCtx {
  state: BoardState | null
  setState: Dispatch<SetStateAction<BoardState | null>>
  purchaseStatus: PurchaseStatus
  activeProjectId: string | null
  activeProjects: Project[]
  activeTags: CardTag[]
  activeTagViewConfig: TagViewConfig | undefined
  allCards: BoardCard[]
  cardsById: Map<string, BoardCard>
  boardsById: Map<string, Board>
  boardIdByCardId: Map<string, string>
  cardIndexById: Map<string, number>
  childrenByParentId: Map<string, BoardCard[]>
  selectedTagId: string | null
  dragCardId: string | null
  dragCardTargetId: string | null
  dragCardTargetBoardId: string | null
  themeEditor: { themeId: string | null; previousActiveThemeId: string; previousDraft: ThemePalette } | null
  editingCard: BoardCard | null
  editingBoard: { id: string | null; title: string } | null
  setEditingCard: Dispatch<SetStateAction<BoardCard | null>>
  setEditingCardAnchor: Dispatch<SetStateAction<DOMRect | null>>
  setEditingBoard: Dispatch<SetStateAction<{ id: string | null; title: string } | null>>
  setInlineEditingCardField: Dispatch<SetStateAction<'title' | 'content'>>
  setInlineEditingCardId: Dispatch<SetStateAction<string | null>>
  setInlineEditingBoardId: Dispatch<SetStateAction<string | null>>
  setCollapsed: Dispatch<SetStateAction<Set<string>>>
  setChildDisplaySelections: Dispatch<SetStateAction<Record<string, ChildDisplay>>>
  setSelectedTagId: Dispatch<SetStateAction<string | null>>
  setProjectManagerOpen: Dispatch<SetStateAction<boolean>>
  setActiveProjectId: Dispatch<SetStateAction<string | null>>
  setActiveViewIds: Dispatch<SetStateAction<Record<string, string | null>>>
  setDragBoardId: Dispatch<SetStateAction<string | null>>
  setDragBoardTargetId: Dispatch<SetStateAction<string | null>>
  setFilterBoardId: Dispatch<SetStateAction<string | null>>
  setDragCardId: Dispatch<SetStateAction<string | null>>
  setDragCardTargetId: Dispatch<SetStateAction<string | null>>
  setDragCardTargetBoardId: Dispatch<SetStateAction<string | null>>
  setNow: Dispatch<SetStateAction<number>>
  setStorageSwitching: Dispatch<SetStateAction<boolean>>
  setView: Dispatch<SetStateAction<'boards' | 'inbox' | 'now' | 'flagged' | 'overdue' | 'habits' | 'tags' | 'statistics' | 'settings'>>
  setBoardDisplaySelections: Dispatch<SetStateAction<Record<string, BoardParentDisplay>>>
  setThemeEditor: Dispatch<SetStateAction<{ themeId: string | null; previousActiveThemeId: string; previousDraft: ThemePalette } | null>>
  setSearchOpen: Dispatch<SetStateAction<boolean>>
  setLocatedSearchResult: Dispatch<SetStateAction<{ type: SearchResult['type']; id: string } | null>>
  locateDataManagementResult: (target: DataManagementLocateTarget) => void
  onCardStatusChanged: (cardId: string, previousStatus: keyof BoardFilter) => void
  /** Invalidate only direct-child page cursors affected by a hierarchy edit. */
  onCardHierarchyChanged: (parentIds: Array<string | null | undefined>) => void
  clearOperationHistory: () => void
  markSnapshotIgnoredNext: () => void
  showNotice: (message: string) => void
  showImportantNotice: (message: string) => void
  dragBoardIdRef: MutableRefObject<string | null>
  dragBoardTargetIdRef: MutableRefObject<string | null>
  cardFilterStatus: typeof cardFilterStatus
}

export interface BoardAppOperations {
  updateBoard: (boardId: string, updater: (board: Board) => Board) => void
  setBoardExecutionMode: (boardId: string, executionMode: ChildMode) => void
  setBoardHeight: (boardId: string, height: number | null) => void
  setBoardHeightMode: (boardHeight: BoardState['displaySettings']['boardHeight']) => void
  updateCard: (cardId: string, patch: Partial<BoardCard>, sourceCard?: BoardCard) => Promise<boolean>
  setRepeatPaused: (cardId: string, paused: boolean, changedAt?: Date) => void
  completeRepeatOccurrence: (rootId: string, dueAt: string) => void
  openNewCard: (
    boardId: string,
    parentId?: string | null,
    beforeCardId?: string | null,
    kind?: BoardCard['kind'],
    availableAt?: string | null,
    initialPatch?: Partial<Pick<BoardCard, 'title' | 'titleAutoGenerated' | 'content' | 'cardType' | 'isDirectory' | 'dueAt' | 'status' | 'executionStatus' | 'statusChangedAt' | 'tagIds' | 'sourceNoteId' | 'sourceNoteBlockId'>>,
    onCreated?: (card: BoardCard) => void,
    options?: { autoEditTitle?: boolean }
  ) => string
  convertCardKind: (cardId: string, type: BoardCard['kind'] | 'directory') => Promise<void>
  addCardsBatch: (boardId: string, parentId: string | null, items: Array<{ title: string; content: string }>, kind?: BoardCard['kind']) => number
  openCardEditor: (card: BoardCard, anchor: DOMRect, intent?: 'manage' | 'content') => void
  closeCardEditor: () => void
  addBoard: () => void
  addInboxCard: () => void
  saveBoard: () => void
  addProject: (titleValue: string, autoGenerated?: boolean) => string | null
  selectActiveProject: (projectId: string) => void
  renameProject: (projectId: string, titleValue: string) => void
  setProjectDeleted: (projectId: string, deleted: boolean) => void
  archiveProject: (projectId: string) => void
  reorderProjects: (draggedId: string, targetId: string) => void
  reorderBoards: (draggedId: string, targetId: string) => void
  previewBoardOrder: (targetId: string) => void
  dropBoard: (draggedId: string, targetId: string) => void
  finishBoardDrag: () => void
  setBoardStatus: (boardId: string, status: BoardStatus) => void
  restoreProject: (projectId: string) => void
  restoreCard: (cardId: string) => void
  restoreTag: (tagId: string) => void
  permanentlyDelete: (type: DataManagementItem['type'], id: string) => void
  toggleCollapse: (cardId: string) => void
  setChildDisplaySelection: (cardId: string, display: ChildDisplay) => void
  addTag: (parentId: string | null, titleValue: string, autoGenerated?: boolean) => string | null
  renameTag: (tagId: string, titleValue: string) => void
  deleteTag: (tagId: string) => Promise<void>
  reorderTags: (draggedId: string, targetId: string) => void
  confirmCardCanStart: (cardId: string) => Promise<{ allowed: boolean; forceTimeIds: Set<string> }>
  cycleCardStatus: (card: BoardCard) => Promise<void>
  moveCard: (cardId: string, targetBoardId: string, beforeId?: string | null, targetParentId?: string | null) => Promise<void>
  moveNote: (noteId: string, targetBoardId: string, beforeId?: string | null, targetParentId?: string | null) => void
  moveCardInTagView: (cardId: string, targetBoardId: string) => void
  startCardDrag: (cardId: string | null) => void
  previewCardPosition: (targetBoardId: string, beforeId?: string | null) => void
  startFocus: (cardId: string) => Promise<void>
  startBoardFocus: (boardId: string) => void
  startProjectFocus: (projectId: string) => void
  startGlobalFocus: () => void
  pauseFocus: () => void
  stopFocus: () => Promise<void>
  selectDatabase: (mode: 'create' | 'choose' | 'default' | 'delete', value?: string, parentDirectory?: string) => Promise<DatabaseInfo | null>
  locateCardInProject: (cardId: string) => void
  openSearchResult: (result: SearchResult) => void
  openThemeEditor: (themeId: string | null) => void
  updateThemeEditorPalette: (palette: ThemePalette) => void
  cancelThemeEditor: () => void
  saveThemeEditor: (titleValue: string) => void
  deleteTheme: (themeId: string) => Promise<void>
}

export function createBoardAppOperations(ctx: BoardAppOperationsCtx): BoardAppOperations {
  const loadExecutionSnapshot = async (cardId: string): Promise<{ state: BoardState; board: Board; card: BoardCard; context: import('../../../shared/types').CardExecutionContext } | null> => {
    const base = ctx.state
    if (!base) return null
    const exact = await workspaceRepository.loadCardExecutionContext(cardId)
    const card = exact?.board.cards.find((candidate) => candidate.id === cardId)
    if (!exact || !card) return null
    return {
      state: { ...base, boards: [...base.boards.filter((board) => board.id !== exact.board.id), exact.board] },
      board: exact.board,
      card,
      context: exact
    }
  }
  const applyAuthoritativeCard = (card: BoardCard): void => {
    ctx.setState((current) => {
      if (!current) return current
      let changed = false
      const boards = current.boards.map((board) => {
        const index = board.cards.findIndex((candidate) => candidate.id === card.id)
        if (index < 0) return board
        const existing = board.cards[index]
        if ((existing.recordVersion || 0) > (card.recordVersion || 0)) return board
        const cards = [...board.cards]
        cards[index] = { ...existing, ...card }
        changed = true
        return { ...board, cards }
      })
      return changed ? { ...current, boards } : current
    })
  }

  const reconcileCardFromStorage = async (cardId: string, removeIfMissing = false): Promise<void> => {
    try {
      const context = await workspaceRepository.loadCardContext(cardId)
      const authoritative = context?.board.cards.find((card) => card.id === cardId)
      ctx.setState((current) => {
        if (!current) return current
        if (!context || !authoritative) {
          if (!removeIfMissing) return current
          const boards = current.boards.map((board) => board.cards.some((card) => card.id === cardId)
            ? { ...board, cards: board.cards.filter((card) => card.id !== cardId) }
            : board)
          return { ...current, boards, incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1 }
        }
        const withoutCard = current.boards.map((board) => board.cards.some((card) => card.id === cardId)
          ? { ...board, cards: board.cards.filter((card) => card.id !== cardId) }
          : board)
        const targetIndex = withoutCard.findIndex((board) => board.id === context.board.id)
        const boards = [...withoutCard]
        if (targetIndex >= 0) {
          const target = boards[targetIndex]
          boards[targetIndex] = { ...target, cards: [...target.cards, authoritative] }
        } else {
          boards.push({ ...context.board, cards: [authoritative] })
        }
        return { ...current, boards, incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1 }
      })
      if (authoritative) window.dispatchEvent(new CustomEvent('cardex:card-mutated', { detail: authoritative }))
    } catch (error) {
      console.error('重新加载权威卡片失败', error)
    }
  }

  const persistCardPatch = (card: BoardCard, patch: CardMutationPatch, tagChange = false): void => {
    void workspaceRepository.patchCard(card.id, patch, card.recordVersion).then((result) => {
      applyAuthoritativeCard(result.card)
      if (tagChange) window.dispatchEvent(new CustomEvent('cardex:card-tags-changed'))
      if (result.status === 'conflict') {
        ctx.showImportantNotice(localize('这张卡片已在其他位置更新，已重新载入最新内容，请再次操作。', 'This card changed elsewhere. The latest version was loaded; please try again.'))
      }
    }).catch((error) => {
      console.error('保存卡片字段失败', error)
      void reconcileCardFromStorage(card.id)
      ctx.showImportantNotice(localize('卡片保存失败，请重试', 'The card could not be saved. Please try again.'))
    })
  }

  const persistChangedCards = (beforeById: Map<string, BoardCard>, changedCards: BoardCard[], label: string): void => {
    const created = changedCards.filter((card) => !beforeById.has(card.id))
    const updates = changedCards.flatMap((card) => {
      const before = beforeById.get(card.id)
      if (!before) return []
      const patch = cardMutationPatchBetween(before, card)
      return Object.keys(patch).length ? [{ before, patch }] : []
    })
    if (!created.length && !updates.length) return
    // A newly enabled recurrence creates generated children whose structural
    // parent must already be stored as a recurrence rule. Persist mutations
    // before creations so a query-backed card cannot race its first instance.
    void Promise.all(updates.map(async ({ before, patch }) => {
      try {
        const result = await workspaceRepository.patchCard(before.id, patch, before.recordVersion)
        applyAuthoritativeCard(result.card)
        if (result.status === 'conflict') throw new Error('CARD_VERSION_CONFLICT')
      } catch (error) {
        await reconcileCardFromStorage(before.id)
        throw error
      }
    })).then(async () => {
      if (!created.length) return
      try {
        await workspaceRepository.createCards(created)
      } catch (error) {
        await Promise.all(created.map((card) => reconcileCardFromStorage(card.id, true)))
        throw error
      }
    }).catch((error) => {
      console.error(label, error)
      ctx.showImportantNotice(localize('卡片保存失败，请重试', 'The card could not be saved. Please try again.'))
    })
  }

  function projectQuotaNotice(): void {
    ctx.showImportantNotice(formatLocalized('免费版每个工作空间最多允许 {limit} 个项目，请购买专业版后继续。', 'The free edition allows up to {limit} projects per workspace. Upgrade to Pro to add more.', { limit: FREE_PROJECT_LIMIT }))
  }

  function cardQuotaNotice(): void {
    ctx.showImportantNotice(formatLocalized('免费版每个项目最多允许 {limit} 张卡片，请购买专业版后继续。', 'The free edition allows up to {limit} cards per project. Upgrade to Pro to add more.', { limit: FREE_CARD_LIMIT_PER_PROJECT }))
  }

  function hasCardCapacity(state: BoardState, projectId: string, amount = 1): boolean {
    return ctx.purchaseStatus.isPro || countProjectCards(state, projectId) + amount <= FREE_CARD_LIMIT_PER_PROJECT
  }

  function resumeBoardRepeatSchedules(board: Board, pausedAtValue: string | null, resumedAt: Date): Board {
    if (!pausedAtValue) return board
    const pausedAt = new Date(pausedAtValue)
    if (!Number.isFinite(pausedAt.getTime())) return board
    const cardsById = new Map(board.cards.map((card) => [card.id, card]))
    const roots = board.cards.filter((card) => card.repeatEnabled && !card.repeatPaused
      && card.status === 'in_progress' && effectiveLifecycleOf(card, cardsById) === 'normal')
    if (!roots.length) return board
    const rootIds = new Set(roots.map((root) => root.id))
    const resumedTime = resumedAt.getTime()
    const pausedTime = pausedAt.getTime()
    const nextStarts = new Map<string, string>()
    for (const root of roots) {
      const anchor = new Date(root.repeatStart || root.dueAt || root.createdAt)
      if (!Number.isFinite(anchor.getTime())) continue
      nextStarts.set(root.id, dateTimeInputValue(nextRepeatOccurrence(root, anchor, resumedAt)))
    }
    const updatedAt = resumedAt.toISOString()
    return {
      ...board,
      cards: board.cards
        .filter((card) => !(card.repeatInstance && card.parentId && rootIds.has(card.parentId)
          && card.status === 'in_progress' && card.triggerAt
          && new Date(card.triggerAt).getTime() > pausedTime && new Date(card.triggerAt).getTime() <= resumedTime))
        .map((card) => nextStarts.has(card.id)
          ? { ...card, repeatStart: nextStarts.get(card.id) as string, dueAt: null, updatedAt }
          : card)
    }
  }

  function updateBoard(boardId: string, updater: (board: Board) => Board): void {
    if (!ctx.state) return
    const currentBoard = ctx.state.boards.find((board) => board.id === boardId)
    if (!currentBoard) return
    const nextBoard = updater(currentBoard)
    const patch = boardMutationPatchBetween(currentBoard, nextBoard)
    ctx.setState((current) => current ? {
      ...current,
      boards: current.boards.map((board) => board.id === boardId ? nextBoard : board),
      incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1
    } : current)
    if (Object.keys(patch).length) void workspaceRepository.patchBoard(boardId, patch).catch((error) => console.error('保存看板失败', error))
  }

  function focusBelongsToBoard(state: BoardState, boardId: string): boolean {
    if (!state.focus) return false
    const targetType = state.focus.targetType || 'card'
    if (targetType === 'board') return state.focus.cardId === boardId
    return targetType === 'card' && Boolean(state.boards.find((board) => board.id === boardId)?.cards.some((card) => card.id === state.focus?.cardId))
  }

  function focusBelongsToProject(state: BoardState, projectId: string): boolean {
    if (!state.focus) return false
    if (state.focus.targetType === 'project') return state.focus.cardId === projectId
    return state.boards.some((board) => board.projectId === projectId && focusBelongsToBoard(state, board.id))
  }

  function setBoardExecutionMode(boardId: string, executionMode: ChildMode): void {
    updateBoard(boardId, (board) => ({ ...board, executionMode }))
  }

  function setBoardHeight(boardId: string, height: number | null): void {
    updateBoard(boardId, (board) => ({ ...board, height }))
  }

  function setBoardHeightMode(boardHeight: BoardState['displaySettings']['boardHeight']): void {
    if (!ctx.state) return
    const heightLabels: Record<BoardState['displaySettings']['boardHeight'], string> = { small: localize('小', 'Small'), medium: localize('中', 'Medium'), large: localize('大', 'Large'), 'extra-large': localize('超大', 'Extra large') }
    const previousBoardHeight = ctx.state.displaySettings.boardHeight
    const nextState: BoardState = {
      ...ctx.state,
      displaySettings: { ...ctx.state.displaySettings, boardHeight }
    }
    ctx.clearOperationHistory()
    ctx.markSnapshotIgnoredNext()
    ctx.setState({
      ...nextState,
      incrementalPersistenceVersion: (ctx.state.incrementalPersistenceVersion || 0) + 1
    })
    void workspaceRepository.patchDisplaySettings({ boardHeight }).catch((error) => console.error('保存看板高度设置失败', error))
    ctx.showNotice(formatLocalized('已将看板最大高度从“{before}”改成“{after}”', 'Maximum board height changed from “{before}” to “{after}”', { before: heightLabels[previousBoardHeight], after: heightLabels[boardHeight] }))
  }

  function canEndRepeatInstanceEarly(state: BoardState, card: BoardCard, nextStatus: BoardCard['status']): boolean {
    if ((nextStatus !== 'done' && nextStatus !== 'staged' && nextStatus !== 'abandoned')
      || card.status === 'done' || card.status === 'staged' || card.status === 'abandoned' || !card.parentId || !card.triggerAt) return true
    const dueTime = new Date(card.triggerAt).getTime()
    const now = Date.now()
    if (!Number.isFinite(dueTime) || dueTime <= now) return true
    const boardCards = state.boards.find((board) => board.id === card.boardId)?.cards || []
    const parent = boardCards.find((candidate) => candidate.id === card.parentId)
    if (!parent?.repeatEnabled) return true
    const limit = state.scheduleSettings.repeatEarlyCompletionLimit
    const earlyEndedCount = boardCards.filter((candidate) =>
      candidate.parentId === parent.id
      && (candidate.status === 'done' || candidate.status === 'staged' || candidate.status === 'abandoned')
      && Boolean(candidate.triggerAt && new Date(candidate.triggerAt).getTime() > now)
    ).length
    if (earlyEndedCount < limit) return true
    void showAppAlert({
      title: localize('无法提前结束重复卡片', 'Cannot end recurring card early'),
      message: formatLocalized(
        '重复卡片“{card}”最多允许提前完成、暂停或移至“将来某时” {limit} 个未来实例。\n\n当前已达到上限，请等待下一个实例时间到达，或前往“设置 → 卡片 → 重复卡片设置”调整允许数量。\n\n本实例时间：{time}',
        'Recurring card “{card}” allows at most {limit} future instance(s) to be completed, paused, or moved to Someday early.\n\nThe limit has been reached. Wait for the next instance or adjust it in Settings → Cards → Recurring card settings.\n\nInstance time: {time}',
        { card: localizeGeneratedName(parent.title || '无标题', parent.titleAutoGenerated), limit, time: formatScheduleDateTime(card.triggerAt) }
      )
    })
    return false
  }

  function completeRepeatOccurrence(rootId: string, dueAt: string): void {
    if (!ctx.state) return
    const occurrenceTime = new Date(dueAt)
    if (Number.isNaN(occurrenceTime.getTime())) return
    const board = ctx.state.boards.find((candidate) => candidate.cards.some((card) => card.id === rootId))
    const root = board?.cards.find((card) => card.id === rootId)
    if (!board || !root?.repeatEnabled) return
    const normalizedDueAt = dateTimeInputValue(occurrenceTime)
    const existing = board.cards.find((card) => card.parentId === rootId && card.triggerAt
      && dateTimeInputValue(new Date(card.triggerAt)) === normalizedDueAt)
    if (existing) {
      if (existing.status !== 'done') updateCard(existing.id, { status: 'done' })
      return
    }
    const maxSort = board.cards.reduce((maximum, card) => Math.max(maximum, Number(card.sort) || 0), 0)
    const candidate = createRepeatOccurrenceCard(root, occurrenceTime, maxSort + 1)
    if (!canEndRepeatInstanceEarly(ctx.state, candidate, 'done')) return
    const updatedAt = new Date().toISOString()
    const completed = { ...candidate, status: 'done' as const, updatedAt }
    const current = ctx.state
    const alreadyExists = current.boards.some((currentBoard) => currentBoard.cards.some((card) =>
        card.parentId === rootId && card.triggerAt && dateTimeInputValue(new Date(card.triggerAt)) === normalizedDueAt))
    if (alreadyExists) return
    const boards = current.boards.map((currentBoard) => currentBoard.id === board.id
      ? { ...currentBoard, cards: [...currentBoard.cards, completed] }
      : currentBoard)
    const result = expandRepeatCards({ ...current, boards })
    const beforeCardsById = new Map(board.cards.map((card) => [card.id, card]))
    const changedCards = (result.boards.find((candidateBoard) => candidateBoard.id === board.id)?.cards || [])
      .filter((card) => beforeCardsById.get(card.id) !== card)
    ctx.setState({
      ...result,
      incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1
    })
    persistChangedCards(beforeCardsById, changedCards, '保存重复卡片失败')
  }

  async function updateCard(cardId: string, patch: Partial<BoardCard>, sourceCard?: BoardCard): Promise<boolean> {
    const residentCard = ctx.cardsById.get(cardId)
    const submittedCard = sourceCard?.id === cardId ? sourceCard : undefined
    const currentCard = submittedCard && (!residentCard
      || (submittedCard.recordVersion || 0) > (residentCard.recordVersion || 0))
      ? submittedCard
      : residentCard
    if (residentCard && currentCard && Object.keys(patch).length === 1 && Array.isArray(patch.tagIds)) {
      const tagIds = [...new Set(patch.tagIds)]
      if (tagIds.length === currentCard.tagIds.length && tagIds.every((tagId, index) => tagId === currentCard.tagIds[index])) return true
      const updatedAt = new Date().toISOString()
      ctx.setState((current) => {
        if (!current) return current
        const boardIndex = current.boards.findIndex((board) => board.id === currentCard.boardId)
        if (boardIndex < 0) return current
        const board = current.boards[boardIndex]
        const indexedCardIndex = ctx.cardIndexById.get(cardId) ?? -1
        const cardIndex = board.cards[indexedCardIndex]?.id === cardId
          ? indexedCardIndex
          : board.cards.findIndex((card) => card.id === cardId)
        if (cardIndex < 0) return current
        const cards = [...board.cards]
        cards[cardIndex] = { ...cards[cardIndex], tagIds, updatedAt }
        const boards = [...current.boards]
        boards[boardIndex] = { ...board, cards }
        return {
          ...current,
          boards,
          incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1
        }
      })
      persistCardPatch(currentCard, {
        addTagIds: tagIds.filter((tagId) => !currentCard.tagIds.includes(tagId)),
        removeTagIds: currentCard.tagIds.filter((tagId) => !tagIds.includes(tagId))
      }, true)
      return true
    }
    const disablingRepeat = currentCard?.repeatEnabled === true && patch.repeatEnabled === false
    // Ordinary edits on a rule/instance (especially title and content) are
    // single-entity writes. Treating every rule edit as a recurrence change
    // needlessly expands the rule and turns one autosave into a fragile batch.
    const shouldExpandRepeats = Boolean((currentCard?.repeatEnabled || patch.repeatEnabled === true)
      && (Object.keys(patch) as Array<keyof BoardCard>).some((key) => RECURRENCE_EXPANSION_KEYS.has(key)))
    const nextAvailableAt = patch.availableAt === undefined ? currentCard?.availableAt : patch.availableAt
    const nextDueAt = patch.dueAt === undefined ? currentCard?.dueAt : patch.dueAt
    if (nextAvailableAt && nextDueAt && new Date(nextDueAt).getTime() < new Date(nextAvailableAt).getTime()) {
      void showAppAlert({ title: localize('时间设置无效', 'Invalid time settings'), message: localize('截止时间不能早于开始时间。', 'The due time cannot be earlier than the start time.') })
      return false
    }
    if (!residentCard && currentCard) {
      const directPatchKeys = new Set<keyof BoardCard>([
        'title', 'titleAutoGenerated', 'content', 'flagged', 'availableAt', 'dueAt', 'tagIds'
      ])
      const keys = Object.keys(patch) as Array<keyof BoardCard>
      if (keys.length > 0 && keys.every((key) => directPatchKeys.has(key))) {
        if (keys.length === 1 && keys[0] === 'content' && typeof patch.content === 'string') {
          void workspaceRepository.saveCardContent(cardId, patch.content).then(applyAuthoritativeCard).catch((error) => {
            console.error('保存查询卡片内容失败', error)
            ctx.showImportantNotice(localize('卡片内容保存失败，请重试', 'The card content could not be saved. Please try again.'))
          })
          return true
        }
        if ('content' in patch) return false
        const directPatch: CardMutationPatch = {}
        if ('title' in patch) directPatch.title = patch.title
        if ('titleAutoGenerated' in patch) directPatch.titleAutoGenerated = patch.titleAutoGenerated
        if ('flagged' in patch) directPatch.flagged = patch.flagged
        if ('availableAt' in patch) directPatch.availableAt = patch.availableAt
        if ('dueAt' in patch) directPatch.dueAt = patch.dueAt
        if ('tagIds' in patch && patch.tagIds) {
          directPatch.addTagIds = patch.tagIds.filter((tagId) => !currentCard.tagIds.includes(tagId))
          directPatch.removeTagIds = currentCard.tagIds.filter((tagId) => !patch.tagIds!.includes(tagId))
        }
        persistCardPatch(currentCard, directPatch, 'tagIds' in patch)
        return true
      }
    }
    if (ctx.state && currentCard && patch.status && !canEndRepeatInstanceEarly(ctx.state, currentCard, patch.status)) return false
    const completingCard = Boolean(ctx.state && currentCard && currentCard.status !== 'done' && patch.status === 'done')
    const parentCompletionCandidatePromise = completingCard && currentCard?.parentId
      ? (async (): Promise<BoardCard | null> => {
          try {
            const residentParent = ctx.cardsById.get(currentCard.parentId!)
            const parent = residentParent || (await workspaceRepository.loadCardEntities([currentCard.parentId!]))[0]
            if (!parent || cardTypeOf(parent) !== 'task' || parent.status === 'done' || parent.status === 'deleted') return null
            const summary = await workspaceRepository.loadCardHierarchySummary(parent.id)
            return summary.unfinishedDescendantCount === 1 ? parent : null
          } catch (error) {
            // This is an optional follow-up. It must never prevent the child
            // itself from being completed.
            console.error('读取父卡片子卡片状态失败', error)
            return null
          }
        })()
      : Promise.resolve(null)
    if (completingCard && currentCard) {
      let unfinishedCount = 0
      try {
        unfinishedCount = (await workspaceRepository.loadCardHierarchySummary(currentCard.id)).unfinishedDescendantCount
      } catch (error) {
        console.error('读取子卡片状态失败', error)
        ctx.showImportantNotice(localize('暂时无法确认全部子卡片状态，请重试。', 'The complete subcard state could not be checked. Please try again.'))
        return false
      }
      if (unfinishedCount > 0) {
        const choice = await showAppChoice({
          title: localize('仍有未完成的子卡片', 'Some child cards are unfinished'),
          choices: [
            { label: localize('取消', 'Cancel'), value: 'cancel' },
            { label: localize('仍然完成', 'Complete anyway'), value: 'complete', primary: true }
          ]
        })
        if (choice !== 'complete') return false
      }
    }
    // Started before the descendant confirmation above, so the two exact
    // SQLite summaries overlap rather than adding two serial waits.
    const completedParentCandidate = await parentCompletionCandidatePromise
    let current = ctx.state
    if (!current) return false
    // A database-backed page owns a bounded query cache rather than a full
    // resident project. Remove the race between pointer-time materialization
    // and an inline edit commit by promoting the exact source entity here,
    // inside the same mutation transaction. No branch or unrelated page is
    // hydrated, and subsequent logic follows the ordinary resident-card path.
    if (!residentCard && currentCard) {
      let promoted = false
      const boards = current.boards.map((board) => {
        if (board.id !== currentCard.boardId) return board
        if (board.cards.some((card) => card.id === cardId)) {
          promoted = true
          return board
        }
        promoted = true
        return { ...board, cards: [...board.cards, currentCard] }
      })
      if (!promoted) return false
      current = { ...current, boards }
    }
      const updatedAt = new Date().toISOString()
      const deletedBranchIds = new Set<string>()
      if (patch.status === 'deleted') {
        deletedBranchIds.add(cardId)
        const owningCards = current.boards.find((board) => board.id === currentCard?.boardId)?.cards || []
        let addedDescendant = true
        while (addedDescendant) {
          addedDescendant = false
          for (const card of owningCards) {
            if (card.parentId && deletedBranchIds.has(card.parentId) && !deletedBranchIds.has(card.id)) {
              deletedBranchIds.add(card.id)
              addedDescendant = true
            }
          }
        }
      }
      const next = { ...current, boards: current.boards.map((board) => {
        if (board.id !== currentCard?.boardId) return board
        let cards = board.cards.map((card) => {
          if (disablingRepeat && card.parentId === cardId && (card.triggerAt || card.dueAt) && !card.repeatInstance) {
            card = { ...card, repeatInstance: true }
          }
          if (card.id !== cardId) return card
          if (patch.status === 'deleted' && card.status !== 'deleted') return {
            ...card, ...patch, lifecycleStatus: 'deleted' as const, statusBeforeDelete: card.status, statusChangedAt: updatedAt, updatedAt
          }
          const next = applyCardPatch(card, patch, updatedAt)
          if (next.repeatEnabled) {
            next.availableAt = null
            next.dueAt = null
            if (card.repeatEnabled !== true) {
              next.repeatPaused = false
              next.repeatPausedAt = null
            }
            if (patch.status === 'abandoned' || patch.status === 'done') {
              next.repeatPaused = true
              next.repeatPausedAt = updatedAt
            } else if (patch.status === 'in_progress' && card.status !== 'in_progress') {
              next.repeatPaused = false
              next.repeatPausedAt = null
            }
          } else {
            next.repeatPaused = false
            next.repeatPausedAt = null
          }
          if (patch.status === 'in_progress' && card.status !== 'in_progress') {
            next.startedAt = updatedAt
            if (next.repeatEnabled) next.repeatStart = defaultRepeatStartValue(
              next.repeatUnit, current.scheduleSettings.repeatDefaultStartTime, current.scheduleSettings.repeatHourlyStartMinute
            )
          }
          return next
        })
        return { ...board, cards }
      }), focus: current.focus && (current.focus.targetType || 'card') === 'card' && deletedBranchIds.has(current.focus.cardId) ? null : current.focus }
      const result = shouldExpandRepeats ? expandRepeatCards(next) : next
      const beforeBoard = current.boards.find((board) => board.id === currentCard?.boardId)
      const afterBoard = result.boards.find((board) => board.id === currentCard?.boardId)
      const beforeCardsById = new Map((beforeBoard?.cards || []).map((card) => [card.id, card]))
      const changedCards = (afterBoard?.cards || []).filter((card) => beforeCardsById.get(card.id) !== card)
      const removedCardIds = new Set((beforeBoard?.cards || []).map((card) => card.id))
      for (const card of afterBoard?.cards || []) removedCardIds.delete(card.id)
      ctx.setState(removedCardIds.size ? result : {
        ...result,
        incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1
      })
      if (patch.status === 'deleted') ctx.onCardHierarchyChanged([currentCard?.parentId, cardId])
      const changedCard = changedCards.find((card) => card.id === cardId)
      const narrowKeys = new Set<keyof BoardCard>([
        'title', 'titleAutoGenerated', 'status', 'executionStatus', 'lifecycleStatus', 'statusBeforeDelete',
        'statusChangedAt', 'flagged', 'dueAt', 'availableAt', 'startedAt', 'tagIds'
      ])
      const contentMutation = Boolean(changedCard && changedCards.length === 1 && !shouldExpandRepeats
        && patch.status !== 'deleted' && Object.keys(patch).every((key) => key === 'content'))
      const narrowMutation = Boolean(changedCard && changedCards.length === 1 && !shouldExpandRepeats
        && patch.status !== 'deleted'
        && Object.keys(patch).every((key) => narrowKeys.has(key as keyof BoardCard)))
      if (changedCard && contentMutation) {
        void workspaceRepository.saveCardContent(changedCard.id, changedCard.content).then(applyAuthoritativeCard).catch((error) => {
          console.error('保存卡片内容失败', error)
          ctx.showImportantNotice(localize('卡片内容保存失败，请重试', 'The card content could not be saved. Please try again.'))
        })
      } else if (changedCard && narrowMutation) {
        const persistedPatch: CardMutationPatch = {}
        for (const key of narrowKeys) {
          if (!(key in patch) && !(key === 'executionStatus' && 'status' in patch)
            && !(key === 'statusChangedAt' && 'status' in patch)
            && !(key === 'startedAt' && patch.status === 'in_progress')) continue
          ;(persistedPatch as Record<string, unknown>)[key] = changedCard[key]
        }
        persistCardPatch(currentCard!, persistedPatch)
      } else persistChangedCards(beforeCardsById, changedCards, '保存卡片失败')
      if (completedParentCandidate) {
        const choice = await showAppChoice({
          title: localize('子卡片已全部完成', 'All subcards are complete'),
          choices: [
            { label: localize('保留父卡片', 'Keep parent card'), value: 'keep', primary: true },
            { label: localize('完成父卡片', 'Complete parent card'), value: 'complete' }
          ]
        })
        if (choice === 'complete') {
          await updateCard(completedParentCandidate.id, { status: 'done' }, completedParentCandidate)
        }
      }
    return true
  }

  function setRepeatPaused(cardId: string, paused: boolean, changedAt = new Date()): void {
    const updatedAt = changedAt.toISOString()
    const targetBoardId = ctx.boardIdByCardId.get(cardId)
    const current = ctx.state
    if (!current) return
      const next = {
        ...current,
        boards: current.boards.map((board) => {
          if (board.id !== targetBoardId) return board
          return { ...board, cards: board.cards.map((card) => {
            if (card.id !== cardId || !card.repeatEnabled || card.repeatPaused === paused) return card
            if (paused) return { ...card, repeatPaused: true, repeatPausedAt: updatedAt,
              status: 'abandoned' as const, executionStatus: 'paused' as const, updatedAt }
            const anchor = new Date(card.repeatStart || card.createdAt)
            const repeatStart = Number.isFinite(anchor.getTime())
              ? dateTimeInputValue(nextRepeatOccurrence(card, anchor, changedAt))
              : defaultRepeatStartValue(card.repeatUnit, current.scheduleSettings.repeatDefaultStartTime, current.scheduleSettings.repeatHourlyStartMinute, changedAt)
            return { ...card, repeatPaused: false, repeatPausedAt: null, repeatStart,
              status: 'in_progress' as const, executionStatus: 'in_progress' as const, startedAt: updatedAt, updatedAt }
          }) }
        })
      }
      const result = paused ? next : expandRepeatCards(next, changedAt, targetBoardId ? new Set([targetBoardId]) : undefined)
      const beforeBoard = current.boards.find((board) => board.id === targetBoardId)
      const afterBoard = result.boards.find((board) => board.id === targetBoardId)
      const beforeCardsById = new Map((beforeBoard?.cards || []).map((card) => [card.id, card]))
      const changedCards = (afterBoard?.cards || []).filter((card) => beforeCardsById.get(card.id) !== card)
      ctx.setState({
        ...result,
        incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1
      })
      const beforeRule = beforeCardsById.get(cardId)
      const afterRule = changedCards.find((card) => card.id === cardId)
      if (beforeRule && afterRule) persistCardPatch(beforeRule, {
        status: afterRule.status,
        executionStatus: afterRule.executionStatus,
        statusChangedAt: afterRule.statusChangedAt,
        startedAt: afterRule.startedAt,
        repeatPaused: afterRule.repeatPaused,
        repeatPausedAt: afterRule.repeatPausedAt,
        repeatStart: afterRule.repeatStart
      })
      const generatedChanges = changedCards.filter((card) => card.id !== cardId)
      persistChangedCards(beforeCardsById, generatedChanges, '保存重复实例失败')
  }

  function openNewCard(
    boardId: string,
    parentId: string | null = null,
    beforeCardId: string | null = null,
    kind: BoardCard['kind'] = 'task',
    availableAt: string | null = null,
    initialPatch: Partial<Pick<BoardCard, 'title' | 'titleAutoGenerated' | 'content' | 'cardType' | 'isDirectory' | 'dueAt' | 'status' | 'executionStatus' | 'statusChangedAt' | 'tagIds' | 'sourceNoteId' | 'sourceNoteBlockId'>> = {},
    onCreated?: (card: BoardCard) => void,
    options: { autoEditTitle?: boolean } = {}
  ): string {
    const targetBoard = ctx.state?.boards.find((board) => board.id === boardId)
    if (!targetBoard) return parentId || ''
    if (ctx.state && targetBoard && boardId !== INBOX_BOARD_ID && !hasCardCapacity(ctx.state, targetBoard.projectId)) {
      cardQuotaNotice()
      return parentId || ''
    }
    const siblings = targetBoard.cards
      .filter((item) => item.parentId === parentId)
      .sort((left, right) => left.sort - right.sort || left.id.localeCompare(right.id))
    const beforeIndex = beforeCardId ? siblings.findIndex((item) => item.id === beforeCardId) : -1
    const insertionSort = beforeIndex >= 0
      ? beforeIndex === 0
        ? siblings[0].sort - 1
        : (siblings[beforeIndex - 1].sort + siblings[beforeIndex].sort) / 2
      : parentId
        ? targetBoard.cards.find((item) => item.id === parentId)?.childMode === 'serial'
          ? (siblings[siblings.length - 1]?.sort ?? -1) + 1
          : (siblings[0]?.sort ?? 0) - 1
        : targetBoard.executionMode === 'serial'
          ? (siblings[siblings.length - 1]?.sort ?? -1) + 1
          : (siblings[0]?.sort ?? 0) - 1
    if (parentId) {
      const boardCards = targetBoard.cards
      const parent = boardCards.find((item) => item.id === parentId)
      if (!parent) return parentId
      const childType = initialPatch.cardType === 'directory' ? 'directory' : kind === 'note' ? 'note' : 'task'
      if (!canUseStructuralParent(parent, childType)) {
        ctx.showImportantNotice(childType === 'directory'
          ? localize('目录只能放在看板根级或其他目录下面。', 'Directories can only be placed at the kanban root or under another directory.')
          : localize('笔记只能放在目录或其他笔记下面。', 'Notes can only be placed under a directory or another note.'))
        return parentId
      }
      if (parent.repeatEnabled || parent.repeatInstance) {
        ctx.showImportantNotice(localize('子卡片通过重复规则自动生成，不允许手动添加。', 'Child cards are generated automatically by the recurrence and cannot be added manually.'))
        return parentId
      }
      let depth = 1
      let current: BoardCard | undefined = parent
      const visited = new Set<string>()
      while (current?.parentId && !visited.has(current.id)) {
        visited.add(current.id)
        depth += 1
        current = boardCards.find((item) => item.id === current?.parentId)
      }
      if (depth >= MAX_CARD_HIERARCHY_DEPTH) {
        ctx.showImportantNotice(formatLocalized('卡片层级已达到安全上限 {depth} 层。', 'The card hierarchy has reached the safety limit of {depth} levels.', { depth: MAX_CARD_HIERARCHY_DEPTH }))
        return parentId
      }
      const card = { ...newCard(boardId, parentId, kind), title: '未命名', titleAutoGenerated: true, ...initialPatch, availableAt, sort: insertionSort }
      const nextBoard = { ...targetBoard, filter: { ...targetBoard.filter, waiting: true, in_progress: true }, cards: [...targetBoard.cards, card] }
      ctx.setState((current) => current ? {
        ...current,
        boards: current.boards.map((board) => board.id === boardId ? {
          ...board,
          filter: { ...board.filter, waiting: true, in_progress: true },
          cards: board.cards.some((existing) => existing.id === card.id) ? board.cards : [...board.cards, card]
        } : board),
        incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1
      } : current)
      void workspaceRepository.createCards([card]).then(() => {
        void workspaceRepository.patchBoard(boardId, { filter: nextBoard.filter })
          .catch((error) => console.error('新增子卡片后更新看板筛选失败', error))
      }).catch((error) => {
        console.error('新增子卡片失败', error)
        void reconcileCardFromStorage(card.id, true)
        ctx.showImportantNotice(localize('子卡片保存失败，请重试', 'The child card could not be saved. Please try again.'))
      })
      ctx.onCardHierarchyChanged([parentId])
      ctx.setCollapsed((current) => {
        if (!current.has(parentId)) return current
        const next = new Set(current)
        next.delete(parentId)
        return next
      })
      ctx.setChildDisplaySelections((current) => ({ ...current, [parentId]: { ...DEFAULT_FILTER } }))
      // Tasks materialized from note task-list items are created in the
      // background while the user is still editing the note.  Leaving an
      // inline-edit request behind would make the title unexpectedly enter
      // edit mode the next time Task view renders this card.
      if (!card.sourceNoteBlockId && options.autoEditTitle !== false) {
        ctx.setInlineEditingCardField('title')
        ctx.setInlineEditingCardId(card.id)
      }
      onCreated?.(card)
      return card.id
    }
    const card = { ...newCard(boardId, null, kind), title: '未命名', titleAutoGenerated: true, ...initialPatch, availableAt, sort: insertionSort }
    const nextBoard = { ...targetBoard, filter: { ...targetBoard.filter, waiting: true, in_progress: true }, cards: [...targetBoard.cards, card] }
    ctx.setState((current) => current ? {
      ...current,
      inboxSettings: isInboxBoardId(boardId) ? { ...current.inboxSettings, in_progress: true } : current.inboxSettings,
      boards: current.boards.map((board) => board.id === boardId ? {
        ...board,
        filter: { ...board.filter, waiting: true, in_progress: true },
        cards: board.cards.some((existing) => existing.id === card.id) ? board.cards : [...board.cards, card]
      } : board),
      incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1
    } : current)
    void workspaceRepository.createCards([card]).then(() => {
      void workspaceRepository.patchBoard(boardId, { filter: nextBoard.filter })
        .then(() => isInboxBoardId(boardId) && ctx.state
          ? workspaceRepository.patchInboxSettings({ in_progress: true })
          : true)
        .catch((error) => console.error('新增卡片后更新显示筛选失败', error))
    }).catch((error) => {
      console.error('新增卡片失败', error)
      void reconcileCardFromStorage(card.id, true)
      ctx.showImportantNotice(localize('卡片保存失败，请重试', 'The card could not be saved. Please try again.'))
    })
    if (!card.sourceNoteBlockId && options.autoEditTitle !== false) {
      ctx.setInlineEditingCardField('title')
      ctx.setInlineEditingCardId(card.id)
    }
    onCreated?.(card)
    return card.id
  }

  async function convertCardKind(cardId: string, type: BoardCard['kind'] | 'directory'): Promise<void> {
    const board = ctx.state?.boards.find((candidate) => candidate.cards.some((card) => card.id === cardId))
    const selected = board?.cards.find((card) => card.id === cardId)
    if (!board || !selected) return
    if (selected.kind !== 'task' || selected.cardType === 'directory' || selected.isDirectory
      || selected.cardType === 'recurrence_rule' || selected.repeatEnabled || selected.repeatInstance
      || type === 'task') return
    const targetType = type === 'note' ? 'note' : 'directory'
    if (selected.parentId) {
      const parent = board.cards.find((card) => card.id === selected.parentId)
      if (!parent || !canUseStructuralParent(parent, targetType)) {
        ctx.showImportantNotice(targetType === 'directory'
          ? localize('当前父级是任务，无法转为目录。请先移动到看板根级或目录下。', 'This card is under a task and cannot become a directory. Move it to the kanban root or a directory first.')
          : localize('当前父级不支持笔记。请先移动到看板根级、目录或笔记下。', 'The current parent cannot contain notes. Move this card to the kanban root, a directory, or a note first.'))
        return
      }
    }
    const directChildren = board.cards.filter((card) => card.parentId === selected.id && card.status !== 'deleted')
    if (targetType === 'note' && directChildren.some((child) => child.cardType !== 'note' && child.kind !== 'note')) {
      ctx.showImportantNotice(localize('当前任务包含子任务，无法转为笔记。请先移动这些子任务。', 'This task has subtasks and cannot become a note. Move the subtasks first.'))
      return
    }
    const targetLabel = targetType === 'note' ? localize('笔记', 'note') : localize('目录', 'directory')
    if (!await showAppConfirm({
      title: formatLocalized('确认作为{type}', 'Confirm use as {type}', { type: targetLabel }),
      message: targetType === 'note'
        ? localize('转换后将停止使用任务时间、推进和任务统计。', 'Scheduling, focus, and task statistics will no longer apply after conversion.')
        : localize('转换后将作为纯组织容器，不再使用任务时间、重要标记、推进和任务统计。', 'After conversion this card will be an organizational container without scheduling, importance, focus, or task statistics.'),
      confirmLabel: localize('转换', 'Convert')
    })) return
    const commonPatch = {
      dueAt: null, triggerAt: null, availableAt: null, startedAt: null,
      repeatEnabled: false, repeatPaused: false, repeatPausedAt: null,
      focusMinutes: 0, pomodoroCount: 0
    }
    const converted = targetType === 'note'
      ? await updateCard(cardId, {
          ...commonPatch, kind: 'note', cardType: 'note', contentMode: 'note', isDirectory: false,
          noteArchivedAt: null
        }, selected)
      : await updateCard(cardId, {
          ...commonPatch, cardType: 'directory', isDirectory: true, flagged: false
        }, selected)
    if (!converted) return
    if (targetType === 'note') {
      const blockId = uid()
      await workspaceRepository.saveNoteBlockDocument(cardId, {
        document: {
          version: 1,
          documentId: cardId,
          blocks: [{ id: blockId, type: 'paragraph', ...(selected.content ? { content: [{ type: 'text', text: selected.content }] } : {}) }]
        },
        markdownProjection: selected.content,
        plainTextProjection: selected.content,
        expectedRevision: 0
      })
      window.dispatchEvent(new CustomEvent('cardex:note-editor-mode-changed', { detail: { noteId: cardId } }))
    }
    ctx.setEditingCard(null)
    ctx.setEditingCardAnchor(null)
  }

  function addCardsBatch(boardId: string, parentId: string | null, items: Array<{ title: string; content: string }>, kind: BoardCard['kind'] = 'task'): number {
    const cleanItems = items
      .map((item) => ({ title: item.title.trim(), content: item.content.trim() }))
      .filter((item) => item.title.length > 0)
    if (!cleanItems.length) return 0
    const currentState = ctx.state
    const targetBoard = currentState?.boards.find((board) => board.id === boardId)
    if (!currentState || !targetBoard) return 0
    if (boardId !== INBOX_BOARD_ID && !hasCardCapacity(currentState, targetBoard.projectId, cleanItems.length)) {
      cardQuotaNotice()
      return 0
    }
    if (parentId) {
      const parent = targetBoard.cards.find((card) => card.id === parentId)
      if (!parent) return 0
      if (!canUseStructuralParent(parent, kind === 'note' ? 'note' : 'task')) {
        ctx.showImportantNotice(localize('笔记只能放在目录或其他笔记下面。', 'Notes can only be placed under a directory or another note.'))
        return 0
      }
      if (parent.repeatEnabled || parent.repeatInstance) {
        ctx.showImportantNotice(localize('子卡片通过重复规则自动生成，不允许手动添加。', 'Child cards are generated automatically by the recurrence and cannot be added manually.'))
        return 0
      }
      let depth = 1
      let current: BoardCard | undefined = parent
      const visited = new Set<string>()
      while (current?.parentId && !visited.has(current.id)) {
        visited.add(current.id)
        depth += 1
        current = targetBoard.cards.find((card) => card.id === current?.parentId)
      }
      if (depth >= MAX_CARD_HIERARCHY_DEPTH) {
        ctx.showImportantNotice(formatLocalized('卡片层级已达到安全上限 {depth} 层。', 'The card hierarchy has reached the safety limit of {depth} levels.', { depth: MAX_CARD_HIERARCHY_DEPTH }))
        return 0
      }
    }

    const siblings = targetBoard.cards.filter((card) => card.parentId === parentId).sort((left, right) => left.sort - right.sort)
    const serial = parentId
      ? targetBoard.cards.find((card) => card.id === parentId)?.childMode === 'serial'
      : targetBoard.executionMode === 'serial'
    const firstSort = serial
      ? (siblings[siblings.length - 1]?.sort ?? -1) + 1
      : (siblings[0]?.sort ?? 0) - cleanItems.length
    const cards = cleanItems.map((item, index) => ({
      ...newCard(boardId, parentId, kind),
      title: item.title,
      titleAutoGenerated: false,
      content: item.content,
      sort: firstSort + index
    }))
    const nextBoard = {
      ...targetBoard,
      filter: { ...targetBoard.filter, waiting: true, in_progress: true },
      cards: [...targetBoard.cards, ...cards]
    }
    ctx.setState((current) => current ? {
      ...current,
      inboxSettings: isInboxBoardId(boardId) ? { ...current.inboxSettings, in_progress: true } : current.inboxSettings,
      boards: current.boards.map((board) => board.id === boardId ? nextBoard : board),
      incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1
    } : current)
    void workspaceRepository.createCards(cards).then(() => {
      void workspaceRepository.patchBoard(boardId, { filter: nextBoard.filter })
        .then(() => isInboxBoardId(boardId) ? workspaceRepository.patchInboxSettings({ in_progress: true }) : true)
        .catch((error) => console.error('批量新增卡片后更新显示筛选失败', error))
    }).catch((error) => {
      console.error('批量新增卡片失败', error)
      void Promise.all(cards.map((card) => reconcileCardFromStorage(card.id, true)))
      ctx.showImportantNotice(localize('批量卡片保存失败，请重试', 'The cards could not be saved. Please try again.'))
    })
    if (parentId) {
      ctx.setCollapsed((current) => {
        if (!current.has(parentId)) return current
        const next = new Set(current)
        next.delete(parentId)
        return next
      })
      ctx.setChildDisplaySelections((current) => ({ ...current, [parentId]: { ...DEFAULT_FILTER } }))
      ctx.onCardHierarchyChanged([parentId])
    }
    return cards.length
  }

  function openCardEditor(card: BoardCard, anchor: DOMRect, intent: 'manage' | 'content' = 'manage'): void {
    if (card.kind === 'note' && intent === 'content') {
      ctx.setEditingCard({ ...card })
      ctx.setEditingCardAnchor(null)
      return
    }
    if (ctx.editingCard?.id === card.id) {
      ctx.setEditingCard(null)
      ctx.setEditingCardAnchor(null)
      return
    }
    ctx.setEditingCard({ ...card })
    ctx.setEditingCardAnchor(anchor)
  }

  function closeCardEditor(): void {
    ctx.setEditingCard(null)
    ctx.setEditingCardAnchor(null)
  }

  function addBoard(): void {
    if (!ctx.activeProjects.length) {
      ctx.setProjectManagerOpen(true)
      return
    }
    if (!ctx.state) return
    const projectId = ctx.activeProjectId || ctx.activeProjects[0]?.id
    if (!projectId) return
    const projectBoards = ctx.state.boards.filter((board) => !isInboxBoardId(board.id) && board.projectId === projectId)
    const board: Board = {
      id: uid(), projectId, title: '未命名看板', titleAutoGenerated: true, color: COLORS[projectBoards.length % COLORS.length],
      sort: projectBoards.reduce((maximum, item) => Math.max(maximum, item.sort), -1) + 1,
      status: 'active', statusChangedAt: null, height: null, executionMode: 'parallel', focusMinutes: 0, pomodoroCount: 0, filter: { ...DEFAULT_FILTER }, cards: []
    }
    ctx.setState({
      ...ctx.state,
      boards: [...ctx.state.boards, board],
      incrementalPersistenceVersion: (ctx.state.incrementalPersistenceVersion || 0) + 1
    })
    const { cards: _cards, ...metadata } = board
    void workspaceRepository.createBoard(metadata).catch((error) => {
      console.error('新增看板失败', error)
      ctx.showImportantNotice(localize('看板保存失败，请重试', 'The kanban could not be saved. Please try again.'))
    })
    ctx.setInlineEditingBoardId(board.id)
  }

  function addInboxCard(): void {
    if (!ctx.state) return
    const inbox = ctx.state.boards.find((board) => board.id === INBOX_BOARD_ID)
    if (inbox) {
      openNewCard(inbox.id)
      return
    }
    const board: Board = {
      id: INBOX_BOARD_ID, projectId: '', status: 'active', statusChangedAt: null, title: INBOX_BOARD_TITLE, titleAutoGenerated: true, color: '#aeb1b9', sort: -1, height: null,
      executionMode: 'parallel', focusMinutes: 0, pomodoroCount: 0, filter: { ...INBOX_FILTER }, cards: []
    }
    const card = { ...newCard(INBOX_BOARD_ID, null, 'task'), title: '未命名', titleAutoGenerated: true, sort: 0 }
    const nextBoard = { ...board, cards: [card] }
    ctx.setState({
      ...ctx.state,
      boards: [...ctx.state.boards, nextBoard],
      inboxSettings: { ...ctx.state.inboxSettings, in_progress: true },
      incrementalPersistenceVersion: (ctx.state.incrementalPersistenceVersion || 0) + 1
    })
    const { cards: _cards, ...metadata } = nextBoard
    void workspaceRepository.createBoard(metadata)
      .then(() => workspaceRepository.createCards([card]))
      .then(() => workspaceRepository.patchInboxSettings({ in_progress: true }))
      .catch((error) => {
        console.error('新增收件箱卡片失败', error)
        void reconcileCardFromStorage(card.id, true)
        ctx.showImportantNotice(localize('收件箱卡片保存失败，请重试', 'The inbox card could not be saved. Please try again.'))
      })
    ctx.setInlineEditingCardField('title')
    ctx.setInlineEditingCardId(card.id)
  }

  function saveBoard(): void {
    const title = ctx.editingBoard?.title.trim()
    if (!title || !ctx.editingBoard || !ctx.state) return
    if (ctx.editingBoard.id) {
      updateBoard(ctx.editingBoard.id, (board) => ({ ...board, title, titleAutoGenerated: false }))
    } else {
      const board: Board = {
        id: uid(), projectId: ctx.activeProjectId || ctx.activeProjects[0]?.id || '', title, titleAutoGenerated: false,
        color: COLORS[ctx.state.boards.length % COLORS.length], sort: ctx.state.boards.length,
        status: 'active', statusChangedAt: null, height: null, executionMode: 'parallel', focusMinutes: 0, pomodoroCount: 0, filter: { ...DEFAULT_FILTER }, cards: []
      }
      ctx.setState({
        ...ctx.state,
        boards: [...ctx.state.boards, board],
        incrementalPersistenceVersion: (ctx.state.incrementalPersistenceVersion || 0) + 1
      })
      const { cards: _cards, ...metadata } = board
      void workspaceRepository.createBoard(metadata).catch((error) => console.error('新增看板失败', error))
    }
    ctx.setEditingBoard(null)
  }

  function addProject(titleValue: string, autoGenerated = false): string | null {
    const title = titleValue.trim()
    if (!title || !ctx.state) return null
    if (!ctx.purchaseStatus.isPro && countWorkspaceProjects(ctx.state) >= FREE_PROJECT_LIMIT) {
      projectQuotaNotice()
      return null
    }
    const now = new Date().toISOString()
    const project: Project = {
      id: uid(), title, titleAutoGenerated: autoGenerated, color: COLORS[ctx.state.projects.length % COLORS.length], sort: ctx.state.projects.length,
      focusMinutes: 0, pomodoroCount: 0,
      createdAt: now, updatedAt: now, deletedAt: null, archivedAt: null
    }
    const inbox: Board = {
      id: projectInboxBoardId(project.id), projectId: project.id, status: 'active', statusChangedAt: null,
      title: INBOX_BOARD_TITLE, titleAutoGenerated: true, color: '#aeb1b9', sort: -1, height: null,
      executionMode: 'parallel', focusMinutes: 0, pomodoroCount: 0, filter: { ...INBOX_FILTER }, cards: []
    }
    ctx.setState({
      ...ctx.state,
      projects: [...ctx.state.projects, project],
      boards: [...ctx.state.boards, inbox],
      lastProjectId: project.id,
      incrementalPersistenceVersion: (ctx.state.incrementalPersistenceVersion || 0) + 1
    })
    const { cards: _cards, ...inboxMetadata } = inbox
    void workspaceRepository.createProject(project)
      .then(() => workspaceRepository.createBoard(inboxMetadata))
      .then(() => workspaceRepository.saveNavigation(project.id, ctx.state!.lastView))
      .catch((error) => {
        console.error('新增项目失败', error)
        ctx.showImportantNotice(localize('项目保存失败，请重试', 'The project could not be saved. Please try again.'))
      })
    ctx.setActiveProjectId(project.id)
    return project.id
  }

  function selectActiveProject(projectId: string): void {
    const nextProjectId = ctx.activeProjectId === projectId ? null : projectId
    // Project selection is urgent navigation. Putting it in a transition lets
    // large kanban/card hydration work delay the click itself.
    ctx.setActiveProjectId(nextProjectId)
  }

  function renameProject(projectId: string, titleValue: string): void {
    const title = titleValue.trim()
    if (!title) return
    const updatedAt = new Date().toISOString()
    const project = ctx.state?.projects.find((candidate) => candidate.id === projectId)
    if (!project) return
    const nextProject = { ...project, title, titleAutoGenerated: false, updatedAt }
    ctx.setState((current) => current ? {
      ...current,
      projects: current.projects.map((candidate) => candidate.id === projectId ? nextProject : candidate),
      incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1
    } : current)
    void workspaceRepository.patchProject(projectId, { title, titleAutoGenerated: false }).catch((error) => console.error('重命名项目失败', error))
  }

  function setProjectDeleted(projectId: string, deleted: boolean): void {
    const updatedAt = new Date().toISOString()
    const currentProject = ctx.state?.projects.find((project) => project.id === projectId)
    const archivedAt = deleted ? null : currentProject?.archivedAt || null
    void workspaceRepository.saveProjectLifecycle(projectId, archivedAt, deleted ? updatedAt : null).catch((error) => {
      console.error('保存项目状态失败', error)
      ctx.showImportantNotice(localize('项目状态保存失败，请重试', 'The project status could not be saved. Please try again.'))
    })
    ctx.setState((current) => {
      if (!current) return current
      const deferredProjectIds = deleted
        ? [...new Set([...(current.deferredProjectIds || []), projectId])]
        : current.deferredProjectIds
      return {
        ...current,
        focus: deleted && focusBelongsToProject(current, projectId) ? null : current.focus,
        lastProjectId: deleted && current.lastProjectId === projectId ? null : current.lastProjectId,
        projects: current.projects.map((project) => project.id === projectId
          ? { ...project, deletedAt: deleted ? updatedAt : null, archivedAt: deleted ? null : project.archivedAt, updatedAt }
          : project),
        boards: deleted ? current.boards.filter((board) => board.projectId !== projectId) : current.boards,
        deferredProjectIds
      }
    })
    if (deleted && ctx.activeProjectId === projectId) ctx.setActiveProjectId(null)
  }

  function archiveProject(projectId: string): void {
    const updatedAt = new Date().toISOString()
    void workspaceRepository.saveProjectLifecycle(projectId, updatedAt, null).catch((error) => {
      console.error('保存项目归档状态失败', error)
      ctx.showImportantNotice(localize('项目归档状态保存失败，请重试', 'The project archive state could not be saved. Please try again.'))
    })
    ctx.setState((current) => current ? {
      ...current,
      focus: focusBelongsToProject(current, projectId) ? null : current.focus,
      lastProjectId: current.lastProjectId === projectId ? null : current.lastProjectId,
      projects: current.projects.map((project) => project.id === projectId
        ? { ...project, archivedAt: updatedAt, deletedAt: null, updatedAt }
        : project),
      boards: current.boards.filter((board) => board.projectId !== projectId),
      deferredProjectIds: [...new Set([...(current.deferredProjectIds || []), projectId])]
    } : current)
    if (ctx.activeProjectId === projectId) ctx.setActiveProjectId(null)
  }

  function reorderProjects(draggedId: string, targetId: string): void {
    if (draggedId === targetId) return
    ctx.setState((current) => {
      if (!current) return current
      const projects = [...current.projects].sort((a, b) => a.sort - b.sort)
      const from = projects.findIndex((project) => project.id === draggedId)
      const to = projects.findIndex((project) => project.id === targetId)
      if (from < 0 || to < 0) return current
      const [moving] = projects.splice(from, 1)
      projects.splice(to, 0, moving)
      const updatedAt = new Date().toISOString()
      const reordered = projects.map((project, sort) => ({ ...project, sort, updatedAt }))
      void Promise.all(reordered.map((project) => workspaceRepository.patchProject(project.id, { sort: project.sort })))
        .catch((error) => console.error('保存项目顺序失败', error))
      return {
        ...current,
        projects: reordered,
        incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1
      }
    })
  }

  function reorderBoards(draggedId: string, targetId: string, persist = false): void {
    if (draggedId === targetId) return
    const moving = ctx.state?.boards.find((board) => board.id === draggedId)
    if (!moving) return
    const siblings = (ctx.state?.boards || [])
      .filter((board) => board.id !== draggedId && !isInboxBoardId(board.id) && board.status === 'active' && board.projectId === moving.projectId)
      .sort((left, right) => left.sort - right.sort || left.id.localeCompare(right.id))
    const targetIndex = siblings.findIndex((board) => board.id === targetId)
    if (targetIndex < 0) return
    const sort = targetIndex === 0
      ? siblings[0].sort - 1
      : (siblings[targetIndex - 1].sort + siblings[targetIndex].sort) / 2
    const nextBoard = { ...moving, sort }
    ctx.setState((current) => current ? {
      ...current,
      boards: current.boards.map((board) => board.id === draggedId ? nextBoard : board),
      incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1
    } : current)
    if (persist) {
      void workspaceRepository.patchBoard(nextBoard.id, { sort: nextBoard.sort }).catch((error) => console.error('保存看板顺序失败', error))
    }
  }

  function previewBoardOrder(targetId: string): void {
    const draggedId = ctx.dragBoardIdRef.current
    if (!draggedId || draggedId === targetId || ctx.dragBoardTargetIdRef.current === targetId) return
    ctx.dragBoardTargetIdRef.current = targetId
    ctx.setDragBoardTargetId(targetId)
    reorderBoards(draggedId, targetId)
  }

  function dropBoard(draggedId: string, targetId: string): void {
    if (draggedId && draggedId !== targetId) reorderBoards(draggedId, targetId, true)
    finishBoardDrag()
  }

  function finishBoardDrag(): void {
    ctx.dragBoardIdRef.current = null
    ctx.dragBoardTargetIdRef.current = null
    ctx.setDragBoardId(null)
    ctx.setDragBoardTargetId(null)
  }

  function setBoardStatus(boardId: string, status: BoardStatus): void {
    const currentBoard = ctx.state?.boards.find((board) => board.id === boardId)
    const currentProject = currentBoard && ctx.state?.projects.find((project) => project.id === currentBoard.projectId)
    // A child cannot become effectively active while its project is still
    // archived or deleted. Keep the board's own lifecycle untouched until the
    // parent is restored so independent archive/delete state remains lossless.
    if (status === 'active' && currentBoard && currentProject && (currentProject.archivedAt || currentProject.deletedAt)) return
    if (ctx.state && currentBoard && currentBoard.status === 'deleted' && status !== 'deleted') {
      const restoringCount = currentBoard.cards.filter(countsTowardCardQuota).length
      if (!hasCardCapacity(ctx.state, currentBoard.projectId, restoringCount)) {
        cardQuotaNotice()
        return
      }
    }
    ctx.setFilterBoardId(null)
    const resumedAt = new Date()
    const current = ctx.state
    const board = current?.boards.find((candidate) => candidate.id === boardId)
    if (!current || !board) return
    const resumedBoard = status === 'active'
      ? resumeBoardRepeatSchedules(board, board.statusChangedAt, resumedAt)
      : board
    const updatedBoard = { ...resumedBoard, status, statusChangedAt: status === 'active' ? null : resumedAt.toISOString() }
    const next = {
      ...current,
      focus: status !== 'active' && focusBelongsToBoard(current, boardId) ? null : current.focus,
      boards: current.boards.map((candidate) => candidate.id === boardId ? updatedBoard : candidate)
    }
    const result = status === 'active' ? expandRepeatCards(next, resumedAt, new Set([boardId])) : next
    const finalBoard = result.boards.find((candidate) => candidate.id === boardId) || updatedBoard
    const beforeCardsById = new Map(board.cards.map((card) => [card.id, card]))
    const changedCards = finalBoard.cards.filter((card) => beforeCardsById.get(card.id) !== card)
    ctx.setState({
      ...result,
      incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1
    })
    persistChangedCards(beforeCardsById, changedCards, '保存看板恢复后的重复规则失败')
    void workspaceRepository.patchBoard(boardId, boardMutationPatchBetween(board, finalBoard))
      .catch((error) => console.error('保存看板状态失败', error))
  }

  function restoreProject(projectId: string): void {
    const currentProject = ctx.state?.projects.find((project) => project.id === projectId)
    if (ctx.state && currentProject?.deletedAt && !ctx.purchaseStatus.isPro && countWorkspaceProjects(ctx.state) >= FREE_PROJECT_LIMIT) {
      projectQuotaNotice()
      return
    }
    const resumedAt = new Date()
    const updatedAt = resumedAt.toISOString()
    void workspaceRepository.saveProjectLifecycle(projectId, null, null).catch((error) => {
      console.error('保存项目恢复状态失败', error)
      ctx.showImportantNotice(localize('项目恢复状态保存失败，请重试', 'The restored project state could not be saved. Please try again.'))
    })
    const current = ctx.state
    const project = current?.projects.find((candidate) => candidate.id === projectId)
    if (!current || !project) return
    const pausedAt = project.deletedAt || project.archivedAt
    const resumedBoardIds = new Set(current.boards
      .filter((board) => board.projectId === projectId && board.status === 'active')
      .map((board) => board.id))
    const resumed = {
      ...current,
      projects: current.projects.map((candidate) => candidate.id === projectId
        ? { ...candidate, deletedAt: null, archivedAt: null, updatedAt }
        : candidate),
      boards: current.boards.map((board) => resumedBoardIds.has(board.id)
        ? resumeBoardRepeatSchedules(board, pausedAt, resumedAt)
        : board),
      // Archiving/deleting a project deliberately evicts its kanban shells
      // and card pages from renderer memory. Restoring the project must make
      // that scope discoverable again; otherwise the project looks empty even
      // though its kanbans and cards are still present in SQLite.
      deferredProjectIds: (current.deferredProjectIds || []).filter((id) => id !== projectId),
      backgroundProjectIds: [...new Set([...(current.backgroundProjectIds || []), projectId])]
    }
    const result = resumedBoardIds.size ? expandRepeatCards(resumed, resumedAt, resumedBoardIds) : resumed
    const previousCards = new Map(current.boards
      .filter((board) => resumedBoardIds.has(board.id))
      .flatMap((board) => board.cards.map((card) => [card.id, card] as const)))
    const changedCards = result.boards
      .filter((board) => resumedBoardIds.has(board.id))
      .flatMap((board) => board.cards)
      .filter((card) => previousCards.get(card.id) !== card)
    ctx.setState({
      ...result,
      incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1
    })
    persistChangedCards(previousCards, changedCards, '保存项目恢复后的重复规则失败')
  }

  function restoreCard(cardId: string): void {
    const sourceBoard = ctx.state?.boards.find((board) => board.cards.some((card) => card.id === cardId))
    if (ctx.state && sourceBoard && sourceBoard.status !== 'deleted') {
      const restoringIds = new Set<string>([cardId])
      let found = true
      while (found) {
        found = false
        for (const card of sourceBoard.cards) {
          if (card.parentId && restoringIds.has(card.parentId) && !restoringIds.has(card.id)) {
            restoringIds.add(card.id)
            found = true
          }
        }
      }
      const restoringCount = sourceBoard.cards.filter((card) => restoringIds.has(card.id) && card.status === 'deleted' && !card.repeatInstance).length
      if (!hasCardCapacity(ctx.state, sourceBoard.projectId, restoringCount)) {
        cardQuotaNotice()
        return
      }
    }
    const resumedAt = new Date()
    const updatedAt = resumedAt.toISOString()
    const current = ctx.state
    if (!current) return
    const restoring = current.boards.flatMap((board) => board.cards).find((card) => card.id === cardId)
    if (!restoring || (restoring.status !== 'deleted' && restoring.lifecycleStatus !== 'archived' && !restoring.noteArchivedAt)) return
    if (restoring.status !== 'deleted') {
      const restored = { ...restoring, lifecycleStatus: 'normal' as const, noteArchivedAt: null, updatedAt }
      ctx.setState({
        ...current,
        boards: current.boards.map((board) => ({ ...board, cards: board.cards.map((card) => card.id === cardId
          ? restored : card) })),
        incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1
      })
      void workspaceRepository.restoreEntity('card', restored.id).catch((error) => {
        console.error('保存卡片恢复状态失败', error)
        ctx.showImportantNotice(localize('卡片恢复失败，请重试', 'The card could not be restored. Please try again.'))
      })
      return
    }
    const isRepeatRoot = restoring.repeatEnabled
    const allCards = current.boards.flatMap((board) => board.cards)
    const branchIds = new Set<string>([cardId])
    let addedDescendant = true
    while (addedDescendant) {
      addedDescendant = false
      for (const card of allCards) {
        if (card.parentId && branchIds.has(card.parentId) && !branchIds.has(card.id)) {
          branchIds.add(card.id)
          addedDescendant = true
        }
      }
    }
    let nextRepeatStart: string | null = restoring.repeatStart
    if (isRepeatRoot) {
      const anchor = new Date(restoring.repeatStart || restoring.dueAt || restoring.createdAt)
      if (Number.isFinite(anchor.getTime())) {
        nextRepeatStart = dateTimeInputValue(nextRepeatOccurrence(restoring, anchor, resumedAt))
      }
    }
    const pausedAt = restoring.statusChangedAt ? new Date(restoring.statusChangedAt).getTime() : Number.NaN
    const removedIds: string[] = []
    const next = {
      ...current,
      boards: current.boards.map((board) => ({
        ...board,
        cards: board.cards
          .filter((card) => {
            const remove = Boolean(isRepeatRoot && card.parentId === cardId && card.repeatInstance
              && (card.status === 'in_progress' || (card.status === 'deleted'
                && card.statusChangedAt === restoring.statusChangedAt && card.statusBeforeDelete === 'in_progress'))
              && card.triggerAt && Number.isFinite(pausedAt)
              && new Date(card.triggerAt).getTime() > pausedAt
              && new Date(card.triggerAt).getTime() <= resumedAt.getTime())
            if (remove) removedIds.push(card.id)
            return !remove
          })
          .map((card) => {
            if (card.id === cardId) return {
              ...card,
              status: card.statusBeforeDelete || 'in_progress',
              lifecycleStatus: 'normal' as const,
              executionStatus: card.statusBeforeDelete === 'abandoned' ? 'paused' as const : card.statusBeforeDelete || 'in_progress',
              statusBeforeDelete: null,
              statusChangedAt: null,
              repeatStart: isRepeatRoot ? nextRepeatStart : card.repeatStart,
              dueAt: isRepeatRoot ? null : card.dueAt,
              updatedAt
            }
            if (branchIds.has(card.id) && card.status === 'deleted'
              && card.statusChangedAt === restoring.statusChangedAt) return {
              ...card,
              status: card.statusBeforeDelete || 'in_progress',
              lifecycleStatus: 'normal' as const,
              executionStatus: card.statusBeforeDelete === 'abandoned' ? 'paused' as const : card.statusBeforeDelete || 'in_progress',
              statusBeforeDelete: null,
              statusChangedAt: null,
              updatedAt
            }
            return card
          })
      }))
    }
    const result = isRepeatRoot ? expandRepeatCards(next, resumedAt) : next
    const previousById = new Map(allCards.map((card) => [card.id, card]))
    const changedCards = result.boards.flatMap((board) => board.cards)
      .filter((card) => previousById.get(card.id) !== card)
    ctx.setState({
      ...result,
      incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1
    })
    persistChangedCards(previousById, changedCards, '保存卡片恢复结果失败')
    if (removedIds.length) void workspaceRepository.deleteCards(removedIds)
      .catch((error) => console.error('保存卡片恢复结果失败', error))
  }

  function restoreTag(tagId: string): void {
    const updatedAt = new Date().toISOString()
    const tag = ctx.state?.tags.find((candidate) => candidate.id === tagId)
    if (!tag) return
    const restored = { ...tag, deletedAt: null, updatedAt }
    ctx.setState((current) => current ? {
      ...current,
      tags: current.tags.map((candidate) => candidate.id === tagId ? restored : candidate),
      incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1
    } : current)
    void workspaceRepository.restoreEntity('tag', tagId).catch((error) => console.error('恢复 Tag 失败', error))
  }

  function permanentlyDelete(type: DataManagementItem['type'], id: string): void {
    if (!ctx.state) return
    let nextState: BoardState
    if (type === '项目') {
      const removedCardIds = new Set(ctx.state.boards.filter((board) => board.projectId === id).flatMap((board) => board.cards).map((card) => card.id))
      nextState = {
        ...ctx.state,
        focus: ctx.state.focus && ((ctx.state.focus.targetType === 'project' && ctx.state.focus.cardId === id)
          || (ctx.state.focus.targetType === 'board' && ctx.state.boards.some((board) => board.projectId === id && board.id === ctx.state?.focus?.cardId))
          || ((ctx.state.focus.targetType || 'card') === 'card' && removedCardIds.has(ctx.state.focus.cardId))) ? null : ctx.state.focus,
        lastProjectId: ctx.state.lastProjectId === id ? null : ctx.state.lastProjectId,
        projects: ctx.state.projects.filter((project) => project.id !== id),
        boards: ctx.state.boards.filter((board) => board.projectId !== id)
      }
      if (ctx.activeProjectId === id) ctx.setActiveProjectId(null)
    } else if (type === '看板') {
      const removedCardIds = new Set(ctx.state.boards.find((board) => board.id === id)?.cards.map((card) => card.id) || [])
      nextState = {
        ...ctx.state,
        focus: ctx.state.focus && ((ctx.state.focus.targetType === 'board' && ctx.state.focus.cardId === id)
          || ((ctx.state.focus.targetType || 'card') === 'card' && removedCardIds.has(ctx.state.focus.cardId))) ? null : ctx.state.focus,
        boards: ctx.state.boards.filter((board) => board.id !== id)
      }
    } else if (type === 'Tag') {
      const removedTag = ctx.state.tags.find((tag) => tag.id === id)
      const updatedAt = new Date().toISOString()
      nextState = {
        ...ctx.state,
        tags: ctx.state.tags.filter((tag) => tag.id !== id).map((tag) => tag.parentId === id
          ? { ...tag, parentId: removedTag?.parentId || null, updatedAt }
          : tag),
        boards: ctx.state.boards.map((board) => ({
          ...board,
          cards: board.cards.map((card) => card.tagIds.includes(id)
            ? { ...card, tagIds: card.tagIds.filter((tagId) => tagId !== id), updatedAt }
            : card)
        })),
        tagViewSettings: Object.fromEntries(Object.entries(ctx.state.tagViewSettings).map(([projectId, settings]) => [projectId, {
          ...settings,
          views: settings.views.map((view) => ({ ...view, categoryTagIds: view.categoryTagIds.filter((tagId) => tagId !== id) }))
        }])),
        pageFilterSettings: {
          ...ctx.state.pageFilterSettings,
          selectedTagId: ctx.state.pageFilterSettings.selectedTagId === id ? null : ctx.state.pageFilterSettings.selectedTagId
        }
      }
      if (ctx.selectedTagId === id) ctx.setSelectedTagId(null)
    } else if (type === '习惯') {
      nextState = ctx.state
    } else {
      const deleteIds = new Set<string>([id])
      const sourceBoard = ctx.boardsById.get(ctx.boardIdByCardId.get(id) || '')
      const sourceCards = sourceBoard?.cards || []
      let changed = true
      while (changed) {
        changed = false
        for (const card of sourceCards) {
          if (card.parentId && deleteIds.has(card.parentId) && !deleteIds.has(card.id)) {
            deleteIds.add(card.id)
            changed = true
          }
        }
      }
      nextState = {
        ...ctx.state,
        focus: ctx.state.focus && (ctx.state.focus.targetType || 'card') === 'card' && deleteIds.has(ctx.state.focus.cardId) ? null : ctx.state.focus,
        boards: ctx.state.boards.map((board) => board.id === sourceBoard?.id
          ? { ...board, cards: board.cards.filter((card) => !deleteIds.has(card.id)) }
          : board)
      }
    }
    const persistedState = {
      ...nextState,
      incrementalPersistenceVersion: (ctx.state.incrementalPersistenceVersion || 0) + 1
    }
    ctx.setState(persistedState)
    const storageType = type === '项目' ? 'project' : type === '看板' ? 'board' : type === '习惯' ? 'habit' : type === 'Tag' ? 'tag' : 'card'
    void workspaceRepository.permanentlyDelete(storageType, id).then(async () => {
      if (type === 'Tag') {
        await workspaceRepository.patchViewSettings(persistedState.tagViewSettings)
        await workspaceRepository.savePageNavigation({ selectedTagId: persistedState.pageFilterSettings.selectedTagId })
      }
      if (type === '项目') await workspaceRepository.saveNavigation(persistedState.lastProjectId, persistedState.lastView)
    }).catch((error) => {
      console.error('彻底删除失败', error)
      ctx.showImportantNotice(localize('永久删除失败，请重试', 'Permanent deletion failed. Please try again.'))
    })
  }

  function toggleCollapse(cardId: string): void {
    ctx.setCollapsed((current) => {
      const next = new Set(current); if (next.has(cardId)) next.delete(cardId); else next.add(cardId); return next
    })
  }

  function setChildDisplaySelection(cardId: string, display: ChildDisplay): void {
    ctx.setChildDisplaySelections((current) => ({ ...current, [cardId]: display }))
  }

  function addTag(parentId: string | null, titleValue: string, autoGenerated = false): string | null {
    if (!ctx.state) return null
    let depth = 1
    let parent = parentId ? ctx.state.tags.find((tag) => tag.id === parentId) : undefined
    while (parent?.parentId) {
      depth += 1
      parent = ctx.state.tags.find((tag) => tag.id === parent?.parentId)
    }
    if (parentId && depth >= 3) {
      void showAppAlert({ title: localize('无法新增子 Tag', 'Cannot add child tag'), message: localize('Tag 最多支持三级，不能继续新增子 Tag。', 'Tags support up to three levels.') })
      return null
    }
    const title = titleValue.trim()
    if (!title) return null
    const timestamp = new Date().toISOString()
    const tag: CardTag = {
      id: uid(), title, titleAutoGenerated: autoGenerated, parentId,
      sort: ctx.state.tags.filter((item) => item.parentId === parentId).length,
      createdAt: timestamp, updatedAt: timestamp, deletedAt: null
    }
    ctx.setState((current) => current ? {
      ...current,
      tags: [...current.tags, tag],
      incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1
    } : current)
    void workspaceRepository.createTag(tag).catch((error) => console.error('新增 Tag 失败', error))
    ctx.setSelectedTagId(tag.id)
    return tag.id
  }

  function renameTag(tagId: string, titleValue: string): void {
    const title = titleValue.trim()
    if (!title) return
    const updatedAt = new Date().toISOString()
    const tag = ctx.state?.tags.find((candidate) => candidate.id === tagId)
    if (!tag) return
    const renamed = { ...tag, title, titleAutoGenerated: false, updatedAt }
    ctx.setState((current) => current ? {
      ...current,
      tags: current.tags.map((candidate) => candidate.id === tagId ? renamed : candidate),
      incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1
    } : current)
    void workspaceRepository.patchTag(tagId, { title, titleAutoGenerated: false }).catch((error) => console.error('重命名 Tag 失败', error))
  }

  async function deleteTag(tagId: string): Promise<void> {
    if (!ctx.state) return
    const tag = ctx.state.tags.find((item) => item.id === tagId)
    const impact = await workspaceRepository.loadPermanentDeletionImpact('tag', tagId)
    if (!tag || !await showAppConfirm({
      title: localize('确认取消 Tag', 'Confirm canceling tag'),
      message: formatLocalized('“{tag}”将移到已取消，卡片关联会保留，恢复 Tag 后自动恢复显示。\n\n{boards}\n{cards}', '“{tag}” will be moved to Canceled. Card associations are preserved and reappear when the tag is restored.\n\n{boards}\n{cards}', {
        tag: localizeGeneratedName(tag.title, tag.titleAutoGenerated), boards: boardListDescription(impact), cards: cardCountDescription(impact)
      }),
      confirmLabel: localize('取消', 'Cancel tag'),
      danger: true,
      verificationText: impact.totalCardCount > 10 ? localizeGeneratedName(tag.title, tag.titleAutoGenerated) : undefined
    })) return
    const updatedAt = new Date().toISOString()
    const deletedTag = { ...tag, deletedAt: updatedAt, updatedAt }
    ctx.setState((current) => current ? {
      ...current,
      tags: current.tags.map((item) => item.id === tagId ? deletedTag : item),
      incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1
    } : current)
    void workspaceRepository.patchTag(tagId, { deletedAt: updatedAt }).catch((error) => console.error('删除 Tag 失败', error))
    if (ctx.selectedTagId === tagId) ctx.setSelectedTagId(null)
  }

  function reorderTags(draggedId: string, targetId: string): void {
    if (draggedId === targetId) return
    ctx.setState((current) => {
      if (!current) return current
      const dragged = current.tags.find((tag) => tag.id === draggedId && !tag.deletedAt)
      const target = current.tags.find((tag) => tag.id === targetId && !tag.deletedAt)
      if (!dragged || !target || dragged.parentId !== target.parentId) return current
      const siblings = current.tags.filter((tag) => !tag.deletedAt && tag.parentId === dragged.parentId).sort((left, right) => left.sort - right.sort)
      const from = siblings.findIndex((tag) => tag.id === draggedId)
      const to = siblings.findIndex((tag) => tag.id === targetId)
      if (from < 0 || to < 0) return current
      const [moving] = siblings.splice(from, 1)
      siblings.splice(to, 0, moving)
      const updatedAt = new Date().toISOString()
      const reordered = new Map(siblings.map((tag, sort) => [tag.id, { ...tag, sort, updatedAt }]))
      const tags = current.tags.map((tag) => reordered.get(tag.id) || tag)
      void Promise.all([...reordered.values()].map((tag) => workspaceRepository.patchTag(tag.id, { sort: tag.sort })))
        .catch((error) => console.error('保存 Tag 顺序失败', error))
      return {
        ...current,
        tags,
        incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1
      }
    })
  }

  async function confirmCardCanStart(cardId: string): Promise<{ allowed: boolean; forceTimeIds: Set<string> }> {
    const snapshot = await loadExecutionSnapshot(cardId)
    if (!snapshot) return { allowed: false, forceTimeIds: new Set() }
    const blockers = cardStartBlockersFromExecutionContext(snapshot.state, snapshot.context, cardId)
    const dependencies = blockers.filter((blocker) => blocker.kind === 'dependency')
    if (dependencies.length) {
      await showAppAlert({
        title: localize('卡片仍在等待', 'Card is still waiting'),
        message: formatLocalized('当前卡片仍在等待其他任务，无法设为进行中。\n请先完成原来的卡片或者调整顺序。\n\n{details}', 'This card is waiting on other tasks and cannot be set to In progress.\nComplete the earlier cards or change their order first.\n\n{details}', { details: dependencies.map((blocker) => blocker.message).join('\n') })
      })
      return { allowed: false, forceTimeIds: new Set() }
    }
    const timeBlockers = blockers.filter((blocker) => blocker.kind === 'time')
    if (!timeBlockers.length) return { allowed: true, forceTimeIds: new Set() }
    if (!await showAppConfirm({
      title: localize('开始时间尚未到达', 'Start time has not arrived'),
      message: formatLocalized('{details}\n\n强制开始会把开始时间改为当前时间。', '{details}\n\nStarting now will change the start time to the current time.', { details: timeBlockers.map((blocker) => blocker.message).join('\n') }),
      confirmLabel: localize('强制开始', 'Start now')
    })) {
      return { allowed: false, forceTimeIds: new Set() }
    }
    const forceTimeIds = new Set<string>()
    const cards = snapshot.board.cards
    let current = cards.find((card) => card.id === cardId)
    while (current) {
      if (current.availableAt && new Date(current.availableAt).getTime() > Date.now()) forceTimeIds.add(current.id)
      current = current.parentId ? cards.find((card) => card.id === current?.parentId) : undefined
    }
    return { allowed: true, forceTimeIds }
  }

  async function cycleCardStatus(card: BoardCard): Promise<void> {
    let forceTimeIds = new Set<string>()
    const executionSnapshot = card.status === 'in_progress' ? await loadExecutionSnapshot(card.id) : null
    const exactCard = executionSnapshot?.card || card
    const waitingBlockers = executionSnapshot
      ? cardStartBlockersFromExecutionContext(executionSnapshot.state, executionSnapshot.context, card.id)
      : []
    const isWaiting = waitingBlockers.length > 0
    if (isWaiting) {
      const choice = await showAppChoice({
        title: localize('卡片正在等待', 'Card is waiting'),
        message: formatLocalized('等待原因：\n{reasons}', 'Waiting because:\n{reasons}', {
          reasons: waitingBlockers.length
            ? waitingBlockers.map((blocker) => `• ${blocker.message}`).join('\n')
            : `• ${localize('等待条件尚未解除', 'A waiting condition is still active')}`
        }),
        choices: [
          { label: localize('取消', 'Cancel'), value: 'cancel' },
          { label: localize('现在执行', 'Start now'), value: 'start-now', primary: true },
          { label: localize('强行完成', 'Complete anyway'), value: 'complete' }
        ]
      })
      if (choice === 'start-now') {
        const currentState = executionSnapshot?.state || ctx.state
        const board = executionSnapshot?.board || currentState?.boards.find((candidate) => candidate.id === card.boardId)
        if (!currentState || !board) return
        const now = new Date()
        const updatedAt = now.toISOString()
        const availableAt = dateTimeInputValue(new Date(now.getTime() - 60_000))
        const timeIds = new Set<string>()
        const sortById = new Map<string, number>()
        const chain: BoardCard[] = []
        const visited = new Set<string>()
        let current: BoardCard | undefined = board.cards.find((candidate) => candidate.id === exactCard.id)
        while (current && !visited.has(current.id)) {
          visited.add(current.id)
          chain.push(current)
          if (current.availableAt && new Date(current.availableAt).getTime() > now.getTime()) timeIds.add(current.id)
          current = current.parentId ? board.cards.find((candidate) => candidate.id === current?.parentId) : undefined
        }
        if (waitingBlockers.some((blocker) => blocker.kind === 'dependency')) {
          for (const item of chain) {
            const parent = item.parentId ? board.cards.find((candidate) => candidate.id === item.parentId) : undefined
            const sequential = parent ? parent.childMode === 'serial' : board.executionMode === 'serial'
            if (!sequential) continue
            const siblings = board.cards.filter((candidate) => candidate.parentId === item.parentId && candidate.status !== 'deleted')
            const firstSort = siblings.reduce((minimum, candidate) => Math.min(minimum, candidate.sort), item.sort)
            if (item.sort > firstSort) sortById.set(item.id, firstSort - 1)
          }
        }
        const changedIds = new Set([...timeIds, ...sortById.keys()])
        if (changedIds.size) {
          const changedCards = board.cards.filter((item) => changedIds.has(item.id)).map((item) => ({
            ...item,
            ...(timeIds.has(item.id) ? { availableAt } : {}),
            ...(sortById.has(item.id) ? { sort: sortById.get(item.id)! } : {}),
            updatedAt
          }))
          const changedById = new Map(changedCards.map((item) => [item.id, item]))
          ctx.onCardStatusChanged(card.id, ctx.cardFilterStatus(currentState, card))
          ctx.setState((latest) => latest ? {
            ...latest,
            boards: latest.boards.map((candidate) => candidate.id === board.id
              ? { ...candidate, cards: candidate.cards.map((item) => changedById.get(item.id) || item) }
              : candidate),
            incrementalPersistenceVersion: (latest.incrementalPersistenceVersion || 0) + 1
          } : latest)
          if (timeIds.size) for (const item of changedCards) {
            if (!timeIds.has(item.id)) continue
            const source = board.cards.find((candidate) => candidate.id === item.id)
            if (source) persistCardPatch(source, { availableAt: item.availableAt })
          }
          if (sortById.size) void workspaceRepository.saveCardPositions(changedCards.filter((item) => sortById.has(item.id)).map((item) => ({
            id: item.id, boardId: item.boardId, parentId: item.parentId, sort: item.sort
          }))).catch((error) => console.error('保存立即执行顺序失败', error))
        }
        const hasTimeBlocker = waitingBlockers.some((blocker) => blocker.kind === 'time')
        const hasDependencyBlocker = waitingBlockers.some((blocker) => blocker.kind === 'dependency')
        const message = timeIds.size && sortById.size
          ? localize('已将开始时间改为当前时间前一分钟，并移到顺序队列第一位。', 'The start time was changed to one minute ago and the card was moved to the front of its sequential queue.')
          : timeIds.size
            ? localize('已将开始时间改为当前时间前一分钟。', 'The start time was changed to one minute ago.')
            : sortById.size
              ? localize('已将卡片移到顺序队列第一位。', 'The card was moved to the front of its sequential queue.')
              : hasDependencyBlocker
                ? localize('当前依赖无法通过调整顺序解除，请检查父卡片状态。', 'The current dependency cannot be cleared by reordering. Check the parent card status.')
                : hasTimeBlocker
                  ? localize('开始时间已经到达，无需调整。', 'The start time has already arrived; no change was needed.')
                  : localize('卡片已可以执行。', 'The card is ready to run.')
        ctx.showImportantNotice(message)
        ctx.setNow(Date.now())
        return
      }
      if (choice !== 'complete') return
      ctx.onCardStatusChanged(card.id, ctx.state ? ctx.cardFilterStatus(ctx.state, card) : card.status)
      await updateCard(card.id, { status: 'done' }, card)
      return
    }
    if (card.status !== 'in_progress') {
      const result = await confirmCardCanStart(card.id)
      if (!result.allowed) return
      forceTimeIds = result.forceTimeIds
    }
    const nextStatus = card.status === 'in_progress' ? 'done' as const : 'in_progress' as const
    if (forceTimeIds.size) {
      const updatedAt = new Date().toISOString()
      const affectedBoardIds = new Set([...forceTimeIds].map((id) => ctx.boardIdByCardId.get(id)).filter((id): id is string => Boolean(id)))
      ctx.setState((current) => current ? { ...current, boards: current.boards.map((board) => affectedBoardIds.has(board.id) ? { ...board,
        cards: board.cards.map((item) => forceTimeIds.has(item.id)
          ? { ...item, availableAt: dateTimeInputValue(new Date()), updatedAt } : item)
      } : board) } : current)
    }
    ctx.onCardStatusChanged(card.id, ctx.state ? ctx.cardFilterStatus(ctx.state, card) : card.status)
    await updateCard(card.id, { status: nextStatus }, card)
  }

  async function moveCard(cardId: string, targetBoardId: string, beforeId: string | null = null, explicitTargetParentId?: string | null, persist = true): Promise<void> {
    if (!ctx.state || cardId === beforeId) return
    let operationCardsById = ctx.cardsById
    let operationChildrenByParentId = ctx.childrenByParentId
    let moving = operationCardsById.get(cardId)
    let sourceBoard = ctx.boardsById.get(ctx.boardIdByCardId.get(cardId) || '')
    if (!moving) {
      const context = await workspaceRepository.loadCardContext(cardId)
      const authoritative = context?.board.cards.find((card) => card.id === cardId)
      if (!context || !authoritative) return
      moving = authoritative
      sourceBoard = context.board
      operationCardsById = new Map(ctx.cardsById)
      context.board.cards.forEach((card) => operationCardsById.set(card.id, card))
      operationChildrenByParentId = new Map(ctx.childrenByParentId)
      const parentIds = new Set(context.board.cards.map((card) => card.parentId).filter((id): id is string => Boolean(id)))
      for (const parentId of parentIds) operationChildrenByParentId.set(parentId,
        context.board.cards.filter((card) => card.parentId === parentId))
    }
    if (moving.repeatInstance) return
    const residentBranchComplete = (root: BoardCard): boolean => {
      const pending = [root]
      const visited = new Set<string>()
      while (pending.length) {
        const parent = pending.pop()!
        if (visited.has(parent.id)) continue
        visited.add(parent.id)
        const children = operationChildrenByParentId.get(parent.id) || []
        if ((parent.directChildCount || 0) > children.length) return false
        pending.push(...children)
      }
      return true
    }
    if (!sourceBoard || !residentBranchComplete(moving)) {
      const context = await workspaceRepository.loadCardContext(cardId)
      const authoritative = context?.board.cards.find((card) => card.id === cardId)
      if (!context || !authoritative || authoritative.repeatInstance) return
      sourceBoard = context.board
      moving = authoritative
      operationCardsById = new Map(ctx.cardsById)
      context.board.cards.forEach((card) => operationCardsById.set(card.id, card))
      operationChildrenByParentId = new Map(ctx.childrenByParentId)
      const contextParentIds = new Set(context.board.cards.map((card) => card.parentId).filter((id): id is string => Boolean(id)))
      for (const parentId of contextParentIds) operationChildrenByParentId.set(parentId,
        context.board.cards.filter((card) => card.parentId === parentId))
    }
    const sourceParentId = moving.parentId
    const movingIds = new Set<string>([cardId])
    const movingCards: BoardCard[] = [moving]
    const pendingDescendants = [cardId]
    while (pendingDescendants.length) {
      const currentId = pendingDescendants.pop()!
      for (const child of operationChildrenByParentId.get(currentId) || []) {
        if (movingIds.has(child.id)) continue
        movingIds.add(child.id)
        movingCards.push(child)
        pendingDescendants.push(child.id)
      }
    }
    if (beforeId && movingIds.has(beforeId)) return
    const targetBoard = ctx.state.boards.find((board) => board.id === targetBoardId)
    if (sourceBoard && targetBoard && sourceBoard.projectId !== targetBoard.projectId && targetBoard.id !== INBOX_BOARD_ID) {
      const movingCount = movingCards.filter(countsTowardCardQuota).length
      if (!hasCardCapacity(ctx.state, targetBoard.projectId, movingCount)) {
        cardQuotaNotice()
        return
      }
    }
    const beforeCandidate = beforeId ? operationCardsById.get(beforeId) : undefined
    const beforeCard = beforeCandidate?.boardId === targetBoardId ? beforeCandidate : undefined
    const targetParentId = explicitTargetParentId === undefined ? beforeCard?.parentId || null : explicitTargetParentId
    if (targetParentId && movingIds.has(targetParentId)) return
    const resolvedTargetParent = targetParentId ? operationCardsById.get(targetParentId) : undefined
    if (resolvedTargetParent?.repeatEnabled) return
    if (resolvedTargetParent && !canUseStructuralParent(resolvedTargetParent, cardTypeOf(moving))) {
      ctx.showImportantNotice(localize('笔记只能放在目录或其他笔记下面。', 'Notes can only be placed under a directory or another note.'))
      return
    }
    let targetParentDepth = 0
    let targetParent = targetParentId ? operationCardsById.get(targetParentId) : undefined
    const visitedParents = new Set<string>()
    while (targetParent && !visitedParents.has(targetParent.id)) {
      visitedParents.add(targetParent.id)
      targetParentDepth += 1
      targetParent = targetParent.parentId ? operationCardsById.get(targetParent.parentId) : undefined
    }
    let subtreeHeight = 1
    for (const descendant of movingCards) {
      let height = 1
      let current = descendant
      const visited = new Set<string>()
      while (current.id !== cardId && current.parentId && !visited.has(current.id)) {
        visited.add(current.id)
        height += 1
        const parent = operationCardsById.get(current.parentId)
        if (!parent || !movingIds.has(parent.id)) break
        current = parent
      }
      subtreeHeight = Math.max(subtreeHeight, height)
    }
    if (targetParentDepth + subtreeHeight > MAX_CARD_HIERARCHY_DEPTH) {
      ctx.showImportantNotice(formatLocalized('移动后会超过卡片层级的安全上限 {depth} 层。', 'Moving this card would exceed the {depth}-level hierarchy safety limit.', { depth: MAX_CARD_HIERARCHY_DEPTH }))
      return
    }
    const targetRemainingCards = targetBoard?.cards.filter((card) => !movingIds.has(card.id)) || []
    const targetSiblings = targetRemainingCards
      .filter((card) => card.parentId === targetParentId)
      .sort((left, right) => left.sort - right.sort || left.id.localeCompare(right.id))
    const targetBeforeIndex = beforeId ? targetSiblings.findIndex((card) => card.id === beforeId) : -1
    const rootSort = targetBeforeIndex >= 0
      ? targetBeforeIndex === 0
        ? targetSiblings[0].sort - 1
        : (targetSiblings[targetBeforeIndex - 1].sort + targetSiblings[targetBeforeIndex].sort) / 2
      : (targetSiblings[targetSiblings.length - 1]?.sort ?? -1) + 1
    const moved = movingCards.map((card) => ({
      ...card, boardId: targetBoardId,
      parentId: card.id === cardId ? targetParentId : card.parentId,
      sort: card.id === cardId ? rootSort : card.sort
    }))
    const nextBoards = ctx.state.boards.map((board) => {
      if (board.id !== sourceBoard?.id && board.id !== targetBoardId) return board
      const remaining = board.cards.filter((card) => !movingIds.has(card.id))
      if (board.id !== targetBoardId) return { ...board, cards: remaining }
      return { ...board, cards: [...remaining, ...moved] }
    })
    ctx.setState({
      ...ctx.state,
      boards: nextBoards,
      incrementalPersistenceVersion: (ctx.state.incrementalPersistenceVersion || 0) + 1
    })
    ctx.onCardHierarchyChanged([sourceParentId, targetParentId])
    if (persist) {
      const positions = moved.map((card) => ({ id: card.id, boardId: targetBoardId, parentId: card.parentId, sort: card.sort }))
      void workspaceRepository.saveCardPositions(positions).catch((error) => {
        console.error('保存卡片位置失败', error)
        void Promise.all(moved.map((card) => reconcileCardFromStorage(card.id)))
        ctx.showImportantNotice(localize('卡片位置保存失败，请重试', 'The card position could not be saved. Please try again.'))
      })
    }
  }

  // Notes are not included in ctx.allCards (which is task-only). This variant
  // looks up cards directly from state.boards so note drag-and-drop works.
  function moveNote(noteId: string, targetBoardId: string, beforeId: string | null = null, explicitTargetParentId?: string | null): void {
    if (!ctx.state || noteId === beforeId) return
    const sourceBoard = ctx.boardsById.get(ctx.boardIdByCardId.get(noteId) || '')
    const targetBoard = ctx.state.boards.find((board) => board.id === targetBoardId)
    if (!sourceBoard || !targetBoard) return
    const relevantCards = sourceBoard.id === targetBoard.id
      ? sourceBoard.cards
      : [...sourceBoard.cards, ...targetBoard.cards]
    const moving = sourceBoard.cards.find((card) => card.id === noteId)
    if (!moving || moving.kind !== 'note') return
    const sourceParentId = moving.parentId

    const cardsById = new Map(relevantCards.map((card) => [card.id, card]))
    const childIdsByParentId = new Map<string, string[]>()
    for (const card of sourceBoard.cards) {
      if (!card.parentId) continue
      const siblings = childIdsByParentId.get(card.parentId)
      if (siblings) siblings.push(card.id)
      else childIdsByParentId.set(card.parentId, [card.id])
    }

    // Collect the moving subtree
    const movingIds = new Set<string>([noteId])
    const pending = [noteId]
    while (pending.length) {
      const currentId = pending.pop()!
      for (const childId of childIdsByParentId.get(currentId) || []) {
        if (movingIds.has(childId)) continue
        movingIds.add(childId)
        pending.push(childId)
      }
    }
    if (beforeId && movingIds.has(beforeId)) return

    // Quota check when moving across projects
    if (sourceBoard.projectId !== targetBoard.projectId && targetBoard.id !== INBOX_BOARD_ID) {
      const movingCount = sourceBoard.cards.filter((card) => movingIds.has(card.id) && countsTowardCardQuota(card)).length
      if (!hasCardCapacity(ctx.state, targetBoard.projectId, movingCount)) {
        cardQuotaNotice()
        return
      }
    }

    // Resolve target parent
    const beforeCard = beforeId ? targetBoard.cards.find((card) => card.id === beforeId) : undefined
    const targetParentId = explicitTargetParentId === undefined ? beforeCard?.parentId || null : explicitTargetParentId
    if (targetParentId && movingIds.has(targetParentId)) return

    // A note's parent must not be a task
    if (targetParentId) {
      const parentCard = cardsById.get(targetParentId)
      if (parentCard && !canUseStructuralParent(parentCard, 'note')) {
        ctx.showImportantNotice(localize('笔记不能放在任务卡片下面。', 'A note cannot be placed under a task card.'))
        return
      }
    }

    // Hierarchy depth check
    let targetParentDepth = 0
    let targetParent = targetParentId ? cardsById.get(targetParentId) : undefined
    const visitedParents = new Set<string>()
    while (targetParent && !visitedParents.has(targetParent.id)) {
      visitedParents.add(targetParent.id)
      targetParentDepth += 1
      targetParent = targetParent.parentId ? cardsById.get(targetParent.parentId) : undefined
    }
    let subtreeHeight = 1
    for (const descendantId of movingIds) {
      const descendant = cardsById.get(descendantId)
      if (!descendant) continue
      let height = 1
      let current = descendant
      const visited = new Set<string>()
      while (current.id !== noteId && current.parentId && !visited.has(current.id)) {
        visited.add(current.id)
        height += 1
        const parent = cardsById.get(current.parentId)
        if (!parent || !movingIds.has(parent.id)) break
        current = parent
      }
      subtreeHeight = Math.max(subtreeHeight, height)
    }
    if (targetParentDepth + subtreeHeight > MAX_CARD_HIERARCHY_DEPTH) {
      ctx.showImportantNotice(formatLocalized('移动后会超过卡片层级的安全上限 {depth} 层。', 'Moving this card would exceed the {depth}-level hierarchy safety limit.', { depth: MAX_CARD_HIERARCHY_DEPTH }))
      return
    }

    // Perform the move
    const moved = sourceBoard.cards.filter((card) => movingIds.has(card.id)).map((card) => ({
      ...card, boardId: targetBoardId,
      parentId: card.id === noteId ? targetParentId : card.parentId
    }))
    const nextBoards = ctx.state.boards.map((board) => {
      if (board.id !== sourceBoard.id && board.id !== targetBoardId) return board
      const remaining = board.cards.filter((card) => !movingIds.has(card.id))
      if (board.id !== targetBoardId) return { ...board, cards: remaining }
      const index = beforeId ? remaining.findIndex((card) => card.id === beforeId) : -1
      const merged = index >= 0 ? [...remaining.slice(0, index), ...moved, ...remaining.slice(index)] : [...remaining, ...moved]
      return { ...board, cards: merged.map((card, sort) => ({ ...card, sort })) }
    })
    const persisted = nextBoards.find((board) => board.id === targetBoardId)?.cards
      .filter((card) => movingIds.has(card.id)) || []
    ctx.setState({
      ...ctx.state,
      boards: nextBoards,
      incrementalPersistenceVersion: (ctx.state.incrementalPersistenceVersion || 0) + 1
    })
    ctx.onCardHierarchyChanged([sourceParentId, targetParentId])
    void workspaceRepository.saveCardPositions(persisted.map((card) => ({
      id: card.id, boardId: card.boardId, parentId: card.parentId, sort: card.sort
    }))).catch((error) => {
      console.error('保存笔记位置失败', error)
      void Promise.all(persisted.map((card) => reconcileCardFromStorage(card.id)))
      ctx.showImportantNotice(localize('笔记位置保存失败，请重试', 'The note position could not be saved. Please try again.'))
    })
  }

  async function moveCardInTagView(cardId: string, targetBoardId: string): Promise<void> {
    const activeProjectId = ctx.activeProjectId
    const activeTagViewConfig = ctx.activeTagViewConfig
    const prefix = `__tag_view__:${activeProjectId}:`
    if (!activeProjectId || !activeTagViewConfig || !targetBoardId.startsWith(prefix)) return
    const suffix = targetBoardId.slice(prefix.length)
    let targetTagIds: Array<string | null>
    try {
      targetTagIds = suffix.startsWith('combo:')
        ? suffix.slice('combo:'.length).split('|').map((value) => decodeURIComponent(value)).map((value) => value === 'unassigned' ? null : value)
        : [suffix === 'unassigned' ? null : suffix]
    } catch {
      return
    }
    if (targetTagIds.length !== activeTagViewConfig.categoryTagIds.length) return
    const targetIsValid = targetTagIds.every((targetTagId, index) => targetTagId === null
      || ctx.activeTags.some((tag) => tag.id === targetTagId && tag.parentId === activeTagViewConfig.categoryTagIds[index]))
    if (!targetIsValid) return
    const categoryTagIds = new Set<string>()
    const visit = (tagId: string): void => {
      if (categoryTagIds.has(tagId)) return
      categoryTagIds.add(tagId)
      ctx.activeTags.filter((tag) => tag.parentId === tagId).forEach((tag) => visit(tag.id))
    }
    activeTagViewConfig.categoryTagIds.forEach(visit)
    const updatedAt = new Date().toISOString()
    const currentCard = ctx.cardsById.get(cardId) || (await workspaceRepository.loadCardEntities([cardId]))[0]
    if (!currentCard) return
    const nextTagIds = currentCard.tagIds.filter((tagId) => !categoryTagIds.has(tagId))
    targetTagIds.forEach((targetTagId) => { if (targetTagId) nextTagIds.push(targetTagId) })
    const normalizedTagIds = [...new Set(nextTagIds)]
    const tagsChanged = normalizedTagIds.length !== currentCard.tagIds.length
      || normalizedTagIds.some((tagId) => !currentCard.tagIds.includes(tagId))
    if (!tagsChanged) return
    const combinationKey = targetTagIds.map((tagId) => tagId || 'unassigned').join('|')
    const mappedStatus = activeTagViewConfig.statusMappings[combinationKey]
    if (mappedStatus && mappedStatus !== currentCard.status) {
      ctx.onCardStatusChanged(cardId, ctx.state ? ctx.cardFilterStatus(ctx.state, currentCard) : currentCard.status)
    }
    const nextCard = applyCardPatch(currentCard, {
      tagIds: normalizedTagIds,
      ...(mappedStatus ? { status: mappedStatus } : {})
    }, updatedAt)
    ctx.setState((current) => current ? {
      ...current,
      boards: current.boards.map((board) => {
        if (board.id !== currentCard.boardId) return board
        const cards = board.cards.map((card) => card.id === cardId ? nextCard : card)
        return { ...board, cards }
      }),
      incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1
    } : current)
    const persistedPatch: CardMutationPatch = {
      addTagIds: normalizedTagIds.filter((tagId) => !currentCard.tagIds.includes(tagId)),
      removeTagIds: currentCard.tagIds.filter((tagId) => !normalizedTagIds.includes(tagId))
    }
    if (mappedStatus) {
      persistedPatch.status = nextCard.status
      persistedPatch.executionStatus = nextCard.executionStatus
      persistedPatch.lifecycleStatus = nextCard.lifecycleStatus
      persistedPatch.statusChangedAt = nextCard.statusChangedAt
      persistedPatch.startedAt = nextCard.startedAt
    }
    persistCardPatch(currentCard, persistedPatch, true)
  }

  function startCardDrag(cardId: string | null): void {
    ctx.setDragCardId(cardId)
    if (cardId) {
      ctx.setDragCardTargetId(null)
      ctx.setDragCardTargetBoardId(null)
    } else {
      ctx.setDragCardTargetId(null)
      ctx.setDragCardTargetBoardId(null)
    }
  }

  function previewCardPosition(targetBoardId: string, beforeId: string | null = null): void {
    if (!ctx.dragCardId || ctx.dragCardId === beforeId) return
    if (ctx.dragCardTargetBoardId === targetBoardId && ctx.dragCardTargetId === beforeId) return
    ctx.setDragCardTargetBoardId(targetBoardId)
    ctx.setDragCardTargetId(beforeId)
    const moving = ctx.cardsById.get(ctx.dragCardId)
    if (moving?.boardId === targetBoardId) moveCard(ctx.dragCardId, targetBoardId, beforeId, undefined, false)
  }

  async function startFocus(cardId: string): Promise<void> {
    if (!ctx.state) return
    const card = ctx.allCards.find((item) => item.id === cardId) || (await workspaceRepository.loadCardEntities([cardId]))[0]
    if (!card || card.kind === 'note' || card.status === 'done' || card.status === 'staged' || card.status === 'abandoned' || card.status === 'deleted') {
      await showAppAlert({ title: localize('无法开始推进', 'Cannot start focus'), message: localize('只有进行中的卡片可以推进。', 'Only in-progress cards can be focused.') })
      return
    }
    if (ctx.state.focus && ((ctx.state.focus.targetType || 'card') !== 'card' || ctx.state.focus.cardId !== cardId)) {
      await showAppAlert({ title: localize('已有推进正在进行', 'A focus session is already active'), message: localize('请先结束当前推进，再开始新的推进。', 'End the current focus session before starting another one.') })
      return
    }
    const startResult = await confirmCardCanStart(cardId)
    if (!startResult.allowed) return
    ctx.setState((current) => {
      if (!current || (current.focus && current.focus.cardId !== cardId)) return current
      if (current.focus?.running) return current
      const durationMs = current.focus?.durationMs || current.focusSettings.durationMinutes * 60 * 1000
      const remainingMs = current.focus?.remainingMs || durationMs
      const timestamp = Date.now()
      const updatedAt = new Date(timestamp).toISOString()
      const boards = current.boards.map((board) => ({ ...board, cards: board.cards.map((item) => {
        return startResult.forceTimeIds.has(item.id) ? { ...item, availableAt: dateTimeInputValue(new Date(timestamp)), startedAt: item.startedAt || updatedAt, updatedAt } : item
      }) }))
      return expandRepeatCards({ ...current, boards, focus: { cardId, targetType: 'card', startedAt: timestamp, endsAt: timestamp + remainingMs, remainingMs, durationMs, running: true } })
    })
    ctx.setNow(Date.now())
    ctx.showNotice(formatLocalized('已经开始推进卡片“{card}”', 'Started focusing card “{card}”', { card: localizeGeneratedName(card.title || '无标题', card.titleAutoGenerated) }))
  }

  function startBoardFocus(boardId: string): void {
    const board = ctx.state?.boards.find((item) => item.id === boardId && item.status === 'active' && !isInboxBoardId(item.id))
    if (!board) return
    if (ctx.state?.focus && ((ctx.state.focus.targetType || 'card') !== 'board' || ctx.state.focus.cardId !== boardId)) {
      void showAppAlert({ title: localize('已有推进正在进行', 'A focus session is already active'), message: localize('请先结束当前推进，再开始新的推进。', 'End the current focus session before starting another one.') })
      return
    }
    ctx.setState((current) => {
      if (!current || (current.focus && ((current.focus.targetType || 'card') !== 'board' || current.focus.cardId !== boardId))) return current
      if (current.focus?.running) return current
      const durationMs = current.focus?.durationMs || current.focusSettings.durationMinutes * 60 * 1000
      const remainingMs = current.focus?.remainingMs || durationMs
      const timestamp = Date.now()
      return { ...current, focus: { cardId: boardId, targetType: 'board', startedAt: timestamp, endsAt: timestamp + remainingMs, remainingMs, durationMs, running: true } }
    })
    ctx.setNow(Date.now())
    ctx.showNotice(formatLocalized('已经开始推进看板“{board}”', 'Started focusing board “{board}”', { board: localizeGeneratedName(board.title, board.titleAutoGenerated) }))
  }

  function startProjectFocus(projectId: string): void {
    const project = ctx.state?.projects.find((item) => item.id === projectId && !item.deletedAt && !item.archivedAt)
    if (!project) return
    if (ctx.state?.focus && (ctx.state.focus.targetType !== 'project' || ctx.state.focus.cardId !== projectId)) {
      void showAppAlert({ title: localize('已有推进正在进行', 'A focus session is already active'), message: localize('请先结束当前推进，再开始新的推进。', 'End the current focus session before starting another one.') })
      return
    }
    ctx.setState((current) => {
      if (!current || (current.focus && (current.focus.targetType !== 'project' || current.focus.cardId !== projectId))) return current
      if (current.focus?.running) return current
      const durationMs = current.focus?.durationMs || current.focusSettings.durationMinutes * 60 * 1000
      const remainingMs = current.focus?.remainingMs || durationMs
      const timestamp = Date.now()
      return { ...current, focus: { cardId: projectId, targetType: 'project', startedAt: timestamp, endsAt: timestamp + remainingMs, remainingMs, durationMs, running: true } }
    })
    ctx.setNow(Date.now())
    ctx.showNotice(formatLocalized('已经开始推进项目“{project}”', 'Started focusing project “{project}”', { project: localizeGeneratedName(project.title, project.titleAutoGenerated) }))
  }

  function startGlobalFocus(): void {
    if (ctx.state?.focus && ctx.state.focus.targetType !== 'global') {
      void showAppAlert({ title: localize('已有推进正在进行', 'A focus session is already active'), message: localize('请先结束当前推进，再开始新的推进。', 'End the current focus session before starting another one.') })
      return
    }
    ctx.setState((current) => {
      if (!current || (current.focus && current.focus.targetType !== 'global')) return current
      if (current.focus?.running) return current
      const durationMs = current.focus?.durationMs || current.focusSettings.durationMinutes * 60 * 1000
      const remainingMs = current.focus?.remainingMs || durationMs
      const timestamp = Date.now()
      return { ...current, focus: { cardId: '__global_focus__', targetType: 'global', startedAt: timestamp, endsAt: timestamp + remainingMs, remainingMs, durationMs, running: true } }
    })
    ctx.setNow(Date.now())
    ctx.showNotice(localize('已经开始全局推进', 'Started global focus'))
  }

  function pauseFocus(): void {
    const focus = ctx.state?.focus
    const targetType = focus?.targetType || 'card'
    const card = focus && targetType === 'card' ? ctx.allCards.find((item) => item.id === focus.cardId) : undefined
    const board = focus && targetType === 'board' ? ctx.state?.boards.find((item) => item.id === focus.cardId) : undefined
    const project = focus?.targetType === 'project' ? ctx.state?.projects.find((item) => item.id === focus.cardId) : undefined
    ctx.setState((current) => current?.focus ? {
      ...current, focus: { ...current.focus, remainingMs: Math.max(0, current.focus.endsAt - Date.now()), running: false }
    } : current)
    if (card) ctx.showNotice(formatLocalized('卡片“{card}”的推进已经暂停', 'Focus paused for card “{card}”', { card: localizeGeneratedName(card.title || '无标题', card.titleAutoGenerated) }))
    if (board) ctx.showNotice(formatLocalized('看板“{board}”的推进已经暂停', 'Focus paused for board “{board}”', { board: localizeGeneratedName(board.title, board.titleAutoGenerated) }))
    if (project) ctx.showNotice(formatLocalized('项目“{project}”的推进已经暂停', 'Focus paused for project “{project}”', { project: localizeGeneratedName(project.title, project.titleAutoGenerated) }))
    if (focus?.targetType === 'global') ctx.showNotice(localize('全局推进已经暂停', 'Global focus paused'))
  }

  async function stopFocus(): Promise<void> {
    if (!ctx.state?.focus) return
    const focus = ctx.state.focus
    const durationMs = focus.durationMs || ctx.state.focusSettings.durationMinutes * 60 * 1000
    const remainingMs = focus.running ? Math.max(0, focus.endsAt - Date.now()) : focus.remainingMs
    const credit = calculateFocusCredit(durationMs, remainingMs)
    const currentFocusBoard = focus.targetType === 'board' ? ctx.state.boards.find((board) => board.id === focus.cardId)
      : (focus.targetType || 'card') === 'card' ? ctx.state.boards.find((board) => board.cards.some((card) => card.id === focus.cardId)) : undefined
    const currentFocusCard = (focus.targetType || 'card') === 'card'
      ? currentFocusBoard?.cards.find((card) => card.id === focus.cardId) : undefined
    const currentFocusProjectId = focus.targetType === 'project' ? focus.cardId : currentFocusBoard?.projectId || null
    const currentFocusProject = currentFocusProjectId ? ctx.state.projects.find((project) => project.id === currentFocusProjectId) : undefined
    const initialTarget: FocusAllocationTarget | null = focus.targetType === 'global' ? null : focus.targetType === 'project' && currentFocusProject ? {
      id: currentFocusProject.id, type: 'project', title: currentFocusProject.title,
      titleAutoGenerated: currentFocusProject.titleAutoGenerated, projectId: currentFocusProject.id,
      projectTitle: currentFocusProject.title, boardId: null, boardTitle: null, updatedAt: currentFocusProject.updatedAt
    } : focus.targetType === 'board' && currentFocusBoard ? {
      id: currentFocusBoard.id, type: 'board', title: currentFocusBoard.title,
      titleAutoGenerated: currentFocusBoard.titleAutoGenerated, projectId: currentFocusBoard.projectId,
      projectTitle: currentFocusProject?.title || null, boardId: currentFocusBoard.id,
      boardTitle: currentFocusBoard.title, updatedAt: currentFocusBoard.updatedAt || new Date().toISOString()
    } : currentFocusCard && currentFocusBoard ? {
      id: currentFocusCard.id, type: 'card', title: currentFocusCard.title,
      titleAutoGenerated: currentFocusCard.titleAutoGenerated, projectId: currentFocusBoard.projectId || null,
      projectTitle: currentFocusProject?.title || null, boardId: currentFocusBoard.id,
      boardTitle: currentFocusBoard.title, updatedAt: currentFocusCard.updatedAt || new Date().toISOString()
    } : null
    const dialogOptions = {
      title: localize('确认结束并记录推进', 'Confirm ending and recording this focus session'),
      message: formatLocalized('本次推进 {minutes} 分钟，折合 {pomodoros} 个番茄。', 'This session lasted {minutes} minutes, equal to {pomodoros} pomodoros.', { minutes: formatFocusDecimal(credit.elapsedMinutes), pomodoros: formatFocusDecimal(credit.pomodoros) }),
      confirmLabel: localize('结束并计入', 'End and record')
    }
    const confirmation = await showFocusEndConfirm({ ...dialogOptions, projects: ctx.activeProjects, initialTarget })
    if (!confirmation) return
    if (confirmation === 'discard') {
      ctx.setState((current) => current?.focus ? { ...current, focus: null } : current)
      return
    }
    const allocationTarget = typeof confirmation === 'object' ? confirmation : null
    const creditedMinutes = credit.elapsedMinutes
    const completedAt = new Date().toISOString()
    const focusRecordId = uid()
    const recordedTargetType: 'project' | 'board' | 'card' | 'global' = allocationTarget?.type || 'global'
    const recordedTargetId = allocationTarget?.id || '__global_focus__'
    const focusProjectId = allocationTarget?.projectId || null
    const focusBoardId = allocationTarget?.boardId || null
    const focusRecord = {
      id: focusRecordId,
      targetType: recordedTargetType,
      targetId: recordedTargetId,
      projectId: focusProjectId,
      completedAt,
      minutes: creditedMinutes,
      pomodoros: credit.pomodoros
    }
    try {
      await workspaceRepository.recordFocusCredit(focusRecord)
    } catch (error) {
      console.error('保存推进记录失败', error)
      ctx.showImportantNotice(localize('推进记录保存失败，请重试。', 'Could not save the focus record. Please try again.'))
      return
    }
    ctx.markSnapshotIgnoredNext()
    ctx.setState((current) => current ? {
      ...current,
      focus: null,
      focusRecords: [...current.focusRecords, focusRecord],
      projects: recordedTargetType === 'project' ? current.projects.map((project) => project.id === recordedTargetId
        ? { ...project, focusMinutes: project.focusMinutes + creditedMinutes, pomodoroCount: project.pomodoroCount + credit.pomodoros }
        : project) : current.projects,
      boards: focusBoardId ? current.boards.map((board) => board.id !== focusBoardId ? board : ({
        ...board,
        ...(recordedTargetType === 'board'
          ? { focusMinutes: board.focusMinutes + creditedMinutes, pomodoroCount: board.pomodoroCount + credit.pomodoros }
          : {}),
        cards: board.cards.map((card) => recordedTargetType === 'card' && card.id === recordedTargetId
          ? { ...card, focusMinutes: card.focusMinutes + creditedMinutes, pomodoroCount: card.pomodoroCount + credit.pomodoros }
          : card)
      })) : current.boards
    } : current)
    if (focus.targetType === 'project') {
      const project = ctx.state.projects.find((item) => item.id === focus.cardId)
      ctx.showNotice(formatLocalized('已经结束项目“{project}”的推进，并记录了 {minutes} 分钟、{pomodoros} 个番茄', 'Ended focus for project “{project}” and recorded {minutes} minutes ({pomodoros} pomodoros)', { project: localizeGeneratedName(project?.title || '未命名项目', project?.titleAutoGenerated), minutes: formatFocusDecimal(creditedMinutes), pomodoros: formatFocusDecimal(credit.pomodoros) }))
    } else if (focus.targetType === 'board') {
      const board = ctx.state.boards.find((item) => item.id === focus.cardId)
      ctx.showNotice(formatLocalized('已经结束看板“{board}”的推进，并记录了 {minutes} 分钟、{pomodoros} 个番茄', 'Ended focus for board “{board}” and recorded {minutes} minutes ({pomodoros} pomodoros)', { board: localizeGeneratedName(board?.title || '未命名看板', board?.titleAutoGenerated), minutes: formatFocusDecimal(creditedMinutes), pomodoros: formatFocusDecimal(credit.pomodoros) }))
    } else if (focus.targetType === 'global') {
      ctx.showNotice(formatLocalized('已经结束全局推进，并记录了 {minutes} 分钟、{pomodoros} 个番茄', 'Ended global focus and recorded {minutes} minutes ({pomodoros} pomodoros)', { minutes: formatFocusDecimal(creditedMinutes), pomodoros: formatFocusDecimal(credit.pomodoros) }))
    } else {
      const card = ctx.allCards.find((item) => item.id === focus.cardId)
      ctx.showNotice(formatLocalized('已经结束卡片“{card}”的推进，并记录了 {minutes} 分钟、{pomodoros} 个番茄', 'Ended focus for card “{card}” and recorded {minutes} minutes ({pomodoros} pomodoros)', { card: localizeGeneratedName(card?.title || '无标题', card?.titleAutoGenerated), minutes: formatFocusDecimal(creditedMinutes), pomodoros: formatFocusDecimal(credit.pomodoros) }))
    }
  }

  async function selectDatabase(mode: 'create' | 'choose' | 'default' | 'delete', value?: string, parentDirectory?: string): Promise<DatabaseInfo | null> {
    ctx.setStorageSwitching(true)
    try {
      await workspaceRepository.flushPendingWrites()
      const info = await window.api.getDatabaseInfo()
      const result = mode === 'create' ? await window.api.createWorkspace(value || '', parentDirectory)
        : mode === 'choose' ? await window.api.importWorkspace()
          : mode === 'delete' ? await window.api.deleteWorkspace(value || info.workspaceId)
          : await window.api.switchWorkspace(value || info.workspaces[0]?.id || info.workspaceId)
      if (!result) return null
      // The SQLite reader already returns the authoritative normalized model.
      // Re-normalizing and expanding every loaded project here defeated staged
      // hydration and cloned the workspace during a workspace switch.
      const normalized = result.state
      ctx.clearOperationHistory()
      ctx.markSnapshotIgnoredNext()
      ctx.setState(normalized)
      ctx.setView(normalized.lastView)
      ctx.setBoardDisplaySelections(normalized.boardDisplaySettings)
      const restoredProjectId = normalized.lastProjectId && normalized.projects.some((project) => project.id === normalized.lastProjectId && !project.deletedAt && !project.archivedAt)
        ? normalized.lastProjectId : normalized.lastProjectId ? normalized.projects.find((project) => !project.deletedAt && !project.archivedAt)?.id || null : null
      ctx.setActiveProjectId(restoredProjectId)
      // Workspace switching is the boundary for cross-device refresh. The
      // main process has already rebound the sync runtime to this database;
      // request one immediate cycle only for an explicitly selected space.
      if (mode === 'default') void syncService.runNow().catch(() => undefined)
      const previousWorkspace = info.workspaces.find((space) => space.id === info.workspaceId)
      const nextWorkspace = result.info.workspaces.find((space) => space.id === result.info.workspaceId)
      const previousWorkspaceName = localizeGeneratedName(info.workspaceName || '当前工作空间', previousWorkspace?.nameAutoGenerated)
      const nextWorkspaceName = localizeGeneratedName(result.info.workspaceName, nextWorkspace?.nameAutoGenerated)
      if (mode === 'delete') {
        ctx.showNotice(formatLocalized('已移除工作空间“{before}”，并切换到“{after}”', 'Removed workspace “{before}” and switched to “{after}”', { before: previousWorkspaceName, after: nextWorkspaceName }))
      } else {
        const source = mode === 'create' ? localize('新建空间', 'a new workspace') : mode === 'choose' ? localize('本地路径', 'a local path') : formatLocalized('工作空间“{name}”', 'workspace “{name}”', { name: previousWorkspaceName })
        ctx.showNotice(formatLocalized('已从{source}切换到工作空间“{name}”', 'Switched from {source} to workspace “{name}”', { source, name: nextWorkspaceName }))
      }
      return result.info
    } finally {
      ctx.setStorageSwitching(false)
    }
  }

  function openSearchResult(result: SearchResult, loadedBoard?: Board): void {
    if (!ctx.state) return
    if (result.type === 'card' && !loadedBoard
      && !ctx.state.boards.some((board) => board.cards.some((card) => card.id === result.id))) {
      void workspaceRepository.loadCardContext(result.id).then((context) => {
        if (!context) return
        ctx.setState((current) => {
          if (!current) return current
          const existing = current.boards.find((board) => board.id === context.board.id)
          if (!existing) return { ...current, boards: [...current.boards, context.board], deferredHydrationVersion: (current.deferredHydrationVersion || 0) + 1 }
          const knownIds = new Set(existing.cards.map((card) => card.id))
          const branch = context.board.cards.filter((card) => !knownIds.has(card.id))
          if (!branch.length) return current
          return {
            ...current,
            boards: current.boards.map((board) => board.id === existing.id ? { ...board, cards: [...board.cards, ...branch] } : board),
            deferredHydrationVersion: (current.deferredHydrationVersion || 0) + 1
          }
        })
        openSearchResult(result, context.board)
      }).catch((error) => console.error('加载搜索结果位置失败', error))
      return
    }
    ctx.setSearchOpen(false)
    if (!result.navigable) {
      const lifecycle = result.lifecycle === 'deleted' ? 'deleted' : 'archived'
      let target: Omit<DataManagementLocateTarget, 'requestId' | 'sourceTitle' | 'inherited'> = {
        lifecycle, type: result.type, id: result.id, title: result.title
      }
      const project = result.projectId ? ctx.state.projects.find((item) => item.id === result.projectId) : null
      const board = loadedBoard || (result.boardId ? ctx.state.boards.find((item) => item.id === result.boardId) : null)
      const card = result.type === 'card' ? board?.cards.find((item) => item.id === result.id) : null
      const ownLifecycleMatches = (candidate: BoardCard): boolean => lifecycleStatusOf(candidate) === lifecycle
      if (card && !ownLifecycleMatches(card)) {
        const cardsById = new Map(board?.cards.map((item) => [item.id, item]) || [])
        const visited = new Set<string>([card.id])
        let parentId = card.parentId
        let lifecycleOwner: BoardCard | null = null
        while (parentId && !visited.has(parentId)) {
          visited.add(parentId)
          const parent = cardsById.get(parentId)
          if (!parent) break
          if (ownLifecycleMatches(parent)) { lifecycleOwner = parent; break }
          parentId = parent.parentId
        }
        if (lifecycleOwner) {
          target = { lifecycle, type: 'card', id: lifecycleOwner.id, title: localizeGeneratedName(lifecycleOwner.title || '无标题', lifecycleOwner.titleAutoGenerated || !lifecycleOwner.title) }
        } else if (board?.status === lifecycle) {
          target = { lifecycle, type: 'board', id: board.id, title: localizeGeneratedName(board.title, board.titleAutoGenerated) }
        } else if (project && (lifecycle === 'deleted' ? Boolean(project.deletedAt) : Boolean(project.archivedAt))) {
          target = { lifecycle, type: 'project', id: project.id, title: localizeGeneratedName(project.title, project.titleAutoGenerated) }
        }
      } else if (result.type === 'board' && board?.status !== lifecycle
        && project && (lifecycle === 'deleted' ? Boolean(project.deletedAt) : Boolean(project.archivedAt))) {
        target = { lifecycle, type: 'project', id: project.id, title: localizeGeneratedName(project.title, project.titleAutoGenerated) }
      }
      ctx.locateDataManagementResult({ ...target, sourceTitle: result.title,
        inherited: target.type !== result.type || target.id !== result.id, requestId: ++dataManagementLocateRequestId })
      ctx.setView('settings')
      return
    }
    ctx.setLocatedSearchResult({ type: result.type, id: result.id })
    if (result.projectId) {
      ctx.setActiveProjectId(result.projectId)
      ctx.setState((current) => current ? { ...current, lastProjectId: result.projectId } : current)
    }
    if (result.type === 'project' || result.type === 'board') {
      ctx.setView(result.type === 'board' && result.id === INBOX_BOARD_ID ? 'inbox' : 'boards')
      return
    }
    const board = loadedBoard || ctx.state.boards.find((item) => item.id === result.boardId)
    const card = board?.cards.find((item) => item.id === result.id)
    if (!card) return
    if (card.kind === 'note' && result.projectId) {
      ctx.setActiveViewIds((current) => ({ ...current, [result.projectId!]: NOTES_VIEW_ID }))
      ctx.setState((current) => {
        if (!current) return current
        const tagViewSettings = {
          ...current.tagViewSettings,
          [result.projectId!]: {
            ...(current.tagViewSettings[result.projectId!] || {
              activeViewId: null, projectInboxVisible: true, taskViewPinned: true, statusViewPinned: true, notesViewPinned: true, notesShowArchived: false, notesHideEmptyContainers: false, views: [],
              statusViewBoardOrder: [], statusViewBoardHeights: {}, statusViewWaitingMergeRepeats: true
            }),
            activeViewId: NOTES_VIEW_ID,
            notesShowArchived: Boolean(card.noteArchivedAt)
          }
        }
        void workspaceRepository.patchViewSettings({ [result.projectId!]: tagViewSettings[result.projectId!] }).catch((error) => console.error('保存搜索定位视图失败', error))
        return { ...current, tagViewSettings }
      })
    }
    // Only the workspace-level inbox owns the sidebar Inbox page. A project's
    // fixed inbox is part of that project's Task view and must be revealed
    // there like any other project kanban.
    ctx.setView(board?.id === INBOX_BOARD_ID ? 'inbox' : 'boards')
  }

  function locateCardInProject(cardId: string): void {
    if (!ctx.state) return
    const board = ctx.state.boards.find((candidate) => candidate.status === 'active'
      && candidate.cards.some((card) => card.id === cardId && card.status !== 'deleted'))
    const card = board?.cards.find((candidate) => candidate.id === cardId)
    if (board?.id === INBOX_BOARD_ID && card) {
      ctx.setEditingCard(null)
      ctx.setEditingCardAnchor(null)
      ctx.setSearchOpen(false)
      ctx.setLocatedSearchResult({ type: 'card', id: card.id })
      ctx.setView('inbox')
      return
    }
    const project = board && ctx.state.projects.find((candidate) => candidate.id === board.projectId && !candidate.deletedAt && !candidate.archivedAt)
    if (!board || !card || !project) return
    ctx.setEditingCard(null)
    ctx.setEditingCardAnchor(null)
    ctx.setSearchOpen(false)
    ctx.setLocatedSearchResult({ type: 'card', id: card.id })
    ctx.setActiveProjectId(project.id)
    ctx.setState((current) => {
      if (!current) return current
      return { ...current, lastProjectId: project.id }
    })
    ctx.setView('boards')
  }

  function openThemeEditor(themeId: string | null): void {
    const currentState = ctx.state
    if (!currentState) return
    const activeSavedTheme = currentState.themeSettings.themes.find((theme) => theme.id === currentState.themeSettings.activeThemeId)
    const selectedTheme = themeId ? currentState.themeSettings.themes.find((theme) => theme.id === themeId) : null
    const currentPalette = currentState.themeSettings.activeThemeId === 'custom'
      ? currentState.themeSettings.customDraft
      : activeSavedTheme || DEFAULT_THEME_PALETTE
    const draft = normalizeThemePalette(selectedTheme || currentPalette)
    ctx.setThemeEditor({
      themeId,
      previousActiveThemeId: currentState.themeSettings.activeThemeId,
      previousDraft: { ...currentState.themeSettings.customDraft }
    })
    ctx.setState((current) => current ? {
      ...current,
      themeSettings: { ...current.themeSettings, activeThemeId: 'custom', customDraft: draft }
    } : current)
    ctx.setView('boards')
  }

  function updateThemeEditorPalette(palette: ThemePalette): void {
    ctx.setState((current) => current ? {
      ...current,
      themeSettings: { ...current.themeSettings, activeThemeId: 'custom', customDraft: normalizeThemePalette(palette) }
    } : current)
  }

  function cancelThemeEditor(): void {
    if (!ctx.themeEditor) return
    const previous = ctx.themeEditor
    ctx.setState((current) => current ? {
      ...current,
      themeSettings: { ...current.themeSettings, activeThemeId: previous.previousActiveThemeId, customDraft: previous.previousDraft }
    } : current)
    ctx.setThemeEditor(null)
  }

  function saveThemeEditor(titleValue: string): void {
    if (!ctx.themeEditor) return
    const title = titleValue.trim().slice(0, 30)
    if (!title) return
    const editingId = ctx.themeEditor.themeId
    ctx.setState((current) => {
      if (!current) return current
      const theme: SavedTheme = { id: editingId || uid(), title, ...current.themeSettings.customDraft }
      const themes = editingId
        ? current.themeSettings.themes.map((item) => item.id === editingId ? theme : item)
        : [...current.themeSettings.themes, theme]
      return { ...current, themeSettings: { ...current.themeSettings, activeThemeId: theme.id, themes } }
    })
    ctx.setThemeEditor(null)
  }

  async function deleteTheme(themeId: string): Promise<void> {
    const currentState = ctx.state
    if (!currentState) return
    const theme = currentState.themeSettings.themes.find((item) => item.id === themeId)
    if (!theme || !await showAppConfirm({
      title: localize('确认取消主题', 'Confirm canceling theme'),
      message: formatLocalized('“{theme}”将被取消，此操作不会影响项目数据。', '“{theme}” will be canceled. Project data will not be affected.', { theme: theme.title }),
      confirmLabel: localize('取消', 'Cancel theme'),
      danger: true
    })) return
    ctx.setState((current) => current ? {
      ...current,
      themeSettings: {
        ...current.themeSettings,
        activeThemeId: current.themeSettings.activeThemeId === themeId ? 'default' : current.themeSettings.activeThemeId,
        themes: current.themeSettings.themes.filter((item) => item.id !== themeId)
      }
    } : current)
  }

  return {
    updateBoard,
    setBoardExecutionMode,
    setBoardHeight,
    setBoardHeightMode,
    updateCard,
    setRepeatPaused,
    completeRepeatOccurrence,
    openNewCard, convertCardKind,
    addCardsBatch,
    openCardEditor,
    closeCardEditor,
    addBoard,
    addInboxCard,
    saveBoard,
    addProject,
    selectActiveProject,
    renameProject,
    setProjectDeleted,
    archiveProject,
    reorderProjects,
    reorderBoards,
    previewBoardOrder,
    dropBoard,
    finishBoardDrag,
    setBoardStatus,
    restoreProject,
    restoreCard,
    restoreTag,
    permanentlyDelete,
    toggleCollapse,
    setChildDisplaySelection,
    addTag,
    renameTag,
    deleteTag,
    reorderTags,
    confirmCardCanStart,
    cycleCardStatus,
    moveCard,
    moveNote,
    moveCardInTagView,
    startCardDrag,
    previewCardPosition,
    startFocus,
    startBoardFocus,
    startProjectFocus,
    startGlobalFocus,
    pauseFocus,
    stopFocus,
    selectDatabase,
    locateCardInProject,
    openSearchResult,
    openThemeEditor,
    updateThemeEditorPalette,
    cancelThemeEditor,
    saveThemeEditor,
    deleteTheme
  }
}

/**
 * Keeps the operation API referentially stable while every operation still
 * reads the latest state and UI handlers. This prevents navigation-only root
 * renders from replacing dozens of callback props throughout large card trees.
 */
export function useBoardAppOperations(ctx: BoardAppOperationsCtx): BoardAppOperations {
  const latestRef = useRef(ctx)
  latestRef.current = ctx
  const liveContext = useMemo(() => new Proxy({} as BoardAppOperationsCtx, {
    get: (_target, property: keyof BoardAppOperationsCtx) => latestRef.current[property]
  }), [])
  return useMemo(() => createBoardAppOperations(liveContext), [liveContext])
}
