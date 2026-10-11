// SQLite discovers due recurrence branches; React only receives and patches
// the small set of cards that actually changed.
import { useEffect, useRef } from 'react'
import type { BoardCard, BoardState } from '../../../shared/types'
import { dateTimeInputValue, expandRepeatCards } from '../../../shared/utils'
import { workspaceRepository } from '../platform/electronWorkspaceRepository'
import { cardMutationPatchBetween } from '../domain/cardMutationPatch'

const FOREGROUND_GRACE_MS = 1_200
const MINUTE_BOUNDARY_GRACE_MS = 250

export function useRepeatExpander(
  state: BoardState | null,
  setState: React.Dispatch<React.SetStateAction<BoardState | null>>,
  markSnapshotIgnoredNext: () => void,
  setNow: (value: number) => void
): void {
  const stateRef = useRef(state)
  const runningRef = useRef(false)
  stateRef.current = state

  useEffect(() => {
    let foregroundTimer: number | null = null
    let recurrenceTimer: number | null = null
    let legacyListenersInstalled = false
    let disposed = false
    const checkDueRules = async (): Promise<void> => {
      if (disposed || document.hidden || runningRef.current) return
      runningRef.current = true
      const timestamp = Date.now()
      try {
        const atValue = dateTimeInputValue(new Date(timestamp))
        const dueRules = await workspaceRepository.listDueRecurrenceRules(atValue)
        if (dueRules !== null) {
          const changedCards = (await Promise.all(dueRules.map((rule) => workspaceRepository.expandRecurrenceRule(rule.id, atValue))))
            .flatMap((cards) => cards || [])
          if (changedCards.length && !disposed) setState((current) => {
            if (!current) return current
            const changedById = new Map(changedCards.map((card) => [card.id, card]))
            const boards = current.boards.map((board) => {
              const boardChanges = changedCards.filter((card) => card.boardId === board.id)
              if (!boardChanges.length) return board
              const residentIds = new Set(board.cards.map((card) => card.id))
              const residentRuleIds = new Set(board.cards.filter((card) => card.repeatEnabled).map((card) => card.id))
              const cards = board.cards.map((card) => changedById.get(card.id) || card)
              for (const card of boardChanges) if (!residentIds.has(card.id) && card.generatedByRuleId
                && residentRuleIds.has(card.generatedByRuleId)) cards.push(card)
              return { ...board, cards }
            })
            markSnapshotIgnoredNext()
            return { ...current, boards, incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1 }
          })
          queueMicrotask(() => setNow(timestamp))
          return
        }
        const contexts = await workspaceRepository.loadDueRecurrenceContexts(atValue)
        const changedByBoard = new Map<string, BoardCard[]>()
        const beforeByCardId = new Map<string, BoardCard>()
        const kernelPersistedIds = new Set<string>()
        for (const context of contexts) {
          if (disposed) return
          const current = stateRef.current
          if (!current) return
          // SQLite already validated project/kanban lifecycle. A projectless
          // bounded state keeps this independent of renderer hydration.
          const sourceBoard = { ...context.board, projectId: '' }
          const rule = sourceBoard.cards.find((card) => card.repeatEnabled)
          const kernelCards = rule ? await workspaceRepository.expandRecurrenceRule(rule.id, dateTimeInputValue(new Date(timestamp))) : null
          const expanded = kernelCards ? null : expandRepeatCards(
            { ...current, boards: [sourceBoard] },
            new Date(timestamp),
            new Set([sourceBoard.id])
          )
          const resultBoard = expanded?.boards[0]
          if (!kernelCards && (!resultBoard || resultBoard === sourceBoard)) continue
          const beforeById = new Map(sourceBoard.cards.map((card) => [card.id, card]))
          for (const [id, card] of beforeById) beforeByCardId.set(id, card)
          const changed = kernelCards || resultBoard!.cards.filter((card) => beforeById.get(card.id) !== card)
          if (kernelCards) for (const card of kernelCards) kernelPersistedIds.add(card.id)
          if (!changed.length) continue
          const accumulated = changedByBoard.get(sourceBoard.id)
          if (accumulated) accumulated.push(...changed)
          else changedByBoard.set(sourceBoard.id, changed)
        }
        const changedCards = [...new Map(
          [...changedByBoard.values()].flat().map((card) => [card.id, card])
        ).values()]
        if (!changedCards.length || disposed) return
        const created = changedCards.filter((card) => !beforeByCardId.has(card.id) && !kernelPersistedIds.has(card.id))
        const updates = changedCards.flatMap((card) => {
          const before = beforeByCardId.get(card.id)
          if (!before || kernelPersistedIds.has(card.id)) return []
          const patch = cardMutationPatchBetween(before, card)
          return Object.keys(patch).length ? [{ before, patch }] : []
        })
        await Promise.all([
          ...(created.length ? [workspaceRepository.createCards(created)] : []),
          ...updates.map(({ before, patch }) => workspaceRepository.patchCard(before.id, patch, before.recordVersion))
        ])
        if (disposed) return
        setState((current) => {
          if (!current) return current
          let patched = false
          const boards = current.boards.map((board) => {
            const changed = changedByBoard.get(board.id)
            if (!changed?.length) return board
            const changedById = new Map(changed.map((card) => [card.id, card]))
            const residentIds = new Set(board.cards.map((card) => card.id))
            const hasResidentRule = board.cards.some((card) => card.repeatEnabled
              && changed.some((item) => item.id === card.id || item.generatedByRuleId === card.id || item.parentId === card.id))
            const cards = board.cards.map((card) => changedById.get(card.id) || card)
            if (hasResidentRule) for (const card of changed) if (!residentIds.has(card.id)) cards.push(card)
            patched = true
            return { ...board, cards }
          })
          if (!patched) return current
          markSnapshotIgnoredNext()
          const next = {
            ...current,
            boards,
            incrementalPersistenceVersion: (current.incrementalPersistenceVersion || 0) + 1
          }
          stateRef.current = next
          return next
        })
        queueMicrotask(() => setNow(timestamp))
      } catch (error) {
        console.error('更新重复卡片失败', error)
      } finally {
        runningRef.current = false
      }
    }
    const scheduleAfterForeground = (): void => {
      if (document.hidden || foregroundTimer !== null) return
      foregroundTimer = window.setTimeout(() => {
        foregroundTimer = null
        void checkDueRules()
      }, FOREGROUND_GRACE_MS)
    }
    const scheduleNextMinute = (): void => {
      if (disposed || document.hidden) return
      if (recurrenceTimer !== null) window.clearTimeout(recurrenceTimer)
      const timestamp = Date.now()
      const delay = 60_000 - (timestamp % 60_000) + MINUTE_BOUNDARY_GRACE_MS
      recurrenceTimer = window.setTimeout(() => {
        recurrenceTimer = null
        void checkDueRules()
        scheduleNextMinute()
      }, delay)
    }
    const onVisibilityChange = (): void => {
      if (document.hidden) {
        if (foregroundTimer !== null) window.clearTimeout(foregroundTimer)
        foregroundTimer = null
        if (recurrenceTimer !== null) window.clearTimeout(recurrenceTimer)
        recurrenceTimer = null
      } else {
        scheduleAfterForeground()
        scheduleNextMinute()
      }
    }
    // Kernel-enabled builds schedule recurrence maintenance in Electron's main
    // process. Keep this hook only as the legacy compatibility scheduler.
    void workspaceRepository.getRecurrenceSchedulerMode().then((mode) => {
      if (disposed || mode === 'main') return
      legacyListenersInstalled = true
      window.addEventListener('focus', scheduleAfterForeground)
      document.addEventListener('visibilitychange', onVisibilityChange)
      scheduleAfterForeground()
      scheduleNextMinute()
    }).catch(() => {
      if (disposed) return
      legacyListenersInstalled = true
      window.addEventListener('focus', scheduleAfterForeground)
      document.addEventListener('visibilitychange', onVisibilityChange)
      scheduleAfterForeground()
      scheduleNextMinute()
    })
    return () => {
      disposed = true
      if (foregroundTimer !== null) window.clearTimeout(foregroundTimer)
      if (recurrenceTimer !== null) window.clearTimeout(recurrenceTimer)
      if (legacyListenersInstalled) {
        window.removeEventListener('focus', scheduleAfterForeground)
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
    }
  }, [markSnapshotIgnoredNext, setNow, setState])
}
