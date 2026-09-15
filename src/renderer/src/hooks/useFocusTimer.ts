// Renderer bridge for the main-process-owned focus clock. The main process
// supplies ticks, drives Dock/menu-bar surfaces, and announces completion.
import { useEffect } from 'react'
import type { BoardState } from '../../../shared/types'
import { uid } from '../../../shared/utils'

export interface UseFocusTimerParams {
  state: BoardState | null
  setState: React.Dispatch<React.SetStateAction<BoardState | null>>
  markSnapshotIgnoredNext: () => void
  now: number
  setNow: (value: number) => void
}

export function useFocusTimer(params: UseFocusTimerParams): void {
  const { state, setState, markSnapshotIgnoredNext, setNow } = params

  useEffect(() => window.api.onFocusTick(setNow), [setNow])

  useEffect(() => window.api.onFocusCompleted((completedFocus) => {
    const focusRecordId = uid()
    markSnapshotIgnoredNext()
    setState((current) => {
      if (!current?.focus || current.focus.cardId !== completedFocus.cardId || current.focus.endsAt !== completedFocus.endsAt) return current
      const cardId = completedFocus.cardId
      const targetType = completedFocus.targetType || 'card'
      const projectId = targetType === 'project'
        ? cardId
        : targetType === 'board'
          ? current.boards.find((board) => board.id === cardId)?.projectId || null
          : current.boards.find((board) => board.cards.some((card) => card.id === cardId))?.projectId || null
      const completedMinutes = completedFocus.durationMs / 60_000
      return {
        ...current,
        focus: null,
        focusRecords: [...current.focusRecords, {
          id: focusRecordId, targetType, targetId: cardId, projectId, completedAt: completedFocus.completedAt, minutes: completedMinutes, pomodoros: 1
        }],
        projects: targetType === 'project' ? current.projects.map((project) => project.id === cardId
          ? { ...project, focusMinutes: project.focusMinutes + completedMinutes, pomodoroCount: project.pomodoroCount + 1 }
          : project) : current.projects,
        boards: current.boards.map((board) => ({
          ...board,
          ...(targetType === 'board' && board.id === cardId
            ? { focusMinutes: board.focusMinutes + completedMinutes, pomodoroCount: board.pomodoroCount + 1 }
            : {}),
          cards: board.cards.map((card) => targetType === 'card' && card.id === cardId
            ? { ...card, focusMinutes: card.focusMinutes + completedMinutes, pomodoroCount: card.pomodoroCount + 1 }
            : card)
        }))
      }
    })
  }), [markSnapshotIgnoredNext, setState])

  // Dock menu state indicator (none/running/paused) for right-click Dock menu.
  useEffect(() => {
    const dockState = state?.focus ? (state.focus.running ? 'running' : 'paused') : 'none'
    void window.api.setDockFocusState(dockState, state?.displaySettings.language || 'zh-CN')
  }, [state?.displaySettings.language, state?.focus])

  // Synchronize the clock state and display preferences; rendering happens in main.
  useEffect(() => {
    void window.api.setStatusBarFocus(state?.focus || null, state?.displaySettings.language || 'zh-CN', {
      dockTimerEnabled: state?.displaySettings.dockTimerEnabled ?? true,
      statusBarTimerEnabled: state?.displaySettings.statusBarTimerEnabled ?? true
    }).catch((error) => console.error('同步番茄钟失败', error))
  }, [state?.displaySettings.dockTimerEnabled, state?.displaySettings.language, state?.displaySettings.statusBarTimerEnabled, state?.focus])

  // Incoming Dock/StatusBar menu action (pause/resume) — mirrors the mutation
  // the main-process would otherwise have to do directly on storage.
  useEffect(
    () =>
      window.api.onDockFocusAction((action) => {
        const timestamp = Date.now()
        setState((current) => {
          if (!current?.focus) return current
          if (action === 'pause') {
            if (!current.focus.running) return current
            return { ...current, focus: { ...current.focus, remainingMs: Math.max(0, current.focus.endsAt - timestamp), running: false } }
          }
          if (action === 'resume') {
            if (current.focus.running) return current
            const remainingMs = Math.max(0, current.focus.remainingMs)
            return { ...current, focus: { ...current.focus, startedAt: timestamp, endsAt: timestamp + remainingMs, running: true } }
          }
          return current
        })
        setNow(timestamp)
      }),
    [setState, setNow]
  )
}
