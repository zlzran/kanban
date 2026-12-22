// Undo/redo stack for BoardState mutations. Owns the undo/redo refs and the
// state-diffing effect. External callers can opt-out a setState mutation from
// auto-pushing onto the stack via `markSnapshotIgnoredNext()` (which mirrors
// the original `historyModeRef.current = 'ignore'` pattern). After an undo or
// redo, the hook also mutates the board-display-selections companion state
// via the `setBoardDisplaySelections` callback so the UI matches the snapshot.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { formatLocalized, localize } from '../contexts/LanguageContext'
import type { BoardState } from '../../../shared/types'
import type { BoardParentDisplay } from '../features/boards/BoardComponents'
import type { ReversibleOperation } from '../domain/history'
import {
  applyUndoSnapshot,
  describeOperation,
  operationMergeKey,
  sameUndoSnapshot,
  shouldShowOperationNotice,
  takeUndoSnapshot
} from '../domain/history'
import { committedEdits, type HistoryFrame } from '../domain/historyFrames'
import { classifyCardArrayChange } from '../domain/cardArrayChange'
import { captureWorkspaceGuard, workspaceRepository } from '../platform/electronWorkspaceRepository'
import {
  applyHistoryMutationResult,
  buildHistoryMutationBatch,
  historyMutationBatchHasChanges
} from '../domain/historyPersistence'

export interface UseUndoRedoParams {
  frame: HistoryFrame
  setState: React.Dispatch<React.SetStateAction<BoardState | null>>
  setBoardDisplaySelections: React.Dispatch<React.SetStateAction<Record<string, BoardParentDisplay>>>
  uid: () => string
}

export interface UseUndoRedoResult {
  undo: () => void
  redo: () => void
  clearHistory: () => void
  markSnapshotIgnoredNext: () => void
  showNotice: (message: string) => void
  showCardCompletionNotice: (message: string) => void
  showImportantNotice: (message: string) => void
  historyNotice: string | null
  importantNotice: string | null
}

const HISTORY_LIMIT = 50
const HISTORY_MERGE_WINDOW_MS = 700
const NOTICE_DURATION_MS = 3500
// Keep the completed-operation banner implementation available, but suppress it
// app-wide for now. Important/blocking notices use a separate channel below.
const OPERATION_COMPLETION_NOTICES_ENABLED = false

// eslint-disable-next-line max-lines-per-function
export function useUndoRedo(params: UseUndoRedoParams): UseUndoRedoResult {
  const { frame, setState, setBoardDisplaySelections, uid } = params
  const state = frame.state

  const undoStackRef = useRef<ReversibleOperation[]>([])
  const redoStackRef = useRef<ReversibleOperation[]>([])
  const previousFrame = useRef<HistoryFrame | null>(null)
  const currentStateRef = useRef<BoardState | null>(state)
  currentStateRef.current = state
  const historyPersistencePendingRef = useRef(false)
  // 'undo' → undo applied, skip snapshot; 'redo' → redo applied, skip snapshot;
  // 'ignore' → caller-initiated "don't auto-push this change"; null → default.
  const historyModeRef = useRef<'undo' | 'redo' | 'ignore' | null>(null)
  const historyNoticeTimerRef = useRef<number | null>(null)
  const importantNoticeTimerRef = useRef<number | null>(null)
  const [historyNotice, setHistoryNotice] = useState<string | null>(null)
  const [importantNotice, setImportantNotice] = useState<string | null>(null)

  const showHistoryNotice = useCallback((message: string): void => {
    if (!OPERATION_COMPLETION_NOTICES_ENABLED) return
    if (historyNoticeTimerRef.current !== null) window.clearTimeout(historyNoticeTimerRef.current)
    setHistoryNotice(message)
    historyNoticeTimerRef.current = window.setTimeout(() => {
      historyNoticeTimerRef.current = null
      setHistoryNotice(null)
    }, NOTICE_DURATION_MS)
  }, [])

  // Card completion is the one routine action that deliberately keeps a
  // lightweight acknowledgement. Keep it separate from the disabled generic
  // operation notices so unrelated edits and navigation remain quiet.
  const showCardCompletionNotice = useCallback((message: string): void => {
    if (historyNoticeTimerRef.current !== null) window.clearTimeout(historyNoticeTimerRef.current)
    setHistoryNotice(message)
    historyNoticeTimerRef.current = window.setTimeout(() => {
      historyNoticeTimerRef.current = null
      setHistoryNotice(null)
    }, NOTICE_DURATION_MS)
  }, [])

  const showImportantNotice = useCallback((message: string): void => {
    if (importantNoticeTimerRef.current !== null) window.clearTimeout(importantNoticeTimerRef.current)
    setImportantNotice(message)
    importantNoticeTimerRef.current = window.setTimeout(() => {
      importantNoticeTimerRef.current = null
      setImportantNotice(null)
    }, NOTICE_DURATION_MS)
  }, [])

  const clearHistory = useCallback((): void => {
    undoStackRef.current = []
    redoStackRef.current = []
  }, [])

  const markSnapshotIgnoredNext = useCallback((): void => {
    historyModeRef.current = 'ignore'
  }, [])

  const replay = useCallback((direction: 'undo' | 'redo'): void => {
    if (historyPersistencePendingRef.current) return
    const undoing = direction === 'undo'
    const stack = undoing ? undoStackRef.current : redoStackRef.current
    const operation = stack.at(-1)
    const current = currentStateRef.current
    if (!current) return
    if (!operation) {
      showImportantNotice(undoing ? localize('没有可撤回的操作', 'Nothing to undo')
        : localize('没有可取消撤销的操作', 'Nothing to redo'))
      return
    }
    const source = undoing ? operation.forward : operation.inverse
    const destination = undoing ? operation.inverse : operation.forward
    const active = captureWorkspaceGuard()
    let target: BoardState
    try {
      target = applyUndoSnapshot(current, destination, source)
    } catch {
      showImportantNotice(localize('相关卡片已变更，无法安全执行此操作。请检查最新内容。',
        'A card changed elsewhere. Review the latest content before trying again.'))
      return
    }
    const batch = buildHistoryMutationBatch(takeUndoSnapshot(current), takeUndoSnapshot(target))
    historyPersistencePendingRef.current = true
    void workspaceRepository.applyWorkspaceMutationBatch(batch).then(result => {
      if (!active() || stack !== (undoing ? undoStackRef.current : redoStackRef.current)) return
      const index = stack.indexOf(operation)
      if (index < 0) return
      const interveningEdit = index !== stack.length - 1
      stack.splice(index, 1)
      if (!interveningEdit) (undoing ? redoStackRef : undoStackRef).current.push(operation)
      historyModeRef.current = direction
      setState(latest => {
        if (!latest || !active()) return latest
        if (latest === current) return applyHistoryMutationResult(target, result)
        try {
          return applyHistoryMutationResult(applyUndoSnapshot(latest, destination, source), result)
        } catch {
          // A newer change won after SQLite committed. Keep that version.
          return applyHistoryMutationResult(latest, result)
        }
      })
      setBoardDisplaySelections(destination.boardDisplaySettings)
      showHistoryNotice(undoing
        ? formatLocalized('已撤销：{operation}', 'Undid: {operation}', { operation: operation.description })
        : formatLocalized('已取消撤销：{operation}', 'Redid: {operation}', { operation: operation.description }))
    }).catch(error => {
      if (!active()) return
      console.error('历史操作保存失败', error)
      showImportantNotice(undoing ? localize('撤回未能保存，请刷新后重试。', 'The undo could not be saved. Refresh and try again.')
        : localize('重做未能保存，请刷新后重试。', 'The redo could not be saved. Refresh and try again.'))
    }).finally(() => {
      historyPersistencePendingRef.current = false
    })
  }, [setBoardDisplaySelections, setState, showHistoryNotice, showImportantNotice])
  const undo = useCallback(() => replay('undo'), [replay])
  const redo = useCallback(() => replay('redo'), [replay])

  // Notice-timer cleanup on unmount.
  useEffect(() => () => {
    if (historyNoticeTimerRef.current !== null) window.clearTimeout(historyNoticeTimerRef.current)
    if (importantNoticeTimerRef.current !== null) window.clearTimeout(importantNoticeTimerRef.current)
  }, [])

  // Core: compare BoardState snapshots whenever `state` changes and either skip
  // (undo/redo/ignore-flagged) or push a new ReversibleOperation onto the stack.
  // Register the transition before the committed UI can accept another
  // keyboard event. A passive effect leaves a small window where the new value
  // is visible but Command+Z still targets the preceding operation.
  useLayoutEffect(() => {
    const prior = previousFrame.current
    previousFrame.current = frame
    const edits = committedEdits(prior, frame)
    if (historyModeRef.current) {
      historyModeRef.current = null
      return
    }
    for (const { before: previous, after: state } of edits) {
      const inverse = takeUndoSnapshot(previous)
      const forward = takeUndoSnapshot(state)
      if (sameUndoSnapshot(inverse, forward)) continue
      // Ignore renderer-only changes (for example note Markdown projections and
      // authoritative record-version refreshes) that produce no reversible
      // SQLite mutation. This also keeps navigation out of operation history.
      if (!historyMutationBatchHasChanges(buildHistoryMutationBatch(inverse, forward))) continue
      // Completed-operation banners are disabled, so eagerly deriving a
      // human-readable description would only rescan the whole workspace.
      // Keep it lazy until those banners are enabled again.
      let description = OPERATION_COMPLETION_NOTICES_ENABLED ? describeOperation(inverse, forward) : ''
      const metadataCardIds: string[] = []
      const previousBoardsById = new Map(previous.boards.map((board) => [board.id, board]))
      for (const board of state.boards) {
        const previousCards = previousBoardsById.get(board.id)?.cards
        if (!previousCards || previousCards === board.cards) continue
        const change = classifyCardArrayChange(previousCards, board.cards)
        if (change.kind === 'single-card') metadataCardIds.push(change.cardId)
      }
      const mergeKey = `${state.deferredHydrationVersion}:${operationMergeKey(inverse, forward, metadataCardIds)}`
      const createdAt = Date.now()
      const last = undoStackRef.current.at(-1)
      if (!historyPersistencePendingRef.current && last && last.mergeKey === mergeKey && createdAt - last.createdAt < HISTORY_MERGE_WINDOW_MS) {
        last.forward = forward
        last.createdAt = createdAt
        last.description = OPERATION_COMPLETION_NOTICES_ENABLED ? describeOperation(last.inverse, forward) : ''
        description = last.description
      } else {
        undoStackRef.current.push({ id: uid(), description, mergeKey, forward, inverse, createdAt })
        if (undoStackRef.current.length > HISTORY_LIMIT) undoStackRef.current.shift()
      }
      redoStackRef.current = []
      if (OPERATION_COMPLETION_NOTICES_ENABLED && shouldShowOperationNotice(inverse, forward)) showHistoryNotice(description)
    }
  }, [showHistoryNotice, frame, uid])

  return {
    undo,
    redo,
    clearHistory,
    markSnapshotIgnoredNext,
    showNotice: showHistoryNotice,
    showCardCompletionNotice,
    showImportantNotice,
    historyNotice,
    importantNotice
  }
}
