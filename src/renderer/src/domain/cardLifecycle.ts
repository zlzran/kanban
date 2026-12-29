export interface CardStartBlocker {
  kind: 'time' | 'dependency'
  message: string
  /** The exact task instance responsible for a dependency blocker. */
  cardId?: string
  recurringInstance?: boolean
}

interface CardBlockerContext {
  at: number
  cards: BoardCard[]
  cardsById: Map<string, BoardCard>
  boardsById: Map<string, Board>
  previousUnfinishedByCardId: Map<string, BoardCard>
  results: Map<string, CardStartBlocker[]>
  computing: Set<string>
}

// Navigation and view settings live on BoardState too, but they cannot change
// card blockers. Cache against the boards collection so switching views keeps
// the already-built card/board indexes and blocker results alive.
const blockerContexts = new WeakMap<Board[], CardBlockerContext>()
const exactContextBoards = new WeakMap<import('../../../shared/types').CardExecutionContext, Board[]>()

function blockerContext(state: BoardState, at: number): CardBlockerContext {
  const cached = blockerContexts.get(state.boards)
  if (cached?.at === at) return cached
  if (cached) {
    // The clock ticked but the workspace did not: keep the already-built
    // card/board indexes and only drop time-sensitive blocker results.
    cached.at = at
    cached.results.clear()
    cached.computing.clear()
    return cached
  }
  const cards = state.boards.flatMap((board) => board.cards)
  const previousUnfinishedByCardId = new Map<string, BoardCard>()
  const indexExecutionOrder = (items: BoardCard[], orderByOccurrence = false): void => {
    // Card pages can overlap briefly while a next page is merged into the
    // resident board. Never let the same entity participate twice: otherwise
    // the second copy sees the first copy as its own unfinished predecessor
    // and the UI reports a bogus self-dependency.
    const uniqueItems = [...new Map(items.map((card) => [card.id, card])).values()]
    const ordered = uniqueItems.sort((left, right) => {
      if (orderByOccurrence) {
        const occurrence = (value: BoardCard): number => value.dueAt
          ? new Date(value.dueAt).getTime()
          : Number.POSITIVE_INFINITY
        if (occurrence(left) !== occurrence(right)) return occurrence(left) - occurrence(right)
      }
      return left.sort - right.sort || left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id)
    })
    let firstUnfinished: BoardCard | undefined
    for (const card of ordered) {
      if (firstUnfinished) previousUnfinishedByCardId.set(card.id, firstUnfinished)
      if (!firstUnfinished && !isEndedCard(card)) firstUnfinished = card
    }
  }
  for (const board of state.boards) {
    if (board.executionMode === 'serial') {
      indexExecutionOrder(board.cards.filter((card) => !card.parentId && card.status !== 'deleted' && cardTypeOf(card) === 'task'))
    }
    const childrenByParentId = new Map<string, BoardCard[]>()
    for (const card of board.cards) {
      if (!card.parentId || card.status === 'deleted' || cardTypeOf(card) !== 'task') continue
      const children = childrenByParentId.get(card.parentId)
      if (children) children.push(card)
      else childrenByParentId.set(card.parentId, [card])
    }
    const cardsById = new Map(board.cards.map((card) => [card.id, card]))
    for (const [parentId, children] of childrenByParentId) {
      const parent = cardsById.get(parentId)
      if (!parent || cardTypeOf(parent) !== 'task' && cardTypeOf(parent) !== 'recurrence_rule' || parent.childMode !== 'serial') continue
      indexExecutionOrder(children, Boolean(parent.repeatEnabled || children.some((card) => card.repeatInstance)))
    }
  }
  const context: CardBlockerContext = {
    at,
    cards,
    cardsById: new Map(cards.map((card) => [card.id, card])),
    boardsById: new Map(state.boards.map((board) => [board.id, board])),
    previousUnfinishedByCardId,
    results: new Map(),
    computing: new Set()
  }
  blockerContexts.set(state.boards, context)
  return context
}

export function dateTimeInputValue(date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}${date.getSeconds() ? `:${pad(date.getSeconds())}` : ''}`
}

export function defaultDateTimeInputValue(time: string, date = new Date()): string {
  return `${dateTimeInputValue(date).slice(0, 10)}T${time}`
}

export function defaultRepeatStartValue(unit: RepeatUnit, defaultTime: string, hourlyStartMinute: number, trigger = new Date()): string {
  const value = new Date(trigger)
  value.setSeconds(0, 0)
  if (unit === 'minute') {
    // A newly enabled minute recurrence starts at the next future boundary;
    // it must never backfill the current minute's already-missed occurrence.
    if (value.getTime() <= trigger.getTime()) value.setMinutes(value.getMinutes() + 1)
  } else if (unit === 'hour') {
    const minute = Number.isFinite(hourlyStartMinute) ? Math.floor(hourlyStartMinute) : 0
    value.setMinutes(Math.min(59, Math.max(0, minute)))
  } else if (unit === 'day' || unit === 'week' || unit === 'month') {
    const [hours, minutes] = defaultTime.split(':').map(Number)
    value.setHours(Number.isFinite(hours) ? hours : 8, Number.isFinite(minutes) ? minutes : 0)
  }
  return dateTimeInputValue(value)
}

export function nextMinuteRepeatStartValue(secondOffset: number, trigger = new Date()): string {
  const value = new Date(trigger)
  value.setSeconds(Math.min(59, Math.max(0, Math.floor(secondOffset) || 0)), 0)
  if (value.getTime() <= trigger.getTime()) value.setMinutes(value.getMinutes() + 1)
  return dateTimeInputValue(value)
}

export function splitDateTimeInputValue(value: string | null, fallbackTime: string): { date: string; time: string } {
  if (value) {
    const parsed = new Date(value)
    if (Number.isFinite(parsed.getTime())) {
      const normalized = dateTimeInputValue(parsed)
      return { date: normalized.slice(0, 10), time: normalized.slice(11, 16) }
    }
  }
  const fallback = defaultDateTimeInputValue(fallbackTime)
  return { date: fallback.slice(0, 10), time: fallback.slice(11, 16) }
}

export function combineDateAndTime(date: string, time: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) return null
  const combined = `${date}T${time}`
  return Number.isFinite(new Date(combined).getTime()) ? combined : null
}

// Intl construction dominates large execution-context batches. Reuse one
// formatter for synchronous work only, so a system zone change is picked up
// on the next turn without retaining any card data.
let scheduleFormatter: { locale: string; value: Intl.DateTimeFormat } | undefined
export function formatScheduleDateTime(value: string): string {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return value
  const locale = document.documentElement.lang === 'en' ? 'en-US' : 'zh-CN'
  if (scheduleFormatter?.locale !== locale) {
    if (!scheduleFormatter) queueMicrotask(() => { scheduleFormatter = undefined })
    scheduleFormatter = { locale, value: new Intl.DateTimeFormat(locale, {
      year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short',
      hour: '2-digit', minute: '2-digit', hour12: false
    }) }
  }
  return scheduleFormatter.value.format(date)
}

export function formatTriggerDateTime(value: string | null | undefined, unit: RepeatUnit | null = 'minute'): string {
  if (!value) return ''
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  if (unit === 'month') return `${year}${month}`
  // Weekly rules may trigger on multiple selected weekdays, so the concrete
  // calendar date is the smallest unambiguous identity for a weekly instance.
  if (unit === 'week' || unit === 'day') return `${year}${month}${day}`
  if (unit === 'hour') return `${year}${month}${day}${hours}`
  return `${year}${month}${day}${hours}${minutes}`
}

function formatWaitingDuration(milliseconds: number): string {
  const totalMinutes = Math.max(1, Math.ceil(milliseconds / 60_000))
  const days = Math.floor(totalMinutes / 1_440)
  const hours = Math.floor(totalMinutes % 1_440 / 60)
  const minutes = totalMinutes % 60
  return [
    days ? formatLocalized('{value}天', '{value} days', { value: days }) : '',
    hours ? formatLocalized('{value}小时', '{value} hours', { value: hours }) : '',
    minutes ? formatLocalized('{value}分钟', '{value} minutes', { value: minutes }) : ''
  ]
    .filter(Boolean)
    .join(localize('', ' '))
}

export function isEndedCard(card: BoardCard | undefined): boolean {
  return Boolean(card && (card.status === 'done' || card.status === 'staged' || card.status === 'abandoned'))
}

export function isCardEffectivelyDeleted(state: BoardState, card: BoardCard, existingCardsById?: Map<string, BoardCard>): boolean {
  if (card.status === 'deleted') return true
  const cardsById = existingCardsById || blockerContext(state, Date.now()).cardsById
  const visited = new Set<string>()
  let parentId = card.parentId
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId)
    const parent = cardsById.get(parentId)
    if (!parent) return false
    if (parent.status === 'deleted') return true
    parentId = parent.parentId
  }
  return false
}

export function cardStartBlockers(state: BoardState, cardId: string, at = Date.now()): CardStartBlocker[] {
  const context = blockerContext(state, at)
  const cached = context.results.get(cardId)
  if (cached) return cached
  if (context.computing.has(cardId)) return [{ kind: 'dependency', message: localize('卡片层级存在循环关系', 'The card hierarchy contains a cycle') }]
  const card = context.cardsById.get(cardId)
  if (!card) return [{ kind: 'dependency', message: localize('找不到这张卡片', 'Card not found') }]
  context.computing.add(cardId)
  const blockers: CardStartBlocker[] = []
  const blockerName = (blocker: BoardCard): string => {
    const name = localizeGeneratedName(blocker.title || '无标题', blocker.titleAutoGenerated || !blocker.title)
    if (!(blocker.repeatInstance || blocker.generatedByRuleId)) return `“${name}”`
    const instanceId = recurrenceInstanceIdOf(blocker)
    return instanceId
      ? formatLocalized('重复任务实例“{name}”（{id}）', 'recurring task instance “{name}” ({id})', { name, id: instanceId })
      : formatLocalized('重复任务实例“{name}”', 'recurring task instance “{name}”', { name })
  }
  if (card.availableAt) {
    const availableTime = new Date(card.availableAt).getTime()
    if (Number.isFinite(availableTime) && availableTime > at) blockers.push({
      kind: 'time',
      message: formatLocalized('开始时间未到：{time}（还需等待 {duration}）', 'Start time has not arrived: {time} ({duration} remaining)', {
        time: formatScheduleDateTime(card.availableAt), duration: formatWaitingDuration(availableTime - at)
      })
    })
  }
  const board = context.boardsById.get(card.boardId)
  if (!board) {
    const result = [...blockers, { kind: 'dependency' as const, message: localize('找不到所属看板', 'Board not found') }]
    context.computing.delete(cardId)
    context.results.set(cardId, result)
    return result
  }
  if (!card.parentId && board.executionMode === 'serial') {
    const previous = context.previousUnfinishedByCardId.get(card.id)
    if (previous) blockers.push({
      kind: 'dependency',
      cardId: previous.id,
      recurringInstance: Boolean(previous.repeatInstance || previous.generatedByRuleId),
      message: formatLocalized('依赖的{name}尚未完成，请先完成该任务实例，或者调整所属看板为并行执行', 'Required {name} is not finished. Complete that task instance first, or change the kanban to parallel execution.', {
        name: blockerName(previous)
      })
    })
  }
  if (card.parentId) {
    const parent = context.cardsById.get(card.parentId)
    // Renderer collections are intentionally paged. A missing parent means the
    // relationship is unknown here, not that the persisted parent was deleted.
    // Destructive/status decisions use loadCardExecutionContext instead.
    const executionParent = parent && (cardTypeOf(parent) === 'task' || cardTypeOf(parent) === 'recurrence_rule')
      && cardTypeOf(card) === 'task' ? parent : undefined
    if (!parent) {
      // Keep the local display neutral until exact target-scoped facts arrive.
    } else if (!executionParent) {
      // Directories and legacy cross-type parents organize content only. They
      // never block a task or contribute sequential execution semantics.
    } else if (executionParent.status === 'deleted') blockers.push({ kind: 'dependency', message: localize('依赖异常：父卡片已删除或不存在', 'Dependency error: the parent card was deleted or no longer exists') })
    else if (executionParent.status === 'done' || executionParent.status === 'staged' || executionParent.status === 'abandoned') blockers.push({
      kind: 'dependency',
      message: formatLocalized('依赖卡片不可继续：“{name}”{state}', 'Required card cannot continue: “{name}” {state}', {
        name: localizeGeneratedName(executionParent.title || '无标题', executionParent.titleAutoGenerated || !executionParent.title),
        state: executionParent.status === 'done' ? localize('已经完成', 'is completed') : executionParent.status === 'abandoned' ? localize('已暂停', 'is paused') : localize('已移至“将来某时”', 'was moved to Someday')
      })
    })
    else blockers.push(...cardStartBlockers(state, executionParent.id, at).map((blocker) => ({ ...blocker, message: formatLocalized('父卡片“{name}”：{reason}', 'Parent card “{name}”: {reason}', {
      name: localizeGeneratedName(executionParent.title || '无标题', executionParent.titleAutoGenerated || !executionParent.title), reason: blocker.message
    }) })))
    if (executionParent?.childMode === 'serial') {
      const previous = context.previousUnfinishedByCardId.get(card.id)
      if (previous && previous.id !== card.id) blockers.push({
        kind: 'dependency',
        cardId: previous.id,
        recurringInstance: Boolean(previous.repeatInstance || previous.generatedByRuleId),
        message: formatLocalized('依赖的{name}尚未完成，请先完成该任务实例，或者调整父卡片为并行执行', 'Required {name} is not finished. Complete that task instance first, or change the parent card to parallel execution.', {
          name: blockerName(previous)
        })
      })
    }
  }
  const result = blockers.filter((blocker, index) => blockers.findIndex((candidate) => candidate.kind === blocker.kind
    && (blocker.cardId ? candidate.cardId === blocker.cardId : candidate.message === blocker.message)) === index)
  context.computing.delete(cardId)
  context.results.set(cardId, result)
  return result
}

function presentExecutionPath(
  context: import('../../../shared/types').CardExecutionContext, at: number
): CardStartBlocker[] {
  const byId = new Map(context.board.cards.map(card => [card.id, card]))
  const result: CardStartBlocker[] = []
  for (const [index, step] of (context.executionPath ?? []).entries()) {
    const item = byId.get(step.cardId)
    if (!item) continue
    const name = localizeGeneratedName(item.title || '无标题', item.titleAutoGenerated || !item.title)
    const message = (text: string) => index === 0 ? text : formatLocalized(
      '父卡片“{name}”：{reason}', 'Parent card “{name}”: {reason}', { name, reason: text })
    if (step.parentBlock) {
      const reason = step.parentBlock === 'cycle' ? localize('卡片层级存在循环关系', 'The card hierarchy contains a cycle')
        : step.parentBlock === 'deleted' ? localize('依赖异常：父卡片已删除或不存在', 'Dependency error: the parent card was deleted or no longer exists')
        : formatLocalized('依赖卡片不可继续：“{name}”{state}', 'Required card cannot continue: “{name}” {state}', {
          name, state: step.parentBlock === 'done' ? localize('已经完成', 'is completed')
            : step.parentBlock === 'staged' ? localize('已移至“将来某时”', 'was moved to Someday') : localize('已暂停', 'is paused')
        })
      result.push({ kind: 'dependency', message: reason })
    }
    if (step.availableAt && Date.parse(step.availableAt) > at) {
      result.push({ kind: 'time', message: message(formatLocalized(
        '开始时间未到：{time}（还需等待 {duration}）', 'Start time has not arrived: {time} ({duration} remaining)',
        { time: formatScheduleDateTime(step.availableAt), duration: formatWaitingDuration(Date.parse(step.availableAt) - at) })) })
    }
    const previous = step.previousId && byId.get(step.previousId)
    if (previous) {
      const recurringInstance = Boolean(previous.repeatInstance || previous.generatedByRuleId)
      const title = localizeGeneratedName(previous.title || '无标题', previous.titleAutoGenerated || !previous.title)
      const id = recurringInstance ? recurrenceInstanceIdOf(previous) : ''
      const label = recurringInstance ? formatLocalized('重复任务实例“{name}”', 'recurring task instance “{name}”', { name: title }) : `“${title}”`
      const values = { name: id ? formatLocalized('{name}（{id}）', '{name} ({id})', { name: label, id }) : label }
      result.push({ kind: 'dependency', cardId: previous.id, recurringInstance, message: message(item.parentId
        ? formatLocalized('依赖的{name}尚未完成，请先完成该任务实例，或者调整父卡片为并行执行', 'Required {name} is not finished. Complete that task instance first, or change the parent card to parallel execution.', values)
        : formatLocalized('依赖的{name}尚未完成，请先完成该任务实例，或者调整所属看板为并行执行', 'Required {name} is not finished. Complete that task instance first, or change the kanban to parallel execution.', values)) })
    }
  }
  return result
}

export function cardStartBlockersFromExecutionContext(
  state: BoardState,
  context: import('../../../shared/types').CardExecutionContext,
  cardId: string,
  at = Date.now()
): CardStartBlocker[] {
  let boards = exactContextBoards.get(context)
  if (!boards) {
    boards = [context.board]
    exactContextBoards.set(context, boards)
  }
  // Do not mutate cached base blockers when appending exact dependencies.
  const blockers = context.executionPath?.[0]?.cardId === cardId
    ? presentExecutionPath(context, at) : [...cardStartBlockers({ ...state, boards }, cardId, at)]
  for (const dependency of context.unfinishedDependencies) {
    const name = localizeGeneratedName(dependency.title || '无标题', dependency.titleAutoGenerated || !dependency.title)
    const recurringInstance = Boolean(dependency.repeatInstance || dependency.generatedByRuleId)
    const instanceId = recurringInstance
      ? recurrenceInstanceIdOf({
        triggerAt: dependency.triggerAt || null, dueAt: null,
        repeatCycleUnit: dependency.repeatCycleUnit || null, repeatUnit: 'day'
      })
      : ''
    blockers.push({
      kind: 'dependency',
      cardId: dependency.id,
      recurringInstance,
      message: recurringInstance
        ? instanceId
          ? formatLocalized('依赖的重复任务实例“{name}”（{id}）尚未完成', 'Required recurring task instance “{name}” ({id}) is not finished', { name, id: instanceId })
          : formatLocalized('依赖的重复任务实例“{name}”尚未完成', 'Required recurring task instance “{name}” is not finished', { name })
        : formatLocalized('依赖卡片“{name}”尚未完成', 'Required card “{name}” is not finished', { name })
    })
  }
  return blockers.filter((blocker, index) => blockers.findIndex((candidate) => candidate.kind === blocker.kind
    && (blocker.cardId ? candidate.cardId === blocker.cardId : candidate.message === blocker.message)) === index)
}

export function cardFilterStatus(state: BoardState, card: BoardCard, at = Date.now()): keyof BoardFilter {
  if (card.status !== 'in_progress') return card.status
  if (!card.availableAt && !card.parentId) {
    // Parallel root cards without a future start can never be waiting. Looking
    // up the owning kanban directly avoids constructing the workspace-wide
    // blocker context for the overwhelmingly common status-filter path.
    const board = state.boards.find((candidate) => candidate.id === card.boardId)
    if (board?.executionMode !== 'serial') return card.status
  }
  return cardStartBlockers(state, card.id, at).length > 0 ? 'waiting' : card.status
}

export function cardFilterStatusFromBlockers(card: BoardCard, blockers: string[] | undefined): keyof BoardFilter {
  return card.status === 'in_progress' && Boolean(blockers?.length) ? 'waiting' : card.status
}

/**
 * Keep query-backed status placement and the card control presentation on the
 * same execution facts. Callers must not independently re-derive `waiting`:
 * paged cards can be newer than the shared renderer index, while the exact
 * context contains unloaded recurrence siblings, ancestors and dependencies.
 */
export function cardExecutionPresentation(
  state: BoardState,
  card: BoardCard,
  context: import('../../../shared/types').CardExecutionContext | undefined,
  at = Date.now()
): { displayStatus: keyof BoardFilter; blockers: string[] } {
  if (card.status !== 'in_progress') return cardExecutionPresentationFromBlockers(card, [])
  const blockers = (context
    ? cardStartBlockersFromExecutionContext(state, context, card.id, at)
    : cardStartBlockers(state, card.id, at))
    .map((blocker) => blocker.message)
  return cardExecutionPresentationFromBlockers(card, blockers)
}
import { formatLocalized, localize, localizeGeneratedName } from '../contexts/LanguageContext'
import { cardTypeOf, recurrenceInstanceIdOf } from '../../../shared/utils/cardModel'
import { cardExecutionPresentationFromBlockers } from '../../../shared/utils/executionPresentation'
