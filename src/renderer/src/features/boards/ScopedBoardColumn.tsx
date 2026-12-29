import { memo, useCallback, useInsertionEffect, useMemo, useRef, useSyncExternalStore, type ComponentProps } from 'react'
import BoardColumn from './BoardColumn'
import { useLanguage } from '../../contexts/LanguageContext'
import { CardStatusFeedbackProvider, useCardStatusFeedback } from '../../contexts/CardStatusFeedbackContext'
import { boardRefreshScope, createBoardRefreshStore } from '../../domain/boardRefresh'
import { subscribeEntities } from '../../platform/entitySubscriptions'

type Props = ComponentProps<typeof BoardColumn>
const revisions = createBoardRefreshStore()
let subscribers = 0
let unsubscribe: () => void
function reset() { revisions.publish(null) }
function subscribe(id: string, notify: () => void) {
  if (++subscribers === 1) {
    unsubscribe = subscribeEntities(['card', 'board', 'card_relation', 'note_document', 'note_block'],
      (changes, local) => revisions.publish(boardRefreshScope(changes, local)))
    window.addEventListener('yishankanban:workspace-switched', reset)
  }
  const stop = revisions.subscribe(id, notify)
  return () => {
    stop()
    if (--subscribers === 0) {
      unsubscribe()
      window.removeEventListener('yishankanban:workspace-switched', reset)
    }
  }
}

function sameList<T>(a: readonly T[] | undefined, b: readonly T[] | undefined): boolean {
  return a === b || Boolean(a && b && a.length === b.length && a.every((item, i) => item === b[i]))
}
function sameFields(a?: object, b?: object): boolean {
  return a === b || Boolean(a && b && Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(key => Object.hasOwn(b, key) && Reflect.get(a, key) === Reflect.get(b, key)))
}
function sameDestinations(a?: Board[], b?: Board[]) {
  return a === b || Boolean(a && b && a.length === b.length && a.every((item, i) => {
    if (item === b[i]) return true
    const { cards: _cards, ...meta } = item
    const { cards: _next, ...other } = b[i]
    return sameFields(meta, other)
  }))
}
function sameBoard(a: Board, b: Board) {
  if (a === b) return true
  const { cards, ...metadata } = a
  const { cards: next, ...other } = b
  return sameFields(metadata, other) && sameList(cards, next)
}

// The boundary consumes global status feedback. Only the inner subtree sees
// feedback for its own rows, so context updates cannot bypass memoization.
type Feedback = ReturnType<typeof useCardStatusFeedback>
type Input = Props & { feedback: Feedback }
export function sameColumn(a: Input, b: Input): boolean {
  if (!sameBoard(a.board, b.board)) return false
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)] as (keyof Input)[])) {
    if (a[key] === b[key]) continue
    switch (key) {
      case 'board': break
      case 'tags': case 'projects': case 'assignmentProjects':
        if (!sameList<unknown>(a[key], b[key])) return false
        break
      case 'statistics':
        if (!sameFields(a.statistics, b.statistics)) return false
        break
      case 'feedback':
        if (a.feedback.previousStatuses.size !== b.feedback.previousStatuses.size) return false
        for (const [id, status] of a.feedback.previousStatuses) if (b.feedback.previousStatuses.get(id) !== status) return false
        break
      case 'contextBoardsById':
        if (a.virtual || b.virtual || a.contextBoardsById?.get(a.board.id) !== b.contextBoardsById?.get(b.board.id)) return false
        break
      case 'collapsed': case 'childDisplaySelections': {
        // Virtual note groups and independently paged children are not guaranteed
        // to be present in board.cards. Unknown owners must remain observable.
        if (a.virtual || b.virtual) return false
        const ids = key === 'collapsed' ? new Set([...a.collapsed, ...b.collapsed])
          : new Set([...Object.keys(a.childDisplaySelections), ...Object.keys(b.childDisplaySelections)])
        for (const id of ids) {
          if (key === 'collapsed' ? a[key].has(id) === b[key].has(id) : a[key][id] === b[key][id]) continue
          const owner = b.contextCardsById?.get(id)?.boardId
          if (!owner || owner === b.board.id) return false
        }
        break
      }
      case 'contextCardsById': case 'startBlockers': case 'executionChecks':
        if (a.virtual || b.virtual) return false
        for (const { id, parentId } of a.board.cards) {
          if (key === 'contextCardsById' && (a[key]?.get(id) !== b[key]?.get(id) ||
            (parentId && a[key]?.get(parentId) !== b[key]?.get(parentId)))) return false
          if (key === 'startBlockers' && !sameList(a[key]?.[id], b[key]?.[id])) return false
          if (key === 'executionChecks' && !sameFields(a[key]?.[id], b[key]?.[id])) return false
        }
        break
      default: return false
    }
  }
  return true
}

const Content = memo(function Content({ feedback, ...props }: Input) {
  useLanguage()
  const id = props.board.id
  const version = useSyncExternalStore(useCallback(listener => subscribe(id, listener), [id]), () => revisions.snapshot(id))
  return <CardStatusFeedbackProvider value={feedback}>
    <BoardColumn {...props} noteTaskGroupsVersion={version} />
  </CardStatusFeedbackProvider>
}, sameColumn)

export default function ScopedBoardColumn(props: Props) {
  const feedback = useCardStatusFeedback()
  const committed = useRef(props)
  useInsertionEffect(() => {
    committed.current = { ...props, board: values.board, assignmentBoards: values.assignmentBoards,
      assignmentProjects: values.assignmentProjects }
  })
  // Event delegates must see the latest committed state even when the subtree skips a render.
  const handlers = useMemo(() => new Map<string, (...args: unknown[]) => unknown>(), [])
  const values = { ...props }
  // A shell or pagination flag can change while the projected rows stay
  // identical. Keep the row input stable for the hierarchy/group effects.
  if (sameDestinations(committed.current.assignmentBoards, props.assignmentBoards)) {
    values.assignmentBoards = committed.current.assignmentBoards
  }
  if (sameList(committed.current.assignmentProjects, props.assignmentProjects)) {
    values.assignmentProjects = committed.current.assignmentProjects
  }
  const previous = committed.current.board
  if (previous.id === props.board.id && sameList(previous.cards, props.board.cards)) {
    values.board = { ...props.board, cards: previous.cards }
  }
  for (const key of Object.keys(props) as (keyof Props)[]) {
    if (!key.startsWith('on') || typeof props[key] !== 'function') continue
    if (!handlers.has(key)) handlers.set(key, (...args) => {
      const handler = committed.current[key]
      if (typeof handler === 'function') return Reflect.apply(handler, undefined, args)
    })
    Object.assign(values, { [key]: handlers.get(key) })
  }
  if (!feedback.previousStatuses.size || props.virtual) return <Content {...values} feedback={feedback} />
  const previousStatuses = new Map(feedback.previousStatuses)
  if (!props.virtual && previousStatuses.size) {
    for (const id of previousStatuses.keys()) {
      const owner = props.contextCardsById?.get(id)?.boardId
      if (owner && owner !== props.board.id) previousStatuses.delete(id)
    }
  }
  return <Content {...values} feedback={{ previousStatuses, cardIds: new Set(previousStatuses.keys()) }} />
}
