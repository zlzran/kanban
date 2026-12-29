import { subscribeEntities } from '../platform/entitySubscriptions'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BoardCard, BoardState, CardExecutionContext, RemoteEntityChange } from '../../../shared/types'
import { executionChangesAffectCards, executionContextBatches, executionContextCardStamp, requiresExecutionContext, type ExecutionCheck } from '../../../shared/utils/executionContexts'
import { cardStartBlockersFromExecutionContext } from '../domain/cardLifecycle'
import { workspaceRepository } from '../platform/electronWorkspaceRepository'

const EXECUTION_CONTEXT_TIMEOUT_MS = 5_000
class ExecutionContextTimeoutError extends Error {}

async function loadExecutionContextsWithTimeout(cardIds: string[]): Promise<Record<string, CardExecutionContext>> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      workspaceRepository.loadCardExecutionContexts(cardIds),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new ExecutionContextTimeoutError()), EXECUTION_CONTEXT_TIMEOUT_MS)
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export function pageExecutionFacts(
  cards: BoardCard[], state: BoardState,
  contexts: Record<string, CardExecutionContext> | null, minuteNow: number
): Record<string, string[]> {
  const result: Record<string, string[]> = {}
  if (!contexts) return result // Unknown is not a business-rule blocker.
  for (const card of cards) {
    if (card.status !== 'in_progress') continue
    const context = contexts[card.id]
    if (!context) continue
    const blockers = cardStartBlockersFromExecutionContext(state, context, card.id, minuteNow)
    if (blockers.length) result[card.id] = blockers.map((blocker) => blocker.message)
  }
  return result
}

/** Bounded, event-invalidated execution facts with explicit unknown/error states. */
export function usePagedCardExecutionFacts(cards: BoardCard[], state: BoardState, now: number): {
  blockers: Record<string, string[]>
  checks: Record<string, ExecutionCheck>
} {
  const minuteNow = Math.floor(now / 60_000) * 60_000
  const boardExecutionModes = useMemo(() => new Map(state.boards.map((board) => [board.id, board.executionMode])), [state.boards])
  const candidates = useMemo(() => cards.filter((card) => requiresExecutionContext(
    card, boardExecutionModes.get(card.boardId), minuteNow
  )), [boardExecutionModes, cards, minuteNow])
  const candidateKey = useMemo(() => candidates
    .map(executionContextCardStamp).sort().join('|'), [candidates])
  const [revision, setRevision] = useState(0)
  const [boardRevisions, setBoardRevisions] = useState<Map<string, number>>(() => new Map())
  const retry = useCallback(() => setRevision((value) => value + 1), [])
  type Entry = { stamp: string; context?: CardExecutionContext; classified: boolean; error: boolean }
  const [entries, setEntries] = useState<Record<string, Entry>>({})
  const stamp = (card: BoardCard): string => `${revision}/${boardRevisions.get(card.boardId) ?? 0}/${executionContextCardStamp(card)}`
  const desiredStampsRef = useRef(new Map<string, string>())
  const inFlightRef = useRef(new Set<string>())
  const generationRef = useRef(0)
  const mountedRef = useRef(true)
  desiredStampsRef.current = new Map(candidates
    .map((card) => [card.id, stamp(card)]))
  const contexts = useMemo(() => Object.fromEntries(cards.flatMap((card) => {
    const context = entries[card.id]?.context
    return context ? [[card.id, context]] : []
  })), [cards, entries])

  useEffect(() => {
    const stop = subscribeEntities(['card', 'board', 'project', 'card_relation'], (changes: RemoteEntityChange[], local) => {
      // A local creation cannot reopen an existing cross-kanban prerequisite.
      // Revalidate its sequential siblings without disabling every other column.
      if (local && changes.length && changes.every(change => change.entityType === 'card' &&
        change.operation === 'upsert' && change.boardId)) {
        const touched = new Set(changes.map(change => change.boardId))
        const resident = new Set(cards.map(card => card.boardId))
        if (cards.some(card => touched.has(card.boardId))) setBoardRevisions(previous => {
          const next = new Map<string, number>()
          for (const id of resident) next.set(id, (previous.get(id) ?? 0) + Number(touched.has(id)))
          return next
        })
      } else if (executionChangesAffectCards(changes, cards, contexts)) retry()
    })
    const switched = (): void => {
      generationRef.current += 1
      desiredStampsRef.current = new Map()
      inFlightRef.current.clear()
      setBoardRevisions(new Map())
      setEntries({})
      retry()
    }
    window.addEventListener('yishankanban:workspace-switched', switched)
    return () => {
      stop()
      window.removeEventListener('yishankanban:workspace-switched', switched)
    }
  }, [cards, contexts, retry])

  useEffect(() => {
    // React StrictMode deliberately runs an extra setup/cleanup cycle in
    // development. Restore the mounted flag in setup so responses from the
    // real mount are not discarded forever after that probe cleanup.
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    const stamps = new Map(candidates.map((card) => [card.id, stamp(card)]))
    const generation = generationRef.current
    const ids = candidates.filter((card) => {
      const targetStamp = stamps.get(card.id)!
      return (entries[card.id]?.stamp !== targetStamp || entries[card.id]?.error)
        && !inFlightRef.current.has(`${card.id}:${targetStamp}`)
    }).map((card) => card.id)
    const load = async (chunk: string[]): Promise<void> => {
      if (!chunk.length) return
      const requestKeys = chunk.map((id) => `${id}:${stamps.get(id)!}`)
      for (const key of requestKeys) inFlightRef.current.add(key)
      try {
        const result = await loadExecutionContextsWithTimeout(chunk)
        if (!mountedRef.current || generationRef.current !== generation) return
        setEntries((current) => {
          const next = { ...current }
          for (const id of chunk) {
            const targetStamp = stamps.get(id)!
            if (desiredStampsRef.current.get(id) !== targetStamp) continue
            next[id] = { stamp: targetStamp, context: result[id], classified: true, error: false }
          }
          return next
        })
      } catch (error) {
        if (!mountedRef.current || generationRef.current !== generation) return
        console.error('加载分页卡片执行状态失败', error)
        setEntries((current) => {
          const next = { ...current }
          for (const id of chunk) {
            const targetStamp = stamps.get(id)!
            if (desiredStampsRef.current.get(id) !== targetStamp) continue
            next[id] = { ...next[id], stamp: targetStamp, classified: next[id]?.classified || false, error: true }
          }
          return next
        })
      } finally {
        for (const key of requestKeys) inFlightRef.current.delete(key)
      }
    }
    setEntries((current) => Object.fromEntries(Object.entries(current).filter(([id]) => stamps.has(id))))
    for (const chunk of executionContextBatches(ids)) void load(chunk)
  }, [candidateKey, revision, boardRevisions])

  return useMemo(() => ({
    blockers: pageExecutionFacts(cards, state, contexts, minuteNow),
    checks: Object.fromEntries(candidates.filter((card) =>
      entries[card.id]?.stamp !== stamp(card) || entries[card.id]?.error)
      .map((card) => [card.id, { status: entries[card.id]?.stamp === stamp(card) && entries[card.id]?.error ? 'error' as const : 'loading' as const,
        classified: entries[card.id]?.classified || false, retry }]))
  }), [cards, candidates, state, contexts, minuteNow, entries, revision, boardRevisions, retry])
}
