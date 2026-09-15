export interface CardStartBlocker {
  kind: 'time' | 'dependency'
  message: string
}

export function dateTimeInputValue(date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function defaultDateTimeInputValue(time: string, date = new Date()): string {
  return `${dateTimeInputValue(date).slice(0, 10)}T${time}`
}

export function defaultRepeatStartValue(unit: RepeatUnit, defaultTime: string, hourlyStartMinute: number, trigger = new Date()): string {
  const value = new Date(trigger)
  value.setSeconds(0, 0)
  if (unit === 'hour') {
    const minute = Number.isFinite(hourlyStartMinute) ? Math.floor(hourlyStartMinute) : 0
    value.setMinutes(Math.min(59, Math.max(0, minute)))
  } else if (unit === 'day' || unit === 'week' || unit === 'month') {
    const [hours, minutes] = defaultTime.split(':').map(Number)
    value.setHours(Number.isFinite(hours) ? hours : 8, Number.isFinite(minutes) ? minutes : 0)
  }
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

export function formatScheduleDateTime(value: string): string {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return value
  return new Intl.DateTimeFormat(document.documentElement.lang === 'en' ? 'en-US' : 'zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short',
    hour: '2-digit', minute: '2-digit', hour12: false
  }).format(date)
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

export function isCardEffectivelyDeleted(state: BoardState, card: BoardCard): boolean {
  if (card.status === 'deleted') return true
  const cardsById = new Map(state.boards.flatMap((board) => board.cards).map((candidate) => [candidate.id, candidate]))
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
  const cards = state.boards.flatMap((board) => board.cards)
  const card = cards.find((item) => item.id === cardId)
  if (!card) return [{ kind: 'dependency', message: localize('找不到这张卡片', 'Card not found') }]
  const blockers: CardStartBlocker[] = []
  if (card.availableAt) {
    const availableTime = new Date(card.availableAt).getTime()
    if (Number.isFinite(availableTime) && availableTime > at) blockers.push({
      kind: 'time',
      message: formatLocalized('开始时间未到：{time}（还需等待 {duration}）', 'Start time has not arrived: {time} ({duration} remaining)', {
        time: formatScheduleDateTime(card.availableAt), duration: formatWaitingDuration(availableTime - at)
      })
    })
  }
  const board = state.boards.find((item) => item.id === card.boardId)
  if (!board) return [...blockers, { kind: 'dependency', message: localize('找不到所属看板', 'Board not found') }]
  if (!card.parentId && board.executionMode === 'serial') {
    const roots = board.cards.filter((item) => !item.parentId && item.status !== 'deleted')
      .sort((left, right) => left.sort - right.sort || left.createdAt.localeCompare(right.createdAt))
    const index = roots.findIndex((item) => item.id === card.id)
    const previous = index > 0 ? roots.slice(0, index).find((item) => !isEndedCard(item)) : undefined
    if (previous) blockers.push({
      kind: 'dependency',
      message: formatLocalized('依赖卡片尚未完成：“{name}”（看板按顺序执行，完成或移至“将来某时”后解锁）', 'Required card is not finished: “{name}” (this board runs sequentially; finish it or move it to Someday to unlock)', {
        name: localizeGeneratedName(previous.title || '无标题', previous.titleAutoGenerated || !previous.title)
      })
    })
  }
  if (card.parentId) {
    const parent = cards.find((item) => item.id === card.parentId)
    if (!parent || parent.status === 'deleted') blockers.push({ kind: 'dependency', message: localize('依赖异常：父卡片已删除或不存在', 'Dependency error: the parent card was deleted or no longer exists') })
    else if (parent.status === 'done' || parent.status === 'staged' || parent.status === 'abandoned') blockers.push({
      kind: 'dependency',
      message: formatLocalized('依赖卡片不可继续：“{name}”{state}', 'Required card cannot continue: “{name}” {state}', {
        name: localizeGeneratedName(parent.title || '无标题', parent.titleAutoGenerated || !parent.title),
        state: parent.status === 'done' ? localize('已经完成', 'is completed') : parent.status === 'abandoned' ? localize('已放弃', 'is abandoned') : localize('已移至“将来某时”', 'was moved to Someday')
      })
    })
    else blockers.push(...cardStartBlockers(state, parent.id, at).map((blocker) => ({ ...blocker, message: formatLocalized('父卡片“{name}”：{reason}', 'Parent card “{name}”: {reason}', {
      name: localizeGeneratedName(parent.title || '无标题', parent.titleAutoGenerated || !parent.title), reason: blocker.message
    }) })))
    if (parent?.childMode === 'serial') {
      const siblingCards = board.cards.filter((item) => item.parentId === parent.id && item.status !== 'deleted')
      const orderByOccurrence = parent.repeatEnabled || siblingCards.some((item) => item.repeatInstance)
      const siblings = siblingCards.sort((left, right) => {
        if (orderByOccurrence) {
          const due = (value: BoardCard): number => value.dueAt ? new Date(value.dueAt).getTime() : Number.POSITIVE_INFINITY
          if (due(left) !== due(right)) return due(left) - due(right)
        }
        return left.sort - right.sort || left.createdAt.localeCompare(right.createdAt)
      })
      const index = siblings.findIndex((item) => item.id === card.id)
      const previous = index > 0 ? siblings.slice(0, index).find((item) => !isEndedCard(item)) : undefined
      if (previous) blockers.push({
        kind: 'dependency',
        message: formatLocalized('依赖卡片尚未完成：“{name}”（子任务按顺序执行，完成或移至“将来某时”后解锁）', 'Required card is not finished: “{name}” (subcards run sequentially; finish it or move it to Someday to unlock)', {
          name: localizeGeneratedName(previous.title || '无标题', previous.titleAutoGenerated || !previous.title)
        })
      })
    }
  }
  return blockers.filter((blocker, index) => blockers.findIndex((candidate) => candidate.kind === blocker.kind && candidate.message === blocker.message) === index)
}

export function cardFilterStatus(state: BoardState, card: BoardCard, at = Date.now()): keyof BoardFilter {
  return card.status === 'in_progress' && cardStartBlockers(state, card.id, at).length > 0 ? 'waiting' : card.status
}

export function cardFilterStatusFromBlockers(card: BoardCard, blockers: string[] | undefined): keyof BoardFilter {
  return card.status === 'in_progress' && Boolean(blockers?.length) ? 'waiting' : card.status
}
import { formatLocalized, localize, localizeGeneratedName } from '../contexts/LanguageContext'
