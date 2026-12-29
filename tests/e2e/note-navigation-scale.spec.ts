import { realpathSync } from 'node:fs'
import { sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { cardFixture } from '../contracts/cardFixture'
import { expect, test, createTestProject } from './fixtures'
import { openProjectView } from './openProjectView'

test('locate a late-page bound task in a collapsed group among 10k cards without changing navigation preferences', async ({ mainPage: page, userDataPath }) => {
  test.setTimeout(90_000)
  await createTestProject(page)
  const { boardId, path, projectId } = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return { projectId: state.lastProjectId, boardId: state.boards.find(b => b.projectId === state.lastProjectId)!.id,
      path: (await window.api.getDatabaseInfo()).path }
  })
  const file = realpathSync(path)
  expect(file.startsWith(realpathSync(userDataPath) + sep)).toBe(true)
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE')
    const insert = db.prepare("INSERT INTO cards(id,board_id,title,sort,created_at,updated_at) VALUES(?,?,'普通任务',?,'2026-01-01','2026-01-01')")
    for (let i = 0; i < 10000; i++) insert.run('other-' + i, boardId, i)
    db.exec('COMMIT')
  } finally { db.close() }

  const note = cardFixture({ id: 'scale-note', boardId, title: '定位测试', kind: 'note', cardType: 'note', contentMode: 'note' })
  const tasks = Array.from({ length: 81 }, (_, i) => cardFixture({ id: 'linked-' + i, boardId, sort: 10000 + i,
    title: '同名任务', sourceNoteId: note.id, sourceNoteBlockId: 'item-' + i }))
  const pages = await page.evaluate(async ({ note, tasks, boardId }) => {
    await window.api.createCards([note])
    await window.api.saveNoteBlockDocument(note.id, { expectedRevision: 0, createdBoundTasks: tasks,
      document: { version: 1, documentId: note.id, blocks: [{
        id: 'list', type: 'task_list', children: tasks.map((task, i) => ({
          id: 'item-' + i, type: 'task_list_item', props: { checked: false, bindingState: 'active', boundTaskId: task.id, boundTaskTitle: task.title },
          children: [{ id: 'text-' + i, type: 'paragraph', content: [{ type: 'text', text: task.title }] }]
        }))
      }] }, markdownProjection: '', plainTextProjection: tasks.map(t => t.title).join('\n') })
    const first = await window.api.loadNoteTaskGroupCards(note.id, boardId, null, 40)
    const second = await window.api.loadNoteTaskGroupCards(note.id, boardId, first.nextCursor, 40)
    const third = await window.api.loadNoteTaskGroupCards(note.id, boardId, second.nextCursor, 40)
    return [first, second, third].map(p => p.cards.map(card => card.id))
  }, { note, tasks, boardId })
  expect(pages.map(p => p.length)).toEqual([40, 40, 1])
  expect(new Set(pages.flat()).size).toBe(81)
  const id = pages[2][0]
  const target = page.locator(`[data-search-key="card:${id}"]`)
  await page.reload()
  const group = page.locator('.virtual-note-task-group-card')
  await group.getByLabel('折叠子卡片').first().click()
  await expect(group.getByLabel('展开子卡片')).toBeVisible()
  await expect(target).toHaveCount(0)
  await openProjectView(page, '笔记视图')
  await page.locator('[data-notes-note-id="scale-note"] .notes-title-select').click()
  const item = page.locator(`li[data-id="${tasks.find(t => t.id === id)!.sourceNoteBlockId}"]`)
  await item.hover()
  await item.locator('.note-task-binding-action').click()
  await page.getByRole('button', { name: '打开任务', exact: true }).click()
  await expect(target).toHaveCount(1)
  expect(await page.evaluate(async () => (await window.api.loadBoards()).lastProjectId)).toBe(projectId)
  await expect(page.locator(`[data-search-key="board:${boardId}"]`).locator(target)).toHaveCount(1)
  await expect(group.locator(target)).toHaveCount(1)
  await expect(target).toHaveClass(/search-located-target/)
  await expect(target).toBeInViewport({ ratio: 0.9 })
  await expect.poll(() => target.evaluate(el => {
    const rect = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
  })).toBe(true)
  await page.getByRole('button', { name: '返回原位置' }).click()
  await expect(item).toBeVisible()
  await page.getByRole('button', { name: '任务视图', exact: true }).click()
  await expect(group.getByLabel('展开子卡片')).toBeVisible()
  await expect(target).toHaveCount(0)
})
