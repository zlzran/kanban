import type { Board, BoardCard, BoardState, RepeatUnit } from '../types'
import { isCardVisible } from './cardModel'

export function dateTimeInputValue(value: Date): string {
  const year = value.getFullYear()
  const month = String(value.getMonth() + 1).padStart(2, '0')
  const day = String(value.getDate()).padStart(2, '0')
  const hours = String(value.getHours()).padStart(2, '0')
  const minutes = String(value.getMinutes()).padStart(2, '0')
  const seconds = String(value.getSeconds()).padStart(2, '0')
  return `${year}-${month}-${day}T${hours}:${minutes}${value.getSeconds() ? `:${seconds}` : ''}`
}

export function formatScheduleDateTime(value: string | null | undefined): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const locale = typeof document !== 'undefined' && document.documentElement.lang === 'en' ? 'en-US' : 'zh-CN'
  return date.toLocaleString(locale, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  })
}

export function repeatOccurrence(
  start: Date,
  index: number,
  interval: number,
  unit: RepeatUnit | 'second'
): Date {
  const result = new Date(start)
  const amount = Math.max(1, interval) * index
  if (unit === 'second') result.setSeconds(result.getSeconds() + amount)
  if (unit === 'minute') result.setMinutes(result.getMinutes() + amount)
  if (unit === 'hour') result.setHours(result.getHours() + amount)
  if (unit === 'day') result.setDate(result.getDate() + amount)
  if (unit === 'week') result.setDate(result.getDate() + amount * 7)
  if (unit === 'month') {
    const day = result.getDate()
    result.setDate(1)
    result.setMonth(result.getMonth() + amount)
    const lastDay = new Date(result.getFullYear(), result.getMonth() + 1, 0).getDate()
    result.setDate(Math.min(day, lastDay))
  }
  return result
}

export function repeatOccurrences(card: BoardCard, start: Date, at: Date): Date[] {
  const occurrences: Date[] = []
  const interval = Math.max(1, card.repeatInterval)
  if (card.repeatUnit === 'week') {
    const weekdays = [...new Set(card.repeatWeekdays.length ? card.repeatWeekdays : [start.getDay()])].sort(
      (a, b) => a - b
    )
    const weekStart = new Date(start)
    weekStart.setHours(0, 0, 0, 0)
    weekStart.setDate(weekStart.getDate() - weekStart.getDay())
    for (let cycle = 0; occurrences.length < 500; cycle += 1) {
      const cycleStart = new Date(weekStart)
      cycleStart.setDate(cycleStart.getDate() + cycle * interval * 7)
      if (cycleStart.getTime() > at.getTime()) break
      for (const weekday of weekdays) {
        const occurrence = new Date(cycleStart)
        occurrence.setDate(occurrence.getDate() + weekday)
        occurrence.setHours(
          start.getHours(),
          start.getMinutes(),
          start.getSeconds(),
          start.getMilliseconds()
        )
        if (occurrence.getTime() >= start.getTime() && occurrence.getTime() <= at.getTime()) {
          occurrences.push(occurrence)
        }
      }
    }
    return occurrences
  }
  if (card.repeatUnit === 'month') {
    const monthDays = [...new Set(card.repeatMonthDays.length ? card.repeatMonthDays : [start.getDate()])].sort(
      (a, b) => a - b
    )
    for (let cycle = 0; occurrences.length < 500; cycle += 1) {
      const monthStart = new Date(
        start.getFullYear(),
        start.getMonth() + cycle * interval,
        1,
        start.getHours(),
        start.getMinutes(),
        start.getSeconds(),
        start.getMilliseconds()
      )
      if (monthStart.getTime() > at.getTime()) break
      const lastDay = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0).getDate()
      for (const day of monthDays) {
        if (day > lastDay) continue
        const occurrence = new Date(monthStart)
        occurrence.setDate(day)
        if (occurrence.getTime() >= start.getTime() && occurrence.getTime() <= at.getTime()) {
          occurrences.push(occurrence)
        }
      }
    }
    return occurrences
  }
  for (let index = 0; index < 500; index += 1) {
    const occurrence = repeatOccurrence(start, index, interval, card.repeatUnit)
    if (occurrence.getTime() > at.getTime()) break
    occurrences.push(occurrence)
  }
  return occurrences
}

export function nextRepeatOccurrence(card: BoardCard, start: Date, after: Date): Date {
  const interval = Math.max(1, card.repeatInterval)
  if (card.repeatUnit === 'minute' || card.repeatUnit === 'hour') {
    const unitMs = card.repeatUnit === 'minute' ? 60_000 : 3_600_000
    const index = Math.max(0, Math.floor((after.getTime() - start.getTime()) / (interval * unitMs)) + 1)
    return repeatOccurrence(start, index, interval, card.repeatUnit)
  }
  if (card.repeatUnit === 'day') {
    let index = Math.max(0, Math.floor((after.getTime() - start.getTime()) / (interval * 86_400_000)) - 1)
    let occurrence = repeatOccurrence(start, index, interval, 'day')
    while (occurrence.getTime() <= after.getTime()) occurrence = repeatOccurrence(start, ++index, interval, 'day')
    return occurrence
  }
  if (card.repeatUnit === 'week') {
    const weekdays = [...new Set(card.repeatWeekdays.length ? card.repeatWeekdays : [start.getDay()])].sort((a, b) => a - b)
    const anchorWeekStart = new Date(start)
    anchorWeekStart.setHours(0, 0, 0, 0)
    anchorWeekStart.setDate(anchorWeekStart.getDate() - anchorWeekStart.getDay())
    const cursor = new Date(after)
    cursor.setHours(start.getHours(), start.getMinutes(), start.getSeconds(), start.getMilliseconds())
    for (let offset = 0; ; offset += 1) {
      const occurrence = new Date(cursor)
      occurrence.setDate(occurrence.getDate() + offset)
      const occurrenceWeekStart = new Date(occurrence)
      occurrenceWeekStart.setHours(0, 0, 0, 0)
      occurrenceWeekStart.setDate(occurrenceWeekStart.getDate() - occurrenceWeekStart.getDay())
      const elapsedWeeks = Math.round((occurrenceWeekStart.getTime() - anchorWeekStart.getTime()) / (7 * 86_400_000))
      if (occurrence.getTime() > after.getTime() && occurrence.getTime() >= start.getTime()
        && elapsedWeeks >= 0 && weekdays.includes(occurrence.getDay()) && elapsedWeeks % interval === 0) return occurrence
    }
  }
  const monthDays = card.repeatMonthDays.length ? card.repeatMonthDays : [start.getDate()]
  for (let monthOffset = 0; ; monthOffset += 1) {
    const month = new Date(after.getFullYear(), after.getMonth() + monthOffset, 1,
      start.getHours(), start.getMinutes(), start.getSeconds(), start.getMilliseconds())
    const elapsedMonths = (month.getFullYear() - start.getFullYear()) * 12 + month.getMonth() - start.getMonth()
    if (elapsedMonths < 0 || elapsedMonths % interval !== 0) continue
    const lastDay = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()
    for (const day of [...new Set(monthDays)].sort((a, b) => a - b)) {
      if (day > lastDay) continue
      const occurrence = new Date(month)
      occurrence.setDate(day)
      if (occurrence.getTime() > after.getTime() && occurrence.getTime() >= start.getTime()) return occurrence
    }
  }
}

export function repeatOccurrencesInRange(
  card: BoardCard,
  start: Date,
  rangeStart: Date,
  rangeEnd: Date,
  maximum = 5000
): Date[] {
  if (Number.isNaN(start.getTime()) || Number.isNaN(rangeStart.getTime()) || Number.isNaN(rangeEnd.getTime())
    || rangeEnd.getTime() < rangeStart.getTime() || rangeEnd.getTime() < start.getTime()) return []
  const occurrences: Date[] = []
  let cursor = new Date(Math.max(start.getTime(), rangeStart.getTime()) - 1)
  while (occurrences.length < maximum) {
    const occurrence = nextRepeatOccurrence(card, start, cursor)
    if (occurrence.getTime() > rangeEnd.getTime()) break
    occurrences.push(occurrence)
    cursor = occurrence
  }
  return occurrences
}

// A floating rule follows the local wall clock. Zoned rules identify an instant.
function occurrenceTimestamp(root: BoardCard, date: Date): string {
  return /(?:Z|[+-]\d\d:\d\d)$/i.test(root.repeatStart || '')
    ? date.toISOString().replace(/\.000Z$/, 'Z') : dateTimeInputValue(date)
}

export function createRepeatOccurrenceCard(
  root: BoardCard,
  occurrence: Date,
  sort: number,
  timestamp = new Date().toISOString()
): BoardCard {
  const triggerAt = occurrenceTimestamp(root, occurrence)
  const slot = (triggerAt.length === 16 ? triggerAt + ':00' : triggerAt).replace(/[-T:]/g, '')
  return {
    kind: 'task',
    cardType: 'task',
    contentMode: 'standard',
    executionStatus: 'in_progress',
    lifecycleStatus: 'normal',
    generatedByRuleId: root.id,
    noteArchivedAt: null,
    id: `occ_${root.id}_${slot}`,
    boardId: root.boardId,
    parentId: root.id,
    title: root.title,
    titleAutoGenerated: root.titleAutoGenerated,
    // A recurrence rule describes generation behavior. Its details belong to
    // the rule itself and must not be copied into independently executable
    // instances.
    content: '',
    status: 'in_progress',
    flagged: false,
    dueAt: root.repeatDueEnabled
      ? occurrenceTimestamp(root, repeatOccurrence(occurrence, root.repeatDueInterval, 1, root.repeatDueUnit))
      : null,
    triggerAt,
    availableAt: null,
    startedAt: null,
    repeatEnabled: false,
    repeatPaused: false,
    repeatPausedAt: null,
    repeatInstance: true,
    isDirectory: false,
    repeatInterval: 1,
    repeatUnit: 'day',
    repeatStart: null,
    repeatWeekdays: [],
    repeatMonthDays: [],
    repeatAutoAbandonEnabled: false,
    repeatAutoAbandonAfter: 1,
    repeatDueEnabled: false,
    repeatDueInterval: 1,
    repeatDueUnit: 'hour',
    repeatCycleInterval: Math.max(1, root.repeatInterval),
    repeatCycleUnit: root.repeatUnit,
    tagIds: [...root.tagIds],
    childMode: 'parallel',
    sort,
    focusMinutes: 0,
    pomodoroCount: 0,
    statusBeforeDelete: null,
    statusChangedAt: null,
    createdAt: timestamp,
    updatedAt: timestamp
  }
}

export function expandRepeatCards(state: BoardState, at = new Date(), targetBoardIds?: ReadonlySet<string>): BoardState {
  let changed = false
  const activeProjectIds = new Set(state.projects
    .filter((project) => !project.archivedAt && !project.deletedAt)
    .map((project) => project.id))
  const boards = state.boards.map((board) => {
    if (targetBoardIds && !targetBoardIds.has(board.id)) return board
    if (board.status !== 'active' || (board.projectId && !activeProjectIds.has(board.projectId))) return board
    let cards = [...board.cards]
    let boardChanged = false
    let maxSort = cards.reduce((maximum, card) => Math.max(maximum, Number(card.sort) || 0), 0)
    const cardsById = new Map(cards.map((card) => [card.id, card]))
    const childrenByParentId = new Map<string, BoardCard[]>()
    for (const card of cards) {
      if (!card.parentId) continue
      const children = childrenByParentId.get(card.parentId)
      if (children) children.push(card)
      else childrenByParentId.set(card.parentId, [card])
    }
    const roots = cards.filter(
      (card) => card.repeatEnabled && !card.repeatPaused && card.status === 'in_progress'
        && isCardVisible(card, cardsById)
    )
    for (const originalRoot of roots) {
      const children = childrenByParentId.get(originalRoot.id) || []
      const recoveredStart =
        originalRoot.repeatStart ||
        children
          .filter((child) => child.triggerAt || child.dueAt)
          .map((child) => (child.triggerAt || child.dueAt) as string)
          .sort()[0] ||
        originalRoot.dueAt ||
        dateTimeInputValue(at)
      if (!recoveredStart) continue
      const root = { ...originalRoot, repeatStart: recoveredStart, dueAt: null }
      if (root.repeatStart !== originalRoot.repeatStart || originalRoot.dueAt) {
        cards = cards.map((card) => (card.id === root.id ? root : card))
        changed = true
        boardChanged = true
      }
      const start = new Date(recoveredStart)
      if (Number.isNaN(start.getTime())) continue
      const existingByTrigger = new Map<string, BoardCard>()
      for (const child of children) {
        const triggerAt = child.triggerAt || child.dueAt
        if (!triggerAt) continue
        const trigger = new Date(triggerAt)
        if (Number.isFinite(trigger.getTime())) existingByTrigger.set(occurrenceTimestamp(root, trigger), child)
      }
      const materializeOccurrence = (occurrence: Date): BoardCard => {
        const dueAt = occurrenceTimestamp(root, occurrence)
        const timestamp = new Date().toISOString()
        maxSort += 1
        const child = createRepeatOccurrenceCard(root, occurrence, maxSort, timestamp)
        cards.push(child)
        children.push(child)
        childrenByParentId.set(root.id, children)
        existingByTrigger.set(dueAt, child)
        changed = true
        boardChanged = true
        return child
      }
      const autoAbandonExpiredOccurrences = (): void => {
        if (!root.repeatAutoAbandonEnabled) return
        const threshold = Math.max(1, Math.floor(Number(root.repeatAutoAbandonAfter) || 1))
        const abandonIds = new Set(children
          .filter((card) => {
            if (!card.repeatInstance || card.status !== 'in_progress' || !card.triggerAt) return false
            const occurrence = new Date(card.triggerAt)
            if (!Number.isFinite(occurrence.getTime()) || at.getTime() < occurrence.getTime()) return false
            const interval = Math.max(1, Math.floor(Number(card.repeatCycleInterval) || root.repeatInterval || 1))
            const unit = card.repeatCycleUnit || root.repeatUnit
            if (unit === 'month') return repeatOccurrence(occurrence, threshold, interval, unit).getTime() <= at.getTime()
            const unitMs = unit === 'minute' ? 60_000
              : unit === 'hour' ? 3_600_000
                : unit === 'day' ? 86_400_000 : 7 * 86_400_000
            return Math.floor((at.getTime() - occurrence.getTime()) / (interval * unitMs)) >= threshold
          })
          .map((card) => card.id))
        if (!abandonIds.size) return
        const updatedAt = at.toISOString()
        cards = cards.map((card) => abandonIds.has(card.id)
          ? {
              ...card,
              status: 'abandoned',
              executionStatus: 'paused',
              lifecycleStatus: 'normal',
              statusBeforeDelete: null,
              statusChangedAt: updatedAt,
              updatedAt
            }
          : card)
        changed = true
        boardChanged = true
      }
      if (start.getTime() > at.getTime()) {
        let futureCursor = new Date(start.getTime() - 1)
        let activeChildren = children.filter((card) => card.status !== 'done' && card.status !== 'staged'
          && card.status !== 'abandoned' && card.status !== 'deleted')
        while (activeChildren.length < 2 || !activeChildren.some((child) => child.triggerAt
          && new Date(child.triggerAt).getTime() >= start.getTime())) {
          const occurrence = nextRepeatOccurrence(root, start, futureCursor)
          futureCursor = occurrence
          const dueAt = occurrenceTimestamp(root, occurrence)
          const existing = existingByTrigger.get(dueAt)
          if (existing) {
            if (existing.status !== 'done' && existing.status !== 'staged' && existing.status !== 'abandoned' && existing.status !== 'deleted'
              && !activeChildren.some((card) => card.id === existing.id)) activeChildren.push(existing)
            continue
          }
          activeChildren.push(materializeOccurrence(occurrence))
        }
        autoAbandonExpiredOccurrences()
        continue
      }
      for (const occurrence of repeatOccurrences(root, start, at)) {
        const dueAt = occurrenceTimestamp(root, occurrence)
        if (existingByTrigger.has(dueAt)) continue
        materializeOccurrence(occurrence)
      }
      let activeChildren = children.filter((card) => card.status !== 'done' && card.status !== 'staged'
        && card.status !== 'abandoned' && card.status !== 'deleted')
      let futureCursor = new Date(at)
      while (activeChildren.length < 2 || !activeChildren.some((child) => child.triggerAt && new Date(child.triggerAt).getTime() > at.getTime())) {
        const occurrence = nextRepeatOccurrence(root, start, futureCursor)
        futureCursor = occurrence
        const dueAt = occurrenceTimestamp(root, occurrence)
        if (existingByTrigger.has(dueAt)) continue
        activeChildren = [...activeChildren, materializeOccurrence(occurrence)]
      }
      autoAbandonExpiredOccurrences()
    }
    return boardChanged ? ({ ...board, cards } as Board) : board
  })
  return changed ? { ...state, boards } : state
}
