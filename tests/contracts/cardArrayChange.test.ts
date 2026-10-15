import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyCardArrayChange } from '../../src/renderer/src/domain/cardArrayChange'
import { cardFixture } from './cardFixture'

test('card-array changes classify a single immutable entity replacement', () => {
  const first = cardFixture({ id: 'first' })
  const second = cardFixture({ id: 'second' })
  assert.deepEqual(
    classifyCardArrayChange([first, second], [first, { ...second, title: 'Changed' }]),
    { kind: 'single-card', cardId: 'second' }
  )
})

test('card-array changes classify a prefix-preserving page append', () => {
  const first = cardFixture({ id: 'first' })
  const added = cardFixture({ id: 'added' })
  assert.deepEqual(classifyCardArrayChange([first], [first, added]), { kind: 'append', added: [added] })
})

test('moves, removals and multi-card edits remain structural changes', () => {
  const first = cardFixture({ id: 'first' })
  const second = cardFixture({ id: 'second' })
  assert.equal(classifyCardArrayChange([first, second], [second, first]).kind, 'structural')
  assert.equal(classifyCardArrayChange([first, second], [first]).kind, 'structural')
  assert.equal(classifyCardArrayChange([first, second], [{ ...first }, { ...second }]).kind, 'structural')
})

