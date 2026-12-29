import { seedUnboundText, seedLegacyTaskParent } from './noteTodoFixture'
import { expect, test, createTestProject } from './fixtures'
import { openProjectView } from './openProjectView'
import { cardFixture } from '../contracts/cardFixture'

test('saving a six-level note fills only the missing descendants and renders the entire chain', async ({ mainPage: page, userDataPath }) => {
  await createTestProject(page)
  const boardId = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(board => board.projectId === state.lastProjectId)!.id
  })
  const titles = ['根待办', '测试一下子待办的正确性', '再多一级看看', '再多多多多', '多多多', '多多多多']
  const note = cardFixture({ id: 'nested', boardId, title: '层级测试', kind: 'note', cardType: 'note', contentMode: 'note' })
  const existing = titles.slice(0, 3).map((title, index) => cardFixture({ id: 'task-' + index, boardId,
    title, content: title, sourceNoteId: note.id, sourceNoteBlockId: 'item-' + index, parentId: index ? 'task-' + (index - 1) : null }))
  await page.evaluate(async ({ note, existing, titles }) => {
    await window.api.createCards([note])
    const list = (i: number): import('../../src/shared/types/noteBlock').NoteBlock => ({
      id: 'list-' + i, type: 'task_list', children: [{
        id: 'item-' + i, type: 'task_list_item', props: { checked: false, bindingState: 'active',
          ...(existing[i] ? { boundTaskId: existing[i].id, boundTaskTitle: titles[i] } : {}) },
        children: [{ id: 'text-' + i, type: 'paragraph', content: existing[i] ? [{ type: 'text', text: titles[i] }] : [] },
          ...(i + 1 < titles.length ? [list(i + 1)] : [])]
      }]
    })
    await window.api.saveNoteBlockDocument(note.id, { expectedRevision: 0, createdBoundTasks: existing,
      document: { version: 1, documentId: note.id, blocks: [{ id: 'intro', type: 'paragraph', content: [{ type: 'text', text: '正文' }] }, list(0)] },
      markdownProjection: '', plainTextProjection: titles.join('\n') })
  }, { note, existing, titles })
  await seedUnboundText(page, userDataPath, note.id, new Map(titles.slice(3).map((text, i) => ['text-' + (i + 3), text])))
  await page.reload()
  await openProjectView(page, '笔记视图')
  await page.locator('[data-notes-note-id="nested"] .notes-title-select').click()
  const editor = page.locator('[data-note-document="nested"] .note-block-prosemirror')
  await expect(editor.locator('li')).toHaveCount(6)
  const readChain = () => page.evaluate(async id => {
    const cards = (await window.api.loadBoardCardPage(id)).cards.filter(c => c.sourceNoteId === 'nested')
    for (let i = 0; i < cards.length && i < 7; i++) cards.push(...(await window.api.loadCardChildren(cards[i].id)).cards)
    return cards.map(c => [c.id, c.parentId, c.title, c.sourceNoteBlockId])
  }, boardId)
  expect(await readChain()).toHaveLength(3)
  await editor.locator(':scope > p').first().click()
  await page.keyboard.insertText('补齐')
  await expect.poll(readChain).toHaveLength(6)
  const chain = await readChain()
  expect(chain.slice(0, 3).map(row => row[0])).toEqual(existing.map(task => task.id))
  expect(chain.map(row => row.slice(1))).toEqual(titles.map((title, i) => [i ? chain[i - 1][0] : null, title, 'item-' + i]))
  await page.keyboard.insertText('再保存')
  await page.getByRole('button', { name: '任务视图', exact: true }).click()
  expect(await readChain()).toEqual(chain)
  const group = page.locator('.virtual-note-task-group-card')
  for (const title of titles) await expect(group.locator('button.card-inline-display.title').filter({ hasText: new RegExp('^' + title + '$') })).toHaveCount(1)
  const source = group.locator('[data-page-focus-id="task-1"] .note-task-source-action').first()
  await source.hover()
  await expect(page.locator('.note-task-source-popover')).toContainText(titles[1], { timeout: 3500 })
  await source.click()
  const target = editor.locator('li[data-id="item-1"] > div > p').first()
  await expect(target).toBeInViewport()
  await expect.poll(() => target.evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)')
  const highlighted = () => editor.evaluate(el => el.getAnimations({ subtree: true })
    .filter(a => a.id === 'note-block-reveal')
    .map(a => ((a.effect as KeyframeEffect).target as Element).closest('li')?.dataset.id))
  await expect.poll(() => target.evaluate(el => el.getAnimations()
    .some(a => a.id === 'note-block-reveal' && Number(a.currentTime) > 500))).toBe(true)
  expect(await highlighted()).toEqual(['item-1', 'item-1'])
  await expect.poll(highlighted).toEqual([])
})

test('deleted task source shows a notice without leaving the task', async ({ mainPage: page }) => {
  await createTestProject(page)
  const boardId = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(board => board.projectId === state.lastProjectId)!.id
  })
  const note = cardFixture({ id: 'old-note', boardId, title: '来源测试', kind: 'note', cardType: 'note', contentMode: 'note' })
  const task = cardFixture({ id: 'kept-task', boardId, flagged: true, title: '保留绑定任务', sourceNoteId: note.id, sourceNoteBlockId: 'bound-item' })
  const status = await page.evaluate(async ({ note, task }) => {
    await window.api.createCards([note])
    await window.api.saveNoteBlockDocument(note.id, { expectedRevision: 0, createdBoundTasks: [task],
      document: { version: 1, documentId: note.id, blocks: [{
        id: 'bound-list', type: 'task_list', children: [{
          id: 'bound-item', type: 'task_list_item', props: { checked: false, bindingState: 'active', boundTaskId: task.id, boundTaskTitle: task.title },
          children: [{ id: 'bound-text', type: 'paragraph', content: [{ type: 'text', text: task.title }] }]
        }]
      }] }, markdownProjection: '', plainTextProjection: task.title })
    const [saved] = await window.api.loadCardEntities([note.id])
    return (await window.api.updateNoteMetadata(note.id, { action: 'delete' }, saved.recordVersion!)).status
  }, { note, task })
  expect(status).toBe('applied')
  await page.reload()
  await page.locator('.sidebar').getByRole('button', { name: '今天', exact: true }).click()
  await page.locator('.project-tab').filter({ hasText: '重要' }).click()
  const card = page.locator('[data-page-focus-id="kept-task"]').first()
  await expect(card).toBeVisible()
  await card.locator('.note-task-source-action').click()
  await expect(page.getByText('原笔记已经删除', { exact: true })).toBeVisible()
  await expect(card).toBeVisible()
  await expect(page.locator('.project-location-banner')).toHaveCount(0)
})

test('locate bound task under a completed directory then switch views freely', async ({ mainPage: page, userDataPath }) => {
  await createTestProject(page)
  const boardId = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(board => board.projectId === state.lastProjectId)!.id
  })
  const folder = cardFixture({ id: 'closed-folder', boardId, title: '已完成目录', cardType: 'directory', isDirectory: true, status: 'done', executionStatus: 'done' })
  const note = cardFixture({ id: 'old-note', boardId, title: '来源测试', kind: 'note', cardType: 'note', contentMode: 'note' })
  const task = cardFixture({ id: 'kept-task', boardId, flagged: true, title: '保留绑定任务', sourceNoteId: note.id, sourceNoteBlockId: 'bound-item' })
  await page.evaluate(async ({ note, task, folder }) => {
    await window.api.createCards([folder, note])
    await window.api.saveNoteBlockDocument(note.id, { expectedRevision: 0, createdBoundTasks: [task],
      document: { version: 1, documentId: note.id, blocks: [{
        id: 'bound-list', type: 'task_list', children: [{
          id: 'bound-item', type: 'task_list_item', props: { checked: false, bindingState: 'active', boundTaskId: task.id, boundTaskTitle: task.title },
          children: [{ id: 'bound-text', type: 'paragraph', content: [{ type: 'text', text: task.title }] }]
        }]
      }] }, markdownProjection: '', plainTextProjection: task.title })
  }, { note, task, folder })
  await seedLegacyTaskParent(page, userDataPath, task.id, folder.id)
  const filter = await page.evaluate(async id => {
    const board = (await window.api.loadBoards()).boards.find(b => b.id === id)!
    const hidden = { ...board.filter, waiting: false, in_progress: false, done: true }
    await window.api.patchBoard(id, { filter: hidden })
    return hidden
  }, boardId)
  const snapshot = () => page.evaluate(async ({ boardId, ids }) => ({
    filter: (await window.api.loadBoards()).boards.find(b => b.id === boardId)?.filter,
    statuses: Object.fromEntries((await window.api.loadCardEntities(ids)).map(c => [c.id, c.status]))
  }), { boardId, ids: [folder.id, task.id] })
  const original = { filter, statuses: { [folder.id]: 'done', [task.id]: 'in_progress' } }
  expect(await snapshot()).toEqual(original)
  await page.reload()
  await openProjectView(page, '笔记视图')
  await page.locator('[data-notes-note-id="old-note"] .notes-title-select').click()
  await page.locator('.note-task-binding-action').first().dispatchEvent('mousedown', { button: 0 })
  await page.getByRole('button', { name: '打开任务', exact: true }).click()
  const target = page.locator('[data-search-key="card:kept-task"]')
  await expect(target).toBeInViewport()
  await expect(target).toHaveClass(/search-located-target/)
  await expect(target).toHaveCount(1)
  await expect(page.locator('.cards-list > [data-search-key="card:kept-task"]')).toBeVisible()
  await page.getByRole('button', { name: '笔记视图', exact: true }).click()
  await expect(page.locator('[data-note-document="old-note"]')).toBeVisible()
  await expect(page.locator('.project-location-banner')).toHaveCount(0)
  await page.reload()
  await expect(page.locator('[data-note-document="old-note"]')).toBeVisible()
  expect(await snapshot()).toEqual(original)
})
