import assert from 'node:assert/strict'
import test from 'node:test'
import { overlayCommittedCards } from '../../src/renderer/src/domain/committedCardOverlay'
import { cardFixture } from './cardFixture'

test('committed cards immediately replace matching bounded-query rows only', () => {
  const first = cardFixture({ id: 'first', title: 'Old', recordVersion: 1 })
  const second = cardFixture({ id: 'second', recordVersion: 1 })
  const latest = { ...first, title: 'Committed', status: 'done' as const, recordVersion: 2 }
  const unrelated = cardFixture({ id: 'not-loaded', recordVersion: 2 })

  assert.deepEqual(overlayCommittedCards([first, second], [latest, unrelated]), [latest, second])
})

test('an older committed event cannot overwrite a newer query row', () => {
  const current = cardFixture({ id: 'card', title: 'Newer', recordVersion: 3 })
  const stale = cardFixture({ id: 'card', title: 'Older', recordVersion: 2 })

  assert.equal(overlayCommittedCards([current], [stale])[0], current)
})
