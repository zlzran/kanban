import { useEffect, useRef, useState } from 'react'

interface BackgroundScheduleIndex {
  candidateIds: Set<string>
  overdueIds: Set<string>
  timestamp: number
  ready: boolean
}

const EMPTY_INDEX: BackgroundScheduleIndex = {
  candidateIds: new Set(), overdueIds: new Set(), timestamp: Date.now(), ready: false
}

export function useBackgroundScheduleIndex(cards: BoardCard[], enabled = true): BackgroundScheduleIndex {
  const [index, setIndex] = useState<BackgroundScheduleIndex>(EMPTY_INDEX)
  const workerRef = useRef<Worker | null>(null)
  const generationRef = useRef(0)

  useEffect(() => {
    if (!enabled) return
    const worker = new Worker(new URL('../workers/backgroundCompute.worker.ts', import.meta.url), { type: 'module' })
    workerRef.current = worker
    const onMessage = (event: MessageEvent<{ type?: string; generation?: number; candidateIds?: string[]; overdueIds?: string[]; timestamp?: number }>): void => {
      const result = event.data
      if (result.type !== 'schedule-index' || result.generation !== generationRef.current) return
      const candidateIds = result.candidateIds || []
      const overdueIds = result.overdueIds || []
      setIndex((current) => {
        const sameIds = (currentIds: Set<string>, nextIds: string[]): boolean => currentIds.size === nextIds.length
          && nextIds.every((id) => currentIds.has(id))
        // The worker refreshes time-derived metadata every minute. Do not wake
        // the entire React tree when neither candidate nor overdue membership
        // changed; the timestamp itself is not render state.
        if (current.ready && sameIds(current.candidateIds, candidateIds) && sameIds(current.overdueIds, overdueIds)) return current
        return {
          candidateIds: new Set(candidateIds), overdueIds: new Set(overdueIds),
          timestamp: result.timestamp || Date.now(), ready: true
        }
      })
    }
    worker.addEventListener('message', onMessage)
    return () => {
      worker.removeEventListener('message', onMessage)
      worker.terminate()
      workerRef.current = null
    }
  }, [enabled])

  useEffect(() => {
    const worker = workerRef.current
    if (!worker || !enabled) return
    const generation = generationRef.current + 1
    generationRef.current = generation
    let cancelled = false
    let chunkTimer: number | null = null
    let cursor = 0
    const facts: Array<{
      id: string; kind: 'task' | 'note'; isDirectory: boolean; status: string
      repeatEnabled: boolean; repeatInstance: boolean
      availableAt: string | null; dueAt: string | null; triggerAt: string | null
    }> = []
    const prepareChunk = (): void => {
      if (cancelled) return
      const end = Math.min(cards.length, cursor + 250)
      for (; cursor < end; cursor += 1) {
        const card = cards[cursor]
        facts.push({
          id: card.id, kind: card.kind, isDirectory: card.isDirectory, status: card.status,
          repeatEnabled: card.repeatEnabled, repeatInstance: card.repeatInstance,
          availableAt: card.availableAt, dueAt: card.dueAt, triggerAt: card.triggerAt
        })
      }
      if (cursor >= cards.length) {
        worker.postMessage({ type: 'index-schedule', generation, cards: facts })
        return
      }
      // Guaranteed progress: requestIdleCallback can be postponed for a long
      // time on layout-heavy calendar screens. A zero-delay task yields to
      // input/paint between compact chunks without leaving the index blank.
      chunkTimer = window.setTimeout(prepareChunk, 0)
    }
    // Keep the last complete index visible while rebuilding. Clearing it here
    // made the calendar flash blank after every card mutation.
    chunkTimer = window.setTimeout(prepareChunk, 0)
    return () => {
      cancelled = true
      if (chunkTimer !== null) window.clearTimeout(chunkTimer)
    }
  }, [cards, enabled])

  return index
}
