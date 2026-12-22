import test from 'node:test'
import assert from 'node:assert/strict'
import type { Board } from '../../src/shared/types'
import { mergeCommittedCards } from '../../src/renderer/src/domain/mergeCommittedCards'
import { cardFixture } from './cardFixture'

const a = cardFixture({ id: 'a', boardId: 'one', recordVersion: 3 })
const b = cardFixture({ id: 'b', boardId: 'two' })
const boards = [{ id: 'one', cards: [a] }, { id: 'two', cards: [b] },
  { id: 'other', get cards(): never { throw Error('unrelated kanban read') } }] as Board[]
const owner = (id: string) => id === 'a' ? 'one' : 'two'

test('a late commit cannot duplicate a moved card or overwrite a newer version', () => {
  assert.equal(mergeCommittedCards(boards, [{ ...a, boardId: 'two', recordVersion: 2 }], [], owner), boards)
  const moved = { ...a, boardId: 'two', recordVersion: 4 }
  const next = mergeCommittedCards(boards, [moved], [], owner)
  assert.deepEqual(next[0].cards, [])
  assert.deepEqual(next[1].cards, [b, moved])
  assert.equal(next[2], boards[2])
})

test('remote refresh keeps later pages and only inserts generated children of resident rules', () => {
  const child = { ...a, id: 'child', generatedByRuleId: a.id }
  const next = mergeCommittedCards(boards, [child, { ...a, id: 'unloaded' }], ['b'], owner, true)
  assert.deepEqual(next[0].cards, [a, child])
  assert.deepEqual(next[1].cards, [])
})
