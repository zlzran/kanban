import type { BoardCard, CardExecutionStatus, CardLifecycleStatus, CardType, TaskContentMode } from '../types/card'

export function cardTypeOf(card: BoardCard): CardType {
  if (card.cardType) return card.cardType
  if (card.repeatEnabled) return 'recurrence_rule'
  if (card.isDirectory) return 'directory'
  return card.kind === 'note' ? 'note' : 'task'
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
