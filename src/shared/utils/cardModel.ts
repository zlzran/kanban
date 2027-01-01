import type { BoardCard, BoardFilter, CardExecutionStatus, CardLifecycleStatus, CardType, RepeatUnit, TaskContentMode } from '../types/card'

export function recurrenceInstanceIdOf(card: Pick<BoardCard, 'triggerAt' | 'dueAt' | 'repeatCycleUnit' | 'repeatUnit'>): string {
  const value = card.triggerAt || card.dueAt
  if (!value) return ''
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  const unit: RepeatUnit = card.repeatCycleUnit || card.repeatUnit
  if (unit === 'month') return `${year}${month}`
  if (unit === 'week' || unit === 'day') return `${year}${month}${day}`
  if (unit === 'hour') return `${year}${month}${day}${hours}`
  return `${year}${month}${day}${hours}${minutes}`
}

export function nextCardControlStatus(card: BoardCard, status = card.status): 'done' | 'in_progress' {
  // A rule has no start action. Completing a paused rule must never restart generation.
  const complete = cardTypeOf(card) === 'recurrence_rule' ? status !== 'done' : status === 'in_progress'
  return complete ? 'done' : 'in_progress'
}

export function cardTypeOf(card: Pick<BoardCard, 'cardType' | 'kind' | 'repeatEnabled' | 'isDirectory'>): CardType {
  if (card.cardType) return card.cardType
  if (card.repeatEnabled) return 'recurrence_rule'
  if (card.isDirectory) return 'directory'
  return card.kind === 'note' ? 'note' : 'task'
}

/**
 * Returns the server-side status candidates for a paged child list.
 *
 * A recurring rule with serial children can only know whether an instance is
 * waiting after its target-scoped execution context arrives in the renderer.
 * Include waiting candidates whenever In Progress is selected, then let the
 * exact client-side classification apply the saved waiting toggle. Otherwise
 * an instance can be filtered out before it has a chance to be classified.
 */
export function childPageStatuses(
  filter: BoardFilter,
  parent?: BoardCard
): Array<Exclude<keyof BoardFilter, 'deleted'>> {
  const statuses = (['waiting', 'staged', 'in_progress', 'done', 'abandoned'] as const)
    .filter((status) => filter[status] !== false)
  if (parent && cardTypeOf(parent) === 'recurrence_rule' && filter.in_progress && !statuses.includes('waiting')) {
    // A paused or staged rule blocks all in-progress instances. Keep
    // independently visible completed/staged rows in the SQL query.
    const execution = executionStatusOf(parent)
    if (execution === 'paused' || execution === 'staged') return statuses.filter(status => status !== 'in_progress')
    statuses.unshift('waiting')
  }
  return statuses
}

/** Recurrence instances keep trigger-time ordering and are never valid
 * hierarchy-reorder targets, including during the "Start now" workflow. */
export function canAutoReorderForStart(card: {
  repeatInstance?: boolean
  generatedByRuleId?: string | null
}): boolean {
  return !card.repeatInstance && !card.generatedByRuleId
}

export function contentModeOf(card: BoardCard): TaskContentMode {
  return card.contentMode || (card.kind === 'note' ? 'note' : 'standard')
}

export function executionStatusOf(card: BoardCard): CardExecutionStatus {
  if (card.executionStatus) return card.executionStatus
  if (card.status === 'abandoned') return 'paused'
  if (card.status === 'staged' || card.status === 'done') return card.status
  return card.status === 'deleted' && card.statusBeforeDelete
    ? card.statusBeforeDelete === 'abandoned' ? 'paused' : card.statusBeforeDelete
    : 'in_progress'
}

export function lifecycleStatusOf(card: BoardCard): CardLifecycleStatus {
  if (card.lifecycleStatus) return card.lifecycleStatus
  if (card.status === 'deleted') return 'deleted'
  return card.noteArchivedAt ? 'archived' : 'normal'
}

/** Returns the authoritative recurrence rule id only for generated task instances. */
export function generatedRecurrenceRuleIdOf(card: BoardCard): string | null {
  return cardTypeOf(card) === 'task' && card.generatedByRuleId
    ? card.generatedByRuleId
    : null
}

/**
 * Resolves inherited lifecycle without mutating descendants. A child keeps its
 * own status, which makes restoring a container lossless.
 */
export function effectiveLifecycleOf(
  card: BoardCard,
  cardsById: ReadonlyMap<string, BoardCard>
): CardLifecycleStatus {
  let result = lifecycleStatusOf(card)
  if (!card.parentId) return result
  let parentId: string | null = card.parentId
  const visited = new Set<string>([card.id])
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId)
    const parent = cardsById.get(parentId)
    if (!parent) break
    const parentLifecycle = lifecycleStatusOf(parent)
    if (parentLifecycle === 'deleted') return 'deleted'
    if (parentLifecycle === 'archived') result = 'archived'
    parentId = parent.parentId
  }
  return result
}

export function isRuleInstanceSuppressed(card: BoardCard, cardsById: ReadonlyMap<string, BoardCard>): boolean {
  const ruleId = card.generatedByRuleId || (card.repeatInstance ? card.parentId : null)
  if (!ruleId) return false
  const rule = cardsById.get(ruleId)
  return Boolean(rule && cardTypeOf(rule) === 'recurrence_rule' && executionStatusOf(rule) === 'done')
}

/**
 * A completed container closes its branch without rewriting descendant state.
 * Keeping this derived makes reopening the parent lossless.
 */
export function hasCompletedAncestor(card: BoardCard, cardsById: ReadonlyMap<string, BoardCard>): boolean {
  if (cardTypeOf(card) !== 'task') return false
  let parentId = card.parentId
  const visited = new Set<string>([card.id])
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId)
    const parent = cardsById.get(parentId)
    if (!parent) break
    const parentType = cardTypeOf(parent)
    if (parentType !== 'task' && parentType !== 'recurrence_rule') break
    if (executionStatusOf(parent) === 'done') return true
    parentId = parent.parentId
  }
  return false
}

export function isCardVisible(card: BoardCard, cardsById: ReadonlyMap<string, BoardCard>): boolean {
  return effectiveLifecycleOf(card, cardsById) === 'normal'
    && !hasCompletedAncestor(card, cardsById)
    && !isRuleInstanceSuppressed(card, cardsById)
}

export function isExecutableCard(card: BoardCard, cardsById: ReadonlyMap<string, BoardCard>): boolean {
  if (cardTypeOf(card) !== 'task' || !isCardVisible(card, cardsById) || executionStatusOf(card) !== 'in_progress') return false
  const now = Date.now()
  let current: BoardCard | undefined = card
  const visited = new Set<string>()
  while (current && !visited.has(current.id)) {
    visited.add(current.id)
    const currentType = cardTypeOf(current)
    if (current.id !== card.id && currentType !== 'task' && currentType !== 'recurrence_rule') break
    if (executionStatusOf(current) !== 'in_progress') return false
    if (current.availableAt) {
      const availableAt = new Date(current.availableAt).getTime()
      if (Number.isFinite(availableAt) && availableAt > now) return false
    }
    const parent: BoardCard | undefined = current.parentId ? cardsById.get(current.parentId) : undefined
    current = parent && (cardTypeOf(parent) === 'task' || cardTypeOf(parent) === 'recurrence_rule') ? parent : undefined
  }
  return true
}

export function countsAsTaskStatistic(card: BoardCard, cardsById: ReadonlyMap<string, BoardCard>): boolean {
  if (cardTypeOf(card) !== 'task') return false
  if (effectiveLifecycleOf(card, cardsById) !== 'normal') return false
  // Closing a parent must not turn unfinished descendants into completed work.
  // Already completed descendants remain part of historical statistics.
  if (hasCompletedAncestor(card, cardsById) && executionStatusOf(card) !== 'done') return false
  const ruleId = card.generatedByRuleId || (card.repeatInstance ? card.parentId : null)
  const rule = ruleId ? cardsById.get(ruleId) : undefined
  return !rule || executionStatusOf(rule) !== 'done' || executionStatusOf(card) === 'done'
}
