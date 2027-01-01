import type { BoardFilter, CardStatus } from '../types'

export const STATUS_VIEW_ID = '__status_view__'
export const NOTES_VIEW_ID = '__notes_view__'
export const STATUS_VIEW_STATUSES = ['staged', 'in_progress', 'done', 'abandoned', 'waiting'] as const

export const EDITABLE_STATUSES: CardStatus[] = ['in_progress', 'done', 'staged', 'abandoned']

export const CARD_FILTER_OPTIONS: Array<{
  value: Exclude<keyof BoardFilter, 'deleted'>
}> = [
  { value: 'waiting' },
  { value: 'in_progress' },
  { value: 'done' },
  { value: 'staged' },
  { value: 'abandoned' }
]

export const DEFAULT_FILTER: BoardFilter = {
  waiting: true,
  staged: true,
  in_progress: true,
  done: false,
  abandoned: false,
  deleted: false
}

export const REPEAT_CHILD_DEFAULT_FILTER: BoardFilter = {
  ...DEFAULT_FILTER,
  waiting: false
}

export const INBOX_FILTER: BoardFilter = {
  waiting: true,
  staged: true,
  in_progress: true,
  done: false,
  abandoned: false,
  deleted: false
}
