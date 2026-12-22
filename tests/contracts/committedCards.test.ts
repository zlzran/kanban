import test from 'node:test'
import assert from 'node:assert/strict'
import type { Board } from '../../src/shared/types'
import { mergeCardPositions, mergeCommittedCards } from '../../src/renderer/src/domain/mergeCommittedCards'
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

test('moving a task or note retains edits and pages that arrived during persistence', () => {
  const latest = {...a, title:'later', content:'body', recordVersion:7}
  const page = {...b, id:'page'}
  const current = [{...boards[0],cards:[latest]}, {...boards[1],cards:[b,page]}, boards[2]]
  const result = mergeCardPositions(current,'one','two',[b,{...a,boardId:'two',sort:4}],new Set(['a']))
  assert.deepEqual(result[0].cards,[])
  assert.deepEqual(result[1].cards,[b,{...latest,boardId:'two',sort:4},page])
  assert.equal(result[2],boards[2])
})

test('remote deletes and nonresident updates leave unrelated arrays untouched', () => {
  const remote = { ...a, id: 'missing', boardId: 'other' }
  const lookup = (id: string) => id === 'a' ? 'one' : undefined
  assert.equal(mergeCommittedCards(boards, [remote], ['absent'], lookup, true), boards)
  const result = mergeCommittedCards(boards, [], ['a'], lookup, true)
  assert.deepEqual(result[0].cards, [])
  assert.equal(result[1], boards[1])
  assert.equal(result[2], boards[2])
})
