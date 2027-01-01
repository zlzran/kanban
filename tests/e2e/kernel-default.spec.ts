import { DatabaseSync } from 'node:sqlite'
import { realpathSync } from 'node:fs'
import { sep } from 'node:path'
import { test, expect, createTestProject } from './fixtures'
import { cardFixture } from '../contracts/cardFixture'

test('default desktop backend commits ordinary creates and guarded edits through Go', async ({ mainPage: page, userDataPath }) => {
  await createTestProject(page)
  const { path, boardId } = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return { path: (await window.api.getDatabaseInfo()).path,
      boardId: state.boards.find(b => b.projectId === state.lastProjectId)!.id }
  })
  expect(realpathSync(path).startsWith(realpathSync(userDataPath) + sep)).toBe(true)
  const card = cardFixture({ id: 'kernel-default-task', boardId })
  const result = await page.evaluate(async input => {
    const created = await window.api.applyWorkspaceMutationBatch({ cards: { creates: [input], patches: [] } })
    const version = created.cards[0].recordVersion!
    const first = await window.api.patchCard(input.id, { title: 'new title' }, version)
    const second = await window.api.patchCard(input.id, { title: 'stale title' }, version)
    return [first.status, second.status, second.card.title]
  }, card)
  expect(result).toEqual(['applied', 'conflict', 'new title'])
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const events = db.prepare('SELECT operation FROM kernel_events WHERE entity_id=? ORDER BY sequence').all(card.id)
    expect(events.map(row => row.operation)).toEqual(['created', 'updated'])
    expect(db.prepare('SELECT title FROM cards WHERE id=?').get(card.id)?.title).toBe('new title')
  } finally { db.close() }
})
