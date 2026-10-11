import { useEffect, useMemo, useState } from 'react'
import type { CardExecutionContext } from '../../../shared/types'
import { cardStartBlockersFromExecutionContext } from '../domain/cardLifecycle'
import { workspaceRepository } from '../platform/electronWorkspaceRepository'

/**
 * Execution facts for SQLite-backed, progressively paged surfaces.
 *
 * These surfaces own their bounded card rows. They must never derive waiting
 * state from the unrelated task-view residency cache. Exact target contexts
 * are fetched in bounded batches and remain page-local.
 */
export function usePagedCardExecutionFacts(
  cards: BoardCard[],
  state: BoardState,
  now: number
): Record<string, string[]> {
  const minuteNow = Math.floor(now / 60_000) * 60_000
  const candidateKey = useMemo(() => cards
    .filter((card) => card.status === 'in_progress')
    .map((card) => `${card.id}:${card.recordVersion || 0}:${card.updatedAt}`)
    .sort()
    .join('|'), [cards])
  const [contexts, setContexts] = useState<Record<string, CardExecutionContext>>({})

  useEffect(() => {
    const ids = cards.filter((card) => card.status === 'in_progress').map((card) => card.id)
    if (!ids.length) { setContexts({}); return }
    let cancelled = false
    const chunks: string[][] = []
    for (let index = 0; index < ids.length; index += 120) chunks.push(ids.slice(index, index + 120))
    void Promise.all(chunks.map((chunk) => workspaceRepository.loadCardExecutionContexts(chunk)))
      .then((parts) => {
        if (!cancelled) setContexts(Object.assign({}, ...parts))
      })
      .catch((error) => console.error('加载分页卡片执行状态失败', error))
    return () => { cancelled = true }
  }, [candidateKey])

  return useMemo(() => {
    const result: Record<string, string[]> = {}
    for (const card of cards) {
      if (card.status !== 'in_progress') continue
      const context = contexts[card.id]
      if (!context) continue
      const exactState = {
        ...state,
        boards: [...state.boards.filter((board) => board.id !== context.board.id), context.board]
      }
      const blockers = cardStartBlockersFromExecutionContext(exactState, context, card.id, minuteNow)
      if (blockers.length) result[card.id] = blockers.map((blocker) => blocker.message)
    }
    return result
  }, [candidateKey, contexts, minuteNow, state])
}
