import assert from 'node:assert/strict'
import test from 'node:test'
import type { BoardCardPageQuery } from '../../src/shared/types'
import { boardCardPageQueryKey, boardPageLoadResetKey } from '../../src/shared/utils/cardPageQuery'

const inProgressOnly: BoardCardPageQuery = {
  statuses: ['in_progress'],
  cardTypes: ['task', 'directory', 'recurrence_rule'],
  now: '2026-10-25T00:00:00.000Z'
}

test('serial execution invalidates a root-card page cursor and its loading sentinel', () => {
  assert.notEqual(
    boardCardPageQueryKey(inProgressOnly, 'parallel'),
    boardCardPageQueryKey(inProgressOnly, 'serial')
  )
  const filter = { waiting: false, staged: false, in_progress: true, done: false, abandoned: false, deleted: false }
  assert.notEqual(boardPageLoadResetKey(filter, 'parallel'), boardPageLoadResetKey(filter, 'serial'))
})
