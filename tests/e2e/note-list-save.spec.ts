import { expect, test } from './fixtures'
import { cardFixture } from '../contracts/cardFixture'

test('a blank third bullet saves and survives reopening the note', async ({ mainPage: page }) => {
  await page.getByRole('button', { name: '添加项目' }).click()
  await page.getByRole('textbox', { name: '重命名项目' }).press('Enter')
  const boardId = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(board => board.projectId === state.lastProjectId)!.id
  })
  await page.evaluate(async note => {
    await window.api.createCards([note])
    await window.api.saveNoteBlockDocument(note.id, {
      document: { version: 1, documentId: note.id, blocks: [{
        id: 'list', type: 'bullet_list', children: ['第一条', '第二条'].map((text, i) => ({
          id: 'item-' + i, type: 'list_item' as const, children: [{
            id: 'p-' + i, type: 'paragraph' as const, content: [{ type: 'text' as const, text }]
          }]
        }))
      }] },
      expectedRevision: 0, markdownProjection: '- 第一条\n- 第二条', plainTextProjection: '第一条\n第二条'
    })
  }, cardFixture({ id: 'list-note', boardId, title: '列表保存', kind: 'note', cardType: 'note', contentMode: 'note' }))
  await page.reload()
  await page.getByRole('button', { name: '笔记视图' }).click()
  await page.locator('[data-notes-note-id="list-note"]').click()
  const items = page.locator('.note-block-prosemirror li')
  await expect(items).toHaveCount(2)
  await items.last().locator('p').click()
  await items.last().locator('p').evaluate(p => {
    window.getSelection()?.collapse(p.firstChild, p.textContent?.length || 0)
  })
  await expect.poll(() => items.last().evaluate(item => {
    const selection = window.getSelection()
    return selection && item.contains(selection.anchorNode) ? selection.anchorOffset : -1
  })).toBe(3)
  await page.keyboard.press('Enter')
  await expect(items).toHaveText(['第一条', '第二条', ''])
  await expect.poll(() => page.evaluate(async () =>
    (await window.api.loadNoteDocument('list-note')).document.blocks[0]?.children?.length
  )).toBe(3)
  await expect(page.locator('.note-block-save-state.saved')).toBeVisible()
  await page.reload()
  await page.locator('[data-notes-note-id="list-note"]').click()
  await expect(items).toHaveText(['第一条', '第二条', ''])
})
