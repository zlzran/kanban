import { isEndedCard } from '../../domain/cardLifecycle'
import { CARD_FILTER_OPTIONS } from '../../../../shared/constants/filterOptions'
import { formatDue } from '../../../../shared/utils'

export { CARD_FILTER_OPTIONS, formatDue }

export type BoardParentDisplay = 'all' | 'waiting' | 'in_progress' | 'staged' | 'done' | 'abandoned'
export function resizeInlineTextarea(element: HTMLTextAreaElement): void {
  const scrollContainer = element.closest<HTMLElement>('.cards-list')
  const scrollTop = scrollContainer?.scrollTop
  const styles = window.getComputedStyle(element)
  const fontSize = Number.parseFloat(styles.fontSize) || 11
  const lineHeight = Number.parseFloat(styles.lineHeight) || fontSize * 1.45
  const verticalChrome = (Number.parseFloat(styles.paddingTop) || 0) + (Number.parseFloat(styles.paddingBottom) || 0)
    + (Number.parseFloat(styles.borderTopWidth) || 0) + (Number.parseFloat(styles.borderBottomWidth) || 0)
  element.style.height = 'auto'
  element.style.height = `${Math.min(element.scrollHeight, lineHeight * 30 + verticalChrome)}px`
  element.style.overflowY = element.scrollHeight > lineHeight * 30 + verticalChrome ? 'auto' : 'hidden'
  if (scrollContainer && scrollTop !== undefined) scrollContainer.scrollTop = scrollTop
}

export function orderedChildCards(board: Board, parent: BoardCard): BoardCard[] {
  const hasRepeatInstances = parent.repeatEnabled || board.cards.some((card) => card.parentId === parent.id && card.repeatInstance)
  const newestRepeatFirst = parent.repeatEnabled && parent.childMode !== 'serial'
  return board.cards.filter((card) => card.parentId === parent.id).sort((left, right) => {
    if (hasRepeatInstances) {
      const leftDue = left.dueAt ? new Date(left.dueAt).getTime() : Number.POSITIVE_INFINITY
      const rightDue = right.dueAt ? new Date(right.dueAt).getTime() : Number.POSITIVE_INFINITY
      if (leftDue !== rightDue) return newestRepeatFirst ? rightDue - leftDue : leftDue - rightDue
    }
    return newestRepeatFirst
      ? right.sort - left.sort || right.createdAt.localeCompare(left.createdAt)
      : left.sort - right.sort || left.createdAt.localeCompare(right.createdAt)
  })
}

export function displayedChildCards(
  board: Board,
  parent: BoardCard,
  selectedDisplay?: ChildDisplay,
  resolveStatus?: (card: BoardCard) => keyof ChildDisplay
): BoardCard[] {
  const ordered = orderedChildCards(board, parent)
  return displayedOrderedChildCards(parent, ordered, selectedDisplay, resolveStatus)
}

export function displayedOrderedChildCards(
  parent: BoardCard,
  ordered: BoardCard[],
  selectedDisplay?: ChildDisplay,
  resolveStatus?: (card: BoardCard) => keyof ChildDisplay,
  revealCompletedBranch = false
): BoardCard[] {
  // Completing any parent closes the branch without overwriting descendants.
  // Reopening it therefore reveals every child in its preserved state.
  if (parent.status === 'done' && !revealCompletedBranch) return []
  const activeOrdered = ordered.filter((card) => card.status !== 'deleted')
  const display = selectedDisplay || { waiting: true, in_progress: true, done: false, staged: true, abandoned: false, deleted: false }
  const now = Date.now()
  const seriallyBlocked = new Set<string>()
  if (!resolveStatus && parent.childMode === 'serial') {
    let hasUnfinishedBefore = false
    for (const card of activeOrdered) {
      if (hasUnfinishedBefore) seriallyBlocked.add(card.id)
      if (!isEndedCard(card)) hasUnfinishedBefore = true
    }
  }
  return ordered.filter((card) => {
    if (card.status === 'deleted') return display.deleted
    if (resolveStatus) return display[resolveStatus(card)]
    const waiting = card.status === 'in_progress' && (
      Boolean(!card.isDirectory && card.availableAt && new Date(card.availableAt).getTime() > now)
      || Boolean(!parent.isDirectory && parent.availableAt && new Date(parent.availableAt).getTime() > now)
      || seriallyBlocked.has(card.id)
    )
    return display[waiting ? 'waiting' : card.status]
  })
}

export function hideRepeatedCards(cards: BoardCard[], contextCards: BoardCard[]): BoardCard[] {
  const repeatRootIds = new Set(contextCards.filter((card) => card.repeatEnabled).map((card) => card.id))
  return cards.filter((card) => !card.repeatEnabled && !card.repeatInstance
    && !(card.parentId && repeatRootIds.has(card.parentId)))
}

export function mergeRepeatedCards(cards: BoardCard[]): BoardCard[] {
  const seenRootIds = new Set<string>()
  return cards.filter((card) => {
    if (!card.repeatInstance || !card.parentId) return true
    if (seenRootIds.has(card.parentId)) return false
    seenRootIds.add(card.parentId)
    return true
  })
}

export function measureBoardNaturalHeight(article: HTMLElement): number | null {
  const cardsList = article.querySelector<HTMLElement>(':scope > .cards-list')
  const header = article.querySelector<HTMLElement>(':scope > .board-header')
  const addButton = article.querySelector<HTMLElement>(':scope > .add-card')
  if (!cardsList || !header || !addButton) return null
  const articleStyle = window.getComputedStyle(article)
  const addStyle = window.getComputedStyle(addButton)
  return Math.ceil(header.offsetHeight + cardsList.scrollHeight + addButton.offsetHeight
    + Number.parseFloat(addStyle.marginTop || '0') + Number.parseFloat(addStyle.marginBottom || '0')
    + Number.parseFloat(articleStyle.borderTopWidth || '0') + Number.parseFloat(articleStyle.borderBottomWidth || '0'))
}
