import type { NoteEntry } from '../../../shared/types/note'
import { noteEntryOf } from '../domain/noteWorkspaceProjection'
import { useLayoutEffect, useMemo, useRef } from 'react'
import { INBOX_BOARD_ID } from '../../../shared/constants'
import { cardTypeOf, effectiveLifecycleOf, isRuleInstanceSuppressed } from '../../../shared/utils/cardModel'
import { rememberMembers, reuseMembers } from '../domain/remoteOwners'
import { classifyCardArrayChange } from '../domain/cardArrayChange'
import { buildWorkspaceTaskIndex, updateWorkspaceTaskIndex } from '../domain/workspaceTaskIndex'

// Compatibility hints remain available to existing callers during the index
// migration. The workspace index itself no longer relies on this side channel.
const metadataOnlyCardArrays = new WeakMap<BoardCard[], string>()
const appendedCardArrays = new WeakMap<BoardCard[], { previous: BoardCard[]; added: BoardCard[] }>()

export function markMetadataOnlyCardChange(cards: BoardCard[], cardId: string): void {
  metadataOnlyCardArrays.set(cards, cardId)
}

export function metadataOnlyCardChange(cards: BoardCard[]): string | undefined {
  return metadataOnlyCardArrays.get(cards)
}

export function markAppendedCardPage(cards: BoardCard[], previous: BoardCard[], added: BoardCard[]): void {
  if (added.length) appendedCardArrays.set(cards, { previous, added })
}

export interface WorkspaceIndexes {
  workspaceVersion: number
  noteEntriesById: Map<string, NoteEntry>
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
  childIdsByParentId: Map<string, string[]>
  activeTaskCardsById: Map<string, BoardCard>
  activeProjectIdsKey: string
  includeSystemInbox: boolean
  cardIdScopeIds: Set<string> | null
}

function emptyCache(): IndexCache {
  return {
    workspaceVersion: 0, noteEntriesById: new Map(),
    cardsById: new Map(), boardsById: new Map(), boardIdByCardId: new Map(), cardIndexById: new Map(), childrenByParentId: new Map(),
    activeBoardsByProjectId: new Map(), activeTaskCards: [], boardRefs: new Map(), indexedBoardRefs: new Map(), childIdsByParentId: new Map(),
    activeTaskCardsById: new Map(), activeProjectIdsKey: '', includeSystemInbox: false, cardIdScopeIds: null
  }
}

function cloneCache(previous: IndexCache): IndexCache {
  return {
    ...previous,
    noteEntriesById: new Map(previous.noteEntriesById),
    cardsById: new Map(previous.cardsById),
    boardsById: new Map(previous.boardsById),
    boardIdByCardId: new Map(previous.boardIdByCardId),
    cardIndexById: new Map(previous.cardIndexById),
    childrenByParentId: previous.childrenByParentId,
    activeBoardsByProjectId: new Map([...previous.activeBoardsByProjectId].map(([id, boards]) => [id, [...boards]])),
    activeTaskCards: [...previous.activeTaskCards],
    boardRefs: new Map(previous.boardRefs),
    indexedBoardRefs: new Map(previous.indexedBoardRefs),
    childIdsByParentId: new Map([...previous.childIdsByParentId].map(([id, cardIds]) => [id, [...cardIds]])),
    activeTaskCardsById: new Map(previous.activeTaskCardsById),
    cardIdScopeIds: previous.cardIdScopeIds ? new Set(previous.cardIdScopeIds) : null
  }
}

function indexEntry(cache: IndexCache, card: BoardCard): void {
  cache.cardsById.set(card.id, card)
  const entry = noteEntryOf(card)
  if (entry) cache.noteEntriesById.set(entry.id, entry)
  else cache.noteEntriesById.delete(card.id)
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
  for (const [id, entry] of cache.noteEntriesById) {
    const owner = cache.cardsById.get(id)
    if (!owner || entry.boardId !== owner.boardId || cardTypeOf(owner) !== entry.kind) throw new Error('Stale note index')
  }
  if (cache.activeTaskCards.length !== cache.activeTaskCardsById.size) throw new Error('Workspace task index has stale projection')
  const activeTaskIds = new Set<string>()
  for (let index = 0; index < cache.activeTaskCards.length; index += 1) {
    const card = cache.activeTaskCards[index]
    if (activeTaskIds.has(card.id)) throw new Error(`Workspace task index contains duplicate card ${card.id}`)
    activeTaskIds.add(card.id)
    if (cardTypeOf(card) !== 'task') throw new Error(`Workspace task index contains non-task card ${card.id}`)
    if (cache.activeTaskCardsById.get(card.id) !== card) throw new Error(`Workspace task index disagrees for ${card.id}`)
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
  const calculation = useMemo((): { cache: IndexCache; indexes: WorkspaceIndexes } => {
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
    let boardMetadataChanged = false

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
        cache.noteEntriesById.delete(card.id)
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
            if (cache.boardIdByCardId.get(card.id) !== board.id) continue
            cache.noteEntriesById.delete(card.id)
            cache.cardsById.delete(card.id)
            cache.boardIdByCardId.delete(card.id)
            cache.cardIndexById.delete(card.id)
          }
        }
        continue
      }
      if (previousBoard === board && !changedBoardIds.has(board.id)) continue
      // Kanban sorting and other shell-only edits retain the exact immutable
      // card array. Keep task/card indexes intact: rebuilding them here is both
      // unnecessary and can race with a simultaneous cross-kanban card move.
      if (!cardScopeChanged && previousBoard
        && previousBoard.cards === board.cards
        && previousBoard.projectId === board.projectId
        && previousBoard.status === board.status) {
        cache.indexedBoardRefs.set(board.id, board)
        boardMetadataChanged = true
        continue
      }
      const cardArrayChange = previousBoard
        ? classifyCardArrayChange(previousBoard.cards, board.cards)
        : { kind: 'structural' as const }
      if (previousBoard && (cardArrayChange.kind === 'single-card' || cardArrayChange.kind === 'unchanged')) {
        reuseMembers(previousBoard.cards, board.cards)
      }
      if (!cardScopeChanged && previousBoard && cardArrayChange.kind === 'unchanged') {
        cache.indexedBoardRefs.set(board.id, board)
        boardMetadataChanged = true
        continue
      }
      if (!cardScopeChanged && previousBoard && cardArrayChange.kind === 'append') {
        cache.indexedBoardRefs.set(board.id, board)
        const activeProjectBoards = cache.activeBoardsByProjectId.get(board.projectId)
        const activeBoardIndex = activeProjectBoards?.findIndex((candidate) => candidate.id === board.id) ?? -1
        if (activeProjectBoards && activeBoardIndex >= 0) activeProjectBoards[activeBoardIndex] = board
        for (let offset = 0; offset < cardArrayChange.added.length; offset += 1) {
          const card = cardArrayChange.added[offset]
          if (!cardInScope(card)) continue
          const cardIndex = previousBoard.cards.length + offset
          indexEntry(cache, card)
          cache.boardIdByCardId.set(card.id, board.id)
          cache.cardIndexById.set(card.id, cardIndex)
          if (card.parentId) {
            const childIds = cache.childIdsByParentId.get(card.parentId)
            if (childIds) childIds.push(card.id)
            else cache.childIdsByParentId.set(card.parentId, [card.id])
          }
          if (cardTypeOf(card) === 'task' && effectiveLifecycleOf(card, cache.cardsById) === 'normal' && !isRuleInstanceSuppressed(card, cache.cardsById)) {
            cache.activeTaskCardsById.set(card.id, card)
          }
        }
        // Ownership lookups must always resolve to the current immutable board
        // snapshot, including cards that existed before this appended page.
        appendedBoardIds.add(board.id)
        continue
      }
      const metadataCardId = cardArrayChange.kind === 'single-card' ? cardArrayChange.cardId : undefined
      if (!cardScopeChanged && previousBoard && metadataCardId) {
        changedBoardIds.add(board.id)
        const cardIndex = cache.cardIndexById.get(metadataCardId) ?? -1
        const card = board.cards[cardIndex]?.id === metadataCardId
          ? board.cards[cardIndex]
          : board.cards.find((candidate) => candidate.id === metadataCardId)
        cache.indexedBoardRefs.set(board.id, board)
        const activeProjectBoards = cache.activeBoardsByProjectId.get(board.projectId)
        const activeBoardIndex = activeProjectBoards?.findIndex((candidate) => candidate.id === board.id) ?? -1
        if (activeProjectBoards && activeBoardIndex >= 0) activeProjectBoards[activeBoardIndex] = board
        if (card && cardInScope(card)) {
          indexEntry(cache, card)
          cache.boardIdByCardId.set(card.id, board.id)
          if (cardIndex < 0) cache.cardIndexById.set(card.id, board.cards.indexOf(card))
        }
        continue
      }
      changedBoardIds.add(board.id)
      if (previousBoard) {
        for (const card of previousBoard.cards) {
          // When a card moves between two changed kanbans, the target kanban
          // may already have indexed it. Never let the later source cleanup
          // delete the target's freshly written ownership entry.
          if (cache.boardIdByCardId.get(card.id) !== board.id) continue
          cache.noteEntriesById.delete(card.id)
          cache.cardsById.delete(card.id)
          cache.boardIdByCardId.delete(card.id)
          cache.cardIndexById.delete(card.id)
        }
      }
      cache.indexedBoardRefs.set(board.id, board)
      const members = new Set<string>()
      for (let cardIndex = 0; cardIndex < board.cards.length; cardIndex += 1) {
        const card = board.cards[cardIndex]
        members.add(card.id)
        if (!cardInScope(card)) continue
        indexEntry(cache, card)
        cache.boardIdByCardId.set(card.id, board.id)
        cache.cardIndexById.set(card.id, cardIndex)
      }
      rememberMembers(board.cards, members)
    }

    if (changedBoardIds.size) {
      for (const [parentId] of cache.childIdsByParentId) {
        const ownerId = cache.boardIdByCardId.get(parentId)
        if (!ownerId || changedBoardIds.has(ownerId)) cache.childIdsByParentId.delete(parentId)
      }
      for (const board of nextBoards) {
        if (!changedBoardIds.has(board.id)) continue
        if (!shouldIndexBoard(board)) continue
        for (const card of board.cards) {
          if (!cardInScope(card)) continue
          if (!card.parentId) continue
          const childIds = cache.childIdsByParentId.get(card.parentId)
          if (childIds) childIds.push(card.id)
          else cache.childIdsByParentId.set(card.parentId, [card.id])
        }
      }
    }

    if (activeProjectsChanged || changedBoardIds.size || boardMetadataChanged) {
      cache.activeBoardsByProjectId.clear()
      for (const board of nextBoards) {
        if (board.id === INBOX_BOARD_ID || board.status !== 'active' || !activeProjectIds.has(board.projectId)) continue
        const projectBoards = cache.activeBoardsByProjectId.get(board.projectId)
        if (projectBoards) projectBoards.push(board)
        else cache.activeBoardsByProjectId.set(board.projectId, [board])
      }
      for (const projectBoards of cache.activeBoardsByProjectId.values()) projectBoards.sort((left, right) => left.sort - right.sort)
      const taskIndexOptions = { activeProjectIds, cardsById: cache.cardsById, cardIdScope, includeSystemInbox }
      if (activeProjectsChanged) {
        cache.activeTaskCardsById = buildWorkspaceTaskIndex(nextBoards, taskIndexOptions)
      } else {
        cache.activeTaskCardsById = updateWorkspaceTaskIndex(
          cache.activeTaskCardsById, cache.boardsById, changedBoardIds, taskIndexOptions
        )
      }
      cache.activeProjectIdsKey = activeProjectIdsKey
      cache.includeSystemInbox = includeSystemInbox
    }
    // This array is a read-only projection of the single authoritative map.
    // It is never incrementally mutated, so array/map sizes cannot diverge.
    cache.activeTaskCards = [...cache.activeTaskCardsById.values()]
    // Hierarchy stores only stable ids. Card objects are projected from the
    // canonical entity map so metadata edits cannot leave stale child objects.
    cache.childrenByParentId = new Map()
    for (const [parentId, childIds] of cache.childIdsByParentId) {
      const children = childIds.flatMap((cardId) => {
        const card = cache.cardsById.get(cardId)
        return card ? [card] : []
      })
      if (children.length) cache.childrenByParentId.set(parentId, children)
    }
    if (changedBoardIds.size || appendedBoardIds.size || boardMetadataChanged) {
      cache.workspaceVersion += 1
    }
    cache.cardIdScopeIds = cardIdScope ? new Set(cardIdScope) : null
    if (import.meta.env.DEV) assertWorkspaceIndexConsistency(cache, cardIdScope)
    // Consumers receive the draft's collection identities. Future renders
    // clone them before mutation, so these snapshots stay immutable.
    return {
      cache,
      indexes: {
        workspaceVersion: cache.workspaceVersion,
        noteEntriesById: cache.noteEntriesById,
        cardsById: cache.cardsById,
        boardsById: cache.boardsById,
        boardIdByCardId: cache.boardIdByCardId,
        cardIndexById: cache.cardIndexById,
        childrenByParentId: cache.childrenByParentId,
        activeBoardsByProjectId: cache.activeBoardsByProjectId,
        activeTaskCards: cache.activeTaskCards
      }
    }
  }, [activeProjectIds, boards, cardIdScope, includeSystemInbox])
  // Only a committed React render may become the next incremental baseline.
  // Abandoned concurrent renders leave the last committed cache untouched.
  useLayoutEffect(() => {
    cacheRef.current = calculation.cache
  }, [calculation.cache])
  return calculation.indexes
}
