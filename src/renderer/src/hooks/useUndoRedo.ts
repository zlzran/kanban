import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { localize } from '../contexts/LanguageContext'
import type { BoardCard, BoardState } from '../../../shared/types'
import { flushSync } from 'react-dom'
import { applyCardEdit, captureCardEdit, mergeTextEdit } from '../domain/cardHistory'

import {
  historyDetail,
  applyUndoSnapshot,
  sameUndoSnapshot,
  takeUndoSnapshot
} from '../domain/history'
import { committedEdits, type HistoryFrame } from '../domain/historyFrames'
import { mergeCommittedCards } from '../domain/mergeCommittedCards'
import { changedRows, invalidateHistoryEntry, packHistory, unpackHistory, type HistoryCommand, type HistoryEntry as Entry } from '../domain/localHistory'
import { captureWorkspaceGuard, workspaceRepository, deviceUndo } from '../platform/electronWorkspaceRepository'
import {
  applyHistoryMutationResult,
  buildHistoryMutationBatch,
  historyMutationBatchHasChanges
} from '../domain/historyPersistence'

function notifyHistoryChange(): void {
  window.dispatchEvent(new Event('yishankanban:history-changed'))
}

type Direction = 'undo' | 'redo'
export interface UseUndoRedoParams {
  storageSwitching: boolean
  pageFilterSettingsRef: React.MutableRefObject<BoardState['pageFilterSettings']>
  frame: HistoryFrame
  setState: React.Dispatch<React.SetStateAction<BoardState | null>>
}

export type HistoryItem = { label: string; detail?: string; projectIds?: string[]; createdAt: number; apply: () => void }

function actionLabel(batch: ReturnType<typeof buildHistoryMutationBatch>): string {
  if (batch.projectCreates?.length) return localize('创建项目', 'Create project')
  if (batch.boardCreates?.length) return localize('添加看板', 'Add kanban')
  if (batch.tagCreates?.length || batch.tags?.length) return localize('修改标签', 'Edit tags')
  if (batch.projects?.length || batch.projectLifecycles?.length) return localize('修改项目', 'Edit project')
  if (batch.boards?.length) return localize('修改看板', 'Edit kanban')
  if (batch.cards.creates.length) return localize('创建卡片', 'Create card')
  if (batch.cards.positions?.length) return localize('移动卡片', 'Move card')
  if (batch.cards.patches.length > 1) return localize('批量修改卡片', 'Edit cards')
  const patch = batch.cards.patches[0]?.patch
  if (patch) {
    if (patch.status === 'deleted') return localize('删除卡片', 'Delete card')
    if (patch.status === 'done') return localize('完成任务', 'Complete task')
    if ('title' in patch) return localize('修改卡片标题', 'Edit card title')
    if ('content' in patch) return localize('修改卡片内容', 'Edit card content')
    if ('flagged' in patch) return patch.flagged ? localize('标记重要', 'Mark important') : localize('取消重要', 'Unmark important')
    if ('status' in patch) return localize('修改任务状态', 'Change task status')
    if ('dueAt' in patch || 'availableAt' in patch) return localize('修改任务时间', 'Change task time')
    if (patch.addTagIds || patch.removeTagIds) return localize('修改卡片标签', 'Edit card tags')
    return localize('修改卡片', 'Edit card')
  }
  return localize('修改数据', 'Edit data')
}

export interface UseUndoRedoResult {
  recordAction: (label: string, external: HistoryCommand, detail?: string) => void
  readHistory: () => { undo: HistoryItem[]; redo: HistoryItem[]; clear: () => void }
  undo: () => void
  redo: () => void
  clearHistory: (detach?: boolean) => void
  showNotice: (message: string) => void
  showCardCompletionNotice: (message: string) => void
  showImportantNotice: (message: string) => void
  historyNotice: string | null
  importantNotice: string | null
}

const HISTORY_LIMIT = 100

// Bound retained row references, including arrays from structural commands.
// Keep the newest operation even if a single large batch exceeds the budget.
function trimHistory(stack: Entry[]): void {
  let remaining = 250_000
  for (let i = stack.length - 1; i >= 0; i--) {
    const entry = stack[i]
    remaining -= 'edit' in entry ? entry.edit.fields.size * 2 : 'external' in entry ? 1 :
      [entry.inverse, entry.forward].reduce((sum, state) => sum + state.projects.length + state.tags.length +
        state.boards.reduce((n, board) => n + 1 + board.cards.length, 0), 0)
    if (remaining < 0 || stack.length - i > HISTORY_LIMIT) {
      stack.splice(0, Math.min(i + 1, stack.length - 1))
      break
    }
  }
}
const HISTORY_MERGE_WINDOW_MS = 1000
const NOTICE_DURATION_MS = 3500
// Keep the completed-operation banner implementation available, but suppress it
// app-wide for now. Important/blocking notices use a separate channel below.
const OPERATION_COMPLETION_NOTICES_ENABLED = false

// eslint-disable-next-line max-lines-per-function
export function useUndoRedo(params: UseUndoRedoParams): UseUndoRedoResult {
  const { frame, setState, storageSwitching, pageFilterSettingsRef } = params
  const state = frame.state

  const undoStackRef = useRef<Entry[]>([])
  const redoStackRef = useRef<Entry[]>([])
  const previousFrame = useRef<HistoryFrame | null>(null)
  const currentStateRef = useRef<BoardState | null>(state)
  useLayoutEffect(() => { currentStateRef.current = state }, [state])
  const requests = useRef<Direction[]>([])
  const epoch = useRef(0)
  const historyPersistencePendingRef = useRef(false)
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

  // Card completion and note task creation deliberately keep a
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

  useEffect(() => {
    const onCreated = (event: Event): void => showCardCompletionNotice((event as CustomEvent<string>).detail)
    window.addEventListener('yishankanban:note-task-created', onCreated)
    return () => window.removeEventListener('yishankanban:note-task-created', onCreated)
  }, [showCardCompletionNotice])

  const showImportantNotice = useCallback((message: string): void => {
    if (importantNoticeTimerRef.current !== null) window.clearTimeout(importantNoticeTimerRef.current)
    setImportantNotice(message)
    importantNoticeTimerRef.current = window.setTimeout(() => {
      importantNoticeTimerRef.current = null
      setImportantNotice(null)
    }, NOTICE_DURATION_MS)
  }, [])

  const scope = useRef<string | null>(null)
  const dirty = useRef(false)
  const restoring = useRef<Promise<boolean> | null>(null)
  const historyError = useCallback(() => {
    showImportantNotice(localize('操作历史暂时无法保存，刷新后可能无法撤销。', 'History could not be saved. Undo may be unavailable after reload.'))
  }, [showImportantNotice])
  const persist = useCallback(() => {
    const key = scope.current
    if (!key) { dirty.current = true; return }
    dirty.current = false
    let data: string | null
    try { data = packHistory(undoStackRef.current, redoStackRef.current) }
    catch { historyError(); return }
    void deviceUndo.save(key, data).then(saved => {
      if (!saved && scope.current === key) historyError()
    }).catch(historyError)
  }, [historyError])

  const clearHistory = useCallback((detach = false): void => {
    epoch.current++
    requests.current = []
    undoStackRef.current = []
    redoStackRef.current = []
    if (detach) {
      scope.current = null
      dirty.current = false
      previousFrame.current = null
    } else persist()
    notifyHistoryChange()
  }, [persist])

  const ready = !!state && !storageSwitching
  useLayoutEffect(() => {
    if (!ready || scope.current) return
    let cancelled = false
    const token = epoch.current
    const active = captureWorkspaceGuard()
    const load = async () => {
      let result
      try {
        result = await deviceUndo.load()
      } catch {
        if (cancelled || !active()) return
        try {
          result = await deviceUndo.load()
        } catch {
          if (!cancelled && active()) showImportantNotice(localize('无法读取操作历史，请检查文件权限后刷新。本次操作仅在当前窗口可撤回。', 'Could not read history. Check file permissions and reload. Undo is limited to this window.'))
          return
        }
      }
      if (cancelled || !active() || !currentStateRef.current) return
      if (!result) {
        showImportantNotice(localize('请完全退出并重新打开移山看板，启用操作历史保存。', 'Quit and reopen Yishan Kanban to enable history saving.'))
        return
      }
      const { key, data } = result
      if (data !== null && token === epoch.current) {
        let saved
        try {
          saved = unpackHistory(data, takeUndoSnapshot(currentStateRef.current))
        } catch {
          showImportantNotice(localize('操作历史格式异常，原文件已保留。本次操作仅在当前窗口可撤回。', 'Invalid history format. The original file was preserved. Undo is limited to this window.'))
          return
        }
        undoStackRef.current.unshift(...saved.undo)
        trimHistory(undoStackRef.current)
        if (!dirty.current) redoStackRef.current = saved.redo
      }
      scope.current = key
      const unchanged = !dirty.current
      if (!unchanged) persist()
      notifyHistoryChange()
      return unchanged
    }
    const pending = load().then(unchanged => {
      if (restoring.current === pending) restoring.current = null
      return unchanged === true && !cancelled && active() && token === epoch.current
    })
    restoring.current = pending
    return () => {
      cancelled = true
      if (restoring.current === pending) restoring.current = null
    }
  }, [ready, persist, showImportantNotice])

  const recordAction = useCallback((label: string, external: HistoryCommand, detail?: string) => {
    undoStackRef.current.push({ createdAt: Date.now(), label, detail, external })
    trimHistory(undoStackRef.current)
    redoStackRef.current = []
    persist()
    notifyHistoryChange()
  }, [persist])

  const replayCommand = useCallback(async (cmd: HistoryCommand, undo: boolean) => {
    const active = captureWorkspaceGuard()
    if (cmd.kind === 'habit') {
      const { date, habitId, note, before, after } = cmd
      const latest = await workspaceRepository.loadHabitPage(date, date)
      const live = latest.checkins.find(item => item.habitId === habitId && item.date === date)
      if (!active() || (live?.value ?? 0) !== (undo ? after : before) || (live?.note ?? '') !== note) throw new Error('HISTORY_CONFLICT')
      await workspaceRepository.setHabitCheckin(habitId, date, undo ? before : after, note, {
        value: undo ? after : before, note, target: cmd.target
      })
      if (active()) window.dispatchEvent(new CustomEvent('yishankanban:entities-changed', {
        detail: [{ entityType: 'habit_checkin', entityId: habitId, operation: 'upsert' }]
      }))
      return
    }
    if (cmd.kind === 'today') {
      const expected = undo ? cmd.after : cmd.before
      const value = undo ? cmd.before : cmd.after
      for (const key of Object.keys(expected) as (keyof typeof expected)[]) {
        if (JSON.stringify(pageFilterSettingsRef.current[key]) !== JSON.stringify(expected[key])) throw new Error('HISTORY_CONFLICT')
      }
      await workspaceRepository.patchPageFilterSettings(value)
      if (!active()) return
      pageFilterSettingsRef.current = { ...pageFilterSettingsRef.current, ...value }
      setState(current => current && active() ? { ...current, pageFilterSettings: { ...current.pageFilterSettings, ...value } } : current)
      return
    }
    const [card] = await workspaceRepository.loadCardEntities([cmd.id])
    const expected = undo ? cmd.after : cmd.before
    if (!active() || !card?.recordVersion || card.cardType !== 'task' || card.repeatInstance || card.repeatEnabled ||
        card.lifecycleStatus !== 'normal' || card.availableAt !== expected.availableAt || card.dueAt !== expected.dueAt) throw new Error('HISTORY_CONFLICT')
    const result = await workspaceRepository.patchCard(card.id, undo ? cmd.before : cmd.after, card.recordVersion)
    if (!active()) return
    setState(current => current && active() ? { ...current,
      boards: mergeCommittedCards(current.boards, [result.card], [], () => card.boardId) } : current)
    window.dispatchEvent(new CustomEvent('yishankanban:calendar-rescheduled', { detail: result.card }))
    if (result.status === 'conflict') throw new Error('HISTORY_CONFLICT')
  }, [pageFilterSettingsRef, setState])

  const replay = useCallback(function replay(direction: Direction): void {
    // A restored card may be visible before its device-local history is read.
    // A workspace change or a newer edit invalidates the delayed shortcut.
    const pending = restoring.current
    if (pending && !undoStackRef.current.length && !redoStackRef.current.length) {
      const token = epoch.current
      const active = captureWorkspaceGuard()
      void pending.then(valid => {
        if (valid && active() && epoch.current === token) replay(direction)
      })
      return
    }
    requests.current.push(direction)
    if (historyPersistencePendingRef.current) return
    historyPersistencePendingRef.current = true
    const drain = async (): Promise<void> => {
      while (requests.current.length) {
        const action = requests.current.shift()!
        const undoing = action === 'undo'
        const stack = undoing ? undoStackRef.current : redoStackRef.current
        const operation = stack.at(-1)
        const current = currentStateRef.current
        const token = epoch.current
        const active = captureWorkspaceGuard()
        if (!operation || !current) {
          requests.current.length = 0
          showImportantNotice(undoing ? localize('没有可撤销的操作', 'Nothing to undo')
            : localize('没有可重做的操作', 'Nothing to redo'))
          return
        }
        const apply = (state: BoardState) => 'external' in operation ? state : 'edit' in operation
          ? applyCardEdit(state, operation.edit, undoing)
          : applyUndoSnapshot(state, undoing ? operation.inverse : operation.forward,
            undoing ? operation.forward : operation.inverse)
        // Deleted cards and deferred pages are absent on reload. Fetch only
        // rows this command expects to exist, never its proposed replacements.
        const missing = new Set('edit' in operation ? operation.edit.fields.keys()
          : 'inverse' in operation && operation.rows
            ? operation.rows[undoing ? 1 : 0].boards.flatMap(board => board.cards.map(card => card.id)) : [])
        if (missing.size) for (const board of current.boards) {
          for (const card of board.cards) missing.delete(card.id)
          if (!missing.size) break
        }
        const loaded: BoardCard[] = []
        const hydrate = (value: BoardState) => {
          if (!loaded.length) return value
          const resident = new Set(value.boards.flatMap(board => board.cards.map(card => card.id)))
          const extra = loaded.filter(card => !resident.has(card.id))
          return { ...value, boards: mergeCommittedCards(value.boards, extra, [], () => undefined) }
        }
        let baseline: BoardState
        let target: BoardState
        try {
          const ids = [...missing]
          for (let i = 0; i < ids.length; i += 500) {
            loaded.push(...await workspaceRepository.loadCardEntities(ids.slice(i, i + 500)))
            if (!active() || epoch.current !== token) return
          }
          if (loaded.length !== ids.length) throw new Error('HISTORY_CONFLICT')
          baseline = hydrate(current)
          target = apply(baseline)
        } catch {
          requests.current.length = 0
          showImportantNotice(localize('相关内容已变更，无法安全撤销或重做。', 'The content changed. Undo or redo would be unsafe.'))
          return
        }
        try {
          const result = 'external' in operation
            ? await replayCommand(operation.external, undoing)
            : await workspaceRepository.applyWorkspaceMutationBatch({
              ...buildHistoryMutationBatch(takeUndoSnapshot(baseline), takeUndoSnapshot(target)),
              historyBoardIds: 'inverse' in operation
                ? (undoing ? operation.forward : operation.inverse).boards.map(board => board.id) : []
            })
          if (!active() || epoch.current !== token) continue
          const index = stack.indexOf(operation)
          if (index < 0 || stack !== (undoing ? undoStackRef.current : redoStackRef.current)) continue
          const interveningEdit = index !== stack.length - 1
          if (interveningEdit) requests.current.length = 0
          stack.splice(index, 1)
          if (!interveningEdit) (undoing ? redoStackRef : undoStackRef).current.push(operation)
          persist()
          if (!result) continue
          // Commit the returned SQLite versions before processing the next key.
          flushSync(() => setState(latest => {
            if (!latest || !active() || epoch.current !== token) return latest
            if (latest === current) return applyHistoryMutationResult(target, result)
            try {
              return applyHistoryMutationResult(apply(hydrate(latest)), result)
            } catch {
              return latest
            }
          }))
        } catch (error) {
          if (!active() || epoch.current !== token) continue
          requests.current.length = 0
          if (error instanceof Error && error.message.includes('HISTORY_CONFLICT')) {
            showImportantNotice(localize('相关内容已变更，无法安全撤销或重做。', 'The content changed. Undo or redo would be unsafe.'))
            return
          }
          console.error('History write failed', error)
          showImportantNotice(undoing ? localize('撤销未能保存，请重试。', 'Could not save undo. Try again.')
            : localize('重做未能保存，请重试。', 'Could not save redo. Try again.'))
          return
        }
      }
    }
    void drain().finally(() => {
      historyPersistencePendingRef.current = false
      notifyHistoryChange()
    })
  }, [setState, showImportantNotice, persist, replayCommand])
  const readHistory = useCallback(() => {
    const entries = (direction: Direction, stack: Entry[]) => {
      const newest = stack.at(-1)
      const timestamp = newest?.createdAt
      return [...stack].reverse().map(({ label, detail, projectIds, createdAt }, index) => ({
        label, detail, projectIds, createdAt, apply() {
          const current = direction === 'undo' ? undoStackRef.current : redoStackRef.current
          if (historyPersistencePendingRef.current || current !== stack || current.at(-1) !== newest || newest?.createdAt !== timestamp) {
            showImportantNotice(localize('操作记录已更新，请重新选择。', 'History changed. Select the action again.'))
            return
          }
          for (let i = 0; i <= index; i++) replay(direction)
        }
      }))
    }
    const token = epoch.current
    return {
      clear: () => { if (epoch.current === token && !historyPersistencePendingRef.current) clearHistory() },
      undo: entries('undo', undoStackRef.current),
      redo: entries('redo', redoStackRef.current)
    }
  }, [clearHistory, replay, showImportantNotice])
  const undo = useCallback(() => replay('undo'), [replay])
  const redo = useCallback(() => replay('redo'), [replay])

  // Notice-timer cleanup on unmount.
  useEffect(() => () => {
    if (historyNoticeTimerRef.current !== null) window.clearTimeout(historyNoticeTimerRef.current)
    if (importantNoticeTimerRef.current !== null) window.clearTimeout(importantNoticeTimerRef.current)
  }, [])

  // Register the transition before the committed UI can accept another
  // keyboard event. A passive effect leaves a small window where the new value
  // is visible but Command+Z still targets the preceding operation.
  useLayoutEffect(() => {
    const prior = previousFrame.current
    previousFrame.current = frame
    const edits = committedEdits(prior, frame)
    for (const { before: previous, after: state } of edits) {
      const inverse = takeUndoSnapshot(previous)
      const forward = { ...takeUndoSnapshot(state),
        displaySettings: inverse.displaySettings, themeSettings: inverse.themeSettings,
        focusSettings: inverse.focusSettings, shortcuts: inverse.shortcuts }
      if (sameUndoSnapshot(inverse, forward)) continue
      const batch = buildHistoryMutationBatch(inverse, forward)
      if (!historyMutationBatchHasChanges(batch)) continue
      const edit = captureCardEdit(previous, state, batch)
      if (edit && !edit.fields.size) continue
      const createdAt = Date.now()
      const last = undoStackRef.current.at(-1)
      if (!historyPersistencePendingRef.current && !redoStackRef.current.length && edit && last &&
        'edit' in last && createdAt - last.createdAt < HISTORY_MERGE_WINDOW_MS && mergeTextEdit(last.edit, edit)) {
        const merged = historyDetail(inverse, forward, batch, [...last.edit.fields.values()][0].before)
        last.detail = merged.detail
        last.projectIds = [...new Set([...(last.projectIds ?? []), ...(merged.projectIds ?? [])])]
        last.createdAt = createdAt
        invalidateHistoryEntry(last)
      } else {
        const label = actionLabel(batch)
        const info = historyDetail(inverse, forward, batch)
        undoStackRef.current.push(edit ? { edit, createdAt, label, ...info } : { inverse, forward, rows: changedRows(inverse, forward, batch), createdAt, label, ...info })
        trimHistory(undoStackRef.current)
      }
      redoStackRef.current = []
      persist()
      notifyHistoryChange()
    }
  }, [frame, persist])

  return {
    readHistory,
    recordAction,
    undo,
    redo,
    clearHistory,
    showNotice: showHistoryNotice,
    showCardCompletionNotice,
    showImportantNotice,
    historyNotice,
    importantNotice
  }
}
