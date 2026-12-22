import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

test('focus allocation does not scan cards while loading project and kanban selectors', () => {
  const source = readFileSync('src/main/storage/reader.ts', 'utf8')
  const functionStart = source.indexOf('export function searchFocusAllocationTargets')
  const functionEnd = source.indexOf('\nexport function loadFocusStatistics', functionStart)
  const implementation = source.slice(functionStart, functionEnd)
  const cardQuery = implementation.indexOf("SELECT c.id, 'card' AS type")
  const cardQueryGuard = implementation.lastIndexOf('if (boardId)', cardQuery)

  assert.notEqual(functionStart, -1)
  assert.notEqual(functionEnd, -1)
  assert.notEqual(cardQuery, -1)
  assert.notEqual(cardQueryGuard, -1, 'card allocation query must require an explicit kanban id')
  assert.match(implementation.slice(cardQueryGuard, cardQuery), /^if \(boardId\) rows\.push/)
})
