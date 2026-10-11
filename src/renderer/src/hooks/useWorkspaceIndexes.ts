import { useMemo, useRef } from 'react'
import { INBOX_BOARD_ID } from '../../../shared/constants'
import { cardTypeOf, effectiveLifecycleOf, isRuleInstanceSuppressed } from '../../../shared/utils/cardModel'

const metadataOnlyCardArrays = new WeakMap<BoardCard[], string>()
const appendedCardArrays = new WeakMap<BoardCard[], { previous: BoardCard[]; added: BoardCard[] }>()

/** Mark an immutable card-array replacement that keeps card ownership and order unchanged. */
export function markMetadataOnlyCardChange(cards: BoardCard[], cardId: string): void {
  metadataOnlyCardArrays.set(cards, cardId)
}

export function metadataOnlyCardChange(cards: BoardCard[]): string | undefined {
  return metadataOnlyCardArrays.get(cards)
}

/** Mark a paged append so shared indexes only patch the new records. */
export function markAppendedCardPage(cards: BoardCard[], previous: BoardCard[], added: BoardCard[]): void {
  if (added.length) appendedCardArrays.set(cards, { previous, added })
}

export interface WorkspaceIndexes {
  workspaceVersion: number
  cardsById: Map<string, BoardCard>
  boardsById: Map<string, Board>
  boardIdByCardId: Map<string, string>
  cardIndexById: Map<string, number>
  childrenByParentId: Map<string, BoardCard[]>
  activeBoardsByProjectId: Map<string, Board[]>
  activeTaskCards: BoardCard[]
}

interface IndexCache extends WorkspaceIndexes {
  boardRefs: Map<string, Board>
  indexedBoardRefs: Map<string, Board>
  activeTaskCardsById: Map<string, BoardCard>
  activeTaskCardIndexById: Map<string, number>
  activeTaskCardIdsByBoardId: Map<string, Set<string>>
  activeProjectIdsKey: string
  includeSystemInbox: boolean
  cardIdScopeIds: Set<string> | null
}

function emptyCache(): IndexCache {
  return {
    workspaceVersion: 0,
    cardsById: new Map(), boardsById: new Map(), boardIdByCardId: new Map(), cardIndexById: new Map(), childrenByParentId: new Map(),
    activeBoardsByProjectId: new Map(), activeTaskCards: [], boardRefs: new Map(), indexedBoardRefs: new Map(),
    activeTaskCardsById: new Map(), activeTaskCardIndexById: new Map(), activeTaskCardIdsByBoardId: new Map(), activeProjectIdsKey: '', includeSystemInbox: false, cardIdScopeIds: null
  }
}

function cloneCache(previous: IndexCache): IndexCache {
  return {
    ...previous,
    cardsById: new Map(previous.cardsById),
    boardsById: new Map(previous.boardsById),
    boardIdByCardId: new Map(previous.boardIdByCardId),
    cardIndexById: new Map(previous.cardIndexById),
    childrenByParentId: new Map([...previous.childrenByParentId].map(([id, cards]) => [id, [...cards]])),
    activeBoardsByProjectId: new Map([...previous.activeBoardsByProjectId].map(([id, boards]) => [id, [...boards]])),
    activeTaskCards: [...previous.activeTaskCards],
    boardRefs: new Map(previous.boardRefs),
    indexedBoardRefs: new Map(previous.indexedBoardRefs),
    activeTaskCardsById: new Map(previous.activeTaskCardsById),
    activeTaskCardIndexById: new Map(previous.activeTaskCardIndexById),
    activeTaskCardIdsByBoardId: new Map([...previous.activeTaskCardIdsByBoardId].map(([id, ids]) => [id, new Set(ids)])),
    cardIdScopeIds: previous.cardIdScopeIds ? new Set(previous.cardIdScopeIds) : null
  }
}

function assertWorkspaceIndexConsistency(cache: IndexCache, cardIdScope?: Set<string>): void {
  for (const [cardId, card] of cache.cardsById) {
    if (cardIdScope && !cardIdScope.has(cardId)) throw new Error(`Workspace index contains out-of-scope card ${cardId}`)
    const boardId = cache.boardIdByCardId.get(cardId)
    const board = boardId ? cache.boardsById.get(boardId) : undefined
    if (!board || board.id !== card.boardId) throw new Error(`Workspace index has stale board ownership for ${cardId}`)
    const index = cache.cardIndexById.get(cardId)
    if (index === undefined || board.cards[index]?.id !== cardId) throw new Error(`Workspace index has stale card position for ${cardId}`)
  }
  if (cache.activeTaskCards.length !== cache.activeTaskCardsById.size
    || cache.activeTaskCards.length !== cache.activeTaskCardIndexById.size) {
    throw new Error('Workspace task indexes have different sizes')
  }
  const activeTaskIds = new Set<string>()
  for (let index = 0; index < cache.activeTaskCards.length; index += 1) {
    const card = cache.activeTaskCards[index]
    if (activeTaskIds.has(card.id)) throw new Error(`Workspace task index contains duplicate card ${card.id}`)
    activeTaskIds.add(card.id)
    if (cardTypeOf(card) !== 'task') throw new Error(`Workspace task index contains non-task card ${card.id}`)
    if (cache.activeTaskCardsById.get(card.id) !== card) throw new Error(`Workspace task index disagrees for ${card.id}`)
    if (cache.activeTaskCardIndexById.get(card.id) !== index) throw new Error(`Workspace task position disagrees for ${card.id}`)
  }
  for (const [parentId, children] of cache.childrenByParentId) {
    if (children.some((card) => card.parentId !== parentId)) throw new Error(`Workspace child index disagrees for ${parentId}`)
  }
}

function sameCardScope(previous: Set<string> | null, next?: Set<string>): boolean {
  if (!previous || !next) return !previous && !next
  if (previous.size !== next.size) return false
  for (const id of previous) if (!next.has(id)) return false
  return true
}

/**
 * Builds the renderer's shared workspace indexes in one coordinated pass.
 * Feature code consumes these indexes instead of independently rescanning the
 * entire workspace for cards, kanbans, ownership, and active project groups.
 */
export function useWorkspaceIndexes(boards: Board[] | undefined, activeProjectIds: Set<string>, cardIdScope?: Set<string>, includeSystemInbox = false): WorkspaceIndexes {
  const cacheRef = useRef<IndexCache>(emptyCache())
  return useMemo(() => {
    // Build against a transactional draft. An interrupted React render can no
    // longer mutate the last committed index snapshot in place.
    const cache = cloneCache(cacheRef.current)
    const nextBoards = boards || []
    const nextBoardIds = new Set(nextBoards.map((board) => board.id))
    const activeProjectIdsKey = [...activeProjectIds].sort().join('|')
    const cardScopeChanged = !sameCardScope(cache.cardIdScopeIds, cardIdScope)
    const activeProjectsChanged = activeProjectIdsKey !== cache.activeProjectIdsKey
      || includeSystemInbox !== cache.includeSystemInbox
    const changedBoardIds = new Set<string>()
    const appendedBoardIds = new Set<string>()

    if (cardScopeChanged) {
      const previousScope = cache.cardIdScopeIds
      // Entering or leaving unrestricted mode changes every resident card.
      if (!previousScope || !cardIdScope) {
        for (const board of nextBoards) {
          if (includeSystemInbox && board.id === INBOX_BOARD_ID || activeProjectIds.has(board.projectId)) changedBoardIds.add(board.id)
        }
      } else {
        const changedCardIds = new Set<string>()
        for (const id of previousScope) if (!cardIdScope.has(id)) changedCardIds.add(id)
        for (const id of cardIdScope) if (!previousScope.has(id)) changedCardIds.add(id)
        for (const cardId of changedCardIds) {
          const indexedBoardId = cache.boardIdByCardId.get(cardId)
          if (indexedBoardId) changedBoardIds.add(indexedBoardId)
        }
        if (changedCardIds.size) {
          for (const board of nextBoards) {
            if (board.cards.some((card) => changedCardIds.has(card.id))) changedBoardIds.add(board.id)
          }
        }
      }
    }
    const cardInScope = (card: BoardCard): boolean => !cardIdScope || cardIdScope.has(card.id)
    const shouldIndexBoard = (board: Board): boolean => includeSystemInbox && board.id === INBOX_BOARD_ID
      || board.status === 'active' && activeProjectIds.has(board.projectId)

    for (const [boardId] of cache.boardRefs) {
      if (nextBoardIds.has(boardId)) continue
      changedBoardIds.add(boardId)
      cache.boardsById.delete(boardId)
      cache.boardRefs.delete(boardId)
      const indexedBoard = cache.indexedBoardRefs.get(boardId)
      cache.indexedBoardRefs.delete(boardId)
      for (const card of indexedBoard?.cards || []) {
        cache.cardsById.delete(card.id)
        cache.boardIdByCardId.delete(card.id)
        cache.cardIndexById.delete(card.id)
      }
    }
    for (const board of nextBoards) {
      const previousBoard = cache.indexedBoardRefs.get(board.id)
      cache.boardRefs.set(board.id, board)
      cache.boardsById.set(board.id, board)
      const shouldIndexCards = shouldIndexBoard(board)
      // Keep dormant projects as opaque kanban references. Their card arrays
      // are indexed only when that project (or a global card view) becomes
      // active, so a large unrelated project cannot tax another project.
      if (!shouldIndexCards) {
        if (previousBoard) {
          changedBoardIds.add(board.id)
          cache.indexedBoardRefs.delete(board.id)
          for (const card of previousBoard.cards) {
            cache.cardsById.delete(card.id)
            cache.boardIdByCardId.delete(card.id)
            cache.cardIndexById.delete(card.id)
          }
        }
        continue
      }
      if (previousBoard === board && !changedBoardIds.has(board.id)) continue
      const append = previousBoard ? appendedCardArrays.get(board.cards) : undefined
      if (!cardScopeChanged && previousBoard && append?.previous === previousBoard.cards
        && append.added.length === board.cards.length - previousBoard.cards.length) {
        cache.indexedBoardRefs.set(board.id, board)
        const activeProjectBoards = cache.activeBoardsByProjectId.get(board.projectId)
        const activeBoardIndex = activeProjectBoards?.findIndex((candidate) => candidate.id === board.id) ?? -1
        if (activeProjectBoards && activeBoardIndex >= 0) activeProjectBoards[activeBoardIndex] = board
        for (let offset = 0; offset < append.added.length; offset += 1) {
          const card = append.added[offset]
          if (!cardInScope(card)) continue
          const cardIndex = previousBoard.cards.length + offset
          cache.cardsById.set(card.id, card)
          cache.boardIdByCardId.set(card.id, board.id)
          cache.cardIndexById.set(card.id, cardIndex)
          if (card.parentId) {
            const children = cache.childrenByParentId.get(card.parentId)
            if (children) children.push(card)
            else cache.childrenByParentId.set(card.parentId, [card])
          }
          if (cardTypeOf(card) === 'task' && effectiveLifecycleOf(card, cache.cardsById) === 'normal' && !isRuleInstanceSuppressed(card, cache.cardsById)) {
            cache.activeTaskCardsById.set(card.id, card)
            cache.activeTaskCardIndexById.set(card.id, cache.activeTaskCards.length)
            cache.activeTaskCards.push(card)
            const ids = cache.activeTaskCardIdsByBoardId.get(board.id) || new Set<string>()
            ids.add(card.id)
            cache.activeTaskCardIdsByBoardId.set(board.id, ids)
          }
        }
        // Ownership lookups must always resolve to the current immutable board
        // snapshot, including cards that existed before this appended page.
        appendedBoardIds.add(board.id)
        continue
      }
      const metadataCardId = previousBoard && previousBoard.cards.length === board.cards.length
        ? metadataOnlyCardChange(board.cards)
        : undefined
      if (!cardScopeChanged && previousBoard && metadataCardId) {
        changedBoardIds.add(board.id)
        const cardIndex = cache.cardIndexById.get(metadataCardId) ?? -1
        const previousCard = cardIndex >= 0 ? previousBoard.cards[cardIndex] : previousBoard.cards.find((candidate) => candidate.id === metadataCardId)
        const card = board.cards[cardIndex]?.id === metadataCardId
          ? board.cards[cardIndex]
          : board.cards.find((candidate) => candidate.id === metadataCardId)
        cache.indexedBoardRefs.set(board.id, board)
        const activeProjectBoards = cache.activeBoardsByProjectId.get(board.projectId)
        const activeBoardIndex = activeProjectBoards?.findIndex((candidate) => candidate.id === board.id) ?? -1
        if (activeProjectBoards && activeBoardIndex >= 0) activeProjectBoards[activeBoardIndex] = board
        if (card) {
          cache.cardsById.set(card.id, card)
          cache.boardIdByCardId.set(card.id, board.id)
          if (cardIndex < 0) cache.cardIndexById.set(card.id, board.cards.indexOf(card))
          const wasActive = Boolean(previousCard && cache.activeTaskCardsById.has(previousCard.id))
          const isActive = cardTypeOf(card) === 'task' && effectiveLifecycleOf(card, cache.cardsById) === 'normal'
            && !isRuleInstanceSuppressed(card, cache.cardsById)
          if (wasActive && isActive) {
            cache.activeTaskCardsById.set(card.id, card)
            const activeIndex = cache.activeTaskCardIndexById.get(card.id)
            if (activeIndex !== undefined) cache.activeTaskCards[activeIndex] = card
          } else if (wasActive) {
            const activeIndex = cache.activeTaskCardIndexById.get(card.id)
            const last = cache.activeTaskCards.pop()
            cache.activeTaskCardsById.delete(card.id)
            cache.activeTaskCardIndexById.delete(card.id)
            cache.activeTaskCardIdsByBoardId.get(board.id)?.delete(card.id)
            if (activeIndex !== undefined && last && last.id !== card.id) {
              cache.activeTaskCards[activeIndex] = last
              cache.activeTaskCardIndexById.set(last.id, activeIndex)
            }
          } else if (isActive) {
            cache.activeTaskCardsById.set(card.id, card)
            cache.activeTaskCardIndexById.set(card.id, cache.activeTaskCards.length)
            cache.activeTaskCards.push(card)
            const ids = cache.activeTaskCardIdsByBoardId.get(board.id) || new Set<string>()
            ids.add(card.id)
            cache.activeTaskCardIdsByBoardId.set(board.id, ids)
          }
          if (card.parentId) {
            const siblings = cache.childrenByParentId.get(card.parentId)
            const siblingIndex = siblings?.findIndex((candidate) => candidate.id === card.id) ?? -1
            if (siblings && siblingIndex >= 0) siblings[siblingIndex] = card
          }
        }
        continue
      }
      changedBoardIds.add(board.id)
      if (previousBoard) {
        for (const card of previousBoard.cards) {
          cache.cardsById.delete(card.id)
          cache.boardIdByCardId.delete(card.id)
          cache.cardIndexById.delete(card.id)
        }
      }
      cache.indexedBoardRefs.set(board.id, board)
      for (let cardIndex = 0; cardIndex < board.cards.length; cardIndex += 1) {
        const card = board.cards[cardIndex]
        if (!cardInScope(card)) continue
        cache.cardsById.set(card.id, card)
        cache.boardIdByCardId.set(card.id, board.id)
        cache.cardIndexById.set(card.id, cardIndex)
      }
    }

    if (changedBoardIds.size) {
      for (const [parentId] of cache.childrenByParentId) {
        const ownerId = cache.boardIdByCardId.get(parentId)
        if (!ownerId || changedBoardIds.has(ownerId)) cache.childrenByParentId.delete(parentId)
      }
      for (const board of nextBoards) {
        if (!changedBoardIds.has(board.id)) continue
        if (!shouldIndexBoard(board)) continue
        for (const card of board.cards) {
          if (!cardInScope(card)) continue
          if (!card.parentId) continue
          const children = cache.childrenByParentId.get(card.parentId)
          if (children) children.push(card)
          else cache.childrenByParentId.set(card.parentId, [card])
        }
      }
    }

    if (activeProjectsChanged || changedBoardIds.size) {
      cache.activeBoardsByProjectId.clear()
      for (const board of nextBoards) {
        if (board.id === INBOX_BOARD_ID || board.status !== 'active' || !activeProjectIds.has(board.projectId)) continue
        const projectBoards = cache.activeBoardsByProjectId.get(board.projectId)
        if (projectBoards) projectBoards.push(board)
        else cache.activeBoardsByProjectId.set(board.projectId, [board])
      }
      for (const projectBoards of cache.activeBoardsByProjectId.values()) projectBoards.sort((left, right) => left.sort - right.sort)
      if (activeProjectsChanged) {
        cache.activeTaskCardsById = new Map()
        cache.activeTaskCardIdsByBoardId = new Map()
        cache.activeTaskCardIndexById = new Map()
        cache.activeTaskCards = []
        for (const board of nextBoards) {
          const ids = new Set<string>()
          if (includeSystemInbox && board.id === INBOX_BOARD_ID || (board.status === 'active' && activeProjectIds.has(board.projectId))) {
            for (const card of board.cards) {
              if (!cardInScope(card)) continue
              if (cardTypeOf(card) !== 'task' || effectiveLifecycleOf(card, cache.cardsById) !== 'normal' || isRuleInstanceSuppressed(card, cache.cardsById)) continue
              cache.activeTaskCardsById.set(card.id, card)
              ids.add(card.id)
            }
          }
          if (ids.size) cache.activeTaskCardIdsByBoardId.set(board.id, ids)
        }
        cache.activeTaskCards = [...cache.activeTaskCardsById.values()]
        cache.activeTaskCards.forEach((card, index) => cache.activeTaskCardIndexById.set(card.id, index))
      } else {
        const removeActiveCard = (cardId: string): void => {
          const index = cache.activeTaskCardIndexById.get(cardId)
          if (index === undefined) return
          const last = cache.activeTaskCards.pop()
          cache.activeTaskCardsById.delete(cardId)
          cache.activeTaskCardIndexById.delete(cardId)
          if (!last || last.id === cardId) return
          cache.activeTaskCards[index] = last
          cache.activeTaskCardIndexById.set(last.id, index)
        }
        for (const boardId of changedBoardIds) {
          for (const cardId of cache.activeTaskCardIdsByBoardId.get(boardId) || []) removeActiveCard(cardId)
          cache.activeTaskCardIdsByBoardId.delete(boardId)
          const board = cache.boardsById.get(boardId)
          if (!board || (board.id === INBOX_BOARD_ID
            ? !includeSystemInbox
            : board.status !== 'active' || !activeProjectIds.has(board.projectId))) continue
          const ids = new Set<string>()
          for (const card of board.cards) {
            if (!cardInScope(card)) continue
            if (cardTypeOf(card) !== 'task' || effectiveLifecycleOf(card, cache.cardsById) !== 'normal' || isRuleInstanceSuppressed(card, cache.cardsById)) continue
            cache.activeTaskCardsById.set(card.id, card)
            cache.activeTaskCardIndexById.set(card.id, cache.activeTaskCards.length)
            cache.activeTaskCards.push(card)
            ids.add(card.id)
          }
          if (ids.size) cache.activeTaskCardIdsByBoardId.set(boardId, ids)
        }
      }
      cache.activeProjectIdsKey = activeProjectIdsKey
      cache.includeSystemInbox = includeSystemInbox
    }
    if (changedBoardIds.size || appendedBoardIds.size) {
      cache.workspaceVersion += 1
    }
    cache.cardIdScopeIds = cardIdScope ? new Set(cardIdScope) : null
    if (import.meta.env.DEV) assertWorkspaceIndexConsistency(cache, cardIdScope)
    cacheRef.current = cache
    // Consumers receive the draft's collection identities. Future renders
    // clone them before mutation, so these snapshots stay immutable.
    return {
      workspaceVersion: cache.workspaceVersion,
      cardsById: cache.cardsById,
      boardsById: cache.boardsById,
      boardIdByCardId: cache.boardIdByCardId,
      cardIndexById: cache.cardIndexById,
      childrenByParentId: cache.childrenByParentId,
      activeBoardsByProjectId: cache.activeBoardsByProjectId,
      activeTaskCards: cache.activeTaskCards
    }
  }, [activeProjectIds, boards, cardIdScope, includeSystemInbox])
}
